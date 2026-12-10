import { useMemo, useRef } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { AlertTriangle, Loader2, Printer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useAuth } from "@/hooks/use-auth";
import { useStaff } from "@/hooks/use-staff";
import { isInvoicePaidLike } from "@/types/invoice-types";
import type { InvoiceRow, ScheduleItem } from "@/types/invoice-types";
import type { InvoicePrintTemplateRow } from "@shared/schema";
import {
  PAGE_SIZES,
  renderTemplate,
} from "./InvoicePrintPreview";
import type { InvoicePrintData, PromoOption } from "./InvoicePrintPreview";
import { INVOICE_PRINT_BASE_STYLES } from "./invoice-print-base-styles";

export interface InvoiceBatchPrintTarget {
  key: string;
  invoice: InvoiceRow;
  schedule?: ScheduleItem;
}

interface Props {
  targets: InvoiceBatchPrintTarget[];
  templateOverride?: InvoicePrintTemplateRow | null;
  onClose: () => void;
}

function toIsoString(value: string | Date | null | undefined, fallback = ""): string {
  if (!value) return fallback;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toISOString();
}

function buildInstallmentPrintData(
  parent: InvoicePrintData,
  schedule: ScheduleItem,
): InvoicePrintData {
  const amount = Number(schedule.amount) || 0;
  const promotionAmount = Number(schedule.promotionAmount) || 0;
  const surchargeAmount = Number(schedule.surchargeAmount) || 0;
  const baseAmount = schedule.baseAmount != null
    ? Number(schedule.baseAmount) || 0
    : amount + promotionAmount - surchargeAmount;
  const paid = isInvoicePaidLike(schedule.status);
  const paymentSchedule = (parent.paymentSchedule ?? []).map((item) => ({
    label: item.label,
    code: item.code ?? null,
    amount: item.amount,
    dueDate: item.dueDate,
    status: item.status,
    paidAt: item.paidAt ? toIsoString(item.paidAt) : null,
    paymentMethod: item.paymentMethod ?? null,
  }));

  return {
    ...parent,
    id: schedule.id,
    sourceInvoiceId: parent.id,
    isChildInstallment: true,
    code: `${parent.code ?? ""}/${schedule.code ?? schedule.label}`,
    subjectName: parent.name ?? parent.subjectName ?? null,
    grandTotal: String(amount),
    installmentBaseAmount: String(baseAmount),
    installmentPromotionAmount: String(promotionAmount),
    installmentSurchargeAmount: String(surchargeAmount),
    installmentTotalAmount: String(amount),
    paidAmount: paid ? String(amount) : "0",
    remainingAmount: paid ? "0" : String(amount),
    status: schedule.status,
    createdAt: toIsoString(parent.createdAt, new Date().toISOString()),
    dueDate: schedule.dueDate ?? parent.dueDate ?? null,
    paidAt: schedule.paidAt ? toIsoString(schedule.paidAt) : null,
    scheduleCount: parent.scheduleCount ?? parent.paymentSchedule?.length ?? 2,
    hasSchedules: true,
    createdByName: parent.createdByName ?? null,
    paidByName: schedule.paidByName ?? null,
    paymentMethod: schedule.paymentMethod ?? parent.paymentMethod ?? null,
    items: parent.items?.length
      ? parent.items
      : [{
          packageName: `${parent.category ?? parent.name ?? "Học phí"} — ${schedule.label}`,
          name: `${parent.category ?? parent.name ?? "Học phí"} — ${schedule.label}`,
          unitPrice: amount,
          price: amount,
          quantity: 1,
        }],
    parentInvoice: {
      code: parent.code ?? null,
      grandTotal: parent.grandTotal ?? null,
      paidAmount: parent.paidAmount ?? null,
      remainingAmount: parent.remainingAmount ?? null,
      totalAmount: parent.totalAmount ?? null,
      totalPromotion: parent.totalPromotion ?? null,
      totalSurcharge: parent.totalSurcharge ?? null,
      invoicePromotionAmount: parent.invoicePromotionAmount ?? null,
      invoiceSurchargeAmount: parent.invoiceSurchargeAmount ?? null,
      deduction: parent.deduction ?? null,
    },
    paymentSchedule,
  };
}

function getScheduleCount(
  invoice: InvoiceRow,
  fullInvoice: InvoicePrintData | undefined,
  isInstallment: boolean,
): number | null {
  const rawCount = invoice.scheduleCount ?? fullInvoice?.scheduleCount;
  if (rawCount != null) return rawCount;
  if (isInstallment) {
    return invoice.paymentSchedule?.length ?? fullInvoice?.paymentSchedule?.length ?? 2;
  }
  const hasSchedules = invoice.hasSchedules ?? fullInvoice?.hasSchedules;
  if (!hasSchedules) return 0;
  if (fullInvoice?.paymentSchedule) return fullInvoice.paymentSchedule.length;
  if (invoice.paymentSchedule) return invoice.paymentSchedule.length;
  return null;
}

