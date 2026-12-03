import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { SearchableSelect } from "@/components/ui/searchable-select";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useLanguage } from "@/hooks/use-language";
import { useLocations } from "@/hooks/use-locations";
import { INVOICE_ACCOUNT_OPTIONS } from "../invoiceAccountOptions";

export type AppliedBankAccount = {
  bankName?: string;
  bankAccount: string;
  accountHolder?: string;
};

export type InvoicePaymentStatusDetails = {
  account?: string | null;
  counterAccount?: string | null;
  paymentMethod?: string;
  appliedBankAccount?: AppliedBankAccount | null;
  fundId?: string;
};

const OPTIONAL_ACCOUNT_OPTIONS = [
  { value: "__unchanged__", label: "Giữ nguyên" },
  ...INVOICE_ACCOUNT_OPTIONS,
];

export function InvoicePaymentStatusDialog({
  open,
  onOpenChange,
  onConfirm,
  isPending = false,
  title = "Thông tin thanh toán",
  initialAccount,
  initialCounterAccount,
  initialPaymentMethod,
  locationId,
  initialAppliedBankAccount,
  initialFundId,
  showFund = false,
  requirePaymentMethod = true,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: (details: InvoicePaymentStatusDetails) => void;
  isPending?: boolean;
  title?: string;
  initialAccount?: string | null;
  initialCounterAccount?: string | null;
  initialPaymentMethod?: string | null;
  locationId?: string | null;
  initialAppliedBankAccount?: AppliedBankAccount | null;
  initialFundId?: string | null;
  showFund?: boolean;
  requirePaymentMethod?: boolean;
}) {
  const { lang, t } = useLanguage();
  const { data: locations = [] } = useLocations();
  const { data: funds = [], isLoading: fundsLoading, isError: fundsError } = useQuery<Array<{
    id: string;
    locationId: string;
    code: string;
    name: string;
    isActive: boolean;
  }>>({
    queryKey: ["/api/finance/funds"],
    enabled: open && showFund,
  });
  const [account, setAccount] = useState("");
  const [counterAccount, setCounterAccount] = useState("");
  const [paymentMethod, setPaymentMethod] = useState("");
  const [bankAccount, setBankAccount] = useState("");
  const [fundId, setFundId] = useState("");
  const eligibleFunds = useMemo(
    () => funds.filter(fund => fund.isActive && fund.locationId === locationId),
    [funds, locationId],
  );

  const locationBanks = useMemo(() => {
    const raw = locations.find(location => location.id === locationId)?.bankAccounts;
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed)
        ? parsed.filter((bank): bank is AppliedBankAccount =>
            typeof bank?.bankAccount === "string" && bank.bankAccount.length > 0,
          )
        : [];
    } catch {
      return [];
    }
  }, [locations, locationId]);

  useEffect(() => {
    if (open) {
      setAccount(initialAccount ?? "");
      setCounterAccount(initialCounterAccount ?? "");
      setPaymentMethod(initialPaymentMethod ?? "");
      setBankAccount(initialAppliedBankAccount?.bankAccount ?? "");
      setFundId(initialFundId ?? "");
    }
  }, [open, initialAccount, initialCounterAccount, initialPaymentMethod, initialAppliedBankAccount, initialFundId]);

  useEffect(() => {
    if (!showFund || !open) return;
    const currentFundId = fundId || initialFundId || "";
    if (currentFundId && (fundsError || (!fundsLoading && !eligibleFunds.some(fund => fund.id === currentFundId)))) {
      setFundId("");
    }
  }, [showFund, open, fundsError, fundsLoading, eligibleFunds, fundId, initialFundId]);

  const searchPlaceholder = lang === "en"
    ? "Search by account code or name..."
    : "Tìm theo mã hoặc tên tài khoản...";
  const accountLabel = lang === "en" ? "Income/expense account" : "Tài khoản thu/chi";
  const unchangedLabel = lang === "en" ? "Keep current" : "Giữ nguyên";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-1.5">
            <label className="text-sm font-medium">{accountLabel}</label>
            <SearchableSelect
              value={account || "__unchanged__"}
              onChange={value => setAccount(value === "__unchanged__" ? "" : value)}
              options={OPTIONAL_ACCOUNT_OPTIONS}
              placeholder={unchangedLabel}
              searchPlaceholder={searchPlaceholder}
              className="h-10"
              modal
              data-testid="quick-payment-account"
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-sm font-medium">{t("finance.create.counterAccount")}</label>
            <SearchableSelect
              value={counterAccount || "__unchanged__"}
              onChange={value => setCounterAccount(value === "__unchanged__" ? "" : value)}
              options={OPTIONAL_ACCOUNT_OPTIONS}
              placeholder={unchangedLabel}
              searchPlaceholder={searchPlaceholder}
              className="h-10"
              modal
              data-testid="quick-payment-counter-account"
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-sm font-medium">
              {t("finance.paymentMethod")} <span className="text-destructive">*</span>
            </label>
            <Select
              value={paymentMethod}
              onValueChange={value => {
                setPaymentMethod(value);
                if (value !== "transfer") setBankAccount("");
              }}
            >
              <SelectTrigger className="h-10" data-testid="quick-payment-method">
                <SelectValue placeholder="Chọn hình thức thanh toán" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="cash">{t("finance.cash")}</SelectItem>
                <SelectItem value="transfer">{t("finance.transfer")}</SelectItem>
                <SelectItem value="deposit_wallet">{t("finance.depositWallet")}</SelectItem>
                <SelectItem value="card">{t("finance.card")}</SelectItem>
                <SelectItem value="installment">{t("finance.installmentPayment")}</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {paymentMethod === "transfer" && (
            <div className="space-y-1.5">
              <label className="text-sm font-medium">{t("finance.bank")}</label>
              {!locationId ? (
                <p className="text-xs text-muted-foreground">
                  {lang === "en"
                    ? "Select one location at a time to choose a bank account."
                    : "Hãy chọn hóa đơn cùng một cơ sở để chọn ngân hàng."}
                </p>
              ) : (
                <Select value={bankAccount} onValueChange={setBankAccount}>
                  <SelectTrigger className="h-10" data-testid="quick-payment-bank">
                    <SelectValue placeholder={t("finance.create.chooseBank")} />
                  </SelectTrigger>
                  <SelectContent>
                    {locationBanks.length === 0
                      ? <SelectItem value="__bank_not_configured__" disabled>{t("finance.bankNotConfigured")}</SelectItem>
                      : locationBanks.map((bank, index) => (
                          <SelectItem key={`${bank.bankAccount}-${index}`} value={bank.bankAccount}>
                            {bank.bankName || bank.bankAccount} - {bank.bankAccount}
                            {bank.accountHolder ? ` (${bank.accountHolder})` : ""}
                          </SelectItem>
                        ))}
                  </SelectContent>
                </Select>
              )}
            </div>
          )}

          {showFund && (
            <div className="space-y-1.5">
              <label className="text-sm font-medium">
                Quỹ <span className="text-muted-foreground font-normal">(không bắt buộc)</span>
              </label>
              <Select value={fundId} onValueChange={setFundId}>
                <SelectTrigger className="h-10" data-testid="quick-payment-fund">
                  <SelectValue placeholder="Không chọn quỹ" />
                </SelectTrigger>
                <SelectContent>
                  {eligibleFunds.map(fund => (
                    <SelectItem key={fund.id} value={fund.id}>
                      {fund.code} - {fund.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {fundsError ? (
                <p className="text-xs text-muted-foreground">Không tải được danh sách quỹ; vẫn có thể xác nhận mà không chọn quỹ.</p>
              ) : !locationId ? (
                <p className="text-xs text-muted-foreground">Chỉ chọn quỹ khi hóa đơn thuộc cùng một cơ sở; có thể xác nhận không chọn quỹ.</p>
              ) : !fundsLoading && eligibleFunds.length === 0 ? (
                <p className="text-xs text-muted-foreground">Cơ sở này chưa có quỹ đang hoạt động; vẫn có thể xác nhận không chọn quỹ.</p>
              ) : null}
            </div>
          )}
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={isPending}
          >
            {t("finance.cancel")}
          </Button>
          <Button
            type="button"
            onClick={() => onConfirm({
              account: account || undefined,
              counterAccount: counterAccount || undefined,
              paymentMethod: paymentMethod || undefined,
              appliedBankAccount: paymentMethod === "transfer"
                ? locationBanks.find(bank => bank.bankAccount === bankAccount)
                  ?? (bankAccount ? { bankAccount } : locationId ? null : undefined)
                : null,
              fundId: showFund ? fundId || undefined : undefined,
            })}
            disabled={(requirePaymentMethod && !paymentMethod) || isPending}
            data-testid="quick-payment-confirm"
          >
            {isPending ? t("finance.processing") : "Xác nhận"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
