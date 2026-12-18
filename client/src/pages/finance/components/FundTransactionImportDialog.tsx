import { useEffect, useMemo, useState, type ChangeEvent, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import * as XLSX from "xlsx";
import { AlertTriangle, CheckCircle2, FileJson, FileSpreadsheet, Loader2, Plus, Upload } from "lucide-react";
import { apiRequest } from "@/lib/queryClient";
import { useLocations } from "@/hooks/use-locations";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  readFundImportJson,
  summarizeFundImportRows,
  type FundImportPreviewSummary,
  type FundJsonPreviewSummary,
} from "./fundTransactionImportPreviewUtils";

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

const countFormat = (value: number) => new Intl.NumberFormat("vi-VN").format(value);

type FundOption = {
  id: string;
  locationId: string;
  locationName?: string | null;
  groupId: string | null;
  code: string;
  name: string;
};

type FundGroupOption = {
  id: string;
  name: string;
};

const normalizeFundName = (value: unknown) =>
  String(value ?? "")
    .trim()
    .normalize("NFD")
    .replace(/[đĐ]/g, "d")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase("vi")
    .replace(/[^a-z0-9]+/g, "");

function buildFundCode(name: string, locationId: string, funds: FundOption[]) {
  const slug = normalizeFundName(name).toLocaleUpperCase("vi");
  if (!slug || !locationId) return "";
  const base = `Q-${slug.slice(0, 70)}`;
  const usedCodes = new Set(
    funds
      .filter(fund => fund.locationId === locationId)
      .map(fund => fund.code.trim().toLocaleUpperCase("vi")),
  );
  if (!usedCodes.has(base)) return base;

  for (let suffixNumber = 2; suffixNumber < 10000; suffixNumber += 1) {
    const suffix = `-${suffixNumber}`;
    const candidate = `${base.slice(0, 80 - suffix.length)}${suffix}`;
    if (!usedCodes.has(candidate)) return candidate;
  }
  return "";
}

