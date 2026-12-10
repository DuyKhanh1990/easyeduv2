import crypto from "crypto";
import { systemSettings } from "@shared/schema";
import { db } from "../../db";
import { decrypt } from "../crypto.service";
import {
  encryptJwe,
  signJws,
  validateCertificatePem,
  validatePrivateKeyPem,
  validatePrivateKeyUsable,
  verifyJws,
} from "./bidv-crypto.service";

const SETTINGS_PREFIX = "bidv_small_merchant.";
const PAYGATE_SUFFIX = "/open-banking/paygate";
const REQUEST_TIMEOUT_MS = 20_000;

export type SmallMerchantSystemConfig = {
  apiBaseUrl: string;
  serviceCode: string;
  clientId: string;
  clientSecret: string;
  scope: string;
  channelCode: "211601" | "211701";
  symmetricKey: string;
  clientCertificate: string;
  privateKey: string;
  bidvResponseCertificate: string;
};

export type ConnectionCheck = {
  key: string;
  label: string;
  status: "ok" | "error" | "skip";
  message: string;
};

export type TerminalApiResponse = {
  responseId?: string;
  errorCode: string;
  errorDesc?: string;
  accountNo?: string;
  accountName?: string;
  vaNumber?: string;
  terminalName?: string;
  vietQR?: string;
  vietQRImage?: string;
};

export class BidvSmallMerchantRequestError extends Error {
  constructor(
    message: string,
    readonly outcomeUnknown: boolean,
  ) {
    super(message);
    this.name = "BidvSmallMerchantRequestError";
  }
}

async function getSystemConfig(): Promise<SmallMerchantSystemConfig> {
  const rows = await db.select().from(systemSettings);
  const settings = Object.fromEntries(
    rows
      .filter((row) => row.key.startsWith(SETTINGS_PREFIX))
      .map((row) => [row.key.slice(SETTINGS_PREFIX.length), row.value]),
  );
  const readSecret = (key: string) => settings[key] ? decrypt(settings[key]) : "";
  const config: SmallMerchantSystemConfig = {
    apiBaseUrl: settings.api_base_url || "",
    serviceCode: settings.service_code || "",
    clientId: settings.client_id || "",
    clientSecret: readSecret("client_secret"),
    scope: settings.scope || "ewallet",
    channelCode: settings.channel_code === "211701" ? "211701" : "211601",
    symmetricKey: readSecret("symmetric_key"),
    clientCertificate: settings.client_certificate || "",
    privateKey: readSecret("private_key"),
    bidvResponseCertificate: settings.bidv_response_certificate || "",
  };

  const requiredKeys: Array<keyof SmallMerchantSystemConfig> = [
    "apiBaseUrl",
    "serviceCode",
    "clientId",
    "clientSecret",
    "scope",
    "channelCode",
    "symmetricKey",
    "clientCertificate",
    "privateKey",
  ];
  const missing = requiredKeys.filter((key) => !config[key]);
  if (missing.length) {
    throw new Error(`Thiếu cấu hình BIDV tiểu thương: ${missing.join(", ")}`);
  }
  if (config.serviceCode.length > 7) {
    throw new Error("Service Code vượt quá 7 ký tự theo tài liệu BIDV");
  }

  return config;
}

function apiBaseUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("API Base URL không hợp lệ");
  }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
    throw new Error("API Base URL phải là HTTPS và không chứa thông tin đăng nhập hoặc query");
  }
  url.pathname = url.pathname.replace(/\/+$/, "");
  if (!url.pathname.endsWith(PAYGATE_SUFFIX)) {
    throw new Error(`API Base URL phải kết thúc bằng ${PAYGATE_SUFFIX}`);
  }
  return url;
}

function oauthUrl(baseUrl: URL): URL {
  const root = new URL(baseUrl.toString());
  root.pathname = `${root.pathname.slice(0, -PAYGATE_SUFFIX.length)}/openapi/oauth2/token`;
  return root;
}

function certificateHeader(certificate: string): string {
  return certificate
    .replace(/-----BEGIN CERTIFICATE-----/g, "")
    .replace(/-----END CERTIFICATE-----/g, "")
    .replace(/\s+/g, "");
}

function interactionId(): string {
  return crypto.randomInt(100_000_000_000, 999_999_999_999).toString();
}

