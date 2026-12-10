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
};

type LocationTerminalForm = Omit<LocationTerminalConfig, "locationId">;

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
  const [visibleSecrets, setVisibleSecrets] = useState<Partial<Record<SecretName, boolean>>>({});
  const [expandedHelp, setExpandedHelp] = useState<"baseUrl" | "scope" | null>(null);
  const [saving, setSaving] = useState(false);
  const [savingLocation, setSavingLocation] = useState(false);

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
  };

  const updateLocation = (key: keyof LocationTerminalForm, value: string) => {
    setLocationForm((current) => ({ ...current, [key]: value }));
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
                maxLength={20}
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
            đăng ký với BIDV, xác nhận OTP và tạo QR sẽ làm ở luồng riêng.
          </div>

          <div className="flex justify-end border-t pt-3">
            <Button onClick={() => void save()} disabled={saving} data-testid="button-save-bidv-small-merchant">
              {saving && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
              Lưu cấu hình
            </Button>
          </div>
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
                    setLocationForm(emptyLocationTerminalForm);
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
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
                    <div>
                      <label className="mb-1.5 block text-sm font-medium">
                        Mã cửa hàng (Terminal Code) <span className="text-destructive">*</span>
                      </label>
                      <Input
                        value={locationForm.terminalCode}
                        onChange={(event) => updateLocation("terminalCode", event.target.value)}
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
                        maxLength={256}
                        data-testid="input-bidv-terminal-business-location"
                      />
                    </div>
                    <div>
                      <label className="mb-1.5 block text-sm font-medium">Loại hình kinh doanh</label>
                      <Input
                        value={locationForm.businessType}
                        onChange={(event) => updateLocation("businessType", event.target.value)}
                        maxLength={256}
                        data-testid="input-bidv-terminal-business-type"
                      />
                    </div>
                  </div>

                  <div className="rounded-md border bg-muted/20 p-3 text-xs text-muted-foreground">
                    Thông tin này được lưu riêng theo cơ sở và sẽ dùng cho hồ sơ Terminal. Hiện tại chỉ lưu dữ liệu;
                    chưa gửi đăng ký, OTP hoặc yêu cầu tạo QR sang BIDV.
                  </div>

                  <div className="flex justify-end border-t pt-3">
                    <Button
                      onClick={() => void saveLocation()}
                      disabled={savingLocation || locationConfigQuery.isLoading}
                      data-testid="button-save-bidv-terminal-location"
                    >
                      {savingLocation && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
                      Lưu thông tin cơ sở
                    </Button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
