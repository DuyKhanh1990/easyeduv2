import type { Express } from "express";
import { z } from "zod";
import { eq, inArray, sql } from "drizzle-orm";
import { db } from "../db";
import { locations, sepayConnectionProfiles, sepayWebhookEvents, systemSettings } from "@shared/schema";
import { decrypt, encrypt } from "../services/crypto.service";

const SEPAY_ENVIRONMENT_KEY = "sepay.environment";
const SEPAY_WEBHOOK_SECRET_KEY = "sepay.webhook_secret";
const SEPAY_LEGACY_MIGRATED_KEY = "sepay.legacy_profile_migrated";

function maskSecret(value: string): string {
  if (!value) return "";
  try {
    const plain = decrypt(value);
    return plain.length > 4 ? `****${plain.slice(-4)}` : "****";
  } catch {
    return "****";
  }
}

function toSafeProfile(profile: typeof sepayConnectionProfiles.$inferSelect) {
  const locationIds = Array.isArray(profile.locationIds)
    ? profile.locationIds.filter((id): id is string => typeof id === "string")
    : [];
  return {
    id: profile.id,
    name: profile.name,
    environment: profile.environment === "live" ? "live" : "test",
    locationIds,
    hasWebhookSecret: Boolean(profile.webhookSecretEncrypted),
    webhookSecretMasked: maskSecret(profile.webhookSecretEncrypted || ""),
    createdAt: profile.createdAt,
    updatedAt: profile.updatedAt,
  };
}

async function migrateLegacySystemConfig() {
  await db.transaction(async (tx) => {
    const [claimed] = await tx
      .insert(systemSettings)
      .values({ key: SEPAY_LEGACY_MIGRATED_KEY, value: "true", updatedAt: new Date() })
      .onConflictDoNothing()
      .returning({ key: systemSettings.key });
    if (!claimed) return;

    const [existingProfile] = await tx
      .select({ id: sepayConnectionProfiles.id })
      .from(sepayConnectionProfiles)
      .limit(1);
    if (existingProfile) return;

    const legacyRows = await tx
      .select({ key: systemSettings.key, value: systemSettings.value })
      .from(systemSettings)
      .where(inArray(systemSettings.key, [SEPAY_ENVIRONMENT_KEY, SEPAY_WEBHOOK_SECRET_KEY]));
    const legacy = Object.fromEntries(legacyRows.map((row) => [row.key, row.value]));
    if (!legacy[SEPAY_ENVIRONMENT_KEY] && !legacy[SEPAY_WEBHOOK_SECRET_KEY]) return;

    const branchRows = await tx.select({ id: locations.id }).from(locations);
    await tx.insert(sepayConnectionProfiles).values({
      name: "SePay dùng chung toàn hệ thống",
      environment: legacy[SEPAY_ENVIRONMENT_KEY] === "live" ? "live" : "test",
      webhookSecretEncrypted: legacy[SEPAY_WEBHOOK_SECRET_KEY] || null,
      locationIds: branchRows.map((location) => location.id),
    });
  });
}

async function validateLocationIds(locationIds: string[]) {
  const normalizedIds = [...new Set(locationIds)];
  const found = await db
    .select({ id: locations.id })
    .from(locations)
    .where(inArray(locations.id, normalizedIds));
  if (found.length !== normalizedIds.length) return null;
  return normalizedIds;
}