function getPageName(pageSize: string, orientation: string): string {
  const safeSize = pageSize.toLowerCase().replace(/[^a-z0-9-]/g, "-");
  const safeOrientation = orientation === "landscape" ? "landscape" : "portrait";
  return `invoice-${safeSize}-${safeOrientation}`;
}

export function InvoiceBatchPrintPreview({ targets, templateOverride, onClose }: Props) {
  const printFrameRef = useRef<HTMLIFrameElement>(null);
  const { data: currentUser } = useAuth();
  const { data: staffList = [], isLoading: loadingStaff } = useStaff(undefined, true, true);

  const invoiceQueries = useQueries({
    queries: targets.map((target) => ({
      queryKey: ["/api/finance/invoices", target.invoice.id, "print"],
      queryFn: async () => {
        const response = await fetch(`/api/finance/invoices/${target.invoice.id}`, { credentials: "include" });
        if (!response.ok) throw new Error("Không thể tải dữ liệu hóa đơn.");
        return response.json() as Promise<InvoicePrintData>;
      },
      enabled: !!target.invoice.id,
      staleTime: 0,
    })),
  });

  const scheduleCounts = targets.map((target, index) =>
    getScheduleCount(target.invoice, invoiceQueries[index]?.data, !!target.schedule),
  );

  const templateQueries = useQueries({
    queries: targets.map((target, index) => ({
      queryKey: [
        "/api/finance/invoice-print-templates/default",
        target.invoice.type,
        scheduleCounts[index],
      ],
      queryFn: async () => {
        const count = scheduleCounts[index];
        const url = count == null
          ? `/api/finance/invoice-print-templates/default/${encodeURIComponent(target.invoice.type)}`
          : `/api/finance/invoice-print-templates/default/${encodeURIComponent(target.invoice.type)}?scheduleCount=${count}`;
        const response = await fetch(url, { credentials: "include" });
        if (response.status === 404) throw new Error("no_default");
        if (!response.ok) throw new Error("fetch_error");
        return response.json() as Promise<InvoicePrintTemplateRow>;
      },
      enabled: !templateOverride && scheduleCounts[index] != null,
      retry: false,
    })),
  });

  const { data: promotionOptions = [], isLoading: loadingPromotions } = useQuery<PromoOption[]>({
    queryKey: ["/api/finance/promotions", { type: "promotion" }],
    queryFn: async () => {
      const response = await fetch("/api/finance/promotions?type=promotion", { credentials: "include" });
      if (!response.ok) return [];
      return response.json();
    },
  });
  const { data: surchargeOptions = [], isLoading: loadingSurcharges } = useQuery<PromoOption[]>({
    queryKey: ["/api/finance/promotions", { type: "surcharge" }],
    queryFn: async () => {
      const response = await fetch("/api/finance/promotions?type=surcharge", { credentials: "include" });
      if (!response.ok) return [];
      return response.json();
    },
  });
  const { data: locations = [], isLoading: loadingLocations } = useQuery<
    Array<{ id: string; isMain: boolean; logoUrl?: string | null }>
  >({
    queryKey: ["/api/locations"],
    queryFn: async () => {
      const response = await fetch("/api/locations", { credentials: "include" });
      if (!response.ok) return [];
      return response.json();
    },
  });

  const mainLogoUrl = locations.find((location) => location.isMain)?.logoUrl ?? undefined;
  const currentCollectorName =
    (staffList as Array<{ userId?: string | null; fullName?: string | null }>)
      .find((staff) => staff.userId === currentUser?.id)?.fullName
    ?? currentUser?.username
    ?? "";

  const previewDocuments = useMemo(() => targets.map((target, index) => {
    const invoiceQuery = invoiceQueries[index];
    const templateQuery = templateQueries[index];
    const fullInvoice = invoiceQuery?.data;
    const listInvoice = target.invoice as unknown as InvoicePrintData;
    const parentData: InvoicePrintData = {
      ...(fullInvoice ?? {}),
      ...listInvoice,
      id: target.invoice.id,
      items: listInvoice.items ?? fullInvoice?.items,
      paymentSchedule: listInvoice.paymentSchedule ?? fullInvoice?.paymentSchedule,
      subjectName: target.invoice.name ?? fullInvoice?.subjectName ?? null,
      createdAt: toIsoString(target.invoice.createdAt, fullInvoice?.createdAt ?? ""),
    };
    const invoiceData = target.schedule
      ? buildInstallmentPrintData(parentData, target.schedule)
      : parentData;
    const template = templateOverride ?? templateQuery?.data;
    const templateError = templateOverride ? null : templateQuery?.error;
    const invoiceError = invoiceQuery?.error;
    const message = invoiceError
      ? "Không thể tải dữ liệu hóa đơn."
      : templateError
        ? (templateError instanceof Error && templateError.message === "no_default"
            ? "Chưa có mẫu mặc định phù hợp với hóa đơn này."
            : "Không thể tải mẫu in.")
        : !fullInvoice
          ? "Đang tải dữ liệu hóa đơn."
          : scheduleCounts[index] == null
            ? "Chưa xác định được số đợt để chọn mẫu."
            : !template
              ? "Đang tải mẫu in."
              : "";
    const html = fullInvoice && template
      ? renderTemplate(
          template.html,
          invoiceData,
          promotionOptions,
          surchargeOptions,
          mainLogoUrl,
          currentCollectorName,
        )
      : null;
    const pageSize = template?.pageSize ?? "A4";
    const orientation = template?.orientation === "landscape" ? "landscape" : "portrait";
    return {
      key: target.key,
      code: invoiceData.code ?? target.invoice.code ?? target.invoice.id,
      titleSuffix: target.schedule?.label,
      invoiceData,
      template,
      html,
      pageSize,
      orientation,
      pageName: getPageName(pageSize, orientation),
      message,
      hasError: !!invoiceError || !!templateError || (scheduleCounts[index] == null && !!fullInvoice),
    };
  }), [
    targets,
    invoiceQueries,
    templateQueries,
    scheduleCounts.join(","),
    promotionOptions,
    surchargeOptions,
    mainLogoUrl,
    currentCollectorName,
    templateOverride,
  ]);

  const isLoading =
    invoiceQueries.some((query) => query.isLoading) ||
    templateQueries.some((query) => query.isLoading) ||
    scheduleCounts.some((count, index) => count == null && !invoiceQueries[index]?.isError) ||
    loadingStaff ||
    loadingPromotions ||
    loadingSurcharges ||
    loadingLocations;
  const hasErrors = previewDocuments.some((document) => document.hasError || !document.html);
  const canPrint = !isLoading && !hasErrors && previewDocuments.length > 0;

  const handlePrint = () => {
    const frame = printFrameRef.current;
    if (!frame || !canPrint) return;
    const doc = frame.contentDocument || frame.contentWindow?.document;
    if (!doc) return;

    const pageRulesByName = new Map<string, {
      pageName: string;
      pageSize: string;
      orientation: string;
    }>();
    previewDocuments.forEach((document) => {
      pageRulesByName.set(document.pageName, {
        pageName: document.pageName,
        pageSize: document.pageSize,
        orientation: document.orientation,
      });
    });
    const pageRules = [...pageRulesByName.values()]
      .map(({ pageName, pageSize, orientation }) => {
        const pageConfig = PAGE_SIZES[pageSize] ?? PAGE_SIZES.A4;
        const size = pageSize === "K80"
          ? pageConfig.cssSize
          : `${pageConfig.cssSize} ${orientation}`;
        return `@page ${pageName} { size: ${size}; margin: 10mm; }`;
      })
      .join("\n");
    const documentHtml = previewDocuments.map((document) =>
      `<section class="invoice-batch-document ${document.pageName}">
        <div class="invoice-print-root">${document.html ?? ""}</div>
      </section>`,
    ).join("");

    doc.open();
    doc.write(`<!DOCTYPE html><html><head>
      <meta charset="utf-8"/>
      <title>In ${previewDocuments.length} hóa đơn</title>
      <style>
        @page { margin: 10mm; }
        ${pageRules}
        html, body { margin: 0; padding: 0; }
        .invoice-batch-document { page: auto; }
        ${previewDocuments.map((document) =>
          `.${document.pageName} { page: ${document.pageName}; }`,
        ).join("\n")}
        .invoice-batch-document + .invoice-batch-document {
          break-before: page;
          page-break-before: always;
        }
        ${INVOICE_PRINT_BASE_STYLES}
      </style>
    </head><body>${documentHtml}</body></html>`);
    doc.close();
    setTimeout(() => { frame.contentWindow?.print(); }, 300);
  };

  return (
    <>
      <iframe
        ref={printFrameRef}
        style={{ position: "fixed", top: -9999, left: -9999, width: 0, height: 0, border: "none" }}
        title="print-batch-frame"
      />
      <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
        <DialogContent
          className="flex h-[90vh] max-h-[90vh] w-[95vw] max-w-[95vw] flex-col overflow-hidden p-0"
        >
          <DialogHeader className="shrink-0 border-b px-5 py-4">
            <DialogTitle className="text-base">
              Xem trước {targets.length} hóa đơn
            </DialogTitle>
            <p className="text-xs text-muted-foreground">
              {templateOverride
                ? `Tất cả hóa đơn và đợt dùng mẫu “${templateOverride.name}”; khi in, mỗi mục bắt đầu ở trang mới.`
                : "Mỗi hóa đơn dùng mẫu mặc định theo loại và số đợt; khi in, mỗi hóa đơn bắt đầu ở trang mới."}
            </p>
          </DialogHeader>

          <div className="flex min-h-0 flex-1">
            <div className="flex-1 overflow-auto bg-muted/20 p-5">
              {isLoading ? (
                <div className="flex min-h-48 items-center justify-center gap-2 text-sm text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Đang tải dữ liệu và mẫu in...
                </div>
              ) : (
                <div className="space-y-8">
                  {previewDocuments.map((document, index) => {
                    const pageConfig = PAGE_SIZES[document.pageSize] ?? PAGE_SIZES.A4;
                    const width = document.orientation === "landscape"
                      ? pageConfig.widthLandscape
                      : pageConfig.width;
                    return (
                      <section key={document.key} className="flex flex-col items-center">
                        <div className="mb-2 flex w-full max-w-5xl flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                          <span className="font-semibold text-foreground">
                            {index + 1}. Hóa đơn {document.code}
                            {document.titleSuffix ? ` — ${document.titleSuffix}` : ""}
                          </span>
                          <span>
                            {document.template?.name ?? "Chưa có mẫu"} ·{" "}
                            {document.pageSize === "K80" ? "K80 (80mm)" : document.pageSize} ·{" "}
                            {document.orientation === "landscape" ? "Khổ ngang" : "Khổ dọc"}
                          </span>
                        </div>
                        {document.html ? (
                          <div
                            style={{
                              width,
                              maxWidth: "100%",
                              background: "white",
                              boxShadow: "0 2px 16px rgba(0,0,0,0.12)",
                              borderRadius: "4px",
                              padding: "10mm",
                            }}
                          >
                            <style>{INVOICE_PRINT_BASE_STYLES}</style>
                            <div
                              className="invoice-print-root"
                              dangerouslySetInnerHTML={{ __html: document.html }}
                            />
                          </div>
                        ) : (
                          <div className="flex min-h-28 w-full max-w-5xl items-center gap-3 rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
                            <AlertTriangle className="h-5 w-5 shrink-0" />
                            <span>{document.message}</span>
                          </div>
                        )}
                      </section>
                    );
                  })}
                </div>
              )}
            </div>

            <aside className="flex w-72 shrink-0 flex-col border-l bg-background">
              <div className="border-b px-4 py-3">
                <p className="flex items-center gap-2 text-sm font-semibold">
                  <Printer className="h-4 w-4 text-muted-foreground" />
                  Cài đặt in
                </p>
              </div>
              <div className="flex-1 overflow-auto px-4 py-4">
                <p className="text-sm">
                  {templateOverride
                    ? `${targets.length} hóa đơn hoặc đợt được chọn. Tất cả dùng mẫu “${templateOverride.name}”.`
                    : `${targets.length} hóa đơn hoặc đợt được chọn. Mẫu in và khổ giấy được lấy riêng cho từng mục.`}
                </p>
                {previewDocuments.length > 0 && (
                  <div className="mt-4 space-y-2">
                    {previewDocuments.map((document, index) => (
                      <div key={document.key} className="rounded-md border px-3 py-2 text-xs">
                        <div className="font-medium">{index + 1}. {document.code}</div>
                        <div className="mt-1 text-muted-foreground">
                          {document.template?.name ?? (document.hasError ? document.message : "Đang tải mẫu")}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
              <div className="border-t px-4 py-4">
                <Button
                  className="w-full gap-2"
                  onClick={handlePrint}
                  disabled={!canPrint}
                  data-testid="button-print-invoice-batch"
                >
                  <Printer className="h-4 w-4" />
                  {isLoading ? "Đang chuẩn bị..." : `In ${targets.length} hóa đơn`}
                </Button>
                {hasErrors && !isLoading && (
                  <p className="mt-2 text-xs text-destructive">
                    {templateOverride
                      ? "Không thể tải dữ liệu hóa đơn để in bằng mẫu đã chọn."
                      : "Hãy cấu hình mẫu in mặc định phù hợp cho từng hóa đơn trước khi in hàng loạt."}
                  </p>
                )}
              </div>
            </aside>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
