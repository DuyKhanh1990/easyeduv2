import type { Express } from "express";
import { z } from "zod";
import { eq, inArray } from "drizzle-orm";
import { db } from "../db";
import { locations, systemSettings } from "@shared/schema";
import { decrypt, encrypt } from "../services/crypto.service";
import {
  BidvSmallMerchantRequestError,
  confirmSmallMerchantTerminal,
  createSmallMerchantTerminal,
  testSmallMerchantConnection,
} from "../services/bidv/bidv-small-merchant.service";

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

async function saveLocationSettings(locationId: string, fields: Record<string, string>): Promise<void> {
  const prefix = locationSettingsPrefix(locationId);
  await db.transaction(async (tx) => {
    for (const [field, rawValue] of Object.entries(fields)) {
      const key = `${prefix}${field}`;
      const value = LOCATION_SECRET_FIELDS.has(field) && rawValue
        ? encrypt(rawValue)
        : rawValue;
      await tx
        .insert(systemSettings)
        .values({ key, value })
        .onConflictDoUpdate({
          target: systemSettings.key,
          set: { value, updatedAt: new Date() },
        });
    }
  });
}

async function claimLocationTerminalState(
  locationId: string,
  allowedStates: string[],
  claimedState: string,
): Promise<boolean> {
  const key = `${locationSettingsPrefix(locationId)}terminal_status`;
  const [claimed] = await db
    .insert(systemSettings)
    .values({ key, value: claimedState })
    .onConflictDoUpdate({
      target: systemSettings.key,
      set: { value: claimedState, updatedAt: new Date() },
      setWhere: inArray(systemSettings.value, allowedStates),
    })
    .returning({ key: systemSettings.key });
  return Boolean(claimed);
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

const locationTerminalFieldsSchema = z.object({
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

const LOCATION_TERMINAL_REQUIRED_FIELDS = new Set([
  "terminalCode",
  "terminalName",
  "merchantType",
  "accountName",
  "identity",
  "mobile",
  "accountNo",
]);

const LOCATION_TERMINAL_FIELD_LABELS: Record<string, string> = {
  terminalCode: "Mã cửa hàng",
  terminalName: "Tên cửa hàng",
  merchantType: "Merchant Type",
  accountName: "Tên chủ tài khoản",
  identity: "Số giấy tờ / Mã số thuế",
  businessLocation: "Địa điểm kinh doanh",
  businessType: "Loại hình kinh doanh",
  mobile: "Số điện thoại",
  accountNo: "Số tài khoản BIDV",
};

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

async function hasDuplicateTerminalCode(locationId: string, terminalCode: string): Promise<boolean> {
  const prefix = `${PREFIX}location.`;
  const rows = await db
    .select({ key: systemSettings.key, value: systemSettings.value })
    .from(systemSettings);
  return rows.some((row) => {
    if (!row.key.startsWith(prefix) || !row.key.endsWith(".terminal_code")) return false;
    const otherLocationId = row.key.slice(prefix.length).split(".")[0];
    return otherLocationId !== locationId
      && row.value.trim().toLowerCase() === terminalCode.trim().toLowerCase();
  });
}

export function registerBidvSmallMerchantAdminRoutes(app: Express) {
  app.get(ROUTE, async (req, res) => {
    if (!(req as any).isSuperAdmin) return res.status(403).json({ message: "Chỉ Super Admin được truy cập" });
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
    if (!(req as any).isSuperAdmin) return res.status(403).json({ message: "Chỉ Super Admin được truy cập" });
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
    if (!(req as any).isSuperAdmin) return res.status(403).json({ message: "Chỉ Super Admin được truy cập" });

    const schema = z.object({
      environment: z.enum(["UAT", "Production"]).optional(),
      apiBaseUrl: z.string().trim().max(500).optional(),
      serviceCode: z.string().trim().max(7).optional(),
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

  app.post(`${ROUTE}/test-connection`, async (req, res) => {
    if (!(req as any).isSuperAdmin) {
      return res.status(403).json({ message: "Chỉ Super Admin được kiểm tra kết nối" });
    }
    const schema = z.object({
      apiBaseUrl: z.string().trim().max(500).optional(),
      serviceCode: z.string().trim().max(500).optional(),
      clientId: z.string().trim().max(255).optional(),
      scope: z.string().trim().max(120).optional(),
      channelCode: z.enum(["211601", "211701"]).optional(),
      clientSecret: z.string().max(4000).optional(),
      symmetricKey: z.string().max(4000).optional(),
      clientCertificate: z.string().max(50000).optional(),
      privateKey: z.string().max(50000).optional(),
      bidvResponseCertificate: z.string().max(50000).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "Dữ liệu kiểm tra không hợp lệ" });

    try {
      const body = parsed.data;
      const saved = await getSmallMerchantSettings();
      const savedSecret = (key: SecretKey) => {
        try {
          return saved[key] ? decrypt(saved[key]) : "";
        } catch {
          return "";
        }
      };
      const resolveSecret = (key: SecretKey, value?: string) =>
        value && value !== "__USE_SAVED__" ? value : savedSecret(key);

      const result = await testSmallMerchantConnection({
        apiBaseUrl: body.apiBaseUrl ?? saved.api_base_url ?? UAT_BASE_URL,
        serviceCode: body.serviceCode ?? saved.service_code ?? "",
        clientId: body.clientId ?? saved.client_id ?? "",
        clientSecret: resolveSecret("client_secret", body.clientSecret),
        scope: body.scope ?? saved.scope ?? "ewallet",
        channelCode: body.channelCode ?? (saved.channel_code === "211701" ? "211701" : "211601"),
        symmetricKey: resolveSecret("symmetric_key", body.symmetricKey),
        clientCertificate: body.clientCertificate ?? saved.client_certificate ?? "",
        privateKey: resolveSecret("private_key", body.privateKey),
        bidvResponseCertificate: body.bidvResponseCertificate ?? saved.bidv_response_certificate ?? "",
      });
      return res.json(result);
    } catch (error) {
      console.error("[BIDV small merchant] test connection error");
      return res.status(500).json({ message: "Không thể kiểm tra cấu hình BIDV tiểu thương" });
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
        terminalStatus: settings.terminal_status || "not_registered",
        terminalError: settings.terminal_error || "",
        vaNumber: settings.va_number || "",
        vietQR: settings.vietqr_payload || "",
        vietQRImage: settings.vietqr_image || "",
      });
    } catch (error) {
      console.error("[BIDV small merchant] GET location config error:", error);
      return res.status(500).json({ message: "Không thể tải thông tin BIDV của cơ sở" });
    }
  });

  app.put(`${ROUTE}/location-config`, async (req, res) => {
    const schema = locationTerminalFieldsSchema.extend({ locationId: z.string().uuid() });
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

      const currentSettings = await getLocationTerminalSettings(locationId);
      const terminalStatus = currentSettings.terminal_status || "not_registered";
      if (!["not_registered", "create_failed"].includes(terminalStatus)) {
        return res.status(409).json({
          message: "Hồ sơ đang chờ hoặc đã đăng ký với BIDV; chưa thể sửa trong luồng này",
        });
      }
      const normalizedFields: Record<string, string> = {};
      for (const [field, rawValue] of Object.entries(fields)) {
        if (rawValue === undefined) continue;
        const fieldKey = field.replace(/[A-Z]/g, (match) => `_${match.toLowerCase()}`);
        normalizedFields[fieldKey] = rawValue.trim();
      }
      await saveLocationSettings(locationId, normalizedFields);

      return res.json({ ok: true, message: "Đã lưu thông tin BIDV của cơ sở" });
    } catch (error) {
      console.error("[BIDV small merchant] PUT location config error:", error);
      return res.status(500).json({ message: "Không thể lưu thông tin BIDV của cơ sở" });
    }
  });

  app.post(`${ROUTE}/location-config/check`, async (req, res) => {
    const locationIdResult = z.string().uuid().safeParse(req.body?.locationId);
    if (!locationIdResult.success) return res.status(400).json({ message: "Thiếu hoặc sai mã cơ sở" });
    const locationId = locationIdResult.data;
    if (!canAccessLocation(req, locationId)) {
      return res.status(403).json({ message: "Không có quyền kiểm tra hồ sơ cơ sở này" });
    }
    const [location] = await db
      .select({ id: locations.id })
      .from(locations)
      .where(eq(locations.id, locationId))
      .limit(1);
    if (!location) return res.status(404).json({ message: "Không tìm thấy cơ sở" });

    const schema = locationTerminalFieldsSchema.extend({ locationId: z.string().uuid() });
    const parsed = schema.safeParse(req.body);
    const issuesByField = new Map<string, string>();
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        const field = String(issue.path[0] || "");
        if (field) issuesByField.set(field, issue.message);
      }
    }
    const rawFields = req.body || {};
    const checks = Object.entries(LOCATION_TERMINAL_FIELD_LABELS).map(([field, label]) => {
      const value = typeof rawFields[field] === "string" ? rawFields[field].trim() : "";
      const issue = issuesByField.get(field);
      if (issue) return { key: field, label, status: "error" as const, message: issue };
      if (LOCATION_TERMINAL_REQUIRED_FIELDS.has(field) && !value) {
        return { key: field, label, status: "error" as const, message: "Trường bắt buộc chưa được nhập" };
      }
      return {
        key: field,
        label,
        status: "ok" as const,
        message: LOCATION_TERMINAL_REQUIRED_FIELDS.has(field) ? "Đã nhập và đúng định dạng" : "Không bắt buộc",
      };
    });

    const terminalCode = typeof rawFields.terminalCode === "string" ? rawFields.terminalCode.trim() : "";
    if (terminalCode && !issuesByField.has("terminalCode")) {
      const duplicate = await hasDuplicateTerminalCode(locationId, terminalCode);
      if (duplicate) {
        const codeCheck = checks.find((check) => check.key === "terminalCode");
        if (codeCheck) {
          codeCheck.status = "error";
          codeCheck.message = "Mã này đã được dùng ở một cơ sở khác";
        }
      }
    }
    return res.json({ ok: checks.every((check) => check.status === "ok"), checks });
  });

  app.post(`${ROUTE}/location-config/create-terminal`, async (req, res) => {
    const parsed = z.object({ locationId: z.string().uuid() }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "Thiếu hoặc sai mã cơ sở" });
    const { locationId } = parsed.data;
    if (!canAccessLocation(req, locationId)) {
      return res.status(403).json({ message: "Không có quyền đăng ký Terminal cho cơ sở này" });
    }

    let acceptedByBidv = false;
    try {
      const [location] = await db
        .select({ id: locations.id })
        .from(locations)
        .where(eq(locations.id, locationId))
        .limit(1);
      if (!location) return res.status(404).json({ message: "Không tìm thấy cơ sở" });

      const settings = await getLocationTerminalSettings(locationId);
      const requiredFields = [
        "terminal_code",
        "terminal_name",
        "merchant_type",
        "account_name",
        "identity",
        "mobile",
        "account_no",
      ];
      if (requiredFields.some((field) => !settings[field]?.trim())) {
        return res.status(400).json({
          message: "Hãy nhập và lưu đầy đủ hồ sơ Terminal bắt buộc trước khi đăng ký",
        });
      }
      if (!/^[A-Za-z0-9]{1,25}$/.test(settings.terminal_code)) {
        return res.status(400).json({ message: "Mã cửa hàng phải gồm tối đa 25 ký tự chữ và số" });
      }
      if (await hasDuplicateTerminalCode(locationId, settings.terminal_code)) {
        return res.status(409).json({ message: "Mã cửa hàng này đã được dùng ở một cơ sở khác" });
      }

      const claimed = await claimLocationTerminalState(
        locationId,
        ["not_registered", "create_failed"],
        "creating",
      );
      if (!claimed) {
        return res.status(409).json({
          message: "Terminal đã có yêu cầu đang xử lý hoặc đã đăng ký; không gửi trùng yêu cầu",
        });
      }

      const result = await createSmallMerchantTerminal({
        terminalCode: settings.terminal_code,
        terminalName: settings.terminal_name,
        merchantType: Number(settings.merchant_type),
        accountName: settings.account_name,
        identity: settings.identity,
        businessLocation: settings.business_location || undefined,
        businessType: settings.business_type || undefined,
        mobile: settings.mobile,
        accountNo: settings.account_no,
      });

      if (result.errorCode !== "000") {
        await saveLocationSettings(locationId, {
          terminal_status: "create_failed",
          terminal_error: (result.errorDesc || `BIDV errorCode ${result.errorCode}`).slice(0, 500),
        });
        return res.status(422).json({
          message: result.errorDesc || "BIDV từ chối đăng ký Terminal",
          errorCode: result.errorCode,
        });
      }
      if (!result.responseId) {
        await saveLocationSettings(locationId, {
          terminal_status: "create_unknown",
          terminal_error: "BIDV báo thành công nhưng response không có responseId",
        });
        return res.status(502).json({
          message: "BIDV báo thành công nhưng thiếu mã xác nhận. Không gửi lại để tránh tạo trùng.",
        });
      }

      acceptedByBidv = true;
      await saveLocationSettings(locationId, {
        terminal_status: "otp_pending",
        terminal_error: "",
        pending_response_id: result.responseId,
      });
      return res.json({
        ok: true,
        terminalStatus: "otp_pending",
        message: "BIDV đã nhận đăng ký. Nhập OTP để xác nhận và yêu cầu tạo QR.",
      });
    } catch (error: any) {
      const outcomeUnknown = acceptedByBidv
        || (error instanceof BidvSmallMerchantRequestError && error.outcomeUnknown);
      try {
        await saveLocationSettings(locationId, {
          terminal_status: outcomeUnknown ? "create_unknown" : "create_failed",
          terminal_error: String(error?.message || "Không thể đăng ký Terminal").slice(0, 500),
        });
      } catch {
        console.error("[BIDV small merchant] Could not persist create-terminal state");
      }
      if (outcomeUnknown) {
        return res.status(502).json({
          message: "Chưa xác định được BIDV đã nhận yêu cầu hay chưa. Không gửi lại để tránh tạo Terminal trùng.",
        });
      }
      return res.status(502).json({
        message: error?.message || "Không thể gửi đăng ký Terminal đến BIDV",
      });
    }
  });

  app.post(`${ROUTE}/location-config/confirm-terminal`, async (req, res) => {
    const parsed = z.object({
      locationId: z.string().uuid(),
      otpNumber: z.string().regex(/^\d{6}$/, "OTP phải gồm đúng 6 chữ số"),
    }).safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ message: "Mã OTP phải gồm đúng 6 chữ số" });
    }
    const { locationId, otpNumber } = parsed.data;
    if (!canAccessLocation(req, locationId)) {
      return res.status(403).json({ message: "Không có quyền xác nhận Terminal cho cơ sở này" });
    }

    let confirmedByBidv = false;
    try {
      const [location] = await db
        .select({ id: locations.id })
        .from(locations)
        .where(eq(locations.id, locationId))
        .limit(1);
      if (!location) return res.status(404).json({ message: "Không tìm thấy cơ sở" });

      const settings = await getLocationTerminalSettings(locationId);
      if (settings.terminal_status !== "otp_pending" || !settings.pending_response_id) {
        return res.status(409).json({ message: "Cơ sở chưa có đăng ký Terminal đang chờ OTP" });
      }
      const claimed = await claimLocationTerminalState(locationId, ["otp_pending"], "confirming");
      if (!claimed) {
        return res.status(409).json({ message: "Yêu cầu xác nhận OTP khác đang được xử lý" });
      }

      const result = await confirmSmallMerchantTerminal({
        confirmId: settings.pending_response_id,
        terminalCode: settings.terminal_code,
        otpNumber,
      });
      if (result.errorCode !== "000") {
        await saveLocationSettings(locationId, {
          terminal_status: "otp_pending",
          terminal_error: (result.errorDesc || `BIDV errorCode ${result.errorCode}`).slice(0, 500),
        });
        return res.status(422).json({
          message: result.errorDesc || "BIDV không xác nhận được OTP",
          errorCode: result.errorCode,
        });
      }

      confirmedByBidv = true;
      const finalFields: Record<string, string> = {
        terminal_status: "registered",
        terminal_error: "",
        pending_response_id: "",
        va_number: result.vaNumber || "",
        vietqr_payload: result.vietQR || "",
        vietqr_image: result.vietQRImage || "",
      };
      if (result.accountNo) finalFields.account_no = result.accountNo;
      if (result.accountName) finalFields.account_name = result.accountName;
      await saveLocationSettings(locationId, finalFields);
      return res.json({
        ok: true,
        terminalStatus: "registered",
        vaNumber: result.vaNumber || "",
        vietQR: result.vietQR || "",
        vietQRImage: result.vietQRImage || "",
        message: result.vietQR || result.vietQRImage
          ? "Đã xác nhận Terminal và nhận thông tin QR từ BIDV"
          : "Đã xác nhận Terminal; BIDV chưa trả dữ liệu QR trong response",
      });
    } catch (error: any) {
      const outcomeUnknown = confirmedByBidv
        || (error instanceof BidvSmallMerchantRequestError && error.outcomeUnknown);
      try {
        await saveLocationSettings(locationId, {
          terminal_status: outcomeUnknown ? "confirm_unknown" : "otp_pending",
          terminal_error: String(error?.message || "Không thể xác nhận Terminal").slice(0, 500),
        });
      } catch {
        console.error("[BIDV small merchant] Could not persist confirm-terminal state");
      }
      if (outcomeUnknown) {
        return res.status(502).json({
          message: "Chưa xác định được BIDV đã xử lý OTP hay chưa. Không gửi lại để tránh xác nhận trùng.",
        });
      }
      return res.status(502).json({
        message: error?.message || "Không thể xác nhận Terminal với BIDV",
      });
    }
  });
}