export function registerSePayConfigRoutes(app: Express) {
  const profileSchema = z.object({
    name: z.string().trim().min(1).max(150),
    environment: z.enum(["test", "live"]),
    locationIds: z.array(z.string().uuid()).min(1).max(100),
    webhookSecret: z.string().max(512).optional(),
  });

  app.get("/api/sepay/location-availability", async (req, res) => {
    const locationId = z.string().uuid().safeParse(req.query.locationId);
    if (!locationId.success) return res.status(400).json({ message: "Mã cơ sở không hợp lệ." });
    if (!req.isSuperAdmin && !req.allowedLocationIds?.includes(locationId.data)) {
      return res.status(403).json({ message: "Bạn không có quyền xem cấu hình cơ sở này." });
    }

    try {
      const rows = await db
        .select({
          environment: sepayConnectionProfiles.environment,
          hasWebhookSecret: sepayConnectionProfiles.webhookSecretEncrypted,
        })
        .from(sepayConnectionProfiles)
        .where(sql`${sepayConnectionProfiles.locationIds} @> ${JSON.stringify([locationId.data])}::jsonb`);
      const configuredRows = rows.filter((row) => Boolean(row.hasWebhookSecret));
      return res.json({
        available: configuredRows.length === 1,
        ambiguous: configuredRows.length > 1,
        environment: configuredRows.length === 1
          ? (configuredRows[0].environment === "live" ? "live" : "test")
          : null,
      });
    } catch {
      console.error("[SePay] Location availability lookup failed");
      return res.status(500).json({ message: "Không thể kiểm tra cấu hình SePay." });
    }
  });

  app.get("/api/system-settings/sepay/connections", async (req, res) => {
    if (!req.isSuperAdmin) return res.status(403).json({ message: "Chỉ Super Admin được truy cập" });
    try {
      await migrateLegacySystemConfig();
      const rows = await db
        .select()
        .from(sepayConnectionProfiles)
        .orderBy(sepayConnectionProfiles.createdAt);
      return res.json(rows.map(toSafeProfile));
    } catch (error) {
      console.error("[SePay] GET connection profiles failed");
      return res.status(500).json({ message: "Không thể tải cấu hình SePay" });
    }
  });

  app.get("/api/system-settings/sepay/connections/:id/webhook-secret", async (req, res) => {
    if (!req.isSuperAdmin) return res.status(403).json({ message: "Chỉ Super Admin được truy cập" });
    const id = z.string().uuid().safeParse(req.params.id);
    if (!id.success) return res.status(400).json({ message: "Mã cấu hình SePay không hợp lệ." });

    try {
      const [profile] = await db
        .select({ webhookSecretEncrypted: sepayConnectionProfiles.webhookSecretEncrypted })
        .from(sepayConnectionProfiles)
        .where(eq(sepayConnectionProfiles.id, id.data))
        .limit(1);
      if (!profile) return res.status(404).json({ message: "Không tìm thấy cấu hình SePay." });
      if (!profile.webhookSecretEncrypted) return res.status(404).json({ message: "Kết nối này chưa có khóa HMAC." });

      res.setHeader("Cache-Control", "no-store");
      return res.json({ webhookSecret: decrypt(profile.webhookSecretEncrypted) });
    } catch {
      console.error("[SePay] Reveal webhook secret failed");
      return res.status(500).json({ message: "Không thể lấy khóa HMAC." });
    }
  });

  app.post("/api/system-settings/sepay/connections", async (req, res) => {
    if (!req.isSuperAdmin) return res.status(403).json({ message: "Chỉ Super Admin được truy cập" });
    const parsed = profileSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "Dữ liệu cấu hình SePay không hợp lệ" });

    try {
      const locationIds = await validateLocationIds(parsed.data.locationIds);
      if (!locationIds) return res.status(400).json({ message: "Có cơ sở không tồn tại hoặc đã bị xóa." });

      const [created] = await db
        .insert(sepayConnectionProfiles)
        .values({
          name: parsed.data.name,
          environment: parsed.data.environment,
          locationIds,
          webhookSecretEncrypted: parsed.data.webhookSecret?.trim()
            ? encrypt(parsed.data.webhookSecret.trim())
            : null,
        })
        .returning();
      return res.status(201).json(toSafeProfile(created));
    } catch (error) {
      console.error("[SePay] Create connection profile failed");
      return res.status(500).json({ message: "Không thể lưu cấu hình SePay" });
    }
  });

  app.put("/api/system-settings/sepay/connections/:id", async (req, res) => {
    if (!req.isSuperAdmin) return res.status(403).json({ message: "Chỉ Super Admin được truy cập" });
    const id = z.string().uuid().safeParse(req.params.id);
    const parsed = profileSchema.safeParse(req.body);
    if (!id.success || !parsed.success) {
      return res.status(400).json({ message: "Dữ liệu cấu hình SePay không hợp lệ" });
    }

    try {
      const [existing] = await db
        .select()
        .from(sepayConnectionProfiles)
        .where(eq(sepayConnectionProfiles.id, id.data));
      if (!existing) return res.status(404).json({ message: "Không tìm thấy cấu hình SePay." });

      const locationIds = await validateLocationIds(parsed.data.locationIds);
      if (!locationIds) return res.status(400).json({ message: "Có cơ sở không tồn tại hoặc đã bị xóa." });

      const webhookSecret = parsed.data.webhookSecret?.trim();
      const [updated] = await db
        .update(sepayConnectionProfiles)
        .set({
          name: parsed.data.name,
          environment: parsed.data.environment,
          locationIds,
          ...(webhookSecret ? { webhookSecretEncrypted: encrypt(webhookSecret) } : {}),
          updatedAt: new Date(),
        })
        .where(eq(sepayConnectionProfiles.id, id.data))
        .returning();
      return res.json(toSafeProfile(updated));
    } catch (error) {
      console.error("[SePay] Update connection profile failed");
      return res.status(500).json({ message: "Không thể cập nhật cấu hình SePay" });
    }
  });

  app.delete("/api/system-settings/sepay/connections/:id", async (req, res) => {
    if (!req.isSuperAdmin) return res.status(403).json({ message: "Chỉ Super Admin được truy cập" });
    const id = z.string().uuid().safeParse(req.params.id);
    if (!id.success) return res.status(400).json({ message: "Mã cấu hình SePay không hợp lệ." });

    try {
      const [receivedEvent] = await db
        .select({ id: sepayWebhookEvents.id })
        .from(sepayWebhookEvents)
        .where(eq(sepayWebhookEvents.profileId, id.data))
        .limit(1);
      if (receivedEvent) {
        return res.status(409).json({ message: "Không thể xóa kết nối đã nhận webhook để giữ lịch sử giao dịch." });
      }

      const deleted = await db
        .delete(sepayConnectionProfiles)
        .where(eq(sepayConnectionProfiles.id, id.data))
        .returning({ id: sepayConnectionProfiles.id });
      if (deleted.length === 0) return res.status(404).json({ message: "Không tìm thấy cấu hình SePay." });
      return res.status(204).send();
    } catch (error) {
      console.error("[SePay] Delete connection profile failed");
      return res.status(500).json({ message: "Không thể xóa cấu hình SePay" });
    }
  });
}