export function FundTransactionImportDialog({ open, onOpenChange }: Props) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const { data: funds = [], isLoading: fundsLoading, isError: fundsError } = useQuery<FundOption[]>({
    queryKey: ["/api/finance/funds"],
  });
  const { data: groups = [], isLoading: groupsLoading } = useQuery<FundGroupOption[]>({
    queryKey: ["/api/finance/fund-groups"],
  });
  const { data: locations = [], isLoading: locationsLoading, isError: locationsError } = useLocations();
  const [activeTab, setActiveTab] = useState("csv");
  const [csvFileName, setCsvFileName] = useState("");
  const [jsonFileName, setJsonFileName] = useState("");
  const [csvSummary, setCsvSummary] = useState<FundImportPreviewSummary | null>(null);
  const [jsonSummary, setJsonSummary] = useState<FundJsonPreviewSummary | null>(null);
  const [csvError, setCsvError] = useState("");
  const [jsonError, setJsonError] = useState("");
  const [readingCsv, setReadingCsv] = useState(false);
  const [readingJson, setReadingJson] = useState(false);
  const [quickCreateFundName, setQuickCreateFundName] = useState<string | null>(null);

  const handleCsvFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setCsvError("");
    setCsvFileName(file.name);
    setCsvSummary(null);
    setReadingCsv(true);
    try {
      const workbook = XLSX.read(await file.arrayBuffer(), { type: "array", cellDates: true });
      const firstSheet = workbook.Sheets[workbook.SheetNames[0]];
      const records = firstSheet
        ? XLSX.utils.sheet_to_json<Record<string, unknown>>(firstSheet, { defval: "" })
        : [];
      if (records.length === 0) throw new Error("File không có dòng dữ liệu ở sheet đầu tiên.");
      setCsvSummary(summarizeFundImportRows(records));
    } catch (error) {
      setCsvError(error instanceof Error ? error.message : "Không đọc được file CSV/Excel.");
    } finally {
      setReadingCsv(false);
    }
  };

  const handleJsonFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setJsonError("");
    setJsonFileName(file.name);
    setJsonSummary(null);
    setReadingJson(true);
    try {
      const result = readFundImportJson(await file.text());
      if (result.records.length === 0) throw new Error("JSON không có bản ghi phiếu quỹ.");
      setJsonSummary(result.summary);
    } catch (error) {
      setJsonError(error instanceof Error ? error.message : "Không đọc được file JSON.");
    } finally {
      setReadingJson(false);
    }
  };

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="flex max-h-[90vh] max-w-4xl flex-col overflow-hidden">
          <DialogHeader>
            <DialogTitle>Import phiếu nhập xuất quỹ</DialogTitle>
            <DialogDescription>
              Chọn định dạng file để xem số phiếu trước khi nhập dữ liệu.
            </DialogDescription>
          </DialogHeader>

          <Tabs value={activeTab} onValueChange={setActiveTab} className="flex min-h-0 flex-1 flex-col">
            <TabsList className="grid w-full grid-cols-2">
              <TabsTrigger value="csv">Import CSV</TabsTrigger>
              <TabsTrigger value="json">Nhận JSON</TabsTrigger>
            </TabsList>
            <TabsContent value="csv" className="min-h-0 flex-1 space-y-4 overflow-y-auto py-4">
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#e2e5ea] bg-white p-4">
                <div className="flex min-w-0 items-center gap-3">
                  <FileSpreadsheet className="h-5 w-5 shrink-0 text-[#3e54a0]" />
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-[#2d394c]">Chọn file CSV hoặc Excel</p>
                    <p className="truncate text-xs text-[#78818d]">{csvFileName || "Chưa chọn file"}</p>
                  </div>
                </div>
                <label className="inline-flex h-9 cursor-pointer items-center gap-2 rounded border border-[#d7d9dd] bg-white px-3 text-xs font-semibold text-[#414958] hover:bg-[#f5f5f4]">
                  <Upload className="h-3.5 w-3.5" />
                  {readingCsv ? "Đang đọc..." : "Chọn file"}
                  <input
                    type="file"
                    accept=".csv,.xlsx,.xls"
                    className="sr-only"
                    disabled={readingCsv}
                    onChange={handleCsvFile}
                  />
                </label>
              </div>
              {csvError && <ImportMessage tone="error">{csvError}</ImportMessage>}
              {csvSummary && (
                <>
                  <SummaryPanel summary={csvSummary} source="CSV" fileName={csvFileName} />
                  {csvSummary.fundNames.length > 0 && (
                    <FundNameMatchPanel
                      fundNames={csvSummary.fundNames}
                      funds={funds}
                      onQuickAdd={setQuickCreateFundName}
                    />
                  )}
                </>
              )}
            </TabsContent>
            <TabsContent value="json" className="min-h-0 flex-1 space-y-4 overflow-y-auto py-4">
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#e2e5ea] bg-white p-4">
                <div className="flex min-w-0 items-center gap-3">
                  <FileJson className="h-5 w-5 shrink-0 text-[#3e54a0]" />
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-[#2d394c]">Chọn file JSON phản hồi API</p>
                    <p className="truncate text-xs text-[#78818d]">{jsonFileName || "Chưa chọn file"}</p>
                  </div>
                </div>
                <label className="inline-flex h-9 cursor-pointer items-center gap-2 rounded border border-[#d7d9dd] bg-white px-3 text-xs font-semibold text-[#414958] hover:bg-[#f5f5f4]">
                  <Upload className="h-3.5 w-3.5" />
                  {readingJson ? "Đang đọc..." : "Chọn JSON"}
                  <input
                    type="file"
                    accept=".json,.txt,application/json,text/plain"
                    className="sr-only"
                    disabled={readingJson}
                    onChange={handleJsonFile}
                  />
                </label>
              </div>
              {jsonError && <ImportMessage tone="error">{jsonError}</ImportMessage>}
              {jsonSummary && (
                <SummaryPanel summary={jsonSummary} source="JSON" fileName={jsonFileName} />
              )}
            </TabsContent>
          </Tabs>

          <div className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <p>Bước này chỉ đọc file và đếm phiếu để kiểm tra số lượng; chưa ghi giao dịch vào hệ thống.</p>
          </div>
        </DialogContent>
      </Dialog>
      <QuickCreateFundDialog
        fundName={quickCreateFundName}
        funds={funds}
        groups={groups}
        locations={locations}
        isLoading={fundsLoading || groupsLoading || locationsLoading}
        hasLookupError={fundsError || locationsError}
        onOpenChange={open => {
          if (!open) setQuickCreateFundName(null);
        }}
      />
    </>
  );
}

