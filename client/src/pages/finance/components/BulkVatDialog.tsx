import { useEffect, useState } from "react";
import { Percent } from "lucide-react";
import { Button } from "@/components/ui/button";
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
  onConfirm: (input: { vatRate: number }) => void;
}) {
  const { t } = useLanguage();
  const [vatRate, setVatRate] = useState("");

  useEffect(() => {
    if (!open) return;
    setVatRate("");
  }, [open]);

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

        </div>

        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={isPending}>
            {t("finance.cancel")}
          </Button>
          <Button
            onClick={() => onConfirm({ vatRate: Number(vatRate) })}
            disabled={isPending || !vatRate}
            data-testid="button-confirm-bulk-vat"
          >
            {isPending ? t("finance.saving") : t("finance.save")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