async function fetchAccessToken(config: SmallMerchantSystemConfig, baseUrl: URL): Promise<string> {
  const body = new URLSearchParams({
    grant_type: "client_credentials",
    client_id: config.clientId,
    client_secret: config.clientSecret,
    scope: config.scope,
  });

  let response: Response;
  try {
    response = await fetch(oauthUrl(baseUrl), {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error: any) {
    throw new BidvSmallMerchantRequestError(
      error?.name === "TimeoutError" ? "BIDV OAuth bị timeout" : "Không kết nối được BIDV OAuth",
      false,
    );
  }

  if (!response.ok) {
    throw new BidvSmallMerchantRequestError(`BIDV OAuth trả HTTP ${response.status}`, false);
  }
  const data = await response.json().catch(() => null);
  if (!data?.access_token || typeof data.access_token !== "string") {
    throw new BidvSmallMerchantRequestError("Phản hồi OAuth BIDV không có access token", false);
  }
  return data.access_token;
}

export async function testSmallMerchantConnection(config: SmallMerchantSystemConfig): Promise<{
  ok: boolean;
  checks: ConnectionCheck[];
}> {
  const checks: ConnectionCheck[] = [];
  const addCheck = (key: string, label: string, status: ConnectionCheck["status"], message: string) => {
    checks.push({ key, label, status, message });
  };

  let baseUrl: URL | null = null;
  try {
    baseUrl = apiBaseUrl(config.apiBaseUrl);
    addCheck("baseUrl", "API Base URL", "ok", "URL HTTPS và đường dẫn đúng định dạng");
  } catch (error: any) {
    addCheck("baseUrl", "API Base URL", "error", error?.message || "API Base URL không hợp lệ");
  }

  if (config.serviceCode.trim() && config.serviceCode.length <= 7) {
    addCheck("serviceCode", "Service Code", "ok", "Đã nhập, không vượt quá 7 ký tự");
  } else {
    addCheck("serviceCode", "Service Code", "error", "Bắt buộc nhập tối đa 7 ký tự theo tài liệu BIDV");
  }

  const certificateResult = validateCertificatePem(config.clientCertificate);
  let certificateParsed = false;
  if (!certificateResult.ok) {
    addCheck("certificate", "Certificate đối tác", "error", certificateResult.message);
  } else {
    try {
      const certificate = new crypto.X509Certificate(config.clientCertificate);
      certificateParsed = true;
      const validFrom = Date.parse(certificate.validFrom);
      const validTo = Date.parse(certificate.validTo);
      const now = Date.now();
      if (!Number.isFinite(validFrom) || !Number.isFinite(validTo)) {
        addCheck("certificate", "Certificate đối tác", "error", "Không đọc được thời hạn certificate");
      } else if (now < validFrom) {
        addCheck("certificate", "Certificate đối tác", "error", "Certificate chưa đến ngày hiệu lực");
      } else if (now > validTo) {
        addCheck("certificate", "Certificate đối tác", "error", "Certificate đã hết hạn");
      } else {
        addCheck("certificate", "Certificate đối tác", "ok", "Certificate PEM hợp lệ và còn hạn");
      }
    } catch {
      addCheck("certificate", "Certificate đối tác", "error", "Không đọc được certificate X.509");
    }
  }

  const keyFormat = validatePrivateKeyPem(config.privateKey);
  let privateKey: crypto.KeyObject | null = null;
  let signingOk = false;
  if (!keyFormat.ok) {
    addCheck("signature", "Private Key ký JWS", "error", keyFormat.message);
  } else {
    const usable = validatePrivateKeyUsable(config.privateKey);
    if (!usable.ok) {
      addCheck("signature", "Private Key ký JWS", "error", usable.message);
    } else {
      try {
        privateKey = crypto.createPrivateKey({ key: config.privateKey, format: "pem" });
        const testSignature = await signJws("easyedu-bidv-small-merchant-check", config.privateKey);
        signingOk = testSignature.split(".").length === 3;
      } catch {
        signingOk = false;
      }
      if (signingOk) {
        addCheck("signature", "Private Key ký JWS", "ok", "Private key có thể ký RS256");
      } else {
        addCheck("signature", "Private Key ký JWS", "error", "Không ký được JWS bằng private key này");
      }
    }
  }

  if (certificateParsed && privateKey && signingOk) {
    try {
      const certificate = new crypto.X509Certificate(config.clientCertificate);
      const certificatePublicKey = certificate.publicKey.export({ type: "spki", format: "der" });
      const signingPublicKey = crypto.createPublicKey(privateKey).export({ type: "spki", format: "der" });
      if (Buffer.compare(Buffer.from(certificatePublicKey), Buffer.from(signingPublicKey)) !== 0) {
        addCheck("keyPair", "Certificate và Private Key", "error", "Certificate không khớp với Private Key");
      } else {
        addCheck("keyPair", "Certificate và Private Key", "ok", "Certificate khớp với Private Key");
      }
    } catch {
      addCheck("keyPair", "Certificate và Private Key", "error", "Không xác minh được cặp khóa");
    }
  } else {
    addCheck("keyPair", "Certificate và Private Key", "skip", "Cần certificate và private key hợp lệ");
  }

  try {
    await encryptJwe({ check: "local-validation" }, config.symmetricKey);
    addCheck("jweKey", "Symmetric Key (JWE)", "ok", "Khóa dùng được để mã hóa JWE");
  } catch {
    addCheck("jweKey", "Symmetric Key (JWE)", "error", "Khóa phải giải mã được và có độ dài hợp lệ");
  }

  if (!config.clientId.trim() || !config.clientSecret.trim()) {
    addCheck(
      "apiReachable",
      "Kết nối máy chủ BIDV",
      "skip",
      "Cần Client ID và Client Secret để gọi OAuth",
    );
    addCheck(
      "oauth",
      "OAuth",
      "error",
      !config.clientId.trim() ? "Chưa nhập Client ID" : "Chưa có Client Secret",
    );
  } else if (!baseUrl) {
    addCheck("apiReachable", "Kết nối máy chủ BIDV", "skip", "Sửa API Base URL trước khi kiểm tra");
    addCheck("oauth", "OAuth", "skip", "Chưa gọi OAuth vì API Base URL không hợp lệ");
  } else {
    const body = new URLSearchParams({
      grant_type: "client_credentials",
      client_id: config.clientId,
      client_secret: config.clientSecret,
      scope: config.scope || "ewallet",
    });
    try {
      const response = await fetch(oauthUrl(baseUrl), {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: body.toString(),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      addCheck("apiReachable", "Kết nối máy chủ BIDV", "ok", `Máy chủ phản hồi HTTP ${response.status}`);
      if (!response.ok) {
        addCheck("oauth", "OAuth", "error", `BIDV OAuth trả HTTP ${response.status}`);
      } else {
        const tokenData = await response.json().catch(() => null);
        if (typeof tokenData?.access_token === "string" && tokenData.access_token) {
          addCheck("oauth", "OAuth", "ok", "Đã nhận access token; token không được lưu hoặc ghi log");
        } else {
          addCheck("oauth", "OAuth", "error", "BIDV phản hồi nhưng không có access token hợp lệ");
        }
      }
    } catch (error: any) {
      const message = error?.name === "TimeoutError"
        ? "Hết thời gian chờ phản hồi từ BIDV"
        : "Không kết nối được đến endpoint OAuth BIDV";
      addCheck("apiReachable", "Kết nối máy chủ BIDV", "error", message);
      addCheck("oauth", "OAuth", "error", message);
    }
  }

  const hasFailures = checks.some((check) => check.status === "error");
  return { ok: !hasFailures, checks };
}

async function callTerminalApi(
  config: SmallMerchantSystemConfig,
  baseUrl: URL,
  token: string,
  path: string,
  requestBody: Record<string, unknown>,
  signRequest: boolean,
): Promise<TerminalApiResponse> {
  const encryptedBody = await encryptJwe(requestBody, config.symmetricKey);
  const requestId = interactionId();
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
    "User-Agent": "EasyEdu-BIDV-SmallMerchant/1.0",
    Channel: "EasyEdu-BIDV-SmallMerchant",
    Timestamp: new Date().toISOString(),
    "X-API-Interaction-ID": requestId,
    "X-Idempotency-Key": crypto.createHash("sha256").update(`${path}:${JSON.stringify(requestBody)}`).digest("hex"),
    "X-Client-Certificate": certificateHeader(config.clientCertificate),
  };
  if (signRequest) headers["X-JWS-Signature"] = await signJws(encryptedBody, config.privateKey);

  let response: Response;
  try {
    const endpoint = new URL(`${baseUrl.toString().replace(/\/+$/, "")}${path}`);
    response = await fetch(endpoint, {
      method: "POST",
      headers,
      body: encryptedBody,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error: any) {
    throw new BidvSmallMerchantRequestError(
      error?.name === "TimeoutError" ? "BIDV không phản hồi kịp thời" : "Mất kết nối khi gửi yêu cầu BIDV",
      true,
    );
  }

  const responseText = await response.text();
  if (!response.ok) {
    throw new BidvSmallMerchantRequestError(`BIDV trả HTTP ${response.status}`, response.status >= 500);
  }

  const signature = response.headers.get("x-jws-signature");
  if (signature && config.bidvResponseCertificate) {
    try {
      const valid = await verifyJws(signature, responseText, config.bidvResponseCertificate);
      if (!valid) throw new Error("Chữ ký response không hợp lệ");
    } catch {
      throw new BidvSmallMerchantRequestError("Không xác minh được chữ ký response BIDV", true);
    }
  }

  let data: any;
  try {
    data = JSON.parse(responseText);
  } catch {
    throw new BidvSmallMerchantRequestError("Response BIDV không phải JSON hợp lệ", true);
  }
  if (!data || typeof data !== "object" || Array.isArray(data) || data.errorCode == null) {
    throw new BidvSmallMerchantRequestError("Response BIDV thiếu errorCode", true);
  }

  return {
    responseId: typeof data.responseId === "string" ? data.responseId : undefined,
    errorCode: String(data.errorCode),
    errorDesc: typeof data.errorDesc === "string" ? data.errorDesc : undefined,
    accountNo: typeof data.accountNo === "string" ? data.accountNo : undefined,
    accountName: typeof data.accountName === "string" ? data.accountName : undefined,
    vaNumber: typeof data.vaNumber === "string" ? data.vaNumber : undefined,
    terminalName: typeof data.terminalName === "string" ? data.terminalName : undefined,
    vietQR: typeof data.vietQR === "string" ? data.vietQR : undefined,
    vietQRImage: typeof data.vietQRImage === "string" ? data.vietQRImage : undefined,
  };
}

export async function createSmallMerchantTerminal(params: {
  terminalCode: string;
  terminalName: string;
  merchantType: number;
  accountName: string;
  identity: string;
  businessLocation?: string;
  businessType?: string;
  mobile: string;
  accountNo: string;
}): Promise<TerminalApiResponse> {
  const config = await getSystemConfig();
  const baseUrl = apiBaseUrl(config.apiBaseUrl);
  const token = await fetchAccessToken(config, baseUrl);
  const requestBody = {
    serviceCode: config.serviceCode,
    channelCode: config.channelCode,
    merchantType: params.merchantType,
    accountName: params.accountName,
    identity: params.identity,
    ...(params.businessLocation ? { businessLocation: params.businessLocation } : {}),
    ...(params.businessType ? { businessType: params.businessType } : {}),
    mobile: params.mobile,
    accountNo: params.accountNo,
    terminalName: params.terminalName,
    terminalCode: params.terminalCode,
  };
  return callTerminalApi(
    config,
    baseUrl,
    token,
    "/virtualAccount/createTerminal/v1",
    requestBody,
    true,
  );
}

export async function confirmSmallMerchantTerminal(params: {
  confirmId: string;
  terminalCode: string;
  otpNumber: string;
}): Promise<TerminalApiResponse> {
  const config = await getSystemConfig();
  const baseUrl = apiBaseUrl(config.apiBaseUrl);
  const token = await fetchAccessToken(config, baseUrl);
  return callTerminalApi(
    config,
    baseUrl,
    token,
    "/virtualAccount/confirmTerminal/v1",
    {
      confirmId: params.confirmId,
      serviceCode: config.serviceCode,
      channelCode: config.channelCode,
      terminalCode: params.terminalCode,
      otpNumber: params.otpNumber,
      genQR: 1,
    },
    false,
  );
}