function SummaryPanel({
  summary,
  source,
  fileName,
}: {
  summary: FundImportPreviewSummary;
  source: "CSV" | "JSON";
  fileName: string;
}) {
  const json = source === "JSON" ? summary as FundJsonPreviewSummary : null;
  const voucherLabels = [
    ["Phiếu Nhập", summary.voucherCounts["Nhập quỹ"]],
    ["Phiếu Xuất", summary.voucherCounts["Xuất quỹ"]],
    ["Phiếu Chuyển", summary.voucherCounts["Chuyển quỹ"]],
  ] as const;

  return (
    <section className="space-y-3 rounded-lg border border-[#dfe4eb] bg-[#f9fafc] p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-sm font-bold text-[#2d394c]">Kết quả đọc file {source}</h3>
          <p className="mt-0.5 max-w-[560px] truncate text-xs text-[#78818d]">{fileName}</p>
        </div>
        {json?.totalMatches === true && (
          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-1 text-[11px] font-semibold text-emerald-800">
            <CheckCircle2 className="h-3.5 w-3.5" />
            Đủ số lượng khai báo
          </span>
        )}
        {json?.totalMatches === false && (
          <span className="inline-flex items-center gap-1 rounded-full bg-red-100 px-2.5 py-1 text-[11px] font-semibold text-red-800">
            <AlertTriangle className="h-3.5 w-3.5" />
            Lệch số lượng khai báo
          </span>
        )}
      </div>

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {voucherLabels.map(([label, count]) => (
          <div key={label} className="rounded-md border border-[#e2e5ea] bg-white px-3 py-2.5">
            <p className="text-[11px] font-medium text-[#737d8b]">{label}</p>
            <p className="mt-1 text-xl font-bold tabular-nums text-[#253248]">{countFormat(count)}</p>
          </div>
        ))}
        <div className="rounded-md border border-[#e2e5ea] bg-white px-3 py-2.5">
          <p className="text-[11px] font-medium text-[#737d8b]">Tổng dòng file</p>
          <p className="mt-1 text-xl font-bold tabular-nums text-[#253248]">{countFormat(summary.totalRows)}</p>
        </div>
      </div>

      {json && (
        <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-[#626c7a]">
          <span>Số phiếu khai báo: <b>{json.declaredTotal === null ? "Không có" : countFormat(json.declaredTotal)}</b></span>
          <span>Mã phiếu duy nhất: <b>{countFormat(Object.values(json.voucherCounts).reduce((a, b) => a + b, 0))}</b></span>
          <span>Phiếu có liên kết hóa đơn: <b>{countFormat(json.invoiceLinkedRows)}</b></span>
          <span>ID quỹ cũ: <b>{countFormat(json.fundIdCount)}</b></span>
          <span>ID cơ sở cũ: <b>{countFormat(json.locationIdCount)}</b></span>
          <span>Trạng thái: <b>{Object.entries(json.statusCounts).map(([status, count]) => `${status}: ${countFormat(count)}`).join(" · ") || "—"}</b></span>
        </div>
      )}

      {summary.transferRows > 0 && (
        <ImportMessage tone={summary.malformedTransferGroups > 0 ? "warning" : "info"}>
          CSV có {countFormat(summary.transferRows)} dòng Chuyển quỹ, gộp theo số phiếu thành {countFormat(summary.voucherCounts["Chuyển quỹ"])} phiếu.
          {summary.transferPairs > 0 && ` Có ${countFormat(summary.transferPairs)} cặp gồm hai dòng và hai quỹ.`}
          {summary.malformedTransferGroups > 0 && ` ${countFormat(summary.malformedTransferGroups)} số phiếu chưa tạo thành cặp hai quỹ rõ ràng.`}
        </ImportMessage>
      )}

      {(summary.duplicateVoucherGroups > 0 || summary.missingVoucherRows > 0 || summary.unknownTypeRows > 0) && (
        <ImportMessage tone="warning">
          {summary.duplicateVoucherGroups > 0 && `${countFormat(summary.duplicateVoucherGroups)} số phiếu lặp ngoài các cặp Chuyển quỹ. `}
          {summary.missingVoucherRows > 0 && `${countFormat(summary.missingVoucherRows)} dòng thiếu số phiếu. `}
          {summary.unknownTypeRows > 0 && `${countFormat(summary.unknownTypeRows)} dòng chưa nhận diện được loại.`}
        </ImportMessage>
      )}

      {json?.totalMatches === false && (
        <ImportMessage tone="error">
          File khai báo {json.declaredTotal === null ? "không có tổng số bản ghi" : countFormat(json.declaredTotal)} nhưng đọc được {countFormat(summary.totalRows)} dòng.
        </ImportMessage>
      )}
      {json?.totalMatches === true && (
        <ImportMessage tone="success">
          Đã đọc đủ {countFormat(summary.totalRows)} / {countFormat(json.declaredTotal ?? 0)} phiếu được khai báo trong JSON.
        </ImportMessage>
      )}
      <p className="text-[11px] text-[#78818d]">Số phiếu được đếm theo mã duy nhất; các cặp Chuyển quỹ có hai dòng được tính là một phiếu.</p>
    </section>
  );
}

function FundNameMatchPanel({
  fundNames,
  funds,
  onQuickAdd,
}: {
  fundNames: Array<{ name: string; rowCount: number }>;
  funds: FundOption[];
  onQuickAdd: (name: string) => void;
}) {
  return (
    <section className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3">
      <div>
        <h3 className="text-sm font-semibold text-amber-950">Tên quỹ trong file</h3>
        <p className="text-xs text-amber-900">
          File không có cơ sở. Có thể tạo quỹ nhanh cho từng tên, sau đó chọn cơ sở và quỹ cha.
        </p>
      </div>
      <div className="max-h-52 space-y-1 overflow-y-auto">
        {fundNames.map(({ name, rowCount }) => {
          const matches = funds.filter(fund => normalizeFundName(fund.name) === normalizeFundName(name));
          const existingLocations = [...new Set(matches.map(fund => fund.locationName).filter(Boolean))];
          return (
            <div key={normalizeFundName(name)} className="flex items-center justify-between gap-3 rounded-md border border-amber-100 bg-white px-3 py-2">
              <div className="min-w-0">
                <p className="break-words text-xs font-medium text-[#2d394c]">{name}</p>
                <p className="text-[11px] text-[#78818d]">{countFormat(rowCount)} dòng</p>
                {matches.length > 0 ? (
                  <p className="break-words text-[11px] text-emerald-800">
                    Đã có {matches.length} quỹ cùng tên{existingLocations.length ? ` tại ${existingLocations.join(", ")}` : ""}.
                    {" "}Có thể thêm ở cơ sở khác.
                  </p>
                ) : (
                  <p className="text-[11px] text-amber-800">Chưa tìm thấy quỹ cùng tên.</p>
                )}
              </div>
              <Button
                type="button"
                size="icon"
                variant="outline"
                className="h-8 w-8 shrink-0 text-emerald-700"
                aria-label={`Tạo quỹ ${name}`}
                title={matches.length > 0 ? "Tạo quỹ cùng tên ở cơ sở khác" : "Tạo quỹ"}
                onClick={() => onQuickAdd(name)}
              >
                <Plus className="h-4 w-4" />
              </Button>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function QuickCreateFundDialog({
  fundName,
  funds,
  groups,
  locations,
  isLoading,
  hasLookupError,
  onOpenChange,
}: {
  fundName: string | null;
  funds: FundOption[];
  groups: FundGroupOption[];
  locations: Array<{ id: string; name: string }>;
  isLoading: boolean;
  hasLookupError: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [locationId, setLocationId] = useState("");
  const [groupId, setGroupId] = useState("__none__");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (fundName !== null) {
      setLocationId("");
      setGroupId("__none__");
    }
  }, [fundName]);

  const normalizedName = normalizeFundName(fundName);
  const existingFund = locationId
    ? funds.find(fund => fund.locationId === locationId && normalizeFundName(fund.name) === normalizedName)
    : undefined;
  const code = useMemo(
    () => (fundName ? buildFundCode(fundName, locationId, funds) : ""),
    [fundName, locationId, funds],
  );
  const selectedLocation = locations.find(location => location.id === locationId);

  const handleCreate = async () => {
    if (!fundName?.trim() || !locationId || !code || existingFund || isLoading || hasLookupError) return;
    setSaving(true);
    try {
      const response = await apiRequest("POST", "/api/finance/funds", {
        locationId,
        groupId: groupId === "__none__" ? null : groupId,
        code,
        name: fundName.trim(),
        isActive: true,
      });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.message ?? "Không thể tạo quỹ.");
      }
      await queryClient.invalidateQueries({ queryKey: ["/api/finance/funds"] });
      toast({
        title: "Đã tạo quỹ",
        description: `${code} · ${fundName.trim()} · ${selectedLocation?.name ?? "Cơ sở đã chọn"}`,
      });
      onOpenChange(false);
    } catch (error) {
      toast({
        title: "Không thể tạo quỹ",
        description: error instanceof Error ? error.message : "Vui lòng kiểm tra quyền và thử lại.",
        variant: "destructive",
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={fundName !== null} onOpenChange={open => { if (!open && !saving) onOpenChange(false); }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Tạo nhanh quỹ từ file</DialogTitle>
          <DialogDescription>
            Mã được tự sinh theo tên và cơ sở. CSV không có cơ sở nên cần chọn cơ sở trước khi tạo.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4 py-2">
          {hasLookupError && (
            <ImportMessage tone="error">Không tải được danh sách quỹ hoặc cơ sở để kiểm tra trùng mã.</ImportMessage>
          )}
          <div className="space-y-1.5">
            <label className="text-sm font-medium">Tên quỹ</label>
            <Input value={fundName ?? ""} readOnly />
          </div>
          <div className="space-y-1.5">
            <label className="text-sm font-medium">Cơ sở <span className="text-red-600">*</span></label>
            <Select value={locationId} onValueChange={setLocationId} disabled={locations.length === 0 || isLoading}>
              <SelectTrigger><SelectValue placeholder={isLoading ? "Đang tải cơ sở..." : "Chọn cơ sở"} /></SelectTrigger>
              <SelectContent>
                {locations.map(location => (
                  <SelectItem key={location.id} value={location.id}>{location.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <label className="text-sm font-medium">Quỹ cha</label>
            <Select value={groupId} onValueChange={setGroupId} disabled={isLoading}>
              <SelectTrigger><SelectValue placeholder="Chọn quỹ cha (tùy chọn)" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="__none__">Không phân nhóm</SelectItem>
                {groups.map(group => (
                  <SelectItem key={group.id} value={group.id}>{group.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-[11px] text-muted-foreground">Quỹ cha là nhóm dùng chung, không có số dư riêng.</p>
          </div>
          <div className="space-y-1.5">
            <label className="text-sm font-medium">Mã quỹ tự sinh</label>
            <Input value={code} readOnly placeholder={locationId ? "Đang tạo mã..." : "Chọn cơ sở để xem mã"} />
          </div>
          {existingFund && (
            <ImportMessage tone="warning">
              Cơ sở này đã có quỹ “{existingFund.name}” với mã {existingFund.code}; không tạo trùng.
            </ImportMessage>
          )}
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
            Đóng
          </Button>
          <Button
            type="button"
            onClick={handleCreate}
            disabled={!locationId || !code || Boolean(existingFund) || isLoading || hasLookupError || saving}
          >
            {saving ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" />Đang tạo...</> : "Tạo quỹ"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ImportMessage({
  tone,
  children,
}: {
  tone: "error" | "warning" | "info" | "success";
  children: ReactNode;
}) {
  const tones = {
    error: "border-red-200 bg-red-50 text-red-800",
    warning: "border-amber-200 bg-amber-50 text-amber-900",
    info: "border-blue-200 bg-blue-50 text-blue-900",
    success: "border-emerald-200 bg-emerald-50 text-emerald-900",
  };
  return <p className={`rounded-md border px-3 py-2 text-xs ${tones[tone]}`}>{children}</p>;
}
