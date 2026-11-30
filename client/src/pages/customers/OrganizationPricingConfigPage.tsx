import { useState } from "react";
import { Boxes, PackageCheck, Plus } from "lucide-react";
import { DashboardLayout } from "@/components/layout/DashboardLayout";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { OrganizationSectionNav } from "./OrganizationSectionNav";

function PricingCategoryPanel({
  title,
  description,
  addLabel,
  icon: Icon,
}: {
  title: string;
  description: string;
  addLabel: string;
  icon: typeof PackageCheck;
}) {
  return (
    <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
      <div className="flex flex-col gap-4 border-b border-slate-100 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-sm font-semibold text-slate-800">{title}</h2>
          <p className="mt-1 text-xs text-slate-500">{description}</p>
        </div>
        <Button disabled className="h-9 shrink-0 rounded-lg">
          <Plus className="mr-2 h-4 w-4" />
          {addLabel}
        </Button>
      </div>
      <div className="flex min-h-[260px] flex-col items-center justify-center px-5 py-10 text-center">
        <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-xl border border-slate-200 bg-slate-50 text-slate-500">
          <Icon className="h-5 w-5" />
        </div>
        <h3 className="text-sm font-semibold text-slate-800">Chưa có cấu hình</h3>
        <p className="mt-1 max-w-md text-sm text-slate-500">
          Khu vực này đã được tách riêng. Nghiệp vụ thêm mới sẽ được bổ sung sau.
        </p>
      </div>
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
            Quản lý riêng gói dịch vụ chung và module lẻ dành cho Trung tâm/Doanh nghiệp.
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
          </TabsList>

          <TabsContent value="shared">
            <PricingCategoryPanel
              title="Gói dịch vụ chung"
              description="Các gói dịch vụ áp dụng theo nhóm tính năng chung."
              addLabel="Thêm gói dịch vụ chung"
              icon={PackageCheck}
            />
          </TabsContent>
          <TabsContent value="modules">
            <PricingCategoryPanel
              title="Module lẻ"
              description="Các module được cấu hình và quản lý độc lập."
              addLabel="Thêm module lẻ"
              icon={Boxes}
            />
          </TabsContent>
        </Tabs>
      </div>
    </DashboardLayout>
  );
}
