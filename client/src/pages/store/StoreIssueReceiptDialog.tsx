import { useState, useEffect, useRef, type ReactElement } from "react";
import { useQuery } from "@tanstack/react-query";
import { apiRequest, STATIC_STALE_TIME } from "@/lib/queryClient";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { X, Search, Trash2, ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";
import { useToast } from "@/hooks/use-toast";
import { calculateInvoiceVatAmount, TAXABLE_INVOICE_VAT_RATES } from "@shared/invoice-vat";
import { calculateInvoicePromotionVat, getUniformInvoicePromotionVatRate } from "@shared/invoice-promotion-vat";
import { getInvoiceBusinessDateKey } from "@/types/invoice-types";

type Location = { id: string; name: string };
type Warehouse = { id: string; name: string; locationId: string | null };
type Unit = { id: string; name: string };

export type IssueReceiptItem = {
  _key: string;
  productId: string | null;
  productCode: string;
  productName: string;
  quantity: number;
  unitId: string;
  unitName: string;
  salePrice: number;
  costPrice?: number | null;
  vatRate?: number;
  stockBefore: number;
  priceType: "money" | "star";
  starPrice: number;
  promotionAmount?: number;
  surchargeAmount?: number;
  lineTotal?: number;
  promotionKeys?: string[];
  surchargeKeys?: string[];
  manualPromotionRows?: ManualAdjustment[];
  manualSurchargeRows?: ManualAdjustment[];
};

export type IssueReceiptFormData = {
  code: string;
  name: string;
  locationId: string;
  warehouseId: string;
  date: string;
  recipientName: string;
  recipientId: string;
  note: string;
  discount: number;
  discountType: "VND" | "%";
  surcharge: number;
  surchargeType: "VND" | "%";
  promotionKeys?: string[];
  invoicePromotionName?: string | null;
  surchargeKeys?: string[];
  manualPromotionRows?: ManualAdjustment[];
  manualSurchargeRows?: ManualAdjustment[];
  surchargeVatAmount?: number;
  invoicePromotionVatAmount?: number;
  surchargeInvoiceLines?: SurchargeInvoiceLine[];
  hasInvoice: boolean;
  invoiceNote: string;
  paidAmount: number;
  paymentMethod: "cash" | "transfer";
  paymentDueDate: string;
  status: "draft" | "completed";
  sessionId?: string;
  items: IssueReceiptItem[];
};

type FinancePromotion = {
  id: string;
  code: string;
  name: string;
  type: string;
  valueAmount: string | null;
  valueType: string;
  isActive: boolean;
};

type ManualAdjustment = {
  id: string;
  optionKey?: string;
  name?: string;
  valueType: "amount" | "percent";
  value: number;
  optionVatRate?: number;
  vatRate?: number;
};

type AdjustmentKind = "promotion" | "surcharge";

type SurchargeInvoiceLine = { name: string; amount: number; vatRate: number };

function getSurchargeBreakdown(
  base: number,
  keys: string[],
  rows: ManualAdjustment[],
  options: FinancePromotion[],
) {
  const representedKeys = new Set(rows.map(row => row.optionKey).filter(Boolean));
  const orderedRows = [
    ...rows,
    ...keys.filter(key => !representedKeys.has(key)).map((optionKey, index) => ({
      id: `legacy-surcharge-${index}-${optionKey}`,
      optionKey,
      name: "",
      valueType: "amount" as const,
      value: 0,
      optionVatRate: 0,
      vatRate: 0,
    })),
  ];
  let current = Math.max(0, base);
  let amount = 0;
  let vatAmount = 0;
  const applied = new Set<string>();
  const lines: SurchargeInvoiceLine[] = [];
  const addLine = (name: string, lineAmount: number, rate: number) => {
    const safeAmount = Math.max(0, lineAmount);
    const vatRate = TAXABLE_INVOICE_VAT_RATES.includes(rate as (typeof TAXABLE_INVOICE_VAT_RATES)[number]) ? rate : 0;
    if (safeAmount <= 0) return;
    lines.push({ name, amount: safeAmount, vatRate });
    amount += safeAmount;
    vatAmount += calculateInvoiceVatAmount(safeAmount, vatRate);
  };

  for (const row of orderedRows) {
    if (row.optionKey && !applied.has(row.optionKey)) {
      const option = options.find(item => item.id === row.optionKey || item.code === row.optionKey);
      if (option) {
        const value = parseFloat(option.valueAmount ?? "0") || 0;
        const optionAmount = option.valueType === "percent" ? current * value / 100 : value;
        addLine(option.name, optionAmount, Number(row.optionVatRate ?? 0));
        current += optionAmount;
        applied.add(row.optionKey);
      }
    }
    const value = Math.max(0, Number(row.value) || 0);
    const manualAmount = row.valueType === "percent" ? current * value / 100 : value;
    addLine(row.name?.trim() || "Phụ thu nhập tay", manualAmount, Number(row.vatRate ?? 0));
    current += manualAmount;
  }

  return { amount, vatAmount, lines };
}

function adjustmentTotal(
  base: number,
  keys: string[],
  rows: ManualAdjustment[],
  options: FinancePromotion[],
  kind: AdjustmentKind,
) {
  const representedKeys = new Set(rows.map(row => row.optionKey).filter(Boolean));
  const orderedRows = [
    ...rows,
    ...keys.filter(key => !representedKeys.has(key)).map((key, index) => ({
      id: `legacy-${kind}-${index}-${key}`,
      optionKey: key,
      valueType: "amount" as const,
      value: 0,
    })),
  ];
  let current = Math.max(0, base);
  const applied = new Set<string>();
  for (const row of orderedRows) {
    if (row.optionKey && !applied.has(row.optionKey)) {
      const option = options.find(item => item.id === row.optionKey || item.code === row.optionKey);
      if (option) {
        const value = parseFloat(option.valueAmount ?? "0") || 0;
        const amount = option.valueType === "percent" ? current * value / 100 : value;
        current = kind === "promotion" ? Math.max(0, current - amount) : current + amount;
        applied.add(row.optionKey);
      }
    }
    const value = Math.max(0, Number(row.value) || 0);
    const amount = row.valueType === "percent" ? current * value / 100 : value;
    current = kind === "promotion" ? Math.max(0, current - amount) : current + amount;
  }
  return kind === "promotion" ? Math.max(0, base - current) : Math.max(0, current - base);
}

function getItemAmounts(
  item: IssueReceiptItem,
  promotionOptions: FinancePromotion[],
  surchargeOptions: FinancePromotion[],
) {
  const base = item.quantity * item.salePrice;
  const promotionAmount = adjustmentTotal(
    base,
    item.promotionKeys ?? [],
    item.manualPromotionRows ?? [],
    promotionOptions,
    "promotion",
  );
  const afterPromotion = Math.max(0, base - promotionAmount);
  const surchargeAmount = adjustmentTotal(
    afterPromotion,
    item.surchargeKeys ?? [],
    item.manualSurchargeRows ?? [],
    surchargeOptions,
    "surcharge",
  );
  const beforeVat = afterPromotion + surchargeAmount;
  const vatRate = (item.priceType ?? "money") === "star" ? 0 : Number(item.vatRate ?? 0);
  const vatAmount = calculateInvoiceVatAmount(beforeVat, vatRate);
  return {
    base,
    promotionAmount,
    surchargeAmount,
    beforeVat,
    vatRate,
    vatAmount,
    lineTotal: beforeVat + vatAmount,
  };
}

function IssueAdjustmentDialog({
  open,
  onOpenChange,
  title,
  kind,
  rows,
  options,
  baseAmount,
  onSelectOption,
  onUpdateRow,
  onAddRow,
  onRemoveRow,
  trigger,
  promotionVatInfo,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  kind: AdjustmentKind;
  rows: ManualAdjustment[];
  options: FinancePromotion[];
  baseAmount: number;
  onSelectOption: (rowId: string, optionKey: string) => void;
  onUpdateRow: (rowId: string, patch: Partial<ManualAdjustment>) => void;
  onAddRow: () => void;
  onRemoveRow: (rowId: string) => void;
  trigger: ReactElement;
  promotionVatInfo?: {
    hasItems: boolean;
    mixed: boolean;
    rate: number | null;
    reduction: number;
  };
}) {
  const [openPickerId, setOpenPickerId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const total = adjustmentTotal(baseAmount, [], rows, options, kind);
  const taxTotal = kind === "surcharge"
    ? getSurchargeBreakdown(baseAmount, [], rows, options).vatAmount
    : 0;
  const color = kind === "promotion" ? "text-emerald-600" : "text-orange-600";
  const filteredOptions = options.filter(option => {
    const needle = search.trim().toLowerCase();
    return !needle || `${option.name} ${option.code}`.toLowerCase().includes(needle);
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent
        className="w-[min(94vw,52rem)] max-h-[90vh] overflow-y-auto rounded-xl p-6"
        overlayClassName="bg-black/30 backdrop-blur-[1px]"
      >
        <DialogTitle className="text-xl font-semibold">{title}</DialogTitle>
        <div className="mt-3 space-y-3">
          {rows.map(row => {
            const selected = options.find(option => option.id === row.optionKey || option.code === row.optionKey);
            return (
              <div key={row.id} className="space-y-2 rounded-lg border border-muted p-3">
                <div className="flex items-center gap-2">
                  <Popover open={openPickerId === row.id} onOpenChange={value => {
                    setOpenPickerId(value ? row.id : null);
                    if (value) setSearch("");
                  }}>
                    <PopoverTrigger asChild>
                      <button
                        type="button"
                        className="flex min-h-10 flex-1 items-center justify-between gap-2 rounded-md border bg-background px-2.5 py-1.5 text-left text-sm hover:border-purple-400"
                      >
                        <span className={selected ? "truncate" : "text-muted-foreground"}>
                          {selected?.name ?? `Chọn ${kind === "promotion" ? "khuyến mãi" : "phụ thu"}...`}
                        </span>
                        <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" />
                      </button>
                    </PopoverTrigger>
                    <PopoverContent className="w-[26rem] max-w-[calc(100vw-2rem)] p-3" align="start">
                      <div className="relative mb-2">
                        <Search className="absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                        <Input
                          value={search}
                          onChange={event => setSearch(event.target.value)}
                          onKeyDown={event => event.stopPropagation()}
                          placeholder={`Tìm theo tên hoặc mã ${kind === "promotion" ? "khuyến mãi" : "phụ thu"}...`}
                          className="h-8 pl-7 text-xs"
                          autoFocus
                        />
                      </div>
                      <div className="max-h-64 space-y-1 overflow-y-auto">
                        {options.length === 0 ? (
                          <p className="py-3 text-center text-xs text-muted-foreground">
                            Chưa có {kind === "promotion" ? "khuyến mãi" : "phụ thu"}
                          </p>
                        ) : filteredOptions.length === 0 ? (
                          <p className="py-3 text-center text-xs text-muted-foreground">Không tìm thấy lựa chọn phù hợp</p>
                        ) : filteredOptions.map(option => {
                          const value = parseFloat(option.valueAmount ?? "0") || 0;
                          return (
                            <button
                              key={option.id}
                              type="button"
                              className="flex w-full items-center gap-2 rounded px-1.5 py-1 text-left hover:bg-muted/60"
                              onClick={() => {
                                onSelectOption(row.id, option.id);
                                setOpenPickerId(null);
                              }}
                            >
                              <span className="min-w-0 flex-1">
                                <span className="block truncate text-xs font-medium">{option.name}</span>
                                <span className="block text-xs text-muted-foreground">
                                  {kind === "promotion" ? "-" : "+"}{option.valueType === "percent" ? `${value}%` : fmtVND(value)}
                                </span>
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </PopoverContent>
                  </Popover>
                  {kind === "surcharge" && (
                    <Select
                      value={String(row.optionVatRate ?? 0)}
                      onValueChange={value => onUpdateRow(row.id, { optionVatRate: Number(value) })}
                    >
                      <SelectTrigger className="h-9 w-[5rem] px-1.5 text-[10px]" aria-label="VAT phụ thu đã chọn">
                        <span className="text-muted-foreground">VAT</span>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {TAXABLE_INVOICE_VAT_RATES.map(rate => <SelectItem key={rate} value={String(rate)}>{rate}%</SelectItem>)}
                      </SelectContent>
                    </Select>
                  )}
                  <button type="button" onClick={() => onRemoveRow(row.id)} className="p-2 text-muted-foreground hover:text-destructive">
                    <X className="h-4 w-4" />
                  </button>
                </div>
                {selected && (
                  <p className="text-[11px] text-muted-foreground">
                    {selected.valueType === "percent"
                      ? `${kind === "promotion" ? "-" : "+"}${selected.valueAmount ?? 0}%`
                      : `${kind === "promotion" ? "-" : "+"} ${fmtVND(parseFloat(selected.valueAmount ?? "0") || 0)}`}
                  </p>
                )}
                <div className={cn("flex gap-2", kind === "promotion" && "flex-wrap sm:flex-nowrap")}>
                  <Select value={row.valueType} onValueChange={value => onUpdateRow(row.id, { valueType: value as "amount" | "percent" })}>
                    <SelectTrigger className="h-9 w-36 text-sm"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="amount">Số tiền</SelectItem>
                      <SelectItem value="percent">Phần trăm</SelectItem>
                    </SelectContent>
                  </Select>
                  <div className="relative flex-1">
                    <Input
                      type="number"
                      min={0}
                      value={row.value || ""}
                      onChange={event => onUpdateRow(row.id, { value: parseFloat(event.target.value) || 0 })}
                      placeholder="Nhập nhanh..."
                      className="h-9 pr-8 text-sm"
                    />
                    <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">
                      {row.valueType === "percent" ? "%" : "đ"}
                    </span>
                  </div>
                  {kind === "promotion" && (
                    <Input
                      value={row.name ?? ""}
                      onChange={event => onUpdateRow(row.id, { name: event.target.value })}
                      placeholder="Nhập tên khuyến mãi..."
                      aria-label="Tên khuyến mãi nhập tay"
                      maxLength={120}
                      className="h-9 min-w-0 flex-1 text-sm"
                    />
                  )}
                  {kind === "surcharge" && (
                    <Select
                      value={String(row.vatRate ?? 0)}
                      onValueChange={value => onUpdateRow(row.id, { vatRate: Number(value) })}
                    >
                      <SelectTrigger className="h-9 w-[5rem] px-1.5 text-[10px]" aria-label="VAT phụ thu nhập tay">
                        <span className="text-muted-foreground">VAT</span>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {TAXABLE_INVOICE_VAT_RATES.map(rate => <SelectItem key={rate} value={String(rate)}>{rate}%</SelectItem>)}
                      </SelectContent>
                    </Select>
                  )}
                </div>
                {kind === "surcharge" && (
                  <div className="flex items-center gap-2">
                    <span className="w-36 shrink-0 text-xs text-muted-foreground">Tên phụ thu</span>
                    <Input
                      value={row.name ?? ""}
                      onChange={event => onUpdateRow(row.id, { name: event.target.value })}
                      placeholder="Nhập tên phụ thu..."
                      aria-label="Tên phụ thu nhập tay"
                      maxLength={120}
                      className="h-9 text-sm"
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>
        <button type="button" onClick={onAddRow} className="mt-1 w-fit text-base font-semibold text-purple-600 hover:text-purple-700">
          + Thêm
        </button>
        <div className="mt-4 flex items-center justify-between border-t pt-4 text-base font-semibold">
          <span>Tổng {kind === "promotion" ? "khuyến mãi" : "phụ thu"}</span>
          <span className={color}>{kind === "promotion" ? "-" : "+"}{fmtVND(total)}</span>
        </div>
        {kind === "surcharge" && (
          <div className="mt-2 flex items-center justify-between text-sm">
            <span className="text-muted-foreground">VAT phụ thu</span>
            <span>{fmtVND(taxTotal)}</span>
          </div>
        )}
        {kind === "promotion" && promotionVatInfo && (
          <div className="mt-2 rounded-md bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
            {!promotionVatInfo.hasItems ? (
              <span>Thêm hàng hóa có giá bán để xác định VAT cho khuyến mãi toàn đơn.</span>
            ) : promotionVatInfo.mixed ? (
              <span>VAT hàng hóa không đồng nhất. Hãy áp dụng khuyến mãi ở từng dòng.</span>
            ) : (
              <span>
                VAT áp dụng: {promotionVatInfo.rate}%. VAT được giảm: -{fmtVND(promotionVatInfo.reduction)}.
              </span>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

type InventorySearchResult = {
  id: string;
  code: string;
  name: string;
  cost_price: string | null;
  sale_price: string | null;
  unit_id: string | null;
  unit_name: string | null;
  stock: number;
  isUnallocated?: boolean;
};

type PersonResult = {
  id: string;
  code: string;
  fullName: string;
  type?: string;
  entityType?: string;
  accountStatus?: string;
};

function fmtVND(n: number) {
  return n.toLocaleString("vi-VN") + " đ";
}

function todayStr() {
  return getInvoiceBusinessDateKey(new Date());
}

interface Props {
  initialData?: Partial<IssueReceiptFormData> & { id?: string };
  onClose: () => void;
  onSave: (data: IssueReceiptFormData, status: "draft" | "completed") => void;
  isSaving: boolean;
}

export function StoreIssueReceiptDialog({ initialData, onClose, onSave, isSaving }: Props) {
  const isEdit = !!initialData?.id;
  const { toast } = useToast();

  const sessionIdRef = useRef<string>(crypto.randomUUID());
  const debounceRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const prevWarehouseRef = useRef<string>("");

  const [form, setForm] = useState<IssueReceiptFormData>({
    code: initialData?.code ?? "",
    name: initialData?.name ?? "",
    locationId: initialData?.locationId ?? "",
    warehouseId: initialData?.warehouseId ?? "",
    date: initialData?.date ?? todayStr(),
    recipientName: initialData?.recipientName ?? "",
    recipientId: (initialData as any)?.recipientId ?? "",
    note: initialData?.note ?? "",
    discount: initialData?.discount ?? 0,
    discountType: initialData?.discountType ?? "VND",
    surcharge: initialData?.surcharge ?? 0,
    surchargeType: initialData?.surchargeType ?? "VND",
    promotionKeys: initialData?.promotionKeys ?? [],
    surchargeKeys: initialData?.surchargeKeys ?? [],
    manualPromotionRows: initialData?.manualPromotionRows ?? [],
    manualSurchargeRows: initialData?.manualSurchargeRows ?? [],
    hasInvoice: initialData?.hasInvoice ?? true,
    invoiceNote: initialData?.invoiceNote ?? "",
    paidAmount: (initialData as any)?.paidAmount ?? 0,
    paymentMethod: initialData?.paymentMethod ?? "cash",
    paymentDueDate: initialData?.paymentDueDate ?? todayStr(),
    status: initialData?.status ?? "completed",
    items: (initialData?.items ?? []).map(item => ({
      ...item,
      costPrice: item.costPrice == null ? null : Number(item.costPrice),
      vatRate: Number(item.vatRate) || 0,
      promotionKeys: item.promotionKeys ?? [],
      surchargeKeys: item.surchargeKeys ?? [],
      manualPromotionRows: item.manualPromotionRows ?? [],
      manualSurchargeRows: item.manualSurchargeRows ?? [],
    })),
  });

  const [selectedPromoKeys, setSelectedPromoKeys] = useState<string[]>(initialData?.promotionKeys ?? []);
  const [selectedSurchargeKeys, setSelectedSurchargeKeys] = useState<string[]>(initialData?.surchargeKeys ?? []);
  const [promoOpen, setPromoOpen] = useState(false);
  const [surchargeOpen, setSurchargeOpen] = useState(false);
  const [sidebarPromotionRows, setSidebarPromotionRows] = useState<ManualAdjustment[]>(initialData?.manualPromotionRows ?? []);
  const [sidebarSurchargeRows, setSidebarSurchargeRows] = useState<ManualAdjustment[]>(initialData?.manualSurchargeRows ?? []);
  const [itemAdjustmentOpen, setItemAdjustmentOpen] = useState<{
    itemKey: string;
    kind: AdjustmentKind;
  } | null>(null);

  // Product search
  const [productSearch, setProductSearch] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const searchRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [dropdownStyle, setDropdownStyle] = useState<React.CSSProperties>({});

  // Recipient (person) picker
  const [recipientPickerOpen, setRecipientPickerOpen] = useState(false);
  const [recipientSearch, setRecipientSearch] = useState("");

  const { data: nextCodeData } = useQuery({
    queryKey: ["/api/store/issue-receipts/next-code"],
    queryFn: () => apiRequest("GET", "/api/store/issue-receipts/next-code").then(r => r.json()),
    enabled: !isEdit,
    staleTime: 0,
    gcTime: 0,
  });

  useEffect(() => {
    if (!isEdit && nextCodeData?.code && !form.code) {
      const code = nextCodeData.code;
      const num = nextCodeData.num;
      setForm(f => ({
        ...f,
        code,
        name: `Phiếu xuất kho số ${String(num).padStart(2, "0")}`,
      }));
    }
  }, [nextCodeData, isEdit]);

  const { data: locations = [] } = useQuery<Location[]>({
    queryKey: ["/api/locations"],
    queryFn: () => apiRequest("GET", "/api/locations").then(r => r.json()),
    staleTime: STATIC_STALE_TIME,
  });

  const { data: allWarehouses = [] } = useQuery<Warehouse[]>({
    queryKey: ["/api/store/warehouses"],
    queryFn: () => apiRequest("GET", "/api/store/warehouses").then(r => r.json()),
    staleTime: STATIC_STALE_TIME,
  });

  const { data: units = [] } = useQuery<Unit[]>({
    queryKey: ["/api/store/units"],
    queryFn: () => apiRequest("GET", "/api/store/units").then(r => r.json()),
    staleTime: STATIC_STALE_TIME,
  });

  const { data: promotionOptions = [] } = useQuery<FinancePromotion[]>({
    queryKey: ["/api/finance/promotions", "promotion"],
    queryFn: () => apiRequest("GET", "/api/finance/promotions?type=promotion").then(r => r.json()),
    staleTime: STATIC_STALE_TIME,
  });

  const { data: surchargeOptions = [] } = useQuery<FinancePromotion[]>({
    queryKey: ["/api/finance/promotions", "surcharge"],
    queryFn: () => apiRequest("GET", "/api/finance/promotions?type=surcharge").then(r => r.json()),
    staleTime: STATIC_STALE_TIME,
  });

  const { data: productResults = [] } = useQuery<InventorySearchResult[]>({
    queryKey: ["/api/store/inventory/cost-groups", form.warehouseId, productSearch, sessionIdRef.current, initialData?.id],
    queryFn: () => {
      const params = new URLSearchParams({
        warehouseId: form.warehouseId,
        q: productSearch,
        sessionId: sessionIdRef.current,
      });
      if (initialData?.id) params.set("receiptId", initialData.id);
      return apiRequest("GET", `/api/store/inventory/cost-groups?${params.toString()}`).then(r => r.json());
    },
    enabled: searchOpen && !!form.warehouseId,
    staleTime: 5000,
  });

  // Total stars needed from star-priced items
  const totalStarsNeeded = form.items
    .filter(i => (i.priceType ?? "money") === "star")
    .reduce((sum, i) => sum + i.quantity * (i.starPrice ?? 0), 0);

  // Star balance for selected recipient (only students have an id)
  const { data: starBalance } = useQuery<{ earned: number; spent: number; available: number }>({
    queryKey: ["/api/students/star-balance", form.recipientId],
    queryFn: () => apiRequest("GET", `/api/students/${form.recipientId}/star-balance`).then(r => r.json()),
    enabled: !!form.recipientId && totalStarsNeeded > 0,
    staleTime: 0,
    gcTime: 0,
  });

  const hasInsufficientStars = !!form.recipientId && totalStarsNeeded > 0 && !!starBalance && starBalance.available < totalStarsNeeded;

  // Person search (students + staff)
  const { data: personResults = [] } = useQuery<PersonResult[]>({
    queryKey: ["/api/invoice/search-students", recipientSearch],
    queryFn: () => {
      const params = new URLSearchParams();
      if (recipientSearch) params.set("searchTerm", recipientSearch);
      return apiRequest("GET", `/api/invoice/search-students?${params}`).then(r => r.json());
    },
    enabled: recipientPickerOpen,
    staleTime: 5000,
  });

  const students = (personResults as any[]).filter(s => s.entityType !== "staff").sort((a: any, b: any) => {
    const aActive = a.accountStatus !== "Không hoạt động";
    const bActive = b.accountStatus !== "Không hoạt động";
    if (aActive === bActive) return 0;
    return aActive ? -1 : 1;
  });
  const staffList = (personResults as any[]).filter(s => s.entityType === "staff");

  const warehouses = allWarehouses.filter(w => !form.locationId || w.locationId === form.locationId);

  useEffect(() => {
    if (form.warehouseId && !warehouses.find(w => w.id === form.warehouseId)) {
      setForm(f => ({ ...f, warehouseId: "" }));
    }
  }, [form.locationId]);

  useEffect(() => {
    function handleClick(e: MouseEvent) {
      if (searchRef.current && !searchRef.current.contains(e.target as Node)) {
        setSearchOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, []);

  // Release all reservations for this session when dialog unmounts
  useEffect(() => {
    return () => {
      apiRequest("DELETE", `/api/store/reservations/${sessionIdRef.current}`).catch(() => {});
    };
  }, []);

  // When warehouse changes, release old reservations then re-sync
  useEffect(() => {
    if (prevWarehouseRef.current && prevWarehouseRef.current !== form.warehouseId) {
      apiRequest("DELETE", `/api/store/reservations/${sessionIdRef.current}`).catch(() => {});
    }
    prevWarehouseRef.current = form.warehouseId;
  }, [form.warehouseId]);

  // Debounced sync: upsert reservations for current items
  useEffect(() => {
    if (!form.warehouseId) return;
    const itemsWithProduct = form.items.filter(i => i.productId);
    if (itemsWithProduct.length === 0) return;
    clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      const reservedByProduct = new Map<string, number>();
      itemsWithProduct.forEach(item => {
        if (!item.productId) return;
        reservedByProduct.set(item.productId, (reservedByProduct.get(item.productId) ?? 0) + item.quantity);
      });
      reservedByProduct.forEach((quantity, productId) => {
        apiRequest("POST", "/api/store/reservations", {
          sessionId: sessionIdRef.current,
          productId,
          warehouseId: form.warehouseId,
          quantity,
        }).catch(() => {});
      });
    }, 600);
    return () => clearTimeout(debounceRef.current);
  }, [form.items, form.warehouseId]);

  function openProductDropdown() {
    if (!inputRef.current) return;
    const rect = inputRef.current.getBoundingClientRect();
    setDropdownStyle({
      position: "fixed",
      top: rect.bottom + 4,
      left: rect.left,
      width: 340,
      zIndex: 9999,
    });
    setSearchOpen(true);
  }

  function handleCodeChange(code: string) {
    const num = parseInt(code.replace("PXK-", "")) || "";
    const numStr = num ? String(num).padStart(2, "0") : "";
    setForm(f => ({
      ...f,
      code,
      name: numStr ? `Phiếu xuất kho số ${numStr}` : f.name,
    }));
  }

  function addProduct(p: InventorySearchResult) {
    const costPrice = p.cost_price == null ? null : parseFloat(p.cost_price);
    const key = `${p.id}_${costPrice ?? "unknown"}_${Date.now()}`;
    setForm(f => ({
      ...f,
      items: [...f.items, {
        _key: key,
        productId: p.id,
        productCode: p.code,
        productName: p.name,
        quantity: 1,
        unitId: p.unit_id ?? "",
        unitName: p.unit_name ?? "",
        salePrice: parseFloat(p.sale_price ?? "0") || 0,
        costPrice,
        vatRate: 0,
        stockBefore: p.stock,
        priceType: "money" as const,
        starPrice: (p as any).star_price ?? 0,
        promotionKeys: [],
        surchargeKeys: [],
        manualPromotionRows: [],
        manualSurchargeRows: [],
      }],
    }));
    setProductSearch("");
    setSearchOpen(false);
  }

  function removeItem(key: string) {
    const item = form.items.find(i => i._key === key);
    if (item?.productId && form.warehouseId) {
      const remaining = form.items
        .filter(i => i._key !== key && i.productId === item.productId)
        .reduce((sum, i) => sum + i.quantity, 0);
      if (remaining > 0) {
        apiRequest("POST", "/api/store/reservations", {
          sessionId: sessionIdRef.current,
          productId: item.productId,
          warehouseId: form.warehouseId,
          quantity: remaining,
        }).catch(() => {});
      } else {
        apiRequest("DELETE", `/api/store/reservations/${sessionIdRef.current}/${item.productId}/${form.warehouseId}`)
          .catch(() => {});
      }
    }
    setForm(f => ({ ...f, items: f.items.filter(i => i._key !== key) }));
  }

  function updateItem(key: string, field: keyof IssueReceiptItem, value: any) {
    setForm(f => ({
      ...f,
      items: f.items.map(i => i._key === key
        ? { ...i, [field]: field === "quantity"
            ? Math.min(i.stockBefore, Math.max(1, Number(value) || 1))
            : value }
        : i),
    }));
  }

  function openItemAdjustment(itemKey: string, kind: AdjustmentKind) {
    const field = kind === "promotion" ? "manualPromotionRows" : "manualSurchargeRows";
    setForm(f => ({
      ...f,
      items: f.items.map(item => item._key !== itemKey || (item[field] ?? []).length > 0
        ? item
        : { ...item, [field]: [{ id: `${kind}-${itemKey}-blank`, valueType: "amount" as const, value: 0 }] }),
    }));
    setItemAdjustmentOpen({ itemKey, kind });
  }

  function selectItemAdjustmentOption(itemKey: string, kind: AdjustmentKind, rowId: string, optionKey: string) {
    const rowsField = kind === "promotion" ? "manualPromotionRows" : "manualSurchargeRows";
    const keysField = kind === "promotion" ? "promotionKeys" : "surchargeKeys";
    setForm(f => ({
      ...f,
      items: f.items.map(item => {
        if (item._key !== itemKey) return item;
        const rows = (item[rowsField] ?? []).map(row => row.id === rowId ? { ...row, optionKey } : row);
        return {
          ...item,
          [rowsField]: rows,
          [keysField]: Array.from(new Set(rows.map(row => row.optionKey).filter((key): key is string => Boolean(key)))),
        };
      }),
    }));
  }

  function updateItemAdjustment(itemKey: string, kind: AdjustmentKind, rowId: string, patch: Partial<ManualAdjustment>) {
    const field = kind === "promotion" ? "manualPromotionRows" : "manualSurchargeRows";
    setForm(f => ({
      ...f,
      items: f.items.map(item => item._key !== itemKey
        ? item
        : { ...item, [field]: (item[field] ?? []).map(row => row.id === rowId ? { ...row, ...patch } : row) }),
    }));
  }

  function addItemAdjustmentRow(itemKey: string, kind: AdjustmentKind) {
    const field = kind === "promotion" ? "manualPromotionRows" : "manualSurchargeRows";
    const row: ManualAdjustment = {
      id: `${kind}-${itemKey}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      valueType: "amount",
      value: 0,
    };
    setForm(f => ({
      ...f,
      items: f.items.map(item => item._key === itemKey
        ? { ...item, [field]: [...(item[field] ?? []), row] }
        : item),
    }));
  }

  function removeItemAdjustmentRow(itemKey: string, kind: AdjustmentKind, rowId: string) {
    const rowsField = kind === "promotion" ? "manualPromotionRows" : "manualSurchargeRows";
    const keysField = kind === "promotion" ? "promotionKeys" : "surchargeKeys";
    setForm(f => ({
      ...f,
      items: f.items.map(item => {
        if (item._key !== itemKey) return item;
        const rows = (item[rowsField] ?? []).filter(row => row.id !== rowId);
        return {
          ...item,
          [rowsField]: rows,
          [keysField]: Array.from(new Set(rows.map(row => row.optionKey).filter((key): key is string => Boolean(key)))),
        };
      }),
    }));
  }

  function initializeSidebarAdjustment(kind: AdjustmentKind) {
    const keys = kind === "promotion" ? selectedPromoKeys : selectedSurchargeKeys;
    const setRows = kind === "promotion" ? setSidebarPromotionRows : setSidebarSurchargeRows;
    setRows(rows => rows.length > 0
      ? rows
      : keys.length > 0
        ? keys.map((optionKey, index) => ({
            id: `sidebar-${kind}-${index}-${optionKey}`,
            optionKey,
            valueType: "amount" as const,
            value: 0,
            optionVatRate: 0,
            vatRate: 0,
          }))
        : [{ id: `sidebar-${kind}-blank`, valueType: "amount" as const, value: 0 }]);
  }

  function updateSidebarAdjustmentRows(kind: AdjustmentKind, updater: (rows: ManualAdjustment[]) => ManualAdjustment[]) {
    const setRows = kind === "promotion" ? setSidebarPromotionRows : setSidebarSurchargeRows;
    const setKeys = kind === "promotion" ? setSelectedPromoKeys : setSelectedSurchargeKeys;
    setRows(previous => {
      const next = updater(previous);
      setKeys(Array.from(new Set(next.map(row => row.optionKey).filter((key): key is string => Boolean(key)))));
      return next;
    });
  }

  function selectSidebarAdjustmentOption(kind: AdjustmentKind, rowId: string, optionKey: string) {
    updateSidebarAdjustmentRows(kind, rows => rows.map(row => row.id === rowId ? { ...row, optionKey } : row));
  }

  function updateSidebarAdjustmentRow(kind: AdjustmentKind, rowId: string, patch: Partial<ManualAdjustment>) {
    updateSidebarAdjustmentRows(kind, rows => rows.map(row => row.id === rowId ? { ...row, ...patch } : row));
  }

  function addSidebarAdjustmentRow(kind: AdjustmentKind) {
    updateSidebarAdjustmentRows(kind, rows => [
      ...rows,
      {
        id: `sidebar-${kind}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        valueType: "amount",
        value: 0,
        optionVatRate: 0,
        vatRate: 0,
      },
    ]);
  }

  function removeSidebarAdjustmentRow(kind: AdjustmentKind, rowId: string) {
    updateSidebarAdjustmentRows(kind, rows => rows.filter(row => row.id !== rowId));
  }

  const subtotal = form.items.reduce((sum, item) => {
    if ((item.priceType ?? "money") !== "money") return sum;
    return sum + getItemAmounts(item, promotionOptions, surchargeOptions).beforeVat;
  }, 0);
  const itemVatTotal = form.items.reduce((sum, item) => {
    if ((item.priceType ?? "money") !== "money") return sum;
    return sum + getItemAmounts(item, promotionOptions, surchargeOptions).vatAmount;
  }, 0);
  const invoicePromotionVatItems = form.items
    .filter(item => (item.priceType ?? "money") === "money")
    .map(item => {
      const amounts = getItemAmounts(item, promotionOptions, surchargeOptions);
      return { category: "Kho", vatRate: amounts.vatRate, subtotal: amounts.beforeVat };
    });
  const invoicePromotionVatRate = getUniformInvoicePromotionVatRate(invoicePromotionVatItems);
  const hasInvoicePromotionVatItems = invoicePromotionVatItems.some(item => item.subtotal > 0);
  const invoicePromotionVatMixed = hasInvoicePromotionVatItems && invoicePromotionVatRate === null;
  const invoicePromotionVatLocked = !hasInvoicePromotionVatItems || invoicePromotionVatMixed;

  function calcPromoAmt(keys: string[], options: FinancePromotion[], base: number): number {
    return keys.reduce((sum, key) => {
      const p = options.find(o => o.code === key);
      if (!p || !p.valueAmount) return sum;
      const v = parseFloat(p.valueAmount);
      if (p.valueType === "percent") return sum + base * v / 100;
      return sum + v;
    }, 0);
  }

  const hasSidebarPromotion = selectedPromoKeys.length > 0 || sidebarPromotionRows.some(row => row.value > 0);
  const hasSidebarSurcharge = selectedSurchargeKeys.length > 0 || sidebarSurchargeRows.some(row => row.value > 0);
  const invoicePromotionName = Array.from(new Set([
    ...sidebarPromotionRows.map(row => {
      const option = promotionOptions.find(candidate => candidate.id === row.optionKey || candidate.code === row.optionKey);
      return row.name?.trim() || option?.name || "";
    }),
    ...selectedPromoKeys.map(key => promotionOptions.find(option => option.id === key || option.code === key)?.name ?? ""),
  ].filter(Boolean))).join(", ");

  const discountAmt = invoicePromotionVatLocked
    ? 0
    : hasSidebarPromotion
      ? adjustmentTotal(subtotal, selectedPromoKeys, sidebarPromotionRows, promotionOptions, "promotion")
      : isEdit
        ? (form.discountType === "VND" ? form.discount : subtotal * form.discount / 100)
        : 0;
  const invoicePromotionVatAmount = !invoicePromotionName || invoicePromotionVatRate === null
    ? 0
    : calculateInvoicePromotionVat(discountAmt, invoicePromotionVatItems);
  const totalVat = Math.max(0, itemVatTotal - invoicePromotionVatAmount);

  const surchargeBreakdown = hasSidebarSurcharge
    ? getSurchargeBreakdown(Math.max(0, subtotal - discountAmt), selectedSurchargeKeys, sidebarSurchargeRows, surchargeOptions)
    : {
        amount: form.surchargeType === "VND" ? form.surcharge : subtotal * form.surcharge / 100,
        vatAmount: 0,
        lines: [] as SurchargeInvoiceLine[],
      };
  const surchargeAmt = surchargeBreakdown.amount;
  const totalSurchargeVat = surchargeBreakdown.vatAmount;

  const total = Math.max(0, subtotal - discountAmt + surchargeAmt + totalVat + totalSurchargeVat);

  function handlePromoToggle(code: string, options: FinancePromotion[], base: number) {
    setSelectedPromoKeys(prev => {
      const next = prev.includes(code) ? prev.filter(k => k !== code) : [...prev, code];
      const amt = calcPromoAmt(next, options, base);
      setForm(f => ({ ...f, discount: amt, discountType: "VND" }));
      return next;
    });
  }

  function handleSurchargeToggle(code: string, options: FinancePromotion[], base: number) {
    setSelectedSurchargeKeys(prev => {
      const next = prev.includes(code) ? prev.filter(k => k !== code) : [...prev, code];
      const amt = calcPromoAmt(next, options, base);
      setForm(f => ({ ...f, surcharge: amt, surchargeType: "VND" }));
      return next;
    });
  }

  function handleSave(status: "draft" | "completed") {
    if (!form.locationId) {
      toast({ variant: "destructive", title: "Vui lòng chọn Cơ sở" });
      return;
    }
    if (!form.recipientName.trim()) {
      toast({ variant: "destructive", title: "Vui lòng chọn Người nhận hàng trước khi lưu" });
      return;
    }
    if (status === "completed" && hasInsufficientStars) {
      toast({ variant: "destructive", title: `Học viên không đủ sao. Cần ${totalStarsNeeded} ⭐, hiện có ${starBalance?.available ?? 0} ⭐` });
      return;
    }
    if (discountAmt > 0 && !invoicePromotionName && !isEdit) {
      toast({ variant: "destructive", title: "Vui lòng nhập tên cho khuyến mãi nhập tay để ghi lên hóa đơn." });
      return;
    }
    onSave(
      {
        ...form,
        discount: discountAmt,
        discountType: "VND",
        surcharge: surchargeAmt,
        surchargeType: "VND",
        promotionKeys: invoicePromotionVatLocked ? [] : selectedPromoKeys,
        invoicePromotionName: invoicePromotionVatLocked ? null : invoicePromotionName || null,
        surchargeKeys: selectedSurchargeKeys,
        manualPromotionRows: invoicePromotionVatLocked ? [] : sidebarPromotionRows,
        manualSurchargeRows: sidebarSurchargeRows,
        surchargeVatAmount: totalSurchargeVat,
        invoicePromotionVatAmount,
        surchargeInvoiceLines: surchargeBreakdown.lines,
        paymentMethod: form.paymentMethod,
        paymentDueDate: total > form.paidAmount ? form.paymentDueDate : "",
        items: form.items.map(item => {
          const amounts = getItemAmounts(item, promotionOptions, surchargeOptions);
          return {
            ...item,
            promotionAmount: amounts.promotionAmount,
            surchargeAmount: amounts.surchargeAmount,
            vatRate: amounts.vatRate,
            lineTotal: amounts.lineTotal,
          };
        }),
        status,
        sessionId: sessionIdRef.current,
      } as IssueReceiptFormData,
      status,
    );
  }

  return (
    <div className="fixed inset-0 z-50 flex items-stretch justify-center bg-black/40 backdrop-blur-sm">
      <div className="relative flex flex-col bg-background w-full h-full shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-border shrink-0">
          <h2 className="text-base font-semibold">{isEdit ? "Chỉnh sửa phiếu xuất kho" : "Thêm phiếu xuất kho"}</h2>
          <div className="flex items-center gap-2">
            <Button size="sm" variant="outline" onClick={() => handleSave("draft")} disabled={isSaving} className="h-8 text-xs">
              Lưu nháp
            </Button>
            <Button size="sm" onClick={() => handleSave("completed")} disabled={isSaving} className="h-8 text-xs bg-orange-500 hover:bg-orange-600">
              Lưu phiếu xuất
            </Button>
            <Button size="sm" variant="ghost" onClick={onClose} className="h-8 w-8 p-0">
              <X className="w-4 h-4" />
            </Button>
          </div>
        </div>

        {/* Body */}
        <div className="flex flex-1 overflow-hidden">
          {/* Left: form + products + ghi chú */}
          <div className="flex-1 overflow-y-auto p-6 space-y-5">
            {/* Row 1: Cơ sở, Kho xuất, Mã phiếu, Ngày xuất */}
            <div className="grid grid-cols-4 gap-4">
              <div className="space-y-1.5">
                <Label className="text-xs font-medium">Cơ sở <span className="text-destructive">*</span></Label>
                <Select value={form.locationId || "none"} onValueChange={v => setForm(f => ({ ...f, locationId: v === "none" ? "" : v }))}>
                  <SelectTrigger className="h-9 text-xs"><SelectValue placeholder="Chọn cơ sở" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">— Chọn cơ sở —</SelectItem>
                    {locations.map(l => <SelectItem key={l.id} value={l.id}>{l.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs font-medium">Kho xuất <span className="text-destructive">*</span></Label>
                <Select value={form.warehouseId || "none"} onValueChange={v => setForm(f => ({ ...f, warehouseId: v === "none" ? "" : v }))}>
                  <SelectTrigger className="h-9 text-xs"><SelectValue placeholder="Chọn kho" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">— Chọn kho —</SelectItem>
                    {warehouses.map(w => <SelectItem key={w.id} value={w.id}>{w.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs font-medium">Mã Phiếu</Label>
                <Input value={form.code} onChange={e => handleCodeChange(e.target.value)} className="h-9 text-xs font-mono" placeholder="PXK-01" />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs font-medium">Ngày xuất</Label>
                <Input type="date" value={form.date} onChange={e => setForm(f => ({ ...f, date: e.target.value }))} className="h-9 text-xs" />
              </div>
            </div>

            {/* Products section */}
            <div>
              <div className="flex items-center justify-between mb-3">
                <p className="text-xs font-semibold text-foreground uppercase tracking-wide">Sản phẩm xuất kho</p>
                <div className="relative w-72" ref={searchRef}>
                  <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground pointer-events-none" />
                  <Input
                    ref={inputRef}
                    className="h-8 text-xs pl-8"
                    placeholder="Tìm sản phẩm trong kho..."
                    value={productSearch}
                    onChange={e => { setProductSearch(e.target.value); openProductDropdown(); }}
                    onFocus={() => openProductDropdown()}
                    onClick={() => openProductDropdown()}
                    disabled={!form.warehouseId}
                  />
                  {!form.warehouseId && (
                    <p className="absolute -bottom-4 left-0 text-[10px] text-muted-foreground">Chọn kho xuất trước</p>
                  )}
                  {searchOpen && form.warehouseId && (
                    <div style={dropdownStyle} className="bg-popover border border-border rounded-xl shadow-2xl overflow-hidden">
                      <div className="px-3 py-2 border-b border-border">
                        <div className="flex items-center gap-2 text-muted-foreground">
                          <Search className="w-3.5 h-3.5" />
                          <span className="text-xs">Chỉ hiện sản phẩm còn tồn kho</span>
                        </div>
                      </div>
                      <div className="max-h-64 overflow-y-auto">
                        {productResults.length === 0 ? (
                          <p className="text-center text-xs text-muted-foreground py-6">Không có sản phẩm</p>
                        ) : productResults.map(p => (
                          <button
                            key={`${p.id}:${p.cost_price ?? "unknown"}`}
                            onMouseDown={e => { e.preventDefault(); addProduct(p); }}
                            disabled={form.items.some(item =>
                              item.productId === p.id &&
                              (item.costPrice ?? null) === (p.cost_price == null ? null : Number(p.cost_price))
                            )}
                            className="w-full px-3 py-2.5 text-left hover:bg-muted/60 transition-colors border-b border-border/50 last:border-0 disabled:opacity-50"
                          >
                            <div className="flex items-center justify-between gap-3">
                              <div className="min-w-0">
                                <p className="text-xs font-mono text-primary">{p.code}</p>
                                <p className="text-xs font-medium text-foreground truncate">{p.name}</p>
                                <p className="text-[10px] text-muted-foreground">
                                  Giá nhập: {p.isUnallocated
                                    ? "Chưa đối soát"
                                    : p.cost_price == null
                                      ? "Chưa xác định"
                                      : `${parseFloat(p.cost_price).toLocaleString("vi-VN")} đ`}
                                </p>
                              </div>
                              <div className="text-right shrink-0">
                                <p className="text-[10px] text-emerald-600 font-medium">Khả dụng: {p.stock}</p>
                                <p className="text-xs text-muted-foreground">{parseFloat(p.sale_price ?? "0").toLocaleString("vi-VN")} đ</p>
                              </div>
                            </div>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {/* Items table */}
              <div className="border border-border rounded-xl overflow-hidden">
                <table className="w-full text-xs border-separate border-spacing-0">
                  <colgroup>
                    <col style={{ width: "27%" }} />
                    <col style={{ width: "8%" }} />
                    <col style={{ width: "11%" }} />
                    <col style={{ width: "7%" }} />
                    <col style={{ width: "11%" }} />
                    <col style={{ width: "12%" }} />
                    <col style={{ width: "12%" }} />
                    <col style={{ width: "9%" }} />
                    {!isEdit && <col style={{ width: "3%" }} />}
                  </colgroup>
                  <thead>
                    <tr className="bg-muted/50">
                      <th className="text-left px-3 py-2 font-semibold text-muted-foreground">Sản phẩm</th>
                      <th className="text-center px-3 py-2 font-semibold text-muted-foreground">Loại</th>
                      <th className="text-right px-3 py-2 font-semibold text-muted-foreground">Đơn giá</th>
                      <th className="text-center px-3 py-2 font-semibold text-muted-foreground">Số lượng</th>
                      <th className="text-center px-3 py-2 font-semibold text-muted-foreground">Khuyến mãi</th>
                      <th className="text-right px-3 py-2 font-semibold text-muted-foreground">Trước VAT</th>
                      <th className="text-center px-3 py-2 font-semibold text-muted-foreground">VAT</th>
                      <th className="text-right px-3 py-2 font-semibold text-muted-foreground">Thành tiền</th>
                      {!isEdit && <th></th>}
                    </tr>
                  </thead>
                  <tbody>
                    {form.items.length === 0 ? (
                      <tr>
                        <td colSpan={isEdit ? 8 : 9} className="text-center py-8 text-muted-foreground text-xs">
                          Chưa có sản phẩm. Tìm kiếm sản phẩm phía trên để thêm vào.
                        </td>
                      </tr>
                    ) : form.items.map(item => (
                      <tr key={item._key} className="border-t border-border hover:bg-muted/20">
                        <td className="px-2 py-1.5">
                          <div>
                            <p className="text-xs font-medium truncate" title={item.productName}>{item.productName}</p>
                            <p className="font-mono text-[10px] text-primary">{item.productCode}</p>
                            <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] text-muted-foreground">
                              <span>ĐVT: {item.unitName || "—"}</span>
                              <span>Giá nhập: {item.costPrice == null ? "Chưa xác định" : `${item.costPrice.toLocaleString("vi-VN")} đ`}</span>
                              <span className={item.stockBefore < item.quantity ? "text-red-500 font-medium" : "text-emerald-600 font-medium"}>
                                Khả dụng: {item.stockBefore}
                              </span>
                            </div>
                          </div>
                        </td>
                        <td className="px-2 py-1.5">
                          <Select
                            value={item.priceType ?? "money"}
                            onValueChange={v => updateItem(item._key, "priceType", v as "money" | "star")}
                          >
                            <SelectTrigger className="h-7 text-xs w-full">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="money">💵 Tiền</SelectItem>
                              <SelectItem value="star">⭐ Sao</SelectItem>
                            </SelectContent>
                          </Select>
                        </td>
                        <td className="px-2 py-1.5">
                          {(item.priceType ?? "money") === "money" ? (
                            <Input
                              type="number"
                              min={0}
                              value={item.salePrice}
                              onChange={e => updateItem(item._key, "salePrice", parseFloat(e.target.value) || 0)}
                              className="h-7 text-xs px-2 text-right w-full"
                            />
                          ) : (
                            <Input
                              type="number"
                              min={0}
                              value={item.starPrice ?? 0}
                              onChange={e => updateItem(item._key, "starPrice", parseInt(e.target.value) || 0)}
                              className="h-7 text-xs px-2 text-right w-full"
                            />
                          )}
                        </td>
                        <td className="px-2 py-1.5">
                          <Input
                            type="number"
                            min={1}
                            max={item.stockBefore}
                            value={item.quantity}
                            onChange={e => updateItem(item._key, "quantity", parseInt(e.target.value) || 1)}
                            className={cn(
                              "h-7 text-xs px-2 text-center w-full",
                              item.quantity > item.stockBefore && "border-red-400 focus:ring-red-400"
                            )}
                          />
                        </td>
                        <td className="px-2 py-1.5">
                          <IssueAdjustmentDialog
                            open={itemAdjustmentOpen?.itemKey === item._key && itemAdjustmentOpen.kind === "promotion"}
                            onOpenChange={value => {
                              if (value) openItemAdjustment(item._key, "promotion");
                              else setItemAdjustmentOpen(null);
                            }}
                            title="Chọn khuyến mãi"
                            kind="promotion"
                            rows={item.manualPromotionRows ?? []}
                            options={promotionOptions}
                            baseAmount={item.quantity * ((item.priceType ?? "money") === "star" ? 0 : item.salePrice)}
                            onSelectOption={(rowId, optionKey) => selectItemAdjustmentOption(item._key, "promotion", rowId, optionKey)}
                            onUpdateRow={(rowId, patch) => updateItemAdjustment(item._key, "promotion", rowId, patch)}
                            onAddRow={() => addItemAdjustmentRow(item._key, "promotion")}
                            onRemoveRow={rowId => removeItemAdjustmentRow(item._key, "promotion", rowId)}
                            trigger={(
                              <button
                                type="button"
                                className="w-full min-h-7 rounded-md border border-input bg-background px-2 text-[10px] text-left text-muted-foreground hover:border-purple-400 transition-colors"
                                title="Chọn khuyến mãi cho sản phẩm này"
                              >
                                {(() => {
                                  const amounts = getItemAmounts(item, promotionOptions, surchargeOptions);
                                  const hasValue = amounts.promotionAmount > 0;
                                  return (
                                    <span className={hasValue ? "font-semibold text-emerald-600" : "text-muted-foreground"}>
                                      {hasValue ? `-${fmtVND(amounts.promotionAmount)}` : "Chọn..."}
                                    </span>
                                  );
                                })()}
                              </button>
                            )}
                          />
                        </td>
                        <td className="px-2 py-1.5 text-right tabular-nums font-medium text-xs">
                          {fmtVND(getItemAmounts(item, promotionOptions, surchargeOptions).beforeVat)}
                        </td>
                        <td className="px-2 py-1.5">
                          {item.priceType === "star" ? (
                            <span className="block text-center text-muted-foreground">—</span>
                          ) : (
                            <div className="min-w-20">
                              <Select
                                value={String(item.vatRate ?? 0)}
                                onValueChange={value => updateItem(item._key, "vatRate", Number(value))}
                              >
                                <SelectTrigger className="h-7 text-[10px] px-1.5">
                                  <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                  {TAXABLE_INVOICE_VAT_RATES.map(rate => (
                                    <SelectItem key={rate} value={String(rate)}>{rate}%</SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                              <span className="mt-0.5 block text-center text-[9px] text-muted-foreground">
                                Thuế {fmtVND(getItemAmounts(item, promotionOptions, surchargeOptions).vatAmount)}
                              </span>
                            </div>
                          )}
                        </td>
                        <td className="px-2 py-1.5 text-right tabular-nums font-medium text-xs">
                          {(item.priceType ?? "money") === "money"
                            ? fmtVND(getItemAmounts(item, promotionOptions, surchargeOptions).lineTotal)
                            : <span className="text-amber-600">⭐ {item.quantity * (item.starPrice ?? 0)}</span>
                          }
                        </td>
                        {!isEdit && (
                          <td className="px-2 py-1.5 text-center">
                            <button onClick={() => removeItem(item._key)} className="p-1 rounded hover:bg-red-50 text-muted-foreground hover:text-red-500 transition-colors">
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Ghi chú — moved to left panel */}
            <div className="space-y-1.5">
              <Label className="text-xs font-medium">Ghi chú</Label>
              <Textarea
                value={form.note}
                onChange={e => setForm(f => ({ ...f, note: e.target.value }))}
                className="text-xs min-h-[64px] resize-none"
                rows={3}
                placeholder="Ghi chú phiếu xuất..."
              />
            </div>
          </div>

          {/* Right: payment panel */}
          <div className="w-72 shrink-0 border-l border-border bg-muted/20 p-5 overflow-y-auto flex flex-col gap-4">
            <p className="text-xs font-semibold text-foreground uppercase tracking-wide">Thông tin phiếu</p>

            <div className="space-y-1.5">
              <Label className="text-xs font-medium">Tên phiếu</Label>
              <Input
                value={form.name}
                onChange={e => setForm(f => ({ ...f, name: e.target.value }))}
                className="h-9 text-xs"
                placeholder="Phiếu xuất kho số 01"
              />
            </div>

            {/* Người nhận hàng — popover student/staff picker */}
            <div className="space-y-1.5">
              <Label className="text-xs font-medium">Người nhận hàng <span className="text-destructive">*</span></Label>
              <Popover open={recipientPickerOpen} onOpenChange={setRecipientPickerOpen}>
                <PopoverTrigger asChild>
                  <button className="w-full h-9 flex items-center justify-between px-3 rounded-md border border-input bg-background text-xs hover:border-orange-400 transition-colors text-left">
                    <span className={form.recipientName ? "text-foreground truncate" : "text-muted-foreground"}>
                      {form.recipientName || "Chọn người nhận..."}
                    </span>
                    <ChevronDown className="w-3.5 h-3.5 text-muted-foreground shrink-0 ml-1" />
                  </button>
                </PopoverTrigger>
                <PopoverContent className="w-72 p-2" align="start" side="bottom">
                  {/* Search input */}
                  <div className="mb-2 relative">
                    <Search className="absolute left-2 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
                    <Input
                      className="h-8 text-xs pl-7"
                      placeholder="Tìm tên, mã..."
                      value={recipientSearch}
                      onChange={e => setRecipientSearch(e.target.value)}
                      autoFocus
                    />
                  </div>

                  {/* Results list */}
                  <div className="max-h-52 overflow-y-auto space-y-0.5">
                    {personResults.length === 0 ? (
                      <p className="text-xs text-center text-muted-foreground py-4">
                        {recipientSearch ? "Không tìm thấy" : "Nhập tên để tìm kiếm"}
                      </p>
                    ) : (
                      <>
                        {students.length > 0 && (
                          <>
                            <p className="text-[10px] font-medium text-muted-foreground px-2 py-1">Học viên / Phụ huynh</p>
                            {students.map((s: any) => {
                              const isInactive = s.accountStatus === "Không hoạt động";
                              const displayName = `[${s.code}] ${s.fullName}`;
                              return (
                                <button
                                  key={s.id}
                                  disabled={isInactive}
                                  className={cn(
                                    "w-full text-left px-2 py-1.5 rounded text-xs transition-colors",
                                    isInactive ? "opacity-40 cursor-not-allowed" : "hover:bg-muted/60 cursor-pointer",
                                    form.recipientName === displayName && "bg-orange-50 text-orange-700"
                                  )}
                                  onClick={() => {
                                    if (isInactive) return;
                                    setForm(f => ({ ...f, recipientName: displayName, recipientId: s.id }));
                                    setRecipientPickerOpen(false);
                                    setRecipientSearch("");
                                  }}
                                >
                                  <span className="inline-flex items-center gap-1.5 flex-wrap">
                                    <span className="font-mono text-muted-foreground">[{s.code}]</span>
                                    <span>{s.fullName}</span>
                                    {s.type && <span className="text-[10px] text-muted-foreground">({s.type})</span>}
                                    {isInactive && <span className="text-amber-500 text-[10px] font-medium">⚠ Không HĐ</span>}
                                  </span>
                                </button>
                              );
                            })}
                          </>
                        )}
                        {staffList.length > 0 && (
                          <>
                            <div className="border-t my-1" />
                            <p className="text-[10px] font-medium text-muted-foreground px-2 py-1">Nhân viên</p>
                            {staffList.map((s: any) => {
                              const displayName = `[${s.code}] ${s.fullName}`;
                              return (
                                <button
                                  key={s.id}
                                  className={cn(
                                    "w-full text-left px-2 py-1.5 rounded text-xs hover:bg-muted/60 transition-colors",
                                    form.recipientName === displayName && "bg-blue-50 text-blue-700"
                                  )}
                                  onClick={() => {
                                    setForm(f => ({ ...f, recipientName: displayName, recipientId: "" }));
                                    setRecipientPickerOpen(false);
                                    setRecipientSearch("");
                                  }}
                                >
                                  <span className="font-mono text-muted-foreground">[{s.code}]</span>{" "}
                                  {s.fullName}
                                  <span className="ml-1 text-[10px] text-blue-500">(Nhân viên)</span>
                                </button>
                              );
                            })}
                          </>
                        )}
                      </>
                    )}
                  </div>

                  {/* Manual text input fallback */}
                  <div className="mt-2 pt-2 border-t">
                    <p className="text-[10px] text-muted-foreground mb-1">Hoặc nhập tên thủ công:</p>
                    <Input
                      className="h-7 text-xs"
                      placeholder="Tên người nhận khác..."
                      value={form.recipientName}
                      onChange={e => setForm(f => ({ ...f, recipientName: e.target.value, recipientId: "" }))}
                    />
                  </div>
                </PopoverContent>
              </Popover>

              {/* Star balance warning */}
              {form.recipientId && totalStarsNeeded > 0 && starBalance && (
                hasInsufficientStars ? (
                  <p className="text-[11px] text-red-500 font-medium mt-1">
                    ⭐ Số sao {starBalance.available} không đủ (cần {totalStarsNeeded} sao) — không thể xuất phiếu
                  </p>
                ) : (
                  <p className="text-[11px] text-emerald-600 mt-1">
                    ⭐ Số sao khả dụng: {starBalance.available} (sau khi xuất còn {starBalance.available - totalStarsNeeded})
                  </p>
                )
              )}
            </div>

            {/* Invoice checkbox — default ON */}
            <div className="space-y-2">
              <div className="flex items-center gap-2">
                <Checkbox
                  id="has-invoice-issue"
                  checked={form.hasInvoice}
                  onCheckedChange={v => setForm(f => ({ ...f, hasInvoice: !!v }))}
                />
                <Label htmlFor="has-invoice-issue" className="text-xs font-medium cursor-pointer">Xuất hóa đơn (Phiếu thu)</Label>
              </div>
              {form.hasInvoice && (
                <div className="space-y-1">
                  <Textarea
                    value={form.invoiceNote}
                    onChange={e => setForm(f => ({ ...f, invoiceNote: e.target.value }))}
                    placeholder={(() => {
                      const num = parseInt(form.code.replace("PXK-", "")) || 0;
                      const numStr = num ? String(num).padStart(2, "0") : "01";
                      const itemListStr = form.items.length > 0
                        ? form.items.map(i => `${i.productName} SL:${i.quantity}`).join("; ")
                        : "...";
                      return `Hoá đơn Phiếu xuất kho số ${numStr} bao gồm: ${itemListStr}`;
                    })()}
                    className="text-xs min-h-[60px] resize-none"
                    rows={3}
                  />
                </div>
              )}
            </div>

            {/* Summary */}
            <div className="mt-auto border-t border-border pt-4 space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="text-muted-foreground">Trước VAT</span>
                <span className="font-medium tabular-nums">{fmtVND(subtotal)}</span>
              </div>
              <IssueAdjustmentDialog
                open={promoOpen}
                onOpenChange={value => {
                  setPromoOpen(value);
                  if (value) initializeSidebarAdjustment("promotion");
                }}
                title="Chọn khuyến mãi"
                kind="promotion"
                rows={sidebarPromotionRows}
                options={promotionOptions}
                baseAmount={subtotal}
                promotionVatInfo={{
                  hasItems: hasInvoicePromotionVatItems,
                  mixed: invoicePromotionVatMixed,
                  rate: invoicePromotionVatRate,
                  reduction: invoicePromotionVatAmount,
                }}
                onSelectOption={(rowId, optionKey) => selectSidebarAdjustmentOption("promotion", rowId, optionKey)}
                onUpdateRow={(rowId, patch) => updateSidebarAdjustmentRow("promotion", rowId, patch)}
                onAddRow={() => addSidebarAdjustmentRow("promotion")}
                onRemoveRow={rowId => removeSidebarAdjustmentRow("promotion", rowId)}
                trigger={(
                  <button
                    type="button"
                    disabled={invoicePromotionVatLocked}
                    className="flex w-full items-center justify-between rounded-md px-0.5 py-0.5 text-xs transition-colors hover:bg-muted/40"
                  >
                    <span className="flex items-center gap-1 text-emerald-600">
                      <span>Khuyến mãi</span>
                      <ChevronDown className="h-3 w-3" />
                    </span>
                    <span className={discountAmt > 0 ? "text-emerald-600 tabular-nums" : "text-muted-foreground"}>
                      {invoicePromotionVatMixed
                        ? `0 đ`
                        : discountAmt > 0
                          ? `- ${fmtVND(discountAmt)}`
                          : "Chọn khuyến mãi..."}
                    </span>
                  </button>
                )}
              />
              {invoicePromotionVatMixed && (
                <p className="text-[10px] text-muted-foreground">
                  Khuyến mãi toàn đơn = 0 do VAT hàng hóa không đồng nhất. Hãy áp dụng khuyến mãi ở từng dòng.
                </p>
              )}
              {!hasInvoicePromotionVatItems && (
                <p className="text-[10px] text-muted-foreground">
                  Thêm hàng hóa có giá bán để áp dụng khuyến mãi toàn đơn.
                </p>
              )}
              <IssueAdjustmentDialog
                open={surchargeOpen}
                onOpenChange={value => {
                  setSurchargeOpen(value);
                  if (value) initializeSidebarAdjustment("surcharge");
                }}
                title="Chọn phụ thu"
                kind="surcharge"
                rows={sidebarSurchargeRows}
                options={surchargeOptions}
                baseAmount={Math.max(0, subtotal - discountAmt)}
                onSelectOption={(rowId, optionKey) => selectSidebarAdjustmentOption("surcharge", rowId, optionKey)}
                onUpdateRow={(rowId, patch) => updateSidebarAdjustmentRow("surcharge", rowId, patch)}
                onAddRow={() => addSidebarAdjustmentRow("surcharge")}
                onRemoveRow={rowId => removeSidebarAdjustmentRow("surcharge", rowId)}
                trigger={(
                  <button
                    type="button"
                    className="flex w-full items-center justify-between rounded-md px-0.5 py-0.5 text-xs transition-colors hover:bg-muted/40"
                  >
                    <span className="flex items-center gap-1 text-orange-600">
                      <span>Phụ thu</span>
                      <ChevronDown className="h-3 w-3" />
                    </span>
                    <span className={surchargeAmt > 0 ? "text-orange-600 tabular-nums" : "text-muted-foreground"}>
                      {surchargeAmt > 0 ? `+ ${fmtVND(surchargeAmt)}` : "Chọn phụ thu..."}
                    </span>
                  </button>
                )}
              />
              <div className="flex items-center justify-between text-xs">
                <span className="text-muted-foreground">Tổng VAT</span>
                <span className="tabular-nums">{fmtVND(totalVat + totalSurchargeVat)}</span>
              </div>
              <div className="flex items-center justify-between text-sm font-bold border-t border-border pt-2">
                <span>TỔNG TIỀN:</span>
                <span className="text-orange-600 tabular-nums">{fmtVND(total)}</span>
              </div>

              <div className="flex items-center justify-between text-xs pt-1">
                <span className="text-muted-foreground shrink-0">Đã thanh toán</span>
                <Input
                  type="number"
                  min={0}
                  max={total}
                  value={form.paidAmount}
                  onChange={e => setForm(f => ({ ...f, paidAmount: parseFloat(e.target.value) || 0 }))}
                  className="h-7 text-xs text-right w-28 tabular-nums"
                />
              </div>
              <div className="flex items-center justify-between text-xs">
                <span className="text-muted-foreground shrink-0">Hình thức</span>
                <Select
                  value={form.paymentMethod}
                  onValueChange={value => setForm(f => ({ ...f, paymentMethod: value as "cash" | "transfer" }))}
                >
                  <SelectTrigger className="h-7 w-28 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="cash">Tiền mặt</SelectItem>
                    <SelectItem value="transfer">Chuyển khoản</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              {total > 0 && form.paidAmount < total && (
                <>
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-muted-foreground">Còn lại</span>
                    <span className="text-destructive tabular-nums font-medium">
                      {fmtVND(Math.max(0, total - form.paidAmount))}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-muted-foreground shrink-0">Hạn thanh toán</span>
                    <Input
                      type="date"
                      value={form.paymentDueDate}
                      onChange={e => setForm(f => ({ ...f, paymentDueDate: e.target.value }))}
                      className="h-7 w-36 text-xs"
                    />
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
