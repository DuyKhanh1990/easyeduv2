import { useState, useEffect } from "react";
import { useLocation } from "wouter";
import { useQuery, useMutation } from "@tanstack/react-query";
import { queryClient, apiRequest, STATIC_STALE_TIME } from "@/lib/queryClient";
import { DashboardLayout } from "@/components/layout/DashboardLayout";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import { useSidebarVisibility } from "@/hooks/use-sidebar-visibility";
import { useMyPermissions } from "@/hooks/use-my-permissions";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter
} from "@/components/ui/dialog";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue
} from "@/components/ui/select";
import {
  Settings2, Plus, Trash2, Pencil, Tag, TrendingUp, TrendingDown, Folder, FolderPlus,
  Percent, DollarSign, Lock, Loader2, Bell, BellRing, Clock, Save, Search, Eye,
} from "lucide-react";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/hooks/use-toast";
import { useLanguage } from "@/hooks/use-language";
import type { FinanceTransactionCategory, FinancePromotion, FinanceVoucher, Location } from "@shared/schema";
import { formatInvoiceVatRate, INVOICE_VAT_RATES, NO_VAT_RATE } from "@shared/invoice-vat";
import { FinancePromotionDialog } from "./components/FinancePromotionDialog";

type ConfigTabPerm = { canAdd: boolean; canEdit: boolean; canDelete: boolean };

const FINANCE_CONFIG_HREF = "/finance-config";

function getTabFromUrl(): string {
  if (typeof window === "undefined") return "promotions";
  return new URLSearchParams(window.location.search).get("tab") || "promotions";
}

const FINANCE_TABS = [
  { value: "promotions", labelKey: "financeConfig.tab.promotions" },
  { value: "categories", labelKey: "financeConfig.tab.categories" },
  { value: "voucher", labelKey: "financeConfig.tab.voucher" },
  { value: "debt-reminder", labelKey: "financeConfig.tab.debtReminder" },
  { value: "funds", labelKey: "financeConfig.tab.funds" },
];

function buildTabPerm(data: import("@/hooks/use-my-permissions").MyPermissionsResult | null | undefined, tabValue: string): ConfigTabPerm {
  if (!data) return { canAdd: false, canEdit: false, canDelete: false };
  if (data.isSuperAdmin) return { canAdd: true, canEdit: true, canDelete: true };
  const key = `${FINANCE_CONFIG_HREF}#${tabValue}`;
  const p = data.permissions[key];
  if (!p) return { canAdd: false, canEdit: false, canDelete: false };
  return { canAdd: p.canCreate, canEdit: p.canEdit, canDelete: p.canDelete };
}

function canViewTab(data: import("@/hooks/use-my-permissions").MyPermissionsResult | null | undefined, tabValue: string): boolean {
  if (!data) return true;
  if (data.isSuperAdmin) return true;
  const key = `${FINANCE_CONFIG_HREF}#${tabValue}`;
  const p = data.permissions[key];
  if (!p) return false;
  return p.canView || p.canViewAll;
}

export default function FinanceConfig() {
  const { t } = useLanguage();
  const { isSubTabVisible } = useSidebarVisibility();
  const { data: myPerms } = useMyPermissions();
  const visibleTabs = FINANCE_TABS.filter(t => isSubTabVisible(FINANCE_CONFIG_HREF, t.value) && canViewTab(myPerms, t.value));
  const [, setLocation] = useLocation();
  const [activeTab, setActiveTab] = useState(getTabFromUrl);

  const handleTabChange = (value: string) => {
    setActiveTab(value);
    setLocation(`/finance-config?tab=${value}`);
  };

  useEffect(() => {
    if (!visibleTabs.find(t => t.value === activeTab) && visibleTabs.length > 0) {
      handleTabChange(visibleTabs[0].value);
    }
  }, [visibleTabs.map(t => t.value).join(",")]);

  if (visibleTabs.length === 0) {
    return (
      <DashboardLayout>
        <div className="space-y-6">
          <h1 className="text-3xl font-display font-bold text-foreground flex items-center gap-2">
            <Settings2 className="h-8 w-8 text-purple-600" />
            {t("financeConfig.title")}
          </h1>
          <p className="text-muted-foreground">{t("financeConfig.noVisibleTabs")}</p>
        </div>
      </DashboardLayout>
    );
  }

  return (
    <DashboardLayout>
      <div className="space-y-6">
        <div>
          <h1 className="text-3xl font-display font-bold text-foreground flex items-center gap-2">
            <Settings2 className="h-8 w-8 text-purple-600" />
            {t("financeConfig.title")}
          </h1>
          <p className="text-muted-foreground">{t("financeConfig.subtitle")}</p>
        </div>

        <Tabs value={activeTab} onValueChange={handleTabChange} className="w-full">
          <div className="flex flex-wrap gap-2 mb-4">
            {visibleTabs.map(tab => (
              <button
                key={tab.value}
                onClick={() => handleTabChange(tab.value)}
                className={cn("px-3 py-1 rounded-md border text-xs font-medium transition-all", activeTab === tab.value ? "bg-primary border-primary text-primary-foreground" : "bg-background border-border text-foreground hover:bg-muted/50")}
              >{tab.labelKey ? t(tab.labelKey) : ""}</button>
            ))}
          </div>

          {isSubTabVisible(FINANCE_CONFIG_HREF, "promotions") && canViewTab(myPerms, "promotions") && (
            <TabsContent value="promotions" className="mt-4">
              <PromotionsTab perm={buildTabPerm(myPerms, "promotions")} />
            </TabsContent>
          )}

          {isSubTabVisible(FINANCE_CONFIG_HREF, "categories") && canViewTab(myPerms, "categories") && (
            <TabsContent value="categories" className="mt-4">
              <CategoriesTab perm={buildTabPerm(myPerms, "categories")} />
            </TabsContent>
          )}

           {isSubTabVisible(FINANCE_CONFIG_HREF, "voucher") && canViewTab(myPerms, "voucher") && (
             <TabsContent value="voucher" className="mt-4">
               <VoucherTab perm={buildTabPerm(myPerms, "voucher")} />
             </TabsContent>
           )}

          {isSubTabVisible(FINANCE_CONFIG_HREF, "debt-reminder") && canViewTab(myPerms, "debt-reminder") && (
            <TabsContent value="debt-reminder" className="mt-4">
              <DebtReminderTab />
            </TabsContent>
          )}

          {isSubTabVisible(FINANCE_CONFIG_HREF, "funds") && canViewTab(myPerms, "funds") && (
            <TabsContent value="funds" className="mt-4">
              <FundsTab perm={buildTabPerm(myPerms, "funds")} />
            </TabsContent>
          )}
        </Tabs>
      </div>
    </DashboardLayout>
  );
}

// ==================== PROMOTIONS TAB ====================

