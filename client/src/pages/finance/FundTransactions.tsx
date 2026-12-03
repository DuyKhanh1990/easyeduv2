import { DashboardLayout } from "@/components/layout/DashboardLayout";
import { useLanguage } from "@/hooks/use-language";

export default function FundTransactions() {
  const { t } = useLanguage();

  return (
    <DashboardLayout fullscreen>
      <div className="h-full flex flex-col gap-4 p-6 bg-slate-100">
        <div className="flex-1 min-h-0 flex flex-col bg-card border border-border rounded-xl shadow-sm overflow-hidden">
          <div className="px-5 pt-4 pb-3">
            <h1 className="text-base font-semibold text-slate-800">
              {t("finance.fundTransactions.title")}
            </h1>
            <p className="mt-1 text-xs text-muted-foreground">
              {t("finance.fundTransactions.subtitle")}
            </p>
          </div>
          <div className="flex-1 min-h-0 border-t border-border/70 p-5">
            <div className="flex min-h-48 h-full items-center justify-center rounded-lg border border-dashed bg-background px-6 text-center text-sm text-muted-foreground">
              {t("finance.fundTransactions.placeholder")}
            </div>
          </div>
        </div>
      </div>
    </DashboardLayout>
  );
}
