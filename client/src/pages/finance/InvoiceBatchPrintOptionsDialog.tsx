import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { InvoicePrintTemplateRow } from "@shared/schema";

type PrintMode = "automatic" | "manual";

interface Props {
  open: boolean;
  selectedCount: number;
  onCancel: () => void;
  onConfirm: (
    choice: { mode: "automatic" } | { mode: "manual"; template: InvoicePrintTemplateRow },
  ) => void;
}

export function InvoiceBatchPrintOptionsDialog({
  open,
  selectedCount,
  onCancel,
  onConfirm,
}: Props) {
  const [mode, setMode] = useState<PrintMode>("automatic");
  const [templateId, setTemplateId] = useState("");

  const {
    data: templates = [],
    isLoading,
    isError,
  } = useQuery<InvoicePrintTemplateRow[]>({
    queryKey: ["/api/finance/invoice-print-templates"],
    enabled: open,
  });

  useEffect(() => {
    if (mode === "manual" && !templateId && templates.length > 0) {
      setTemplateId(templates[0].id);
    }
  }, [mode, templateId, templates]);

  const selectedTemplate = templates.find((template) => template.id === templateId);
  const canContinue = mode === "automatic" || !!selectedTemplate;

  return (
    <Dialog open={open} onOpenChange={(nextOpen) => { if (!nextOpen) onCancel(); }}>
      <DialogContent className="w-[calc(100vw-2rem)] max-w-xl">
        <DialogHeader>
          <DialogTitle>Chọn cách in hóa đơn</DialogTitle>
          <DialogDescription>
            Đang chọn {selectedCount} hóa đơn hoặc đợt thanh toán.
          </DialogDescription>
        </DialogHeader>

        <RadioGroup
          value={mode}
          onValueChange={(value) => setMode(value as PrintMode)}
          className="gap-3"
        >
          <label
            htmlFor="bulk-print-automatic"
            className="flex cursor-pointer items-start gap-3 rounded-lg border p-4 hover:bg-muted/40"
          >
            <RadioGroupItem id="bulk-print-automatic" value="automatic" className="mt-0.5" />
            <span className="space-y-1">
              <span className="block text-sm font-medium">
                Tự động nhận diện hóa đơn theo mẫu in đã cài đặt
              </span>
              <span className="block text-xs text-muted-foreground">
                Mỗi hóa đơn sẽ tiếp tục dùng mẫu mặc định phù hợp như hiện tại.
              </span>
            </span>
          </label>

          <label
            htmlFor="bulk-print-manual"
            className="flex cursor-pointer items-start gap-3 rounded-lg border p-4 hover:bg-muted/40"
          >
            <RadioGroupItem id="bulk-print-manual" value="manual" className="mt-0.5" />
            <span className="space-y-1">
              <span className="block text-sm font-medium">Chọn mẫu in thủ công</span>
              <span className="block text-xs text-muted-foreground">
                Dùng cùng một mẫu đã chọn cho tất cả hóa đơn và đợt được chọn.
              </span>
            </span>
          </label>
        </RadioGroup>

        {mode === "manual" && (
          <div className="space-y-2 pl-8">
            <label htmlFor="bulk-print-template" className="text-sm font-medium">
              Mẫu in
            </label>
            <Select
              value={templateId}
              onValueChange={setTemplateId}
              disabled={isLoading || isError || templates.length === 0}
            >
              <SelectTrigger id="bulk-print-template" data-testid="select-bulk-print-template">
                <SelectValue
                  placeholder={
                    isLoading ? "Đang tải danh sách mẫu..." : "Chọn một mẫu in"
                  }
                />
              </SelectTrigger>
              <SelectContent>
                {templates.map((template) => (
                  <SelectItem key={template.id} value={template.id}>
                    {template.name} — {template.invoiceType} · {template.pageSize}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {isError && (
              <p className="text-xs text-destructive">Không thể tải danh sách mẫu in.</p>
            )}
            {!isLoading && !isError && templates.length === 0 && (
              <p className="text-xs text-muted-foreground">Chưa có mẫu in nào được tạo.</p>
            )}
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={onCancel}>Hủy</Button>
          <Button
            onClick={() => {
              if (mode === "automatic") onConfirm({ mode: "automatic" });
              else if (selectedTemplate) onConfirm({ mode: "manual", template: selectedTemplate });
            }}
            disabled={!canContinue}
            data-testid="button-continue-bulk-print"
          >
            Tiếp tục xem trước
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
