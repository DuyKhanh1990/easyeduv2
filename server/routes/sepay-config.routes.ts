import type { Express } from "express";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { db } from "../db";
import { systemSettings } from "@shared/schema";
import { decrypt, encrypt } from "../services/crypto.service";

const SEPAY_ENVIRONMENT_KEY = "sepay.environment";
const SEPAY_WEBHOOK_SECRET_KEY = "sepay.webhook_secret";

function maskSecret(value: string): string {
  if (!value) return "";
  try {
    const plain = decrypt(value);
    return plain.length > 4 ? `****${plain.slice(-4)}` : "****";
  } catch {
    return "****";
  }
}

async function readSettings() {
  const rows = await db
    .select({ key: systemSettings.key, value: systemSettings.value })
    .from(systemSettings)
    .where(eq(systemSettings.key, SEPAY_ENVIRONMENT_KEY));
  const secretRows = await db
    .select({ value: systemSettings.value })
    .from(systemSettings)
    .where(eq(systemSettings.key, SEPAY_WEBHOOK_SECRET_KEY));

  const secret = secretRows[0]?.value || "";
  return {
    environment: rows[0]?.value === "live" ? "live" : "test",
    hasWebhookSecret: Boolean(secret),
    webhookSecretMasked: maskSecret(secret),
  };
}

export function registerSePayConfigRoutes(app: Express) {
  app.get("/api/system-settings/sepay", async (req, res) => {
    if (!req.isSuperAdmin) return res.status(403).json({ message: "Chỉ Super Admin được truy cập" });
    try {
      return res.json(await readSettings());
    } catch (error) {
      console.error("[SePay] GET configuration failed");
      return res.status(500).json({ message: "Không thể tải cấu hình SePay" });
    }
  });

  app.put("/api/system-settings/sepay", async (req, res) => {
    if (!req.isSuperAdmin) return res.status(403).json({ message: "Chỉ Super Admin được truy cập" });

    const parsed = z.object({
      environment: z.enum(["test", "live"]).optional(),
      webhookSecret: z.string().max(512).optional(),
    }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "Dữ liệu cấu hình SePay không hợp lệ" });

    try {
      const values: Array<[string, string]> = [];
      if (parsed.data.environment !== undefined) {
        values.push([SEPAY_ENVIRONMENT_KEY, parsed.data.environment]);
      }
      const webhookSecret = parsed.data.webhookSecret?.trim();
      if (webhookSecret) values.push([SEPAY_WEBHOOK_SECRET_KEY, encrypt(webhookSecret)]);

      if (values.length > 0) {
        await db.transaction(async (tx) => {
          for (const [key, value] of values) {
            await tx
              .insert(systemSettings)
              .values({ key, value, updatedAt: new Date() })
              .onConflictDoUpdate({
                target: systemSettings.key,
                set: { value, updatedAt: new Date() },
              });
          }
        });
      }

      return res.json(await readSettings());
    } catch (error) {
      console.error("[SePay] Save configuration failed");
      return res.status(500).json({ message: "Không thể lưu cấu hình SePay" });
    }
  });
}
