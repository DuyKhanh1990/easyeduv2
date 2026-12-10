import type { Express } from "express";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { db } from "../db";
import { locations, systemSettings } from "@shared/schema";
import { decrypt, encrypt } from "../services/crypto.service";

const ROUTE = "/api/system-settings/bidv-small-merchant";
const PREFIX = "bidv_small_merchant.";
const UAT_BASE_URL = "https://bidv.net:9303/bidvorg/service/open-banking/paygate";
const SECRET_KEYS = ["client_secret", "symmetric_key", "private_key"] as const;
const LOCATION_SECRET_FIELDS = new Set(["account_name", "identity", "mobile", "account_no"]);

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

function canAccessLocation(req: any, locationId: string): boolean {
  return Boolean(req.isSuperAdmin || (req.allowedLocationIds || []).includes(locationId));
}

function optionalPattern(maxLength: number, pattern: RegExp, message: string) {
  return z.string()
    .trim()
    .max(maxLength)
    .refine((value) => value === "" || pattern.test(value), message)
    .optional();
}

function locationSettingsPrefix(locationId: string): string {
  return `${PREFIX}location.${locationId}.`;
}

async function getLocationTerminalSettings(locationId: string): Promise<Record<string, string>> {
  const prefix = locationSettingsPrefix(locationId);
  const rows = await db
    .select({ key: systemSettings.key, value: systemSettings.value })
    .from(systemSettings);
  const result: Record<string, string> = {};
  for (const row of rows) {
    if (!row.key.startsWith(prefix)) continue;
    const field = row.key.slice(prefix.length);
    result[field] = LOCATION_SECRET_FIELDS.has(field) && row.value ? decrypt(row.value) : row.value;
  }
  return result;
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

  app.get(`${ROUTE}/location-config`, async (req, res) => {
    const parsed = z.object({ locationId: z.string().uuid() }).safeParse(req.query);
    if (!parsed.success) return res.status(400).json({ message: "Thiếu hoặc sai mã cơ sở" });
    const { locationId } = parsed.data;
    if (!canAccessLocation(req, locationId)) {
      return res.status(403).json({ message: "Không có quyền truy cập cơ sở này" });
    }

    try {
      const [location] = await db
        .select({ id: locations.id })
        .from(locations)
        .where(eq(locations.id, locationId))
        .limit(1);
      if (!location) return res.status(404).json({ message: "Không tìm thấy cơ sở" });

      const settings = await getLocationTerminalSettings(locationId);
      return res.json({
        locationId,
        terminalCode: settings.terminal_code || "",
        terminalName: settings.terminal_name || "",
        merchantType: settings.merchant_type || "",
        accountName: settings.account_name || "",
        identity: settings.identity || "",
        businessLocation: settings.business_location || "",
        businessType: settings.business_type || "",
        mobile: settings.mobile || "",
        accountNo: settings.account_no || "",
      });
    } catch (error) {
      console.error("[BIDV small merchant] GET location config error:", error);
      return res.status(500).json({ message: "Không thể tải thông tin BIDV của cơ sở" });
    }
  });

  app.put(`${ROUTE}/location-config`, async (req, res) => {
    const schema = z.object({
      locationId: z.string().uuid(),
      terminalCode: optionalPattern(25, /^[A-Za-z0-9]*$/, "Mã cửa hàng chỉ gồm chữ và số"),
      terminalName: optionalPattern(100, /^[A-Za-z0-9 ]*$/, "Tên cửa hàng chỉ gồm ký tự ASCII và dấu cách"),
      merchantType: optionalPattern(2, /^\d{1,2}$/, "Merchant Type phải là số tối đa 2 chữ số"),
      accountName: optionalPattern(70, /^[\x00-\x7F]*$/, "Tên chủ tài khoản chỉ dùng ký tự ASCII"),
      identity: optionalPattern(20, /^[A-Za-z0-9 ]*$/, "Số giấy tờ chỉ gồm chữ, số và dấu cách"),
      businessLocation: z.string().trim().max(256).optional(),
      businessType: z.string().trim().max(256).optional(),
      mobile: optionalPattern(12, /^(0|\+)[0-9]*$/, "Số điện thoại không đúng định dạng"),
      accountNo: z.string().trim().max(20).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ message: "Thông tin Terminal không hợp lệ", errors: parsed.error.errors });
    }

    const { locationId, ...fields } = parsed.data;
    if (!canAccessLocation(req, locationId)) {
      return res.status(403).json({ message: "Không có quyền chỉnh sửa cơ sở này" });
    }

    try {
      const [location] = await db
        .select({ id: locations.id })
        .from(locations)
        .where(eq(locations.id, locationId))
        .limit(1);
      if (!location) return res.status(404).json({ message: "Không tìm thấy cơ sở" });

      await db.transaction(async (tx) => {
        for (const [field, rawValue] of Object.entries(fields)) {
          if (rawValue === undefined) continue;
          const fieldKey = field.replace(/[A-Z]/g, (match) => `_${match.toLowerCase()}`);
          const key = `${locationSettingsPrefix(locationId)}${fieldKey}`;
          const normalizedValue = rawValue.trim();
          const value = LOCATION_SECRET_FIELDS.has(fieldKey) && normalizedValue
            ? encrypt(normalizedValue)
            : normalizedValue;
          await tx
            .insert(systemSettings)
            .values({ key, value })
            .onConflictDoUpdate({
              target: systemSettings.key,
              set: { value, updatedAt: new Date() },
            });
        }
      });

      return res.json({ ok: true, message: "Đã lưu thông tin BIDV của cơ sở" });
    } catch (error) {
      console.error("[BIDV small merchant] PUT location config error:", error);
      return res.status(500).json({ message: "Không thể lưu thông tin BIDV của cơ sở" });
    }
  });
}
