import { useEffect, useState } from "react";
import { Eye, EyeOff, Loader2, Server } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { useMyPermissions } from "@/hooks/use-my-permissions";
import { useLocations } from "@/hooks/use-locations";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

const CONFIG_URL = "/api/system-settings/bidv-small-merchant";

type SecretName = "clientSecret" | "symmetricKey" | "privateKey";
type SecretKey = "client_secret" | "symmetric_key" | "private_key";

type Config = {
  environment: "UAT" | "Production";
  apiBaseUrl: string;
  serviceCode: string;
  clientId: string;
  scope: string;
  channelCode: "211601" | "211701";
  clientCertificate: string;
  bidvResponseCertificate: string;
  notes: string;
  hasClientSecret: boolean;
  clientSecretMasked: string;
  hasSymmetricKey: boolean;
  symmetricKeyMasked: string;
  hasPrivateKey: boolean;
  privateKeyMasked: string;
};

type FormState = Omit<
  Config,
  | "hasClientSecret"
  | "clientSecretMasked"
  | "hasSymmetricKey"
  | "symmetricKeyMasked"
  | "hasPrivateKey"
  | "privateKeyMasked"
> & {
  clientSecret: string;
  symmetricKey: string;
  privateKey: string;
};

type LocationTerminalConfig = {
  locationId: string;
  terminalCode: string;
  terminalName: string;
  merchantType: string;
  accountName: string;
  identity: string;
  businessLocation: string;
  businessType: string;
  mobile: string;
  accountNo: string;
  terminalStatus: string;
  terminalError: string;
  vaNumber: string;
  vietQR: string;
  vietQRImage: string;
};

type LocationTerminalForm = Omit<
  LocationTerminalConfig,
  "locationId" | "terminalStatus" | "terminalError" | "vaNumber" | "vietQR" | "vietQRImage"
>;

type DiagnosticCheck = {
  key: string;
  label: string;
  status: "ok" | "error" | "skip";
  message: string;
};

type DiagnosticResult = {
  ok: boolean;
  checks: DiagnosticCheck[];
};

function DiagnosticChecks({ result }: { result: DiagnosticResult }) {
  return (
    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3" data-testid="bidv-small-merchant-check-results">
      {result.checks.map((check) => (
        <div
          key={check.key}
          className={`rounded-md border p-2.5 text-xs ${
            check.status === "ok"
              ? "border-green-200 bg-green-50 text-green-800 dark:border-green-900 dark:bg-green-950/30 dark:text-green-300"
              : check.status === "error"
                ? "border-red-200 bg-red-50 text-red-800 dark:border-red-900 dark:bg-red-950/30 dark:text-red-300"
                : "border-border bg-muted/30 text-muted-foreground"
          }`}
        >
          <div className="font-semibold">
            {check.status === "ok" ? "Đạt" : check.status === "error" ? "Cần kiểm tra" : "Chưa kiểm tra"} · {check.label}
          </div>
          <p className="mt-1 break-words">{check.message}</p>
        </div>
      ))}
    </div>
  );
}

const emptyForm: FormState = {
  environment: "UAT",
  apiBaseUrl: "https://bidv.net:9303/bidvorg/service/open-banking/paygate",
  serviceCode: "",
  clientId: "",
  scope: "ewallet",
  channelCode: "211601",
  clientCertificate: "",
  bidvResponseCertificate: "",
  notes: "",
  clientSecret: "",
  symmetricKey: "",
  privateKey: "",
};

const emptyLocationTerminalForm: LocationTerminalForm = {
  terminalCode: "",
  terminalName: "",
  merchantType: "",
  accountName: "",
  identity: "",
  businessLocation: "",
  businessType: "",
  mobile: "",
  accountNo: "",
};

