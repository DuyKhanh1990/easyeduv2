import { useEffect, useState } from "react";
import { Percent } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useLanguage } from "@/hooks/use-language";
import { formatInvoiceVatRate, INVOICE_VAT_RATES } from "@shared/invoice-vat";
import type { InvoiceVatBulkGroup } from "@shared/invoice-vat-bulk";

const VAT_GROUP_OPTIONS: Array<{ value: InvoiceVatBulkGroup; labelKey: string }> = [
  { value: "tuition", labelKey: "finance.bulkVatTuition" },
  { value: "promotion", labelKey: "finance.bulkVatPromotion" },
  { value: "surcharge", labelKey: "finance.bulkVatSurcharge" },
  { value: "warehouse", labelKey: "finance.bulkVatWarehouse" },
  { value: "other", labelKey: "finance.bulkVatOther" },
];

export function BulkVatDialog({
  open,
  onOpenChange,
  selectedCount,
  isPending,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  selectedCount: number;
  isPending: boolean;
  onConfirm: (input: { vatRate: number; groups: InvoiceVatBulkGroup[] }) => void;
}) {
  const { t } = useLanguage();
  const [vatRate, setVatRate] = useState("");
  const [selectedGroups, setSelectedGroups] = useState<InvoiceVatBulkGroup[]>(["tuition"]);

  useEffect(() => {
    if (!open) return;
    setVatRate("");
    setSelectedGroups(["tuition"]);
  }, [open]);

  const toggleGroup = (group: InvoiceVatBulkGroup, checked: boolean) => {
    setSelectedGroups((current) => checked
      ? current.includes(group) ? current : [...current, group]
      : current.filter((value) => value !== group));
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!isPending) onOpenChange(nextOpen);
      }}
    >
      <DialogContent className="max-w-md" data-testid="dialog-bulk-vat">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Percent className="h-4 w-4 text-violet-600" />
            {t("finance.bulkVatTitle")}
          </DialogTitle>
          <DialogDescription>
            {t("finance.bulkVatDescription", { count: selectedCount })}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-2">
          <div className="space-y-1.5">
            <label className="text-sm font-medium">{t("finance.vat")}</label>
            <Select value={vatRate} onValueChange={setVatRate}>
              <SelectTrigger data-testid="select-bulk-vat-rate">
                <SelectValue placeholder={t("finance.bulkVatChooseRate")} />
              </SelectTrigger>
              <SelectContent>
                {INVOICE_VAT_RATES.map((rate) => (
                  <SelectItem key={rate} value={String(rate)}>
                    {formatInvoiceVatRate(rate)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <fieldset className="space-y-2">
            <legend className="mb-2 text-sm font-medium">{t("finance.bulkVatGroups")}</legend>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {VAT_GROUP_OPTIONS.map(({ value, labelKey }) => (
                <label
                  key={value}
                  className="flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-sm hover:bg-muted/40"
                >
                  <Checkbox
                    checked={selectedGroups.includes(value)}
                    onCheckedChange={(checked) => toggleGroup(value, checked === true)}
                    data-testid={`checkbox-bulk-vat-${value}`}
                  />
                  <span>{t(labelKey)}</span>
                </label>
              ))}
            </div>
          </fieldset>

          <p className="text-xs text-muted-foreground">{t("finance.bulkVatSkipNote")}</p>
        </div>

        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={isPending}>
            {t("finance.cancel")}
          </Button>
          <Button
            onClick={() => onConfirm({ vatRate: Number(vatRate), groups: selectedGroups })}
            disabled={isPending || !vatRate || selectedGroups.length === 0}
            data-testid="button-confirm-bulk-vat"
          >
            {isPending ? t("finance.saving") : t("finance.save")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