function PromoPanel({
  promoType, title, icon, accentColor, badgeLabel, badgeClass, dialogTitle, perm
}: {
  promoType: "promotion" | "surcharge";
  title: string;
  icon: React.ReactNode;
  accentColor: string;
  badgeLabel: string;
  badgeClass: string;
  dialogTitle: string;
  perm?: ConfigTabPerm;
}) {
  const { t } = useLanguage();
  const canAdd = perm?.canAdd ?? true;
  const canEdit = perm?.canEdit ?? true;
  const canDelete = perm?.canDelete ?? true;
  const { toast } = useToast();
  const [addOpen, setAddOpen] = useState(false);
  const [editItem, setEditItem] = useState<FinancePromotion | null>(null);

  const { data: items = [], isLoading } = useQuery<FinancePromotion[]>({
    queryKey: ["/api/finance/promotions", promoType],
    queryFn: () => fetch(`/api/finance/promotions?type=${promoType}`).then(r => r.json()),
    staleTime: STATIC_STALE_TIME,
  });

  const createMutation = useMutation({
    mutationFn: (data: any) => apiRequest("POST", "/api/finance/promotions", { ...data, type: promoType }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/finance/promotions", promoType] });
      setAddOpen(false);
      toast({ title: t("financeConfig.added", { item: title.toLowerCase() }) });
    },
    onError: (e: any) => toast({ title: t("financeConfig.error"), description: e.message, variant: "destructive" }),
  });

  const updateMutation = useMutation({
    mutationFn: ({ id, data }: { id: string; data: any }) => apiRequest("PUT", `/api/finance/promotions/${id}`, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/finance/promotions", promoType] });
      setEditItem(null);
      toast({ title: t("financeConfig.updated") });
    },
    onError: (e: any) => toast({ title: t("financeConfig.error"), description: e.message, variant: "destructive" }),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => apiRequest("DELETE", `/api/finance/promotions/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/finance/promotions", promoType] });
      toast({ title: t("financeConfig.deleted") });
    },
    onError: (e: any) => toast({ title: t("financeConfig.error"), description: e.message, variant: "destructive" }),
  });

  return (
    <Card className="flex-1 flex flex-col overflow-hidden">
      <CardHeader className={`flex-shrink-0 pb-3 border-b border-l-4 ${accentColor}`}>
        <div className="flex items-center justify-between">
          <CardTitle className="text-base flex items-center gap-2">
            {icon}
            {title}
          </CardTitle>
          {canAdd && (
            <Button size="sm" onClick={() => setAddOpen(true)} data-testid={`button-add-${promoType}`}>
              <Plus className="h-4 w-4 mr-1" />
              {t("financeConfig.addNew")}
            </Button>
          )}
        </div>
      </CardHeader>

      <CardContent className="flex-1 overflow-y-auto p-0">
        {isLoading ? (
          <div className="flex items-center justify-center py-10">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        ) : items.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-12 text-muted-foreground gap-2">
            <Tag className="h-8 w-8 opacity-30" />
            <p className="text-sm">{t("financeConfig.noData")}</p>
          </div>
        ) : (
          <ul className="divide-y">
            {items.map(item => (
              <li key={item.id} className="flex items-center justify-between px-4 py-3 hover:bg-muted/40 transition-colors" data-testid={`item-${promoType}-${item.id}`}>
                <div className="flex flex-col gap-0.5 min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-muted-foreground font-mono">{item.code}</span>
                    <Badge className={`text-xs ${badgeClass}`}>{badgeLabel}</Badge>
                  </div>
                  <span className="text-sm font-medium truncate">{item.name}</span>
                  <div className="flex gap-3 text-xs text-muted-foreground flex-wrap">
                    {item.valueAmount && (
                      <span>{t("financeConfig.valueLabel")}: {item.valueAmount}{item.valueType === "percent" ? "%" : ` ${t("financeConfig.currency")}`}</span>
                    )}
                    {item.quantity && <span>{t("financeConfig.quantityShort")}: {item.quantity}</span>}
                    {item.fromDate && item.toDate && (
                      <span>{item.fromDate} → {item.toDate}</span>
                    )}
                  </div>
                </div>
                {(canEdit || canDelete) && (
                  <div className="flex items-center gap-1 flex-shrink-0 ml-2">
                    {canEdit && (
                      <Button variant="ghost" size="icon" className="h-7 w-7 hover:text-blue-600" onClick={() => setEditItem(item)} data-testid={`button-edit-${promoType}-${item.id}`}>
                        <Pencil className="h-3.5 w-3.5" />
                      </Button>
                    )}
                    {canDelete && (
                      <Button variant="ghost" size="icon" className="h-7 w-7 hover:text-destructive" onClick={() => deleteMutation.mutate(item.id)} data-testid={`button-delete-${promoType}-${item.id}`}>
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </CardContent>

       <FinancePromotionDialog open={addOpen} onClose={() => setAddOpen(false)} onSave={data => createMutation.mutate(data)} title={dialogTitle} isSaving={createMutation.isPending} />
       {editItem && (
          <FinancePromotionDialog open={!!editItem} onClose={() => setEditItem(null)} onSave={data => updateMutation.mutate({ id: editItem.id, data })} initial={editItem} title={`${t("financeConfig.edit")} ${title}`} isSaving={updateMutation.isPending} />
      )}
    </Card>
  );
}

function PromotionsTab({ perm }: { perm?: ConfigTabPerm }) {
  const { t } = useLanguage();
  return (
    <div className="flex gap-4 h-[calc(100vh-260px)] min-h-[400px]">
      <PromoPanel
        promoType="promotion"
        title={t("financeConfig.promotion")}
        icon={<Percent className="h-4 w-4 text-green-600" />}
        accentColor="border-l-green-500"
        badgeLabel={t("financeConfig.promotion")}
        badgeClass="bg-green-100 text-green-700 hover:bg-green-100"
        dialogTitle={t("financeConfig.addPromotion")}
        perm={perm}
      />
      <PromoPanel
        promoType="surcharge"
        title={t("financeConfig.surcharge")}
        icon={<DollarSign className="h-4 w-4 text-orange-600" />}
        accentColor="border-l-orange-500"
        badgeLabel={t("financeConfig.surcharge")}
        badgeClass="bg-orange-100 text-orange-700 hover:bg-orange-100"
        dialogTitle={t("financeConfig.addSurcharge")}
        perm={perm}
      />
    </div>
  );
}

// ==================== CATEGORIES TAB ====================

function CategoryPanel({
  catType, title, icon, accentColor, badgeLabel, badgeClass, perm
}: {
  catType: "income" | "expense";
  title: string;
  icon: React.ReactNode;
  accentColor: string;
  badgeLabel: string;
  badgeClass: string;
  perm?: ConfigTabPerm;
}) {
  const { t } = useLanguage();
  const canAdd = perm?.canAdd ?? true;
  const canEdit = perm?.canEdit ?? true;
  const canDelete = perm?.canDelete ?? true;
  const { toast } = useToast();
  const [addOpen, setAddOpen] = useState(false);
  const [inputVal, setInputVal] = useState("");
  const [addVatRate, setAddVatRate] = useState(String(NO_VAT_RATE));
  const [editingCategory, setEditingCategory] = useState<FinanceTransactionCategory | null>(null);
  const [editingVatRate, setEditingVatRate] = useState("0");

  const { data: items = [], isLoading } = useQuery<FinanceTransactionCategory[]>({
    queryKey: ["/api/finance/transaction-categories", catType],
    queryFn: () => fetch(`/api/finance/transaction-categories?type=${catType}`).then(r => r.json()),
    staleTime: STATIC_STALE_TIME,
  });

  const createMutation = useMutation({
    mutationFn: (input: { name: string; vatRate: number }) => apiRequest("POST", "/api/finance/transaction-categories", { ...input, type: catType }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/finance/transaction-categories", catType] });
      setInputVal("");
      setAddVatRate(String(NO_VAT_RATE));
      setAddOpen(false);
      toast({ title: t("financeConfig.categoryAdded") });
    },
    onError: (e: any) => toast({ title: t("financeConfig.error"), description: e.message, variant: "destructive" }),
  });

  const updateVatMutation = useMutation({
    mutationFn: ({ id, vatRate }: { id: string; vatRate: number }) =>
      apiRequest("PUT", `/api/finance/transaction-categories/${id}`, { vatRate }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/finance/transaction-categories", catType] });
      setEditingCategory(null);
      toast({ title: t("financeConfig.categoryVatUpdated") });
    },
    onError: (e: any) => toast({ title: t("financeConfig.error"), description: e.message, variant: "destructive" }),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => apiRequest("DELETE", `/api/finance/transaction-categories/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/finance/transaction-categories", catType] });
      toast({ title: t("financeConfig.categoryDeleted") });
    },
    onError: (e: any) => toast({ title: t("financeConfig.error"), description: e.message, variant: "destructive" }),
  });

  const handleAdd = () => {
    if (!inputVal.trim()) return;
    createMutation.mutate({ name: inputVal.trim(), vatRate: Number(addVatRate) });
  };

  return (
    <Card className="flex-1 flex flex-col overflow-hidden">
      <CardHeader className={`flex-shrink-0 pb-3 border-b border-l-4 ${accentColor}`}>
        <div className="flex items-center justify-between">
          <CardTitle className="text-base flex items-center gap-2">
            {icon}
            {title}
          </CardTitle>
          {canAdd && (
            <Button size="sm" onClick={() => setAddOpen(true)} data-testid={`button-open-add-${catType}`}>
              <Plus className="h-4 w-4 mr-1" />
              {t("financeConfig.addNew")}
            </Button>
          )}
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-3 pt-4 flex-1 overflow-hidden">
        <div className="flex-1 overflow-y-auto">
          {isLoading ? (
            <div className="flex items-center justify-center py-10">
              <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
            </div>
          ) : items.length === 0 ? (
            <div className="flex items-center justify-center py-10 text-muted-foreground">
              <p className="text-sm">{t("financeConfig.noData")}</p>
            </div>
          ) : (
            <ul className="divide-y rounded-md border">
              {items.map(item => (
                <li key={item.id} className="flex items-center justify-between px-3 py-2.5 hover:bg-muted/40 transition-colors" data-testid={`item-${catType}-${item.id}`}>
                  <div className="flex items-center gap-2 min-w-0">
                    {item.isDefault && <Lock className="h-3 w-3 text-muted-foreground flex-shrink-0" />}
                    <span className="text-sm font-medium truncate">{item.name}</span>
                  </div>
                  <div className="flex items-center gap-2 flex-shrink-0 ml-2">
                    <Badge className={`text-xs ${badgeClass}`}>{badgeLabel}</Badge>
                    <Badge variant="outline" className="text-xs">{t("financeConfig.suggestedVat")} {formatInvoiceVatRate(item.vatRate ?? NO_VAT_RATE)}</Badge>
                    {canEdit && (
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-6 w-6"
                        onClick={() => {
                          setEditingCategory(item);
                          setEditingVatRate(String(item.vatRate ?? 0));
                        }}
                        title={t("financeConfig.editCategoryVat")}
                        aria-label={t("financeConfig.editCategoryVat")}
                        data-testid={`button-edit-vat-${catType}-${item.id}`}
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </Button>
                    )}
                    {canDelete && (
                      item.isDefault ? (
                        <span className="h-6 w-6 inline-flex items-center justify-center text-muted-foreground/30" title={t("financeConfig.cannotDeleteDefault")}>
                          <Lock className="h-3.5 w-3.5" />
                        </span>
                      ) : (
                        <Button variant="ghost" size="icon" className="h-6 w-6 hover:text-destructive" onClick={() => deleteMutation.mutate(item.id)} data-testid={`button-delete-${catType}-${item.id}`}>
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      )
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </CardContent>
      <Dialog open={addOpen} onOpenChange={value => { if (!value && !createMutation.isPending) setAddOpen(false); }}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{t("financeConfig.addCategory", { item: title.toLowerCase() })}</DialogTitle>
          </DialogHeader>
          <div className="space-y-1 py-2">
            <label className="text-sm font-medium">{t("financeConfig.categoryName")}</label>
            <Input
              placeholder={t("financeConfig.categoryNamePlaceholder", { item: title.toLowerCase() })}
              value={inputVal}
              onChange={e => setInputVal(e.target.value)}
              onKeyDown={e => { if (e.key === "Enter") handleAdd(); }}
              data-testid={`input-${catType}`}
              autoFocus
            />
            <label className="block pt-2 text-sm font-medium">{t("financeConfig.suggestedVat")}</label>
            <Select value={addVatRate} onValueChange={setAddVatRate}>
              <SelectTrigger data-testid={`select-new-category-vat-${catType}`}><SelectValue /></SelectTrigger>
              <SelectContent>
                {INVOICE_VAT_RATES.map(rate => <SelectItem key={rate} value={String(rate)}>{formatInvoiceVatRate(rate)}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <DialogFooter>
              <Button variant="outline" onClick={() => setAddOpen(false)} disabled={createMutation.isPending}>
              {t("financeConfig.cancel")}
            </Button>
              <Button onClick={handleAdd} disabled={!inputVal.trim() || createMutation.isPending} data-testid={`button-add-${catType}`}>
              {createMutation.isPending ? t("financeConfig.saving") : t("financeConfig.save")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={!!editingCategory} onOpenChange={open => { if (!open && !updateVatMutation.isPending) setEditingCategory(null); }}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{t("financeConfig.editCategoryVat")}</DialogTitle>
          </DialogHeader>
          <div className="space-y-2 py-2">
            <label className="text-sm font-medium">{t("financeConfig.categoryName")}</label>
            <Input value={editingCategory?.name ?? ""} readOnly />
            <label className="block pt-2 text-sm font-medium">{t("financeConfig.suggestedVat")}</label>
            <p className="text-xs text-muted-foreground">{t("financeConfig.suggestedVatHint")}</p>
            <Select value={editingVatRate} onValueChange={setEditingVatRate}>
              <SelectTrigger data-testid="select-edit-category-vat"><SelectValue /></SelectTrigger>
              <SelectContent>
                {INVOICE_VAT_RATES.map(rate => <SelectItem key={rate} value={String(rate)}>{formatInvoiceVatRate(rate)}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditingCategory(null)} disabled={updateVatMutation.isPending}>
              {t("financeConfig.cancel")}
            </Button>
            <Button
              onClick={() => editingCategory && updateVatMutation.mutate({ id: editingCategory.id, vatRate: Number(editingVatRate) })}
              disabled={!editingCategory || updateVatMutation.isPending}
              data-testid="button-save-category-vat"
            >
              {updateVatMutation.isPending ? t("financeConfig.saving") : t("financeConfig.save")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}

function CategoriesTab({ perm }: { perm?: ConfigTabPerm }) {
  const { t } = useLanguage();
  return (
    <div className="flex gap-4 h-[calc(100vh-260px)] min-h-[400px]">
      <CategoryPanel
        catType="income"
        title={t("financeConfig.incomeCategory")}
        icon={<TrendingUp className="h-4 w-4 text-blue-600" />}
        accentColor="border-l-blue-500"
        badgeLabel={t("financeConfig.income")}
        badgeClass="bg-blue-100 text-blue-700 hover:bg-blue-100"
        perm={perm}
      />
      <CategoryPanel
        catType="expense"
        title={t("financeConfig.expenseCategory")}
        icon={<TrendingDown className="h-4 w-4 text-red-600" />}
        accentColor="border-l-red-500"
        badgeLabel={t("financeConfig.expense")}
        badgeClass="bg-red-100 text-red-700 hover:bg-red-100"
        perm={perm}
      />
    </div>
  );
}

function getVoucherStatus(voucher: FinanceVoucher): "active" | "expiring" | "expired" {
  const today = new Date().toISOString().slice(0, 10);
  if (!voucher.isActive) return "expired";
  if (voucher.endDate && voucher.endDate < today) return "expired";
  // Số lượng đã hết → hết hạn trước thời hạn
  if (voucher.quantity !== null && voucher.usedCount >= voucher.quantity) return "expired";
  if (voucher.endDate) {
    const end = new Date(voucher.endDate + "T00:00:00");
    const diffDays = (end.getTime() - Date.now()) / 86_400_000;
    if (diffDays <= 5) return "expiring";
  }
  return "active";
}

function VoucherStatusBadge({ voucher }: { voucher: FinanceVoucher }) {
  const { t } = useLanguage();
  const status = getVoucherStatus(voucher);
  if (status === "expired")
    return <Badge variant="secondary" className="text-red-600 bg-red-50 border-red-200">{t("financeConfig.expired")}</Badge>;
  if (status === "expiring")
    return <Badge variant="secondary" className="text-orange-600 bg-orange-50 border-orange-200">{t("financeConfig.expiring")}</Badge>;
  return <Badge className="bg-green-600 hover:bg-green-700 text-white">{t("financeConfig.active")}</Badge>;
}

function VoucherTab({ perm }: { perm: ConfigTabPerm }) {
  const { lang, t } = useLanguage();
  const { toast } = useToast();
  const [addOpen, setAddOpen] = useState(false);
  const [editingVoucher, setEditingVoucher] = useState<FinanceVoucher | null>(null);
  const [viewUsagesVoucher, setViewUsagesVoucher] = useState<FinanceVoucher | null>(null);
  const [usagesPage, setUsagesPage] = useState(1);
  const [usagesLimit, setUsagesLimit] = useState<20 | 30 | 50>(20);
  const [usagesSearchInput, setUsagesSearchInput] = useState("");
  const [usagesSearch, setUsagesSearch] = useState("");
  const [usagesStatus, setUsagesStatus] = useState<"all" | "used" | "unused">("all");
  const [searchTerm, setSearchTerm] = useState("");
  const [selectedAudienceStudents, setSelectedAudienceStudents] = useState<Array<{
    id: string;
    fullName: string;
    code: string;
    phone: string | null;
  }>>([]);
  const [listSearch, setListSearch] = useState("");
  const [form, setForm] = useState({
    code: "",
    name: "",
    audience: "all" as "all" | "specific" | "birthday",
    birthdayMode: "exact" as "exact" | "month",
    startDate: "",
    endDate: "",
    value: "",
    valueType: "percent" as "percent" | "vnd",
    quantityMode: "unlimited" as "unlimited" | "limited",
    quantity: "",
    usageLimit: "once" as "once" | "multiple",
  });

  const resetForm = () => {
    setForm({
      code: "",
      name: "",
      audience: "all",
      birthdayMode: "exact",
      startDate: "",
      endDate: "",
      value: "",
      valueType: "percent",
      quantityMode: "unlimited",
      quantity: "",
      usageLimit: "once",
    });
    setSearchTerm("");
    setSelectedAudienceStudents([]);
  };

  const openAddDialog = () => {
    setEditingVoucher(null);
    resetForm();
    setAddOpen(true);
  };

  const openEditDialog = (voucher: FinanceVoucher) => {
    setEditingVoucher(voucher);
    setForm({
      code: voucher.code,
      name: voucher.name,
      audience: voucher.audience as "all" | "specific" | "birthday",
      birthdayMode: (voucher.birthdayMode ?? "exact") as "exact" | "month",
      startDate: voucher.startDate ?? "",
      endDate: voucher.endDate ?? "",
      value: String(Number(voucher.valueAmount)),
      valueType: voucher.valueType as "percent" | "vnd",
      quantityMode: voucher.quantity == null ? "unlimited" : "limited",
      quantity: voucher.quantity != null ? String(voucher.quantity) : "",
      usageLimit: voucher.usageLimit as "once" | "multiple",
    });
    setSelectedAudienceStudents([]);
    setSearchTerm("");
    setAddOpen(true);
  };

  const { data: vouchers = [], isLoading } = useQuery<FinanceVoucher[]>({
    queryKey: ["/api/finance/vouchers", listSearch],
    queryFn: () => fetch(`/api/finance/vouchers${listSearch.trim() ? `?search=${encodeURIComponent(listSearch.trim())}` : ""}`, {
      credentials: "include",
    }).then(r => r.json()),
    staleTime: STATIC_STALE_TIME,
  });

  const { data: audienceSearchData, isFetching: isSearchingAudience } = useQuery<{
    students: Array<{
      id: string;
      fullName: string;
      code: string;
      phone: string | null;
    }>;
  }>({
    queryKey: ["/api/students", "voucher-audience", searchTerm.trim()],
    queryFn: () => fetch(
      `/api/students?minimal=true&limit=20&searchTerm=${encodeURIComponent(searchTerm.trim())}`,
      { credentials: "include" },
    ).then(async response => {
      if (!response.ok) throw new Error(t("financeConfig.audienceSearchError"));
      return response.json();
    }),
    enabled: addOpen && form.audience === "specific" && searchTerm.trim().length > 0,
    staleTime: 30_000,
  });

  const audienceSearchResults = audienceSearchData?.students ?? [];
  const selectedAudienceIds = new Set(selectedAudienceStudents.map(student => student.id));

  // Load audience students when editing a "specific" voucher
  const { data: editAudienceStudents } = useQuery<Array<{ id: string; fullName: string; code: string; phone: string | null }>>({
    queryKey: ["/api/finance/vouchers/audience-students", editingVoucher?.id],
    queryFn: () => fetch(`/api/finance/vouchers/${editingVoucher!.id}/audience-students`, { credentials: "include" }).then(r => r.json()),
    enabled: !!editingVoucher && editingVoucher.audience === "specific",
    staleTime: 0,
  });

  useEffect(() => {
    if (editAudienceStudents) setSelectedAudienceStudents(editAudienceStudents);
  }, [editAudienceStudents]);

  // Usages modal query
  const { data: usagesData, isLoading: usagesLoading } = useQuery<{
    data: Array<{ studentId: string; studentName: string; studentCode: string; usedAt: string | null; invoiceId: string | null }>;
    total: number;
    voucher: FinanceVoucher | null;
  }>({
    queryKey: ["/api/finance/vouchers/usages", viewUsagesVoucher?.id, usagesPage, usagesLimit, usagesSearch, usagesStatus],
    queryFn: () => fetch(
      `/api/finance/vouchers/${viewUsagesVoucher!.id}/usages?page=${usagesPage}&limit=${usagesLimit}&search=${encodeURIComponent(usagesSearch)}&status=${usagesStatus}`,
      { credentials: "include" },
    ).then(r => r.json()),
    enabled: !!viewUsagesVoucher,
    staleTime: 30_000,
  });

  const createMutation = useMutation({
    mutationFn: (data: Record<string, unknown>) => apiRequest("POST", "/api/finance/vouchers", data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/finance/vouchers"] });
      setAddOpen(false);
      resetForm();
      toast({ title: t("financeConfig.voucherAdded") });
    },
    onError: (error: any) => toast({
      title: t("financeConfig.voucherAddError"),
      description: error.message,
      variant: "destructive",
    }),
  });

  const updateMutation = useMutation({
    mutationFn: ({ id, data }: { id: string; data: Record<string, unknown> }) =>
      apiRequest("PATCH", `/api/finance/vouchers/${id}`, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/finance/vouchers"] });
      setAddOpen(false);
      setEditingVoucher(null);
      resetForm();
      toast({ title: t("financeConfig.voucherUpdated") });
    },
    onError: (error: any) => toast({
      title: t("financeConfig.voucherUpdateError"),
      description: error.message,
      variant: "destructive",
    }),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => apiRequest("DELETE", `/api/finance/vouchers/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/finance/vouchers"] });
      toast({ title: t("financeConfig.voucherDeleted") });
    },
    onError: (error: any) => toast({
      title: t("financeConfig.voucherDeleteError"),
      description: error.message,
      variant: "destructive",
    }),
  });

  const handleSave = () => {
    const valueAmount = Number(form.value);
    const quantity = form.quantityMode === "limited" ? Number(form.quantity) : null;
    if (!form.code.trim() || !form.name.trim() || !Number.isFinite(valueAmount) || valueAmount <= 0) {
      toast({
        title: t("financeConfig.missingInformation"),
        description: t("financeConfig.invalidVoucherDescription"),
        variant: "destructive",
      });
      return;
    }
    if (form.valueType === "percent" && valueAmount > 100) {
      toast({
        title: t("financeConfig.invalidValue"),
        description: t("financeConfig.percentVoucherLimit"),
        variant: "destructive",
      });
      return;
    }
    if (form.quantityMode === "limited" && (!Number.isInteger(quantity) || quantity! < 1)) {
      toast({
        title: t("financeConfig.invalidQuantity"),
        description: t("financeConfig.quantityPositive"),
        variant: "destructive",
      });
      return;
    }
    if (form.audience === "specific" && selectedAudienceStudents.length === 0) {
      toast({
        title: t("financeConfig.noAudienceSelected"),
        description: t("financeConfig.selectAtLeastOneStudent"),
        variant: "destructive",
      });
      return;
    }
    const payload = {
      code: form.code.trim().toUpperCase(),
      name: form.name.trim(),
      audience: form.audience,
      birthdayMode: form.audience === "birthday" ? form.birthdayMode : null,
      audienceStudentIds: form.audience === "specific"
        ? selectedAudienceStudents.map(student => student.id)
        : null,
      startDate: form.startDate || null,
      endDate: form.endDate || null,
      valueAmount: String(valueAmount),
      valueType: form.valueType,
      quantity,
      usageLimit: form.usageLimit,
    };
    if (editingVoucher) {
      updateMutation.mutate({ id: editingVoucher.id, data: payload });
    } else {
      createMutation.mutate(payload);
    }
  };

  const formatValue = (voucher: FinanceVoucher) =>
    `${Number(voucher.valueAmount).toLocaleString(lang === "en" ? "en-US" : "vi-VN")}${voucher.valueType === "percent" ? "%" : ` ${t("financeConfig.currency")}`}`;

  const formatAudience = (voucher: FinanceVoucher) => {
    if (voucher.audience === "birthday") {
      return voucher.birthdayMode === "month" ? t("financeConfig.birthdayMonth") : t("financeConfig.birthdayExact");
    }
    if (voucher.audience === "specific") return t("financeConfig.specificAudience");
    return t("financeConfig.allStudents");
  };

  return (
    <Card className="flex min-h-[400px] flex-col overflow-hidden">
      <CardHeader className="border-b">
        <div className="flex items-center justify-between">
          <CardTitle className="text-base flex items-center gap-2">
            <Tag className="h-4 w-4 text-purple-600" />
            {t("financeConfig.voucherTitle")}
          </CardTitle>
          <div className="flex items-center gap-2">
            <Input
              className="h-8 w-44"
              placeholder={t("financeConfig.searchVoucher")}
              value={listSearch}
              onChange={e => setListSearch(e.target.value)}
              data-testid="input-search-voucher"
            />
            {perm.canAdd && (
              <Button size="sm" onClick={openAddDialog} data-testid="button-open-add-voucher">
                <Plus className="h-4 w-4 mr-1" />
                {t("financeConfig.addNew")}
              </Button>
            )}
          </div>
        </div>
      </CardHeader>
      <CardContent className="flex-1 overflow-y-auto p-0">
        {isLoading ? (
          <div className="flex items-center justify-center py-12">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        ) : vouchers.length === 0 ? (
          <div className="flex min-h-[260px] flex-col items-center justify-center gap-2 text-center text-muted-foreground">
            <Tag className="h-9 w-9 opacity-30" />
            <p className="text-sm">{t("financeConfig.noVoucherConfig")}</p>
          </div>
        ) : (
          <ul className="divide-y">
            {vouchers.map(voucher => (
              <li key={voucher.id} className="flex items-center justify-between gap-4 px-4 py-3 hover:bg-muted/40">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs font-semibold text-purple-700">{voucher.code}</span>
                    <VoucherStatusBadge voucher={voucher} />
                  </div>
                  <p className="truncate text-sm font-medium">{voucher.name}</p>
                  <p className="text-xs text-muted-foreground">
                    {formatAudience(voucher)} · {voucher.quantity == null ? t("financeConfig.unlimited") : `${voucher.quantity} ${t("financeConfig.uses")}`} ·
                    {" "}{voucher.usageLimit === "once" ? t("financeConfig.oncePerPerson") : t("financeConfig.multipleUses")}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-3">
                  <div className="text-right">
                    <p className="text-sm font-semibold text-emerald-700">{formatValue(voucher)}</p>
                    <p className="text-xs text-muted-foreground">
                      {voucher.startDate || t("financeConfig.unlimited")} → {voucher.endDate || t("financeConfig.unlimited")}
                    </p>
                  </div>
                  <div className="flex items-center gap-1">
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8 text-muted-foreground hover:text-blue-600"
                      onClick={() => {
                        setViewUsagesVoucher(voucher);
                        setUsagesPage(1);
                        setUsagesSearchInput("");
                        setUsagesSearch("");
                        setUsagesStatus("all");
                      }}
                      aria-label={t("financeConfig.viewVoucherStudents", { code: voucher.code })}
                    >
                      <Eye className="h-4 w-4" />
                    </Button>
                    {perm.canEdit && (
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8 text-muted-foreground hover:text-primary"
                        onClick={() => openEditDialog(voucher)}
                        aria-label={t("financeConfig.editVoucher", { code: voucher.code })}
                      >
                        <Pencil className="h-4 w-4" />
                      </Button>
                    )}
                    {perm.canDelete && (
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8 text-muted-foreground hover:text-red-600"
                        onClick={() => {
                          if (confirm(t("financeConfig.confirmDeleteVoucher", { code: voucher.code }))) deleteMutation.mutate(voucher.id);
                        }}
                        disabled={deleteMutation.isPending}
                        aria-label={t("financeConfig.deleteVoucher", { code: voucher.code })}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    )}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
      <Dialog open={addOpen} onOpenChange={(open) => { setAddOpen(open); if (!open) setEditingVoucher(null); }}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{editingVoucher ? `${t("financeConfig.editVoucherTitle")} · ${editingVoucher.code}` : t("financeConfig.addVoucher")}</DialogTitle>
          </DialogHeader>

          <div className="space-y-5 py-2">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label className="text-sm font-medium">
                  {t("financeConfig.voucherCode")} <span className="text-red-500">*</span>
                </label>
                <Input
                  placeholder={t("financeConfig.voucherCodePlaceholder")}
                  value={form.code}
                  onChange={e => setForm(current => ({ ...current, code: e.target.value }))}
                  data-testid="input-voucher-code"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-sm font-medium">
                  {t("financeConfig.voucherName")} <span className="text-red-500">*</span>
                </label>
                <Input
                  placeholder={t("financeConfig.voucherNamePlaceholder")}
                  value={form.name}
                  onChange={e => setForm(current => ({ ...current, name: e.target.value }))}
                  data-testid="input-voucher-name"
                />
              </div>
            </div>

            <div className="space-y-2">
              <label className="text-sm font-medium">{t("financeConfig.audience")}</label>
              <Select
                value={form.audience}
                onValueChange={value => setForm(current => ({
                  ...current,
                  audience: value as typeof current.audience,
                }))}
              >
                <SelectTrigger data-testid="select-voucher-audience">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{t("financeConfig.all")}</SelectItem>
                  <SelectItem value="specific">{t("financeConfig.specificAudience")}</SelectItem>
                  <SelectItem value="birthday">{t("financeConfig.birthday")}</SelectItem>
                </SelectContent>
              </Select>

              {form.audience === "specific" && (
                <div className="rounded-lg border bg-muted/20 p-3 space-y-3">
                  <div className="relative">
                    <Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
                    <Input
                      className="pl-9"
                      placeholder={t("financeConfig.searchAudience")}
                      value={searchTerm}
                      onChange={e => setSearchTerm(e.target.value)}
                      data-testid="input-voucher-customer-search"
                    />
                  </div>
                  {selectedAudienceStudents.length > 0 && (
                    <div className="flex flex-wrap gap-2">
                      {selectedAudienceStudents.map(student => (
                        <button
                          key={student.id}
                          type="button"
                          className="rounded-full bg-primary/10 px-3 py-1 text-left text-xs text-primary hover:bg-primary/20"
                          onClick={() => setSelectedAudienceStudents(current =>
                            current.filter(item => item.id !== student.id)
                          )}
                          aria-label={t("financeConfig.removeAudience", { name: student.fullName })}
                        >
                          {student.fullName} <span className="opacity-70">×</span>
                        </button>
                      ))}
                    </div>
                  )}
                  <div className="max-h-48 overflow-y-auto rounded-md border bg-background">
                    {!searchTerm.trim() ? (
                      <p className="px-3 py-5 text-center text-sm text-muted-foreground">
                        {t("financeConfig.audienceSearchHint")}
                      </p>
                    ) : isSearchingAudience ? (
                      <div className="flex items-center justify-center gap-2 px-3 py-5 text-sm text-muted-foreground">
                        <Loader2 className="h-4 w-4 animate-spin" />
                        {t("financeConfig.searching")}
                      </div>
                    ) : audienceSearchResults.length === 0 ? (
                      <p className="px-3 py-5 text-center text-sm text-muted-foreground">
                        {t("financeConfig.noStudentsFound")}
                      </p>
                    ) : (
                      <div className="divide-y">
                        {audienceSearchResults.map(student => {
                          const isSelected = selectedAudienceIds.has(student.id);
                          return (
                            <button
                              key={student.id}
                              type="button"
                              disabled={isSelected}
                              className={cn(
                                "flex w-full items-center justify-between gap-3 px-3 py-2 text-left transition-colors",
                                isSelected ? "cursor-default bg-primary/5" : "hover:bg-muted/50",
                              )}
                              onClick={() => {
                                if (!isSelected) {
                                  setSelectedAudienceStudents(current => [...current, student]);
                                }
                              }}
                            >
                              <span className="min-w-0">
                                <span className="block truncate text-sm font-medium">{student.fullName}</span>
                                <span className="block truncate text-xs text-muted-foreground">
                                  {student.code}{student.phone ? ` · ${student.phone}` : ""}
                                </span>
                              </span>
                              <span className="shrink-0 text-xs text-primary">
                                {isSelected ? t("financeConfig.selected") : t("financeConfig.select")}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {form.audience === "birthday" && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setForm(current => ({ ...current, birthdayMode: "exact" }))}
                    className={cn(
                      "rounded-md border px-3 py-2 text-left text-sm transition-colors",
                      form.birthdayMode === "exact"
                        ? "border-primary bg-primary/5 text-primary"
                        : "border-border hover:bg-muted/50"
                    )}
                    data-testid="button-voucher-birthday-exact"
                  >
                    <span className="font-medium block">{t("financeConfig.birthdayExactMode")}</span>
                    <span className="text-xs text-muted-foreground">{t("financeConfig.birthdayExactHint")}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setForm(current => ({ ...current, birthdayMode: "month" }))}
                    className={cn(
                      "rounded-md border px-3 py-2 text-left text-sm transition-colors",
                      form.birthdayMode === "month"
                        ? "border-primary bg-primary/5 text-primary"
                        : "border-border hover:bg-muted/50"
                    )}
                    data-testid="button-voucher-birthday-month"
                  >
                    <span className="font-medium block">{t("financeConfig.birthdayMonthMode")}</span>
                    <span className="text-xs text-muted-foreground">{t("financeConfig.birthdayMonthHint")}</span>
                  </button>
                </div>
              )}
            </div>

            <div className="space-y-2">
              <label className="text-sm font-medium">{t("financeConfig.validityPeriod")}</label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-xs text-muted-foreground">{t("financeConfig.fromDate")}</label>
                  <Input
                    type="date"
                    value={form.startDate}
                    onChange={e => setForm(current => ({ ...current, startDate: e.target.value }))}
                    data-testid="input-voucher-start-date"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs text-muted-foreground">{t("financeConfig.toDate")}</label>
                  <Input
                    type="date"
                    value={form.endDate}
                    onChange={e => setForm(current => ({ ...current, endDate: e.target.value }))}
                    data-testid="input-voucher-end-date"
                  />
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-2">
                <label className="text-sm font-medium">{t("financeConfig.value")}</label>
                <div className="flex gap-2">
                  <Input
                    type="number"
                    min="0"
                    placeholder={t("financeConfig.valuePlaceholder")}
                    value={form.value}
                    onChange={e => setForm(current => ({ ...current, value: e.target.value }))}
                    className="flex-1"
                    data-testid="input-voucher-value"
                  />
                  <Select
                    value={form.valueType}
                    onValueChange={value => setForm(current => ({
                      ...current,
                      valueType: value as typeof current.valueType,
                    }))}
                  >
                    <SelectTrigger className="w-24" data-testid="select-voucher-value-type">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="percent">%</SelectItem>
                      <SelectItem value="vnd">{t("financeConfig.currency")}</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="space-y-2">
                <label className="text-sm font-medium">{t("financeConfig.quantity")}</label>
                <div className="flex gap-2">
                  <Select
                    value={form.quantityMode}
                    onValueChange={value => setForm(current => ({
                      ...current,
                      quantityMode: value as typeof current.quantityMode,
                    }))}
                  >
                    <SelectTrigger className="flex-1" data-testid="select-voucher-quantity-mode">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="unlimited">{t("financeConfig.unlimited")}</SelectItem>
                      <SelectItem value="limited">{t("financeConfig.enterQuantity")}</SelectItem>
                    </SelectContent>
                  </Select>
                  {form.quantityMode === "limited" && (
                    <Input
                      type="number"
                      min="1"
                      placeholder={t("financeConfig.quantity")}
                      value={form.quantity}
                      onChange={e => setForm(current => ({ ...current, quantity: e.target.value }))}
                      className="w-32"
                      data-testid="input-voucher-quantity"
                    />
                  )}
                </div>
              </div>
            </div>

            <div className="space-y-2">
              <label className="text-sm font-medium">{t("financeConfig.usageLimit")}</label>
              <Select
                value={form.usageLimit}
                onValueChange={value => setForm(current => ({
                  ...current,
                  usageLimit: value as typeof current.usageLimit,
                }))}
              >
                <SelectTrigger data-testid="select-voucher-usage-limit">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="once">{t("financeConfig.oncePerPerson")}</SelectItem>
                  <SelectItem value="multiple">{t("financeConfig.multipleUses")}</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => { setAddOpen(false); setEditingVoucher(null); }}>
              {t("financeConfig.cancel")}
            </Button>
            <Button
              onClick={handleSave}
              disabled={(createMutation.isPending || updateMutation.isPending) || !form.code.trim() || !form.name.trim() || !form.value}
              data-testid="button-save-voucher"
            >
              {(createMutation.isPending || updateMutation.isPending)
                ? <Loader2 className="h-4 w-4 animate-spin" />
                : editingVoucher ? t("financeConfig.update") : t("financeConfig.save")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Usages modal */}
      <Dialog open={!!viewUsagesVoucher} onOpenChange={(open) => { if (!open) setViewUsagesVoucher(null); }}>
        <DialogContent className="max-w-3xl max-h-[90vh] flex flex-col">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Eye className="h-4 w-4 text-blue-600" />
              {t("financeConfig.voucherStudentsTitle")} {viewUsagesVoucher?.code}
              {viewUsagesVoucher && <VoucherStatusBadge voucher={viewUsagesVoucher} />}
            </DialogTitle>
          </DialogHeader>

          {/* Filters */}
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <div className="relative flex-1 min-w-[180px]">
              <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input
                className="pl-8 h-9"
                placeholder={t("financeConfig.searchStudent")}
                value={usagesSearchInput}
                onChange={e => setUsagesSearchInput(e.target.value)}
                onKeyDown={e => {
                  if (e.key === "Enter") { setUsagesSearch(usagesSearchInput); setUsagesPage(1); }
                }}
              />
            </div>
            <Button variant="secondary" size="sm" onClick={() => { setUsagesSearch(usagesSearchInput); setUsagesPage(1); }}>
              {t("financeConfig.search")}
            </Button>
            <Select value={usagesStatus} onValueChange={v => { setUsagesStatus(v as any); setUsagesPage(1); }}>
              <SelectTrigger className="h-9 w-44">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t("financeConfig.allStatuses")}</SelectItem>
                <SelectItem value="used">{t("financeConfig.used")}</SelectItem>
                <SelectItem value="unused">{t("financeConfig.unused")}</SelectItem>
              </SelectContent>
            </Select>
            <Select value={String(usagesLimit)} onValueChange={v => { setUsagesLimit(Number(v) as 20 | 30 | 50); setUsagesPage(1); }}>
              <SelectTrigger className="h-9 w-28">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="20">{t("financeConfig.perPage", { count: 20 })}</SelectItem>
                <SelectItem value="30">{t("financeConfig.perPage", { count: 30 })}</SelectItem>
                <SelectItem value="50">{t("financeConfig.perPage", { count: 50 })}</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {/* Table */}
          <div className="flex-1 overflow-y-auto rounded-md border mt-1">
            {usagesLoading ? (
              <div className="flex items-center justify-center py-10">
                <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
              </div>
            ) : !usagesData || usagesData.data.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-12 text-muted-foreground text-sm">
                <Eye className="h-8 w-8 opacity-20 mb-2" />
                {t("financeConfig.noStudentsFound")}
              </div>
            ) : (
              <table className="w-full text-sm">
                <thead className="bg-muted/50 sticky top-0">
                  <tr>
                    <th className="px-4 py-2.5 text-left font-medium text-muted-foreground">{t("financeConfig.nameCode")}</th>
                    <th className="px-4 py-2.5 text-left font-medium text-muted-foreground">{t("financeConfig.validityPeriod")}</th>
                    <th className="px-4 py-2.5 text-left font-medium text-muted-foreground">{t("financeConfig.usageStatus")}</th>
                    <th className="px-4 py-2.5 text-left font-medium text-muted-foreground">{t("financeConfig.voucherStatus")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {usagesData.data.map((row, i) => (
                    <tr key={`${row.studentId}-${i}`} className="hover:bg-muted/30">
                      <td className="px-4 py-2.5">
                        <span className="font-medium">{row.studentName}</span>
                        <span className="ml-1.5 text-xs text-muted-foreground">({row.studentCode})</span>
                      </td>
                      <td className="px-4 py-2.5 text-muted-foreground">
                        {row.usedAt
                          ? new Date(row.usedAt).toLocaleString(lang === "en" ? "en-US" : "vi-VN", { dateStyle: "short", timeStyle: "short" })
                          : "—"}
                      </td>
                      <td className="px-4 py-2.5">
                        {row.usedAt
                          ? <Badge className="bg-green-600 text-white text-xs">{t("financeConfig.used")}</Badge>
                          : <Badge variant="secondary" className="text-xs">{t("financeConfig.unused")}</Badge>}
                      </td>
                      <td className="px-4 py-2.5">
                        {viewUsagesVoucher && <VoucherStatusBadge voucher={viewUsagesVoucher} />}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          {/* Pagination */}
          {usagesData && usagesData.total > 0 && (
            <div className="flex items-center justify-between pt-2 text-sm text-muted-foreground">
              <span>
                {((usagesPage - 1) * usagesLimit) + 1}–{Math.min(usagesPage * usagesLimit, usagesData.total)} / {usagesData.total} {t("financeConfig.students")}
              </span>
              <div className="flex items-center gap-1">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={usagesPage <= 1}
                  onClick={() => setUsagesPage(p => p - 1)}
                >
                  ← {t("financeConfig.previous")}
                </Button>
                <span className="px-3 text-sm">
                  {t("financeConfig.page", { page: usagesPage, total: Math.ceil(usagesData.total / usagesLimit) })}
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={usagesPage >= Math.ceil(usagesData.total / usagesLimit)}
                  onClick={() => setUsagesPage(p => p + 1)}
                >
                  {t("financeConfig.next")} →
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </Card>
  );
}

// ==================== DEBT REMINDER TAB ====================

interface ReminderRule {
  id: string;
  days: string;
  time: string;
  cycle: "once" | "daily";
  enabled: boolean;
}

function makeRule(): ReminderRule {
  return { id: Math.random().toString(36).slice(2), days: "", time: "08:00", cycle: "once", enabled: false };
}

function ReminderRuleRow({
  rule,
  onChange,
  label,
  disabled = false,
}: {
  rule: ReminderRule;
  onChange: (r: ReminderRule) => void;
  label: string;
  disabled?: boolean;
}) {
  const { t } = useLanguage();
  return (
    <div className={cn("grid grid-cols-3 gap-4 p-4 rounded-lg border bg-background transition-opacity", disabled && "pointer-events-none opacity-50")}>
      {/* Số ngày */}
      <div className="space-y-1.5">
        <label className="text-xs font-medium text-muted-foreground">{label}</label>
        <div className="flex items-center gap-2">
          <Input
            type="number"
            min={1}
            max={365}
            placeholder={t("financeConfig.daysPlaceholder")}
            value={rule.days}
            onChange={e => onChange({ ...rule, days: e.target.value })}
            className="h-9 text-sm"
            disabled={disabled}
          />
          <span className="text-sm text-muted-foreground whitespace-nowrap">{t("financeConfig.days")}</span>
        </div>
      </div>

      {/* Giờ gửi */}
      <div className="space-y-1.5">
        <label className="text-xs font-medium text-muted-foreground flex items-center gap-1">
          <Clock className="h-3 w-3" />
          {t("financeConfig.sendTime")}
        </label>
        <Input
          type="time"
          value={rule.time}
          onChange={e => onChange({ ...rule, time: e.target.value })}
          className="h-9 text-sm"
          disabled={disabled}
        />
      </div>

      {/* Chu kỳ */}
      <div className="space-y-1.5">
        <label className="text-xs font-medium text-muted-foreground">{t("financeConfig.cycle")}</label>
        <Select value={rule.cycle} onValueChange={v => onChange({ ...rule, cycle: v as "once" | "daily" })} disabled={disabled}>
          <SelectTrigger className="h-9 text-sm">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="once">{t("financeConfig.once")}</SelectItem>
            <SelectItem value="daily">{t("financeConfig.daily")}</SelectItem>
          </SelectContent>
        </Select>
      </div>
    </div>
  );
}

function DebtReminderTab() {
  const { t } = useLanguage();
  const { toast } = useToast();

  const { data: savedConfig, isLoading } = useQuery<any>({
    queryKey: ["/api/notification/debt-reminder-config"],
    staleTime: STATIC_STALE_TIME,
  });

  const [beforeRule, setBeforeRule] = useState<ReminderRule>(() => makeRule());
  const [afterRule, setAfterRule] = useState<ReminderRule>(() => makeRule());
  const [initialised, setInitialised] = useState(false);

  // Khi config load xong từ server thì điền vào state
  useEffect(() => {
    if (savedConfig && !initialised) {
      if (savedConfig.before) {
        setBeforeRule({
          id: "before",
          days: String(savedConfig.before.days ?? ""),
          time: savedConfig.before.time ?? "08:00",
          cycle: savedConfig.before.cycle ?? "once",
          enabled: savedConfig.before.enabled ?? false,
        });
      }
      if (savedConfig.after) {
        setAfterRule({
          id: "after",
          days: String(savedConfig.after.days ?? ""),
          time: savedConfig.after.time ?? "08:00",
          cycle: savedConfig.after.cycle ?? "once",
          enabled: savedConfig.after.enabled ?? false,
        });
      }
      setInitialised(true);
    }
  }, [savedConfig, initialised]);

  const saveMutation = useMutation({
    mutationFn: () =>
      apiRequest("PUT", "/api/notification/debt-reminder-config", {
        before: {
          days: parseInt(beforeRule.days) || 0,
          time: beforeRule.time,
          cycle: beforeRule.cycle,
          enabled: beforeRule.enabled,
        },
        after: {
          days: parseInt(afterRule.days) || 1,
          time: afterRule.time,
          cycle: afterRule.cycle,
          enabled: afterRule.enabled,
        },
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/notification/debt-reminder-config"] });
      toast({ title: t("financeConfig.debtReminderSaved") });
    },
    onError: (e: any) =>
      toast({ title: t("financeConfig.error"), description: e.message, variant: "destructive" }),
  });

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
      </div>
    );
  }

  const handleSave = () => saveMutation.mutate();

  return (
    <div className="max-w-2xl space-y-6">

      {/* Nhắc trước khi đến hạn */}
      <Card className={beforeRule.enabled ? "" : "opacity-75"}>
        <CardHeader className="pb-3 border-b border-l-4 border-l-amber-500">
          <div className="flex items-center justify-between">
            <CardTitle className="text-base flex items-center gap-2">
              <Bell className="h-4 w-4 text-amber-500" />
              {t("financeConfig.beforeDueTitle")}
            </CardTitle>
            <div className="flex items-center gap-2">
              <span className="text-xs text-muted-foreground">
                {beforeRule.enabled ? t("financeConfig.enabled") : t("financeConfig.disabled")}
              </span>
              <Switch
                checked={beforeRule.enabled}
                onCheckedChange={v => setBeforeRule(r => ({ ...r, enabled: v }))}
              />
            </div>
          </div>
          <p className="text-xs text-muted-foreground pt-1">
            {t("financeConfig.beforeDueDescription")}
          </p>
        </CardHeader>
        <CardContent className="pt-4">
          <ReminderRuleRow
            rule={beforeRule}
            label={t("financeConfig.daysBeforeDue")}
            onChange={setBeforeRule}
            disabled={!beforeRule.enabled}
          />
        </CardContent>
      </Card>

      {/* Nhắc sau khi quá hạn */}
      <Card className={afterRule.enabled ? "" : "opacity-75"}>
        <CardHeader className="pb-3 border-b border-l-4 border-l-red-500">
          <div className="flex items-center justify-between">
            <CardTitle className="text-base flex items-center gap-2">
              <BellRing className="h-4 w-4 text-red-500" />
              {t("financeConfig.overdueTitle")}
            </CardTitle>
            <div className="flex items-center gap-2">
              <span className="text-xs text-muted-foreground">
                {afterRule.enabled ? t("financeConfig.enabled") : t("financeConfig.disabled")}
              </span>
              <Switch
                checked={afterRule.enabled}
                onCheckedChange={v => setAfterRule(r => ({ ...r, enabled: v }))}
              />
            </div>
          </div>
          <p className="text-xs text-muted-foreground pt-1">
            {t("financeConfig.overdueDescription")}
          </p>
        </CardHeader>
        <CardContent className="pt-4">
          <ReminderRuleRow
            rule={afterRule}
            label={t("financeConfig.daysAfterDue")}
            onChange={setAfterRule}
            disabled={!afterRule.enabled}
          />
        </CardContent>
      </Card>

      {/* Save */}
      <div className="flex justify-end">
        <Button onClick={handleSave} className="gap-2">
          <Save className="h-4 w-4" />
          {saveMutation.isPending ? t("financeConfig.saving") : t("financeConfig.saveConfig")}
        </Button>
      </div>
    </div>
  );
}

type FinanceFundRow = {
  id: string;
  locationId: string;
  groupId: string | null;
  locationName: string;
  code: string;
  name: string;
  isActive: boolean;
  balance: string;
  createdByName: string | null;
};

type FinanceFundGroupRow = {
  id: string;
  name: string;
  isSystem: boolean;
  sortOrder: number;
};

type FinanceFundForm = {
  locationId: string;
  groupId: string | null;
  code: string;
  name: string;
  isActive: boolean;
};

const emptyFundForm: FinanceFundForm = {
  locationId: "",
  groupId: null,
  code: "",
  name: "",
  isActive: true,
};

const UNGROUPED_FUNDS_ID = "__ungrouped__";

function FundsTab({ perm }: { perm: ConfigTabPerm }) {
  const { t } = useLanguage();
  const { toast } = useToast();
  const [fundDialogOpen, setFundDialogOpen] = useState(false);
  const [groupDialogOpen, setGroupDialogOpen] = useState(false);
  const [editingFund, setEditingFund] = useState<FinanceFundRow | null>(null);
  const [editingGroup, setEditingGroup] = useState<FinanceFundGroupRow | null>(null);
  const [form, setForm] = useState<FinanceFundForm>(emptyFundForm);
  const [groupName, setGroupName] = useState("");
  const [selectedGroupId, setSelectedGroupId] = useState("");
  const canAdd = perm.canAdd;
  const canEdit = perm.canEdit;
  const canDelete = perm.canDelete;

  const { data: funds = [], isLoading } = useQuery<FinanceFundRow[]>({
    queryKey: ["/api/finance/funds"],
  });
  const { data: groups = [], isLoading: groupsLoading } = useQuery<FinanceFundGroupRow[]>({
    queryKey: ["/api/finance/fund-groups"],
  });
  const { data: locations = [] } = useQuery<Location[]>({
    queryKey: ["/api/locations"],
  });

  useEffect(() => {
    if (!selectedGroupId && groups.length) setSelectedGroupId(groups[0].id);
    if (selectedGroupId && selectedGroupId !== UNGROUPED_FUNDS_ID
      && groups.length && !groups.some(group => group.id === selectedGroupId)) {
      setSelectedGroupId(groups[0].id);
    }
  }, [groups, selectedGroupId]);

  const closeFundDialog = (force = false) => {
    if (!force && (createMutation.isPending || updateMutation.isPending)) return;
    setFundDialogOpen(false);
    setEditingFund(null);
    setForm(emptyFundForm);
  };

  const closeGroupDialog = (force = false) => {
    if (!force && (createGroupMutation.isPending || updateGroupMutation.isPending)) return;
    setGroupDialogOpen(false);
    setEditingGroup(null);
    setGroupName("");
  };

  const createMutation = useMutation({
    mutationFn: (data: FinanceFundForm) => apiRequest("POST", "/api/finance/funds", data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/finance/funds"] });
      closeFundDialog(true);
      toast({ title: t("financeConfig.fundAdded") });
    },
    onError: (error: any) => toast({
      title: t("financeConfig.error"),
      description: error.message,
      variant: "destructive",
    }),
  });

  const updateMutation = useMutation({
    mutationFn: ({ id, data }: { id: string; data: FinanceFundForm }) =>
      apiRequest("PUT", `/api/finance/funds/${id}`, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/finance/funds"] });
      closeFundDialog(true);
      toast({ title: t("financeConfig.fundUpdated") });
    },
    onError: (error: any) => toast({
      title: t("financeConfig.error"),
      description: error.message,
      variant: "destructive",
    }),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => apiRequest("DELETE", `/api/finance/funds/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/finance/funds"] });
      toast({ title: t("financeConfig.fundDeleted") });
    },
    onError: (error: any) => toast({
      title: t("financeConfig.error"),
      description: error.message,
      variant: "destructive",
    }),
  });

  const createGroupMutation = useMutation({
    mutationFn: async (name: string): Promise<FinanceFundGroupRow> => {
      const response = await apiRequest("POST", "/api/finance/fund-groups", { name });
      return response.json();
    },
    onSuccess: (group: FinanceFundGroupRow) => {
      queryClient.invalidateQueries({ queryKey: ["/api/finance/fund-groups"] });
      setSelectedGroupId(group.id);
      closeGroupDialog(true);
      toast({ title: t("financeConfig.fundGroupAdded") });
    },
    onError: (error: any) => toast({
      title: t("financeConfig.error"),
      description: error.message,
      variant: "destructive",
    }),
  });

  const updateGroupMutation = useMutation({
    mutationFn: ({ id, name }: { id: string; name: string }) =>
      apiRequest("PUT", `/api/finance/fund-groups/${id}`, { name }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/finance/fund-groups"] });
      closeGroupDialog(true);
      toast({ title: t("financeConfig.fundGroupUpdated") });
    },
    onError: (error: any) => toast({
      title: t("financeConfig.error"),
      description: error.message,
      variant: "destructive",
    }),
  });

  const deleteGroupMutation = useMutation({
    mutationFn: (id: string) => apiRequest("DELETE", `/api/finance/fund-groups/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/finance/fund-groups"] });
      setSelectedGroupId(groups[0]?.id ?? "");
      toast({ title: t("financeConfig.fundGroupDeleted") });
    },
    onError: (error: any) => toast({
      title: t("financeConfig.error"),
      description: error.message,
      variant: "destructive",
    }),
  });

  const selectedGroup = groups.find(group => group.id === selectedGroupId) ?? null;
  const ungroupedFunds = funds.filter(fund => !fund.groupId);
  const visibleFunds = funds
    .filter(fund => selectedGroupId === UNGROUPED_FUNDS_ID
      ? !fund.groupId
      : Boolean(selectedGroupId && fund.groupId === selectedGroupId))
    .sort((a, b) => a.locationName.localeCompare(b.locationName, "vi") || a.code.localeCompare(b.code, "vi"));
  const isSavingFund = createMutation.isPending || updateMutation.isPending;
  const isSavingGroup = createGroupMutation.isPending || updateGroupMutation.isPending;
  const canSaveFund = Boolean(
    form.locationId
    && (form.groupId || (editingFund && !editingFund.groupId))
    && form.code.trim()
    && form.name.trim(),
  ) && !isSavingFund;
  const canSaveGroup = Boolean(groupName.trim()) && !isSavingGroup;

  const openCreateFund = () => {
    setEditingFund(null);
    setForm({
      ...emptyFundForm,
      locationId: locations[0]?.id ?? "",
      groupId: selectedGroup?.id ?? null,
    });
    setFundDialogOpen(true);
  };

  const openEdit = (fund: FinanceFundRow) => {
    setEditingFund(fund);
    setForm({
      locationId: fund.locationId,
      groupId: fund.groupId,
      code: fund.code,
      name: fund.name,
      isActive: fund.isActive,
    });
    setFundDialogOpen(true);
  };

  const openCreateGroup = () => {
    setEditingGroup(null);
    setGroupName("");
    setGroupDialogOpen(true);
  };

  const openEditGroup = (group: FinanceFundGroupRow) => {
    setEditingGroup(group);
    setGroupName(group.name);
    setGroupDialogOpen(true);
  };

  const handleSave = () => {
    if (!canSaveFund) return;
    const payload = { ...form, code: form.code.trim(), name: form.name.trim() };
    if (editingFund) updateMutation.mutate({ id: editingFund.id, data: payload });
    else createMutation.mutate(payload);
  };

  const handleSaveGroup = () => {
    if (!canSaveGroup) return;
    if (editingGroup) updateGroupMutation.mutate({ id: editingGroup.id, name: groupName.trim() });
    else createGroupMutation.mutate(groupName.trim());
  };

  return (
    <div className="grid gap-4 lg:grid-cols-[280px_minmax(0,1fr)]">
      <Card className="h-fit">
        <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-3">
          <CardTitle className="text-base">{t("financeConfig.fundGroups")}</CardTitle>
          {canAdd && (
            <Button size="sm" variant="outline" onClick={openCreateGroup} data-testid="button-add-fund-group">
              <FolderPlus className="mr-1 h-4 w-4" />
              {t("financeConfig.addFundGroup")}
            </Button>
          )}
        </CardHeader>
        <CardContent className="space-y-1 px-3">
          {groupsLoading ? (
            <div className="flex justify-center py-8"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
          ) : (
            <>
              {groups.map(group => {
                const childCount = funds.filter(fund => fund.groupId === group.id).length;
                const isSelected = selectedGroupId === group.id;
                return (
                  <div
                    key={group.id}
                    className={cn(
                      "group flex items-center gap-1 rounded-md border border-transparent px-2 py-2",
                      isSelected ? "border-primary/20 bg-primary/5" : "hover:bg-muted/60",
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => setSelectedGroupId(group.id)}
                      className="flex min-w-0 flex-1 items-center gap-2 text-left"
                      aria-current={isSelected ? "true" : undefined}
                      data-testid={`button-select-fund-group-${group.id}`}
                    >
                      <Folder className={cn("h-4 w-4 shrink-0", isSelected ? "text-primary" : "text-muted-foreground")} />
                      <span className="min-w-0 flex-1 truncate text-sm font-medium">{group.name}</span>
                      <Badge variant="secondary" className="shrink-0">{childCount}</Badge>
                    </button>
                    {!group.isSystem && canEdit && (
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7 shrink-0"
                        aria-label={t("financeConfig.editFundGroup", { name: group.name })}
                        onClick={() => openEditGroup(group)}
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </Button>
                    )}
                    {!group.isSystem && canDelete && (
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7 shrink-0 hover:text-destructive"
                        aria-label={t("financeConfig.deleteFundGroup", { name: group.name })}
                        onClick={() => {
                          if (window.confirm(t("financeConfig.confirmDeleteFundGroup", { name: group.name }))) {
                            deleteGroupMutation.mutate(group.id);
                          }
                        }}
                        disabled={deleteGroupMutation.isPending}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    )}
                  </div>
                );
              })}
              {ungroupedFunds.length > 0 && (
                <button
                  type="button"
                  onClick={() => setSelectedGroupId(UNGROUPED_FUNDS_ID)}
                  className={cn(
                    "flex w-full items-center gap-2 rounded-md border px-2 py-2 text-left",
                    selectedGroupId === UNGROUPED_FUNDS_ID
                      ? "border-primary/20 bg-primary/5"
                      : "border-transparent hover:bg-muted/60",
                  )}
                >
                  <Folder className="h-4 w-4 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate text-sm font-medium">{t("financeConfig.ungroupedFunds")}</span>
                  <Badge variant="secondary">{ungroupedFunds.length}</Badge>
                </button>
              )}
            </>
          )}
        </CardContent>
      </Card>

      <Card className="min-w-0">
        <CardHeader className="flex flex-row items-center justify-between gap-3 space-y-0 pb-3">
          <div className="min-w-0">
            <CardTitle className="truncate text-base">
              {selectedGroup?.name ?? (selectedGroupId === UNGROUPED_FUNDS_ID
                ? t("financeConfig.ungroupedFunds")
                : t("financeConfig.selectFundGroup"))}
            </CardTitle>
            <p className="mt-1 text-sm text-muted-foreground">
              {t("financeConfig.fundCount", { count: visibleFunds.length })}
            </p>
          </div>
          {canAdd && selectedGroup && (
            <Button size="sm" onClick={openCreateFund} data-testid="button-add-child-fund">
              <Plus className="mr-1 h-4 w-4" />
              {t("financeConfig.addChildFund")}
            </Button>
          )}
        </CardHeader>
        <CardContent>
          {isLoading || groupsLoading ? (
            <div className="flex justify-center py-12"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
          ) : !selectedGroupId ? (
            <div className="py-12 text-center text-sm text-muted-foreground">{t("financeConfig.selectFundGroup")}</div>
          ) : visibleFunds.length === 0 ? (
            <div className="rounded-md border border-dashed py-12 text-center">
              <Folder className="mx-auto mb-2 h-8 w-8 text-muted-foreground/50" />
              <p className="text-sm text-muted-foreground">{t("financeConfig.noChildFunds")}</p>
              {canAdd && selectedGroup && (
                <Button className="mt-3" size="sm" onClick={openCreateFund}>
                  <Plus className="mr-1 h-4 w-4" />
                  {t("financeConfig.addChildFund")}
                </Button>
              )}
            </div>
          ) : (
            <div className="overflow-x-auto rounded-md border">
              <table className="w-full min-w-[900px] text-sm">
                <thead className="bg-muted/50 text-left">
                  <tr>
                    <th className="w-14 px-3 py-3 text-center font-medium">#</th>
                    <th className="px-3 py-3 font-medium">{t("financeConfig.fundCode")}</th>
                    <th className="px-3 py-3 font-medium">{t("financeConfig.fundName")}</th>
                    <th className="px-3 py-3 font-medium">{t("financeConfig.location")}</th>
                    <th className="px-3 py-3 text-right font-medium">{t("financeConfig.fundBalance")}</th>
                    <th className="px-3 py-3 font-medium">{t("financeConfig.status")}</th>
                    <th className="px-3 py-3 font-medium">{t("financeConfig.createdBy")}</th>
                    <th className="px-3 py-3 text-right font-medium">{t("financeConfig.management")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {visibleFunds.map((fund, index) => (
                    <tr key={fund.id} className="hover:bg-muted/30" data-testid={`finance-fund-row-${fund.id}`}>
                      <td className="px-3 py-3 text-center font-mono text-muted-foreground">{index + 1}</td>
                      <td className="px-3 py-3 font-mono">{fund.code}</td>
                      <td className="px-3 py-3 font-medium">{fund.name}</td>
                      <td className="px-3 py-3">{fund.locationName}</td>
                      <td className="px-3 py-3 text-right tabular-nums">
                        {Number(fund.balance || 0).toLocaleString("vi-VN")} ₫
                      </td>
                      <td className="px-3 py-3">
                        <Badge className={fund.isActive
                          ? "bg-green-100 text-green-700 hover:bg-green-100"
                          : "bg-muted text-muted-foreground hover:bg-muted"}>
                          {fund.isActive ? t("financeConfig.active") : t("financeConfig.inactive")}
                        </Badge>
                      </td>
                      <td className="px-3 py-3 text-muted-foreground">{fund.createdByName || "—"}</td>
                      <td className="px-3 py-3">
                        <div className="flex justify-end gap-1">
                          {canEdit && (
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8"
                              aria-label={t("financeConfig.editFund", { code: fund.code })}
                              onClick={() => openEdit(fund)}
                              data-testid={`button-edit-finance-fund-${fund.id}`}
                            >
                              <Pencil className="h-4 w-4" />
                            </Button>
                          )}
                          {canDelete && (
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8 hover:text-destructive"
                              aria-label={t("financeConfig.deleteFund", { code: fund.code })}
                              onClick={() => {
                                if (window.confirm(t("financeConfig.confirmDeleteFund", { code: fund.code }))) {
                                  deleteMutation.mutate(fund.id);
                                }
                              }}
                              disabled={deleteMutation.isPending}
                              data-testid={`button-delete-finance-fund-${fund.id}`}
                            >
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      <Dialog open={fundDialogOpen} onOpenChange={(open) => { if (!open) closeFundDialog(); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{editingFund ? t("financeConfig.editFundTitle") : t("financeConfig.addChildFund")}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="space-y-1.5">
              <label className="text-sm font-medium">{t("financeConfig.fundGroup")}</label>
              <Select
                value={form.groupId ?? "__none__"}
                onValueChange={(groupId) => setForm(current => ({
                  ...current,
                  groupId: groupId === "__none__" ? null : groupId,
                }))}
                disabled={groupsLoading || (!editingFund && Boolean(selectedGroup))}
              >
                <SelectTrigger data-testid="select-finance-fund-group">
                  <SelectValue placeholder={t("financeConfig.selectFundGroup")} />
                </SelectTrigger>
                <SelectContent>
                  {editingFund && !editingFund.groupId && (
                    <SelectItem value="__none__">{t("financeConfig.noFundGroup")}</SelectItem>
                  )}
                  {groups.map(group => <SelectItem key={group.id} value={group.id}>{group.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <label className="text-sm font-medium">
                {t("financeConfig.location")} <span className="text-destructive">*</span>
              </label>
              <Select
                value={form.locationId}
                onValueChange={(locationId) => setForm(current => ({ ...current, locationId }))}
              >
                <SelectTrigger data-testid="select-finance-fund-location"><SelectValue placeholder={t("financeConfig.selectLocation")} /></SelectTrigger>
                <SelectContent>
                  {locations.map(location => (
                    <SelectItem key={location.id} value={location.id}>{location.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <label className="text-sm font-medium">
                {t("financeConfig.fundCode")} <span className="text-destructive">*</span>
              </label>
              <Input
                value={form.code}
                onChange={event => setForm(current => ({ ...current, code: event.target.value }))}
                maxLength={80}
                data-testid="input-finance-fund-code"
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-sm font-medium">
                {t("financeConfig.fundName")} <span className="text-destructive">*</span>
              </label>
              <Input
                value={form.name}
                onChange={event => setForm(current => ({ ...current, name: event.target.value }))}
                maxLength={255}
                data-testid="input-finance-fund-name"
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-sm font-medium">{t("financeConfig.status")}</label>
              <Select
                value={form.isActive ? "active" : "inactive"}
                onValueChange={value => setForm(current => ({ ...current, isActive: value === "active" }))}
              >
                <SelectTrigger data-testid="select-finance-fund-status"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="active">{t("financeConfig.active")}</SelectItem>
                  <SelectItem value="inactive">{t("financeConfig.inactive")}</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => closeFundDialog()} disabled={isSavingFund}>{t("financeConfig.cancel")}</Button>
            <Button onClick={handleSave} disabled={!canSaveFund} data-testid="button-save-finance-fund">
              {isSavingFund ? t("financeConfig.saving") : t("financeConfig.save")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={groupDialogOpen} onOpenChange={open => { if (!open) closeGroupDialog(); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{editingGroup ? t("financeConfig.editFundGroupTitle") : t("financeConfig.addFundGroupTitle")}</DialogTitle>
          </DialogHeader>
          <div className="space-y-1.5 py-2">
            <label className="text-sm font-medium">
              {t("financeConfig.fundGroupName")} <span className="text-destructive">*</span>
            </label>
            <Input
              autoFocus
              value={groupName}
              onChange={event => setGroupName(event.target.value)}
              maxLength={255}
              data-testid="input-finance-fund-group-name"
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => closeGroupDialog()} disabled={isSavingGroup}>{t("financeConfig.cancel")}</Button>
            <Button onClick={handleSaveGroup} disabled={!canSaveGroup} data-testid="button-save-fund-group">
              {isSavingGroup ? t("financeConfig.saving") : t("financeConfig.save")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
