import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Boxes, PackageCheck, Plus } from "lucide-react";
import { DashboardLayout } from "@/components/layout/DashboardLayout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useToast } from "@/hooks/use-toast";
import { OrganizationSectionNav } from "./OrganizationSectionNav";

type PricingCategory = "shared" | "module" | "incident";
type BillingType = "one_time" | "monthly" | "annual";
type PricingRecord = {
  id: string;
  category: PricingCategory;
  code: string;
  name: string;
  price: string;
  billingType: BillingType;
  notes: string | null;
  createdAt: string;
};
type PricingListResponse = {
  records: PricingRecord[];
  permissions: { canCreate: boolean };
};
type PricingForm = {
  code: string;
  name: string;
  price: string;
  billingType: BillingType;
  notes: string;
};
const emptyForm: PricingForm = { code: "", name: "", price: "", billingType: "one_time", notes: "" };
const categoryLabel: Record<PricingCategory, string> = {
  shared: "gói dịch vụ chung",
  module: "module lẻ",
  incident: "dịch vụ phát sinh",
};
const inputClass = "h-10 rounded-lg border-slate-200 bg-slate-50/70 text-sm focus-visible:bg-white";
const currencyFormatter = new Intl.NumberFormat("vi-VN", {
  style: "currency",
  currency: "VND",
  maximumFractionDigits: 2,
});

async function readError(response: Response) {
  const body = await response.json().catch(() => null);
  return body?.message || "Không thể xử lý yêu cầu.";
}