export function BidvSmallMerchantPanel() {
  const { toast } = useToast();
  const { data: myPerms } = useMyPermissions();
  const { data: locations = [] } = useLocations();
  const isSuperAdmin = myPerms?.isSuperAdmin ?? false;
  const [form, setForm] = useState<FormState>(emptyForm);
  const [activeTab, setActiveTab] = useState<"connection" | "location">("connection");
  const [selectedLocationId, setSelectedLocationId] = useState("");
  const [locationForm, setLocationForm] = useState<LocationTerminalForm>(emptyLocationTerminalForm);
  const [otpNumber, setOtpNumber] = useState("");
  const [visibleSecrets, setVisibleSecrets] = useState<Partial<Record<SecretName, boolean>>>({});
  const [expandedHelp, setExpandedHelp] = useState<"baseUrl" | "scope" | null>(null);
  const [saving, setSaving] = useState(false);
  const [savingLocation, setSavingLocation] = useState(false);
  const [processingTerminal, setProcessingTerminal] = useState(false);
  const [testingConnection, setTestingConnection] = useState(false);
  const [checkingLocation, setCheckingLocation] = useState(false);
  const [connectionCheckResult, setConnectionCheckResult] = useState<DiagnosticResult | null>(null);
  const [locationCheckResult, setLocationCheckResult] = useState<DiagnosticResult | null>(null);

  const configQuery = useQuery<Config>({
    queryKey: [CONFIG_URL],
    queryFn: async () => {
      const response = await apiRequest("GET", CONFIG_URL);
      return response.json();
    },
    enabled: isSuperAdmin,
  });

  const locationConfigQuery = useQuery<LocationTerminalConfig>({
    queryKey: [CONFIG_URL, "location-config", selectedLocationId],
    queryFn: async () => {
      const response = await apiRequest(
        "GET",
        `${CONFIG_URL}/location-config?locationId=${encodeURIComponent(selectedLocationId)}`,
      );
      return response.json();
    },
    enabled: isSuperAdmin && activeTab === "location" && !!selectedLocationId,
  });

  useEffect(() => {
    const config = configQuery.data;
    if (!config) return;
    setForm({
      environment: config.environment || "UAT",
      apiBaseUrl: config.apiBaseUrl || emptyForm.apiBaseUrl,
      serviceCode: config.serviceCode || "",
      clientId: config.clientId || "",
      scope: config.scope || "ewallet",
      channelCode: config.channelCode || "211601",
      clientCertificate: config.clientCertificate || "",
      bidvResponseCertificate: config.bidvResponseCertificate || "",
      notes: config.notes || "",
      clientSecret: config.clientSecretMasked || "",
      symmetricKey: config.symmetricKeyMasked || "",
      privateKey: config.privateKeyMasked || "",
    });
    setVisibleSecrets({});
  }, [configQuery.data]);

  useEffect(() => {
    if (locations.length > 0 && !selectedLocationId) {
      setSelectedLocationId(locations[0].id);
    }
  }, [locations, selectedLocationId]);

  useEffect(() => {
    const config = locationConfigQuery.data;
    if (!config || config.locationId !== selectedLocationId) return;
    setLocationForm({
      terminalCode: config.terminalCode || "",
      terminalName: config.terminalName || "",
      merchantType: config.merchantType || "",
      accountName: config.accountName || "",
      identity: config.identity || "",
      businessLocation: config.businessLocation || "",
      businessType: config.businessType || "",
      mobile: config.mobile || "",
      accountNo: config.accountNo || "",
    });
  }, [locationConfigQuery.data, selectedLocationId]);

  const update = <K extends keyof FormState>(key: K, value: FormState[K]) => {
    setForm((current) => ({ ...current, [key]: value }));
    setConnectionCheckResult(null);
  };

  const updateLocation = (key: keyof LocationTerminalForm, value: string) => {
    setLocationForm((current) => ({ ...current, [key]: value }));
    setLocationCheckResult(null);
  };

  const revealSecret = async (field: SecretName, key: SecretKey) => {
    if (visibleSecrets[field]) {
      const maskedValue = field === "clientSecret"
        ? configQuery.data?.clientSecretMasked
        : field === "symmetricKey"
          ? configQuery.data?.symmetricKeyMasked
          : configQuery.data?.privateKeyMasked;
      update(field, (maskedValue || "") as FormState[typeof field]);
      setVisibleSecrets((current) => ({ ...current, [field]: false }));
      return;
    }

    try {
      const response = await apiRequest("POST", `${CONFIG_URL}/reveal`, { key });
      const data = await response.json();
      update(field, data.value || "");
      setVisibleSecrets((current) => ({ ...current, [field]: true }));
    } catch (error: any) {
      toast({
        title: "Không thể hiển thị",
        description: error?.message || "Không đọc được giá trị đã lưu",
        variant: "destructive",
      });
    }
  };

  const save = async () => {
    setSaving(true);
    try {
      const config = configQuery.data;
      await apiRequest("PUT", CONFIG_URL, {
        environment: form.environment,
        apiBaseUrl: form.apiBaseUrl,
        serviceCode: form.serviceCode,
        clientId: form.clientId,
        scope: form.scope,
        channelCode: form.channelCode,
        clientCertificate: form.clientCertificate,
        bidvResponseCertificate: form.bidvResponseCertificate,
        notes: form.notes,
        clientSecret: form.clientSecret && form.clientSecret !== config?.clientSecretMasked
          ? form.clientSecret
          : undefined,
        symmetricKey: form.symmetricKey && form.symmetricKey !== config?.symmetricKeyMasked
          ? form.symmetricKey
          : undefined,
        privateKey: form.privateKey && form.privateKey !== config?.privateKeyMasked
          ? form.privateKey
          : undefined,
      });
      toast({ title: "Đã lưu cấu hình BIDV tiểu thương" });
      await configQuery.refetch();
    } catch (error: any) {
      toast({
        title: "Lỗi lưu cấu hình",
        description: error?.message || "Không lưu được cấu hình",
        variant: "destructive",
      });
    } finally {
      setSaving(false);
    }
  };

  const saveLocation = async () => {
    if (!selectedLocationId) return;
    setSavingLocation(true);
    try {
      await apiRequest("PUT", `${CONFIG_URL}/location-config`, {
        locationId: selectedLocationId,
        ...locationForm,
      });
      toast({ title: "Đã lưu thông tin BIDV của cơ sở" });
      await locationConfigQuery.refetch();
    } catch (error: any) {
      toast({
        title: "Lỗi lưu thông tin cơ sở",
        description: error?.message || "Không lưu được thông tin",
        variant: "destructive",
      });
    } finally {
      setSavingLocation(false);
    }
  };

  const checkConnection = async () => {
    setTestingConnection(true);
    setConnectionCheckResult(null);
    try {
      const config = configQuery.data;
      const response = await apiRequest("POST", `${CONFIG_URL}/test-connection`, {
        apiBaseUrl: form.apiBaseUrl,
        serviceCode: form.serviceCode,
        clientId: form.clientId,
        scope: form.scope,
        channelCode: form.channelCode,
        clientCertificate: form.clientCertificate,
        bidvResponseCertificate: form.bidvResponseCertificate,
        clientSecret: form.clientSecret && form.clientSecret !== config?.clientSecretMasked
          ? form.clientSecret
          : "__USE_SAVED__",
        symmetricKey: form.symmetricKey && form.symmetricKey !== config?.symmetricKeyMasked
          ? form.symmetricKey
          : "__USE_SAVED__",
        privateKey: form.privateKey && form.privateKey !== config?.privateKeyMasked
          ? form.privateKey
          : "__USE_SAVED__",
      });
      const result = await response.json();
      setConnectionCheckResult(result);
      toast({
        title: result.ok ? "Kiểm tra kết nối đạt" : "Có mục cần kiểm tra",
        description: "Kết quả kiểm tra được hiển thị ngay dưới nút.",
      });
    } catch (error: any) {
      toast({
        title: "Không chạy được kiểm tra kết nối",
        description: error?.message || "Vui lòng thử lại",
        variant: "destructive",
      });
    } finally {
      setTestingConnection(false);
    }
  };

  const checkLocationProfile = async () => {
    if (!selectedLocationId) return;
    setCheckingLocation(true);
    setLocationCheckResult(null);
    try {
      const response = await apiRequest("POST", `${CONFIG_URL}/location-config/check`, {
        locationId: selectedLocationId,
        ...locationForm,
      });
      const result = await response.json();
      setLocationCheckResult(result);
      toast({
        title: result.ok ? "Hồ sơ cơ sở hợp lệ" : "Hồ sơ còn mục cần kiểm tra",
        description: "Đây chỉ là kiểm tra dữ liệu, chưa gửi yêu cầu sang BIDV.",
      });
    } catch (error: any) {
      toast({
        title: "Không kiểm tra được hồ sơ",
        description: error?.message || "Vui lòng thử lại",
        variant: "destructive",
      });
    } finally {
      setCheckingLocation(false);
    }
  };

  const startTerminalRegistration = async () => {
    if (!selectedLocationId) return;
    setProcessingTerminal(true);
    try {
      await apiRequest("PUT", `${CONFIG_URL}/location-config`, {
        locationId: selectedLocationId,
        ...locationForm,
      });
      await apiRequest("POST", `${CONFIG_URL}/location-config/create-terminal`, {
        locationId: selectedLocationId,
      });
      setOtpNumber("");
      toast({ title: "Đã gửi hồ sơ đăng ký sang BIDV" });
      await locationConfigQuery.refetch();
    } catch (error: any) {
      toast({
        title: "Chưa đăng ký được Terminal",
        description: error?.message || "Kiểm tra cấu hình chung và thông tin cơ sở",
        variant: "destructive",
      });
      await locationConfigQuery.refetch();
    } finally {
      setProcessingTerminal(false);
    }
  };

  const confirmTerminalOtp = async () => {
    if (!selectedLocationId) return;
    setProcessingTerminal(true);
    try {
      const response = await apiRequest("POST", `${CONFIG_URL}/location-config/confirm-terminal`, {
        locationId: selectedLocationId,
        otpNumber,
      });
      const result = await response.json();
      setOtpNumber("");
      toast({ title: result.message || "Đã xác nhận OTP với BIDV" });
      await locationConfigQuery.refetch();
    } catch (error: any) {
      toast({
        title: "Chưa xác nhận được OTP",
        description: error?.message || "Kiểm tra OTP và trạng thái đăng ký",
        variant: "destructive",
      });
      await locationConfigQuery.refetch();
    } finally {
      setProcessingTerminal(false);
    }
  };

  const secretInput = (field: SecretName, key: SecretKey, label: string, testId: string) => {
    const saved = field === "clientSecret"
      ? configQuery.data?.hasClientSecret
      : field === "symmetricKey"
        ? configQuery.data?.hasSymmetricKey
        : configQuery.data?.hasPrivateKey;
    const multiline = field === "privateKey";
    return (
      <div>
        <label className="mb-1.5 block text-sm font-medium">
          {label} <span className="text-destructive">*</span>
          {saved && <span className="ml-2 text-[11px] font-normal text-muted-foreground">(đã lưu)</span>}
        </label>
        {multiline ? (
          <textarea
            value={form[field]}
            onChange={(event) => update(field, event.target.value)}
            placeholder={saved ? "Đã lưu — nhập mới để thay đổi" : "Dán private key PEM"}
            className="h-24 w-full resize-y rounded-md border bg-background p-2.5 font-mono text-xs"
            data-testid={testId}
          />
        ) : (
          <div className="relative">
            <Input
              type={visibleSecrets[field] ? "text" : "password"}
              value={form[field]}
              onChange={(event) => update(field, event.target.value)}
              placeholder={saved ? "Đã lưu — nhập mới để thay đổi" : "BIDV cấp"}
              className="pr-10"
              data-testid={testId}
            />
            <button
              type="button"
              onClick={() => void revealSecret(field, key)}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
              aria-label={visibleSecrets[field] ? `Ẩn ${label}` : `Hiện ${label}`}
            >
              {visibleSecrets[field] ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          </div>
        )}
        {multiline && saved && (
          <button
            type="button"
            onClick={() => void revealSecret(field, key)}
            className="mt-1 text-xs text-muted-foreground hover:text-foreground"
          >
            {visibleSecrets[field] ? "Ẩn private key đã lưu" : "Hiện private key đã lưu"}
          </button>
        )}
      </div>
    );
  };

  const selectedTerminal = locationConfigQuery.data?.locationId === selectedLocationId
    ? locationConfigQuery.data
    : undefined;
  const terminalStatus = selectedTerminal?.terminalStatus || "not_registered";
  const terminalLocked = !["not_registered", "create_failed"].includes(terminalStatus);
  const commonConfigReady = Boolean(
    form.apiBaseUrl.trim()
    && form.serviceCode.trim()
    && form.serviceCode.length <= 7
    && form.clientId.trim()
    && configQuery.data?.hasClientSecret
    && configQuery.data?.hasSymmetricKey
    && form.clientCertificate.trim()
    && configQuery.data?.hasPrivateKey,
  );
  const locationFormReady = Boolean(
    locationForm.terminalCode.trim()
    && locationForm.terminalName.trim()
    && locationForm.merchantType.trim()
    && locationForm.accountName.trim()
    && locationForm.identity.trim()
    && locationForm.mobile.trim()
    && locationForm.accountNo.trim(),
  );
  const terminalStatusLabel: Record<string, string> = {
    not_registered: "Chưa đăng ký",
    creating: "Đang gửi đăng ký",
    create_failed: "Đăng ký chưa thành công",
    create_unknown: "Chưa xác định kết quả đăng ký",
    otp_pending: "Đang chờ OTP",
    confirming: "Đang xác nhận OTP",
    confirm_unknown: "Chưa xác định kết quả xác nhận",
    registered: "Đã đăng ký",
  };

  if (!isSuperAdmin) {
    return (
      <div className="p-6 text-sm text-muted-foreground">
        Chỉ Super Admin được xem và chỉnh sửa cấu hình kết nối BIDV tiểu thương.
      </div>
    );
  }

  if (configQuery.isLoading) {
    return (
      <div className="flex items-center gap-2 p-6 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" /> Đang tải cấu hình...
      </div>
    );
  }

  return (
    <div className="max-h-[560px] space-y-5 overflow-y-auto p-4">
      <div className="flex gap-1 border-b" role="tablist" aria-label="Cấu hình BIDV tiểu thương">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "connection"}
          onClick={() => setActiveTab("connection")}
          data-testid="tab-bidv-small-merchant-connection"
          className={`border-b-2 px-4 py-2.5 text-sm font-medium transition-colors ${
            activeTab === "connection" ? "border-primary text-primary" : "border-transparent text-muted-foreground hover:text-foreground"
          }`}
        >
          Kết nối chung
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "location"}
          onClick={() => setActiveTab("location")}
          data-testid="tab-bidv-small-merchant-location"
          className={`border-b-2 px-4 py-2.5 text-sm font-medium transition-colors ${
            activeTab === "location" ? "border-primary text-primary" : "border-transparent text-muted-foreground hover:text-foreground"
          }`}
        >
          Cấu hình theo cơ sở
        </button>
      </div>

      {activeTab === "connection" && (
      <section className="overflow-hidden rounded-lg border">
        <div className="flex items-center gap-2 border-b bg-muted/40 px-4 py-2.5">
          <Server className="h-3.5 w-3.5 text-muted-foreground" />
          <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Cấu hình kết nối BIDV tiểu thương
          </span>
          <span className="ml-auto rounded border px-1.5 py-0.5 text-[10px]">Super Admin</span>
        </div>

        <div className="space-y-4 p-4">
          <div className="grid grid-cols-1 items-start gap-3 lg:grid-cols-4">
            <div>
              <label className="mb-1.5 block text-sm font-medium">Môi trường</label>
              <Select
                value={form.environment}
                onValueChange={(value: "UAT" | "Production") => update("environment", value)}
              >
                <SelectTrigger data-testid="select-bidv-small-merchant-environment">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="UAT">UAT (Kiểm thử)</SelectItem>
                  <SelectItem value="Production">Production</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <label className="mb-1.5 block text-sm font-medium">Service Code</label>
              <Input
                value={form.serviceCode}
                onChange={(event) => update("serviceCode", event.target.value)}
                placeholder="Mã dịch vụ BIDV cấp"
                maxLength={7}
                data-testid="input-bidv-small-merchant-service-code"
              />
            </div>
            <div className="lg:col-span-2">
              <div className="mb-1.5 flex items-center gap-1.5">
                <label className="text-sm font-medium">API Base URL</label>
                <button
                  type="button"
                  onClick={() => setExpandedHelp((current) => current === "baseUrl" ? null : "baseUrl")}
                  aria-label="Giải thích API Base URL"
                  aria-expanded={expandedHelp === "baseUrl"}
                  data-testid="button-help-bidv-small-merchant-base-url"
                  className="inline-flex h-4 w-4 items-center justify-center rounded-full border border-amber-500 bg-amber-50 text-[10px] font-bold leading-none text-amber-700 hover:bg-amber-100"
                >
                  !
                </button>
              </div>
              {expandedHelp === "baseUrl" && (
                <p className="mb-1.5 text-[11px] text-muted-foreground">
                  UAT theo tài liệu: bidv.net:9303. URL Production cần nhập theo thông tin BIDV cấp.
                </p>
              )}
              <Input
                value={form.apiBaseUrl}
                onChange={(event) => update("apiBaseUrl", event.target.value)}
                placeholder="https://..."
                data-testid="input-bidv-small-merchant-base-url"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 lg:grid-cols-4">
            <div>
              <label className="mb-1.5 block text-sm font-medium">Client ID</label>
              <Input
                value={form.clientId}
                onChange={(event) => update("clientId", event.target.value)}
                placeholder="Client ID BIDV cấp"
                data-testid="input-bidv-small-merchant-client-id"
              />
            </div>
            {secretInput("clientSecret", "client_secret", "Client Secret", "input-bidv-small-merchant-client-secret")}
            <div>
              <div className="mb-1.5 flex items-center gap-1.5">
                <label className="text-sm font-medium">OAuth Scope</label>
                <button
                  type="button"
                  onClick={() => setExpandedHelp((current) => current === "scope" ? null : "scope")}
                  aria-label="Giải thích OAuth Scope"
                  aria-expanded={expandedHelp === "scope"}
                  data-testid="button-help-bidv-small-merchant-scope"
                  className="inline-flex h-4 w-4 items-center justify-center rounded-full border border-amber-500 bg-amber-50 text-[10px] font-bold leading-none text-amber-700 hover:bg-amber-100"
                >
                  !
                </button>
              </div>
              {expandedHelp === "scope" && (
                <p className="mb-1.5 text-[11px] text-muted-foreground">
                  Grant type theo tài liệu là client_credentials.
                </p>
              )}
              <Input
                value={form.scope}
                onChange={(event) => update("scope", event.target.value)}
                placeholder="ewallet"
                data-testid="input-bidv-small-merchant-scope"
              />
            </div>
            <div>
              <label className="mb-1.5 block text-sm font-medium">Channel Code mặc định</label>
              <Select
                value={form.channelCode}
                onValueChange={(value: "211601" | "211701") => update("channelCode", value)}
              >
                <SelectTrigger data-testid="select-bidv-small-merchant-channel">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="211601">Web — 211601</SelectItem>
                  <SelectItem value="211701">Mobile — 211701</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            {secretInput("symmetricKey", "symmetric_key", "Symmetric Key (JWE)", "input-bidv-small-merchant-symmetric-key")}
            <div>
              <label className="mb-1.5 block text-sm font-medium">Certificate ứng dụng đối tác</label>
              <textarea
                value={form.clientCertificate}
                onChange={(event) => update("clientCertificate", event.target.value)}
                placeholder="Dán certificate X.509 của ứng dụng"
                className="h-24 w-full resize-y rounded-md border bg-background p-2.5 font-mono text-xs"
                data-testid="textarea-bidv-small-merchant-client-certificate"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            {secretInput("privateKey", "private_key", "Private Key ký JWS", "textarea-bidv-small-merchant-private-key")}
            <div>
              <label className="mb-1.5 block text-sm font-medium">Certificate BIDV xác minh response</label>
              <textarea
                value={form.bidvResponseCertificate}
                onChange={(event) => update("bidvResponseCertificate", event.target.value)}
                placeholder="Dán certificate BIDV cấp nếu cần xác minh chữ ký response"
                className="h-24 w-full resize-y rounded-md border bg-background p-2.5 font-mono text-xs"
                data-testid="textarea-bidv-small-merchant-response-certificate"
              />
            </div>
          </div>

          <div>
            <label className="mb-1.5 block text-sm font-medium">Ghi chú</label>
            <Input
              value={form.notes}
              onChange={(event) => update("notes", event.target.value)}
              placeholder="Ghi chú nội bộ"
              data-testid="input-bidv-small-merchant-notes"
            />
          </div>

          <div className="rounded-md border bg-muted/20 p-3 text-xs text-muted-foreground">
            Tab này chỉ lưu kết nối OpenAPI chung. Hồ sơ Terminal được lưu riêng ở tab Cấu hình theo cơ sở;
            nút kiểm tra bên dưới chỉ xác thực cấu hình và gọi OAuth, không tạo Terminal hay giao dịch.
          </div>

          <div className="flex flex-wrap justify-end gap-2 border-t pt-3">
            <Button onClick={() => void save()} disabled={saving} data-testid="button-save-bidv-small-merchant">
              {saving && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
              Lưu cấu hình
            </Button>
            <Button
              variant="default"
              onClick={() => void checkConnection()}
              disabled={testingConnection}
              data-testid="button-test-bidv-small-merchant-connection"
            >
              {testingConnection
                ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                : <Server className="mr-1.5 h-3.5 w-3.5" />}
              Kiểm tra kết nối
            </Button>
          </div>
          {connectionCheckResult && <DiagnosticChecks result={connectionCheckResult} />}
        </div>
      </section>
      )}

      {activeTab === "location" && (
        <section className="overflow-hidden rounded-lg border">
          <div className="flex items-center gap-2 border-b bg-muted/40 px-4 py-2.5">
            <Server className="h-3.5 w-3.5 text-muted-foreground" />
            <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Thông tin Terminal BIDV theo cơ sở
            </span>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-[190px_minmax(0,1fr)]">
            <div className="space-y-1 border-b p-2 lg:border-b-0 lg:border-r">
              {(locations as any[]).map((location: any) => (
                <button
                  key={location.id}
                  type="button"
                  onClick={() => {
                    setSelectedLocationId(location.id);
                    setOtpNumber("");
                    setLocationCheckResult(null);
                  }}
                  data-testid={`button-bidv-small-merchant-location-${location.id}`}
                  className={`w-full rounded-md px-3 py-2 text-left text-sm transition-colors ${
                    selectedLocationId === location.id
                      ? "bg-primary/10 font-medium text-primary"
                      : "text-foreground hover:bg-muted/60"
                  }`}
                >
                  {location.name}
                </button>
              ))}
              {locations.length === 0 && (
                <p className="px-3 py-2 text-xs text-muted-foreground">Chưa có cơ sở</p>
              )}
            </div>

            <div className="p-4">
              {!selectedLocationId ? (
                <div className="flex items-center justify-center py-10 text-sm text-muted-foreground">
                  Chọn cơ sở bên trái
                </div>
              ) : locationConfigQuery.isLoading ? (
                <div className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" /> Đang tải thông tin cơ sở...
                </div>
              ) : locationConfigQuery.isError ? (
                <div className="py-10 text-center text-sm text-destructive">
                  Không tải được thông tin BIDV của cơ sở này.
                </div>
              ) : (
                <div className="space-y-4">
                  <div className="rounded-md border bg-muted/20 p-3 text-sm">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">Trạng thái Terminal:</span>
                      <span className={terminalStatus === "registered" ? "text-green-700" : "text-foreground"}>
                        {terminalStatusLabel[terminalStatus] || terminalStatus}
                      </span>
                    </div>
                    {selectedTerminal?.terminalError && (
                      <p className="mt-1 text-xs text-muted-foreground">{selectedTerminal.terminalError}</p>
                    )}
                    {["create_unknown", "confirm_unknown"].includes(terminalStatus) && (
                      <p className="mt-2 text-xs text-amber-700">
                        Không gửi lại yêu cầu. Cần kiểm tra trạng thái với BIDV trước để tránh tạo trùng hoặc xác nhận lặp.
                      </p>
                    )}
                  </div>

                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
                    <div>
                      <label className="mb-1.5 block text-sm font-medium">
                        Mã cửa hàng (Terminal Code) <span className="text-destructive">*</span>
                      </label>
                      <Input
                        value={locationForm.terminalCode}
                        onChange={(event) => updateLocation("terminalCode", event.target.value)}
                        disabled={terminalLocked}
                        placeholder="Mã duy nhất, chỉ chữ và số"
                        maxLength={25}
                        data-testid="input-bidv-terminal-code"
                      />
                    </div>
                    <div>
                      <label className="mb-1.5 block text-sm font-medium">
                        Tên cửa hàng (Terminal Name) <span className="text-destructive">*</span>
                      </label>
                      <Input
                        value={locationForm.terminalName}
                        onChange={(event) => updateLocation("terminalName", event.target.value)}
                        disabled={terminalLocked}
                        placeholder="Tên không dấu, tối đa 100 ký tự"
                        maxLength={100}
                        data-testid="input-bidv-terminal-name"
                      />
                    </div>
                    <div>
                      <label className="mb-1.5 block text-sm font-medium">
                        Merchant Type <span className="text-destructive">*</span>
                      </label>
                      <Input
                        type="number"
                        min={0}
                        max={99}
                        value={locationForm.merchantType}
                        onChange={(event) => updateLocation("merchantType", event.target.value)}
                        disabled={terminalLocked}
                        placeholder="Mã nhóm do hai bên thống nhất"
                        data-testid="input-bidv-terminal-merchant-type"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                    <div>
                      <label className="mb-1.5 block text-sm font-medium">
                        Tên chủ tài khoản <span className="text-destructive">*</span>
                      </label>
                      <Input
                        value={locationForm.accountName}
                        onChange={(event) => updateLocation("accountName", event.target.value)}
                        disabled={terminalLocked}
                        placeholder="Tên theo hồ sơ BIDV, nhập không dấu"
                        maxLength={70}
                        data-testid="input-bidv-terminal-account-name"
                      />
                    </div>
                    <div>
                      <label className="mb-1.5 block text-sm font-medium">
                        Số tài khoản BIDV <span className="text-destructive">*</span>
                      </label>
                      <Input
                        value={locationForm.accountNo}
                        onChange={(event) => updateLocation("accountNo", event.target.value)}
                        disabled={terminalLocked}
                        placeholder="Số tài khoản của chủ thể tại BIDV"
                        maxLength={20}
                        data-testid="input-bidv-terminal-account-no"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                    <div>
                      <label className="mb-1.5 block text-sm font-medium">
                        Số giấy tờ / Mã số thuế <span className="text-destructive">*</span>
                      </label>
                      <Input
                        value={locationForm.identity}
                        onChange={(event) => updateLocation("identity", event.target.value)}
                        disabled={terminalLocked}
                        placeholder="CCCD, hộ chiếu hoặc mã số thuế"
                        maxLength={20}
                        data-testid="input-bidv-terminal-identity"
                      />
                    </div>
                    <div>
                      <label className="mb-1.5 block text-sm font-medium">
                        Số điện thoại <span className="text-destructive">*</span>
                      </label>
                      <Input
                        type="tel"
                        value={locationForm.mobile}
                        onChange={(event) => updateLocation("mobile", event.target.value)}
                        disabled={terminalLocked}
                        placeholder="Bắt đầu bằng 0 hoặc +"
                        maxLength={12}
                        data-testid="input-bidv-terminal-mobile"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                    <div>
                      <label className="mb-1.5 block text-sm font-medium">Địa điểm kinh doanh</label>
                      <Input
                        value={locationForm.businessLocation}
                        onChange={(event) => updateLocation("businessLocation", event.target.value)}
                        disabled={terminalLocked}
                        maxLength={256}
                        data-testid="input-bidv-terminal-business-location"
                      />
                    </div>
                    <div>
                      <label className="mb-1.5 block text-sm font-medium">Loại hình kinh doanh</label>
                      <Input
                        value={locationForm.businessType}
                        onChange={(event) => updateLocation("businessType", event.target.value)}
                        disabled={terminalLocked}
                        maxLength={256}
                        data-testid="input-bidv-terminal-business-type"
                      />
                    </div>
                  </div>

                  <div className="rounded-md border bg-muted/20 p-3 text-xs text-muted-foreground">
                    Hồ sơ này được gửi riêng theo cơ sở. Khi Terminal đã chờ OTP hoặc đã đăng ký, thông tin sẽ bị khóa
                    để tránh lệch với hồ sơ BIDV. “Kiểm tra hồ sơ” chỉ rà dữ liệu đang nhập, không gửi yêu cầu tạo Terminal.
                  </div>

                  <div className="flex flex-wrap justify-end gap-2 border-t pt-3">
                    <Button
                      onClick={() => void saveLocation()}
                      disabled={savingLocation || locationConfigQuery.isLoading || terminalLocked}
                      data-testid="button-save-bidv-terminal-location"
                    >
                      {savingLocation && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
                      Lưu thông tin cơ sở
                    </Button>
                    <Button
                      variant="outline"
                      onClick={() => void checkLocationProfile()}
                      disabled={checkingLocation || locationConfigQuery.isLoading}
                      data-testid="button-check-bidv-terminal-location"
                    >
                      {checkingLocation && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
                      Kiểm tra hồ sơ
                    </Button>
                  </div>
                  {locationCheckResult && <DiagnosticChecks result={locationCheckResult} />}

                  {!commonConfigReady && terminalStatus !== "registered" && (
                    <p className="text-xs text-amber-700">
                      Trước khi gửi đăng ký, hãy hoàn tất và lưu các thông tin kết nối chung ở tab “Kết nối chung”.
                    </p>
                  )}

                  {terminalStatus === "otp_pending" ? (
                    <div className="space-y-3 rounded-md border p-3">
                      <p className="text-sm font-medium">BIDV đã tiếp nhận hồ sơ. Nhập OTP để xác nhận và tạo QR.</p>
                      <div className="flex flex-wrap items-end gap-3">
                        <div className="w-full max-w-xs">
                          <label className="mb-1.5 block text-sm font-medium">OTP 6 chữ số</label>
                          <Input
                            value={otpNumber}
                            onChange={(event) => setOtpNumber(event.target.value.replace(/\D/g, "").slice(0, 6))}
                            inputMode="numeric"
                            maxLength={6}
                            placeholder="Nhập OTP BIDV gửi"
                            data-testid="input-bidv-terminal-otp"
                          />
                        </div>
                        <Button
                          onClick={() => void confirmTerminalOtp()}
                          disabled={processingTerminal || otpNumber.length !== 6}
                          data-testid="button-confirm-bidv-terminal-otp"
                        >
                          {processingTerminal && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
                          Xác nhận OTP và tạo QR
                        </Button>
                      </div>
                    </div>
                  ) : terminalStatus === "registered" ? (
                    <div className="space-y-3 rounded-md border p-3">
                      <p className="text-sm font-medium">Terminal đã đăng ký với BIDV</p>
                      {selectedTerminal?.vaNumber && (
                        <p className="text-sm">
                          <span className="text-muted-foreground">Tài khoản định danh:</span>{" "}
                          <span className="font-mono">{selectedTerminal.vaNumber}</span>
                        </p>
                      )}
                      {selectedTerminal?.vietQRImage && (
                        <img
                          src={selectedTerminal.vietQRImage.startsWith("data:image/")
                            ? selectedTerminal.vietQRImage
                            : `data:image/png;base64,${selectedTerminal.vietQRImage}`}
                          alt="Mã QR BIDV tiểu thương"
                          className="max-h-64 max-w-64 rounded border bg-white p-2"
                        />
                      )}
                      {selectedTerminal?.vietQR && (
                        <div>
                          <label className="mb-1 block text-xs font-medium text-muted-foreground">
                            Dữ liệu VietQR do BIDV trả về
                          </label>
                          <textarea
                            readOnly
                            value={selectedTerminal.vietQR}
                            className="min-h-20 w-full rounded-md border bg-muted/20 p-2 font-mono text-xs"
                            data-testid="textarea-bidv-terminal-vietqr"
                          />
                        </div>
                      )}
                      {!selectedTerminal?.vietQRImage && !selectedTerminal?.vietQR && (
                        <p className="text-xs text-muted-foreground">
                          BIDV xác nhận Terminal nhưng chưa trả dữ liệu QR trong phản hồi.
                        </p>
                      )}
                    </div>
                  ) : (
                    <div className="flex justify-end">
                      <Button
                        onClick={() => void startTerminalRegistration()}
                        disabled={
                          processingTerminal
                          || savingLocation
                          || terminalLocked
                          || !locationFormReady
                          || !commonConfigReady
                        }
                        data-testid="button-create-bidv-terminal"
                      >
                        {processingTerminal && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
                        Lưu hồ sơ và gửi đăng ký Terminal
                      </Button>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
