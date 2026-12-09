import type { Express } from "express";
import { z } from "zod";
import { db } from "../db";
import { systemSettings } from "@shared/schema";
import { decrypt, encrypt } from "../services/crypto.service";

const ROUTE = "/api/system-settings/bidv-small-merchant";
const PREFIX = "bidv_small_merchant.";
const UAT_BASE_URL = "https://bidv.net:9303/bidvorg/service/open-banking/paygate";
const SECRET_KEYS = ["client_secret", "symmetric_key", "private_key"] as const;

type SecretKey = typeof SECRET_KEYS[number];

function masked(value?: string): string {
  if (!value) return "";
  try {
    const plain = decrypt(value);
    return plain.length < 8 ? "****" : `****${plain.slice(-4)}`;
  } catch {
    return "****";
  }
}

async function getSmallMerchantSettings(): Promise<Record<string, string>> {
  const rows = await db
    .select({ key: systemSettings.key, value: systemSettings.value })
    .from(systemSettings);
  return Object.fromEntries(
    rows
      .filter((row) => row.key.startsWith(PREFIX))
      .map((row) => [row.key.slice(PREFIX.length), row.value]),
  );
}

async function saveSetting(key: string, value: string): Promise<void> {
  const fullKey = `${PREFIX}${key}`;
  await db
    .insert(systemSettings)
    .values({ key: fullKey, value })
    .onConflictDoUpdate({
      target: systemSettings.key,
      set: { value, updatedAt: new Date() },
    });
}

export function registerBidvSmallMerchantAdminRoutes(app: Express) {
  app.get(ROUTE, async (req, res) => {
    if (!req.isSuperAdmin) return res.status(403).json({ message: "Chỉ Super Admin được truy cập" });
    try {
      const settings = await getSmallMerchantSettings();
      return res.json({
        environment: settings.environment || "UAT",
        apiBaseUrl: settings.api_base_url || UAT_BASE_URL,
        serviceCode: settings.service_code || "",
        clientId: settings.client_id || "",
        scope: settings.scope || "ewallet",
        channelCode: settings.channel_code || "211601",
        clientCertificate: settings.client_certificate || "",
        bidvResponseCertificate: settings.bidv_response_certificate || "",
        notes: settings.notes || "",
        hasClientSecret: !!settings.client_secret,
        clientSecretMasked: masked(settings.client_secret),
        hasSymmetricKey: !!settings.symmetric_key,
        symmetricKeyMasked: masked(settings.symmetric_key),
        hasPrivateKey: !!settings.private_key,
        privateKeyMasked: masked(settings.private_key),
      });
    } catch (error) {
      console.error("[BIDV small merchant] GET config error:", error);
      return res.status(500).json({ message: "Không thể tải cấu hình BIDV tiểu thương" });
    }
  });

  app.post(`${ROUTE}/reveal`, async (req, res) => {
    if (!req.isSuperAdmin) return res.status(403).json({ message: "Chỉ Super Admin được truy cập" });
    const parsed = z.object({ key: z.enum(SECRET_KEYS) }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "Trường cần xem không hợp lệ" });
    try {
      const settings = await getSmallMerchantSettings();
      const value = settings[parsed.data.key];
      if (!value) return res.status(404).json({ message: "Chưa có giá trị được lưu" });
      return res.json({ value: decrypt(value) });
    } catch (error) {
      console.error("[BIDV small merchant] reveal config error:", error);
      return res.status(500).json({ message: "Không thể hiển thị giá trị đã lưu" });
    }
  });

  app.put(ROUTE, async (req, res) => {
    if (!req.isSuperAdmin) return res.status(403).json({ message: "Chỉ Super Admin được truy cập" });

    const schema = z.object({
      environment: z.enum(["UAT", "Production"]).optional(),
      apiBaseUrl: z.string().trim().max(500).optional(),
      serviceCode: z.string().trim().max(20).optional(),
      clientId: z.string().trim().max(255).optional(),
      scope: z.string().trim().max(120).optional(),
      channelCode: z.enum(["211601", "211701"]).optional(),
      clientSecret: z.string().max(4000).optional(),
      symmetricKey: z.string().max(4000).optional(),
      clientCertificate: z.string().max(50000).optional(),
      privateKey: z.string().max(50000).optional(),
      bidvResponseCertificate: z.string().max(50000).optional(),
      notes: z.string().max(2000).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ message: "Dữ liệu cấu hình không hợp lệ", errors: parsed.error.errors });
    }

    const body = parsed.data;
    const regularSettings: Array<[string, string | undefined]> = [
      ["environment", body.environment],
      ["api_base_url", body.apiBaseUrl],
      ["service_code", body.serviceCode],
      ["client_id", body.clientId],
      ["scope", body.scope],
      ["channel_code", body.channelCode],
      ["client_certificate", body.clientCertificate],
      ["bidv_response_certificate", body.bidvResponseCertificate],
      ["notes", body.notes],
    ];

    try {
      for (const [key, value] of regularSettings) {
        if (value !== undefined) await saveSetting(key, value);
      }

      const secretSettings: Array<[SecretKey, string | undefined]> = [
        ["client_secret", body.clientSecret],
        ["symmetric_key", body.symmetricKey],
        ["private_key", body.privateKey],
      ];
      for (const [key, value] of secretSettings) {
        if (value?.trim()) await saveSetting(key, encrypt(value));
      }

      return res.json({ ok: true, message: "Đã lưu cấu hình BIDV tiểu thương" });
    } catch (error) {
      console.error("[BIDV small merchant] PUT config error:", error);
      return res.status(500).json({ message: "Không thể lưu cấu hình BIDV tiểu thương" });
    }
  });
}