function PricingCategoryPanel({
  category,
  title,
  description,
  addLabel,
  icon: Icon,
}: {
  category: PricingCategory;
  title: string;
  description: string;
  addLabel: string;
  icon: typeof PackageCheck;
}) {
  const [dialogOpen, setDialogOpen] = useState(false);
  const [form, setForm] = useState<PricingForm>(emptyForm);
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const queryKey = ["/api/organization-pricing", category];
  const itemLabel = categoryLabel[category];

  const listQuery = useQuery<PricingListResponse>({
    queryKey,
    queryFn: async () => {
      const response = await fetch(`/api/organization-pricing?category=${category}`, { credentials: "include" });
      if (!response.ok) throw new Error(await readError(response));
      return response.json();
    },
  });

  const createMutation = useMutation({
    mutationFn: async (payload: PricingForm) => {
      const response = await fetch("/api/organization-pricing", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...payload,
          category,
          price: Number(payload.price),
          notes: payload.notes.trim() || null,
        }),
      });
      if (!response.ok) throw new Error(await readError(response));
      return response.json() as Promise<PricingRecord>;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/organization-pricing"] });
      setDialogOpen(false);
      setForm(emptyForm);
      toast({ title: "Đã lưu", description: `Đã thêm ${itemLabel}.` });
    },
    onError: (error) => toast({
      title: "Không lưu được",
      description: error instanceof Error ? error.message : "Vui lòng thử lại.",
      variant: "destructive",
    }),
  });

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!form.code.trim() || !form.name.trim() || form.price === "" || !Number.isFinite(Number(form.price)) || Number(form.price) < 0) {
      toast({ title: "Kiểm tra thông tin", description: "Nhập mã, tên và giá tiền hợp lệ.", variant: "destructive" });
      return;
    }
    createMutation.mutate(form);
  };

  return (
    <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
      <div className="flex flex-col gap-4 border-b border-slate-100 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-sm font-semibold text-slate-800">{title}</h2>
          <p className="mt-1 text-xs text-slate-500">{description}</p>
        </div>
        <Button
          className="h-9 shrink-0 rounded-lg"
          disabled={!listQuery.data?.permissions.canCreate}
          onClick={() => {
            setForm(emptyForm);
            setDialogOpen(true);
          }}
        >
          <Plus className="mr-2 h-4 w-4" />
          {addLabel}
        </Button>
      </div>

      <div className="p-4 sm:p-5">
        {listQuery.isLoading ? (
          <p className="py-12 text-center text-sm text-slate-500">Đang tải danh mục...</p>
        ) : listQuery.isError ? (
          <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
            {listQuery.error instanceof Error ? listQuery.error.message : "Không thể tải danh mục."}
          </div>
        ) : !listQuery.data ? (
          <p className="py-12 text-center text-sm text-slate-500">Chưa có dữ liệu danh mục.</p>
        ) : listQuery.data.records.length === 0 ? (
          <div className="flex min-h-[220px] flex-col items-center justify-center px-5 py-10 text-center">
            <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-xl border border-slate-200 bg-slate-50 text-slate-500">
              <Icon className="h-5 w-5" />
            </div>
            <h3 className="text-sm font-semibold text-slate-800">Chưa có cấu hình</h3>
              <p className="mt-1 max-w-md text-sm text-slate-500">
               Thêm mục đầu tiên vào danh mục {itemLabel}.
            </p>
          </div>
        ) : (
          <Table containerClassName="w-full">
            <TableHeader>
              <TableRow className="bg-slate-50/80">
                <TableHead className="whitespace-nowrap">Mã</TableHead>
                <TableHead>Tên</TableHead>
                <TableHead className="whitespace-nowrap text-right">Giá tiền</TableHead>
                <TableHead className="whitespace-nowrap">Loại</TableHead>
                <TableHead>Ghi chú</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {listQuery.data.records.map((record) => (
                <TableRow key={record.id}>
                  <TableCell className="whitespace-nowrap font-medium text-slate-800">{record.code}</TableCell>
                  <TableCell className="min-w-[180px] font-medium">{record.name}</TableCell>
                  <TableCell className="whitespace-nowrap text-right font-semibold tabular-nums">
                    {currencyFormatter.format(Number(record.price))}
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    {record.billingType === "annual" ? "Hàng năm" : record.billingType === "monthly" ? "Hàng tháng" : "1 lần"}
                  </TableCell>
                  <TableCell className="min-w-[180px] max-w-[360px] whitespace-normal text-slate-600">
                    {record.notes || "—"}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        {!listQuery.isLoading && !listQuery.isError && !listQuery.data?.permissions.canCreate && (
          <p className="mt-3 text-xs text-slate-500">Tài khoản hiện tại chưa có quyền thêm cấu hình bảng giá.</p>
        )}
      </div>

      <Dialog open={dialogOpen} onOpenChange={(open) => {
        setDialogOpen(open);
        if (!open) setForm(emptyForm);
      }}>
        <DialogContent className="max-w-lg rounded-2xl">
          <DialogHeader>
            <DialogTitle>Thêm {itemLabel}</DialogTitle>
            <DialogDescription>
              {category === "incident"
                ? "Ví dụ: thêm dung lượng, thêm người dùng hoặc dịch vụ phát sinh khác."
                : "Thông tin sẽ được lưu riêng trong danh mục bảng giá tổ chức."}
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={onSubmit} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor={`pricing-code-${category}`}>Mã <span className="text-rose-600">*</span></Label>
              <Input id={`pricing-code-${category}`} className={inputClass} maxLength={100} required value={form.code}
                onChange={(event) => setForm({ ...form, code: event.target.value })} placeholder="Ví dụ: GOI-01" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`pricing-name-${category}`}>Tên <span className="text-rose-600">*</span></Label>
              <Input id={`pricing-name-${category}`} className={inputClass} maxLength={255} required value={form.name}
                onChange={(event) => setForm({ ...form, name: event.target.value })}
                placeholder={category === "incident" ? "Ví dụ: Thêm dung lượng, Thêm user" : "Tên gói dịch vụ hoặc module"} />
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor={`pricing-price-${category}`}>Giá tiền (VND) <span className="text-rose-600">*</span></Label>
                <Input id={`pricing-price-${category}`} className={inputClass} type="number" min="0" step="0.01" required
                  value={form.price} onChange={(event) => setForm({ ...form, price: event.target.value })} placeholder="0" />
              </div>
              <div className="space-y-1.5">
                <Label>Loại <span className="text-rose-600">*</span></Label>
                <Select value={form.billingType} onValueChange={(billingType: BillingType) => setForm({ ...form, billingType })}>
                  <SelectTrigger className={inputClass}><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="one_time">1 lần</SelectItem>
                    {category === "incident" && <SelectItem value="monthly">Hàng tháng</SelectItem>}
                    <SelectItem value="annual">Hàng năm</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`pricing-notes-${category}`}>Ghi chú</Label>
              <Textarea id={`pricing-notes-${category}`} maxLength={5000} rows={3} value={form.notes}
                onChange={(event) => setForm({ ...form, notes: event.target.value })} placeholder="Thông tin bổ sung (không bắt buộc)" />
            </div>
            <DialogFooter className="pt-2">
              <Button type="button" variant="outline" onClick={() => setDialogOpen(false)}>Hủy</Button>
              <Button type="submit" disabled={createMutation.isPending}>
                {createMutation.isPending ? "Đang lưu..." : "Lưu"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </section>
  );
}

export function OrganizationPricingConfigPage() {
  const [activeTab, setActiveTab] = useState("shared");

  return (
    <DashboardLayout>
      <div className="mx-auto w-full max-w-[1600px]">
        <header className="mb-5">
          <div className="mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.12em] text-sky-700">
            <Boxes className="h-4 w-4" />
            Quan hệ tổ chức
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 md:text-[28px]">
            Cấu hình Bảng giá
          </h1>
          <p className="mt-1.5 max-w-2xl text-sm text-slate-500">
            Quản lý gói dịch vụ chung, module lẻ và dịch vụ phát sinh dành cho Trung tâm/Doanh nghiệp.
          </p>
        </header>

        <OrganizationSectionNav active="pricing" />

        <Tabs value={activeTab} onValueChange={setActiveTab} className="space-y-4">
          <TabsList className="h-auto w-full justify-start gap-1 overflow-x-auto rounded-lg border border-slate-200 bg-white p-1 sm:w-fit">
            <TabsTrigger value="shared" className="min-h-9 rounded-md px-4 text-sm">
              Gói dịch vụ chung
            </TabsTrigger>
            <TabsTrigger value="modules" className="min-h-9 rounded-md px-4 text-sm">
              Module lẻ
            </TabsTrigger>
            <TabsTrigger value="incident" className="min-h-9 rounded-md px-4 text-sm">
              Dịch vụ phát sinh
            </TabsTrigger>
          </TabsList>

          <TabsContent value="shared">
            <PricingCategoryPanel
              category="shared"
              title="Gói dịch vụ chung"
              description="Các gói dịch vụ áp dụng theo nhóm tính năng chung."
              addLabel="Thêm gói dịch vụ chung"
              icon={PackageCheck}
            />
          </TabsContent>
          <TabsContent value="modules">
            <PricingCategoryPanel
              category="module"
              title="Module lẻ"
              description="Các module được cấu hình và quản lý độc lập."
              addLabel="Thêm module lẻ"
              icon={Boxes}
            />
          </TabsContent>
          <TabsContent value="incident">
            <PricingCategoryPanel
              category="incident"
              title="Dịch vụ phát sinh"
              description="Các khoản bổ sung như dung lượng, thêm người dùng hoặc dịch vụ khác."
              addLabel="Thêm dịch vụ"
              icon={Boxes}
            />
          </TabsContent>
        </Tabs>
      </div>
    </DashboardLayout>
  );
}
