import { useState } from "react";
import { useToast } from "@/hooks/use-toast";
import { useLanguage } from "@/hooks/use-language";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ChevronDown } from "lucide-react";
import { STATUS_CONFIG } from "@/types/invoice-types";
import {
  InvoicePaymentStatusDialog,
  type InvoicePaymentStatusDetails,
} from "./InvoicePaymentStatusDialog";
import { ConfirmReturnToUnpaidDialog } from "./ConfirmReturnToUnpaidDialog";

interface UpdateStatusMutation {
  mutate: (
    vars: { scheduleId: string; status: string } & Partial<InvoicePaymentStatusDetails>,
    options?: { onSuccess?: () => void; onError?: (err: Error) => void }
  ) => void;
  isPending: boolean;
}

export function ScheduleStatusDropdown({
  scheduleId,
  currentStatus,
  allowedStatuses,
  updateStatusMutation,
  initialAccount,
  initialCounterAccount,
  initialPaymentMethod,
  locationId,
  initialAppliedBankAccount,
  initialFundId,
}: {
  scheduleId: string;
  currentStatus: string;
  allowedStatuses: readonly string[];
  updateStatusMutation: UpdateStatusMutation;
  initialAccount?: string | null;
  initialCounterAccount?: string | null;
  initialPaymentMethod?: string | null;
  locationId?: string | null;
  initialAppliedBankAccount?: InvoicePaymentStatusDetails["appliedBankAccount"];
  initialFundId?: string | null;
}) {
  const [open, setOpen] = useState(false);
  const [quickPaymentOpen, setQuickPaymentOpen] = useState(false);
  const [returnToUnpaidConfirmOpen, setReturnToUnpaidConfirmOpen] = useState(false);
  const [pendingStatus, setPendingStatus] = useState<string | null>(null);
  const { toast } = useToast();
  const { t } = useLanguage();
  const getStatusLabel = (status: string) =>
    status === "paid" ? t("finance.paidStatus") : status === "confirmed" ? t("finance.tab.confirmed") : t("finance.unpaidStatus");
  const currentLabel = getStatusLabel(currentStatus);
  const currentClass = STATUS_CONFIG[currentStatus]?.className ?? STATUS_CONFIG.unpaid.className;
  const statusOptions = (["unpaid", "paid", "confirmed"] as const).filter(status => allowedStatuses.includes(status));

  const selectStatus = (status: string) => {
    setOpen(false);
    if (
      (currentStatus === "unpaid" && (status === "paid" || status === "confirmed"))
      || (status === "confirmed" && currentStatus !== "confirmed")
    ) {
      setPendingStatus(status);
      setQuickPaymentOpen(true);
      return;
    }
    if ((currentStatus === "paid" || currentStatus === "confirmed") && status === "unpaid") {
      setReturnToUnpaidConfirmOpen(true);
      return;
    }
    updateStatusMutation.mutate(
      { scheduleId, status },
      {
        onSuccess: () => setOpen(false),
        onError: err => toast({
          title: t("finance.updateError"),
          description: err?.message || t("finance.noUpdateRetry"),
          variant: "destructive",
        }),
      },
    );
  };

  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            className={`flex items-center gap-1 text-xs px-2 py-0.5 rounded font-medium cursor-pointer hover:opacity-80 transition-opacity whitespace-nowrap ${currentClass}`}
            data-testid={`schedule-status-${scheduleId}`}
          >
            {currentLabel}
            <ChevronDown className="h-3 w-3" />
          </button>
        </PopoverTrigger>
        <PopoverContent className="w-44 p-1" align="start">
          <div className="space-y-0.5">
            {statusOptions.map(status => (
              <button
                key={status}
                onClick={() => selectStatus(status)}
                disabled={updateStatusMutation.isPending}
                className={`w-full text-left px-2 py-1.5 text-xs rounded hover:bg-muted transition-colors flex items-center gap-2 ${currentStatus === status ? "font-semibold" : ""}`}
                data-testid={`schedule-status-${status}-${scheduleId}`}
              >
                <span className={`w-2 h-2 rounded-full ${status === "paid" ? "bg-green-500" : status === "confirmed" ? "bg-blue-700" : "bg-yellow-500"}`} />
                {getStatusLabel(status)}
              </button>
            ))}
          </div>
        </PopoverContent>
      </Popover>
      <InvoicePaymentStatusDialog
        open={quickPaymentOpen}
        onOpenChange={open => {
          setQuickPaymentOpen(open);
          if (!open) setPendingStatus(null);
        }}
        isPending={updateStatusMutation.isPending}
        title="Thông tin thanh toán đợt"
        initialAccount={initialAccount}
        initialCounterAccount={initialCounterAccount}
        initialPaymentMethod={initialPaymentMethod}
        locationId={locationId}
        initialAppliedBankAccount={initialAppliedBankAccount}
        initialFundId={initialFundId}
        showFund={pendingStatus === "confirmed"}
        requirePaymentMethod={currentStatus === "unpaid"}
        onConfirm={details => {
          if (!pendingStatus) return;
          updateStatusMutation.mutate(
            { scheduleId, status: pendingStatus, ...details },
            {
              onSuccess: () => {
                setQuickPaymentOpen(false);
                setPendingStatus(null);
              },
              onError: err => toast({
                title: t("finance.updateError"),
                description: err?.message || t("finance.noUpdateRetry"),
                variant: "destructive",
              }),
            },
          );
        }}
      />
      <ConfirmReturnToUnpaidDialog
        open={returnToUnpaidConfirmOpen}
        onOpenChange={setReturnToUnpaidConfirmOpen}
        isPending={updateStatusMutation.isPending}
        onConfirm={() => updateStatusMutation.mutate(
          { scheduleId, status: "unpaid" },
          {
            onSuccess: () => setReturnToUnpaidConfirmOpen(false),
            onError: err => toast({
              title: t("finance.updateError"),
              description: err?.message || t("finance.noUpdateRetry"),
              variant: "destructive",
            }),
          },
        )}
      />
    </>
  );
}
