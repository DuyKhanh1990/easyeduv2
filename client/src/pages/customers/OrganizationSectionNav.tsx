import { Building2, Tags } from "lucide-react";
import { Link } from "wouter";
import { cn } from "@/lib/utils";

type OrganizationSectionNavProps = {
  active: "organizations" | "pricing";
};

const sectionLinks = [
  { id: "organizations", label: "Danh sách tổ chức", href: "/customers/organizations", icon: Building2 },
  { id: "pricing", label: "Cấu hình Bảng giá", href: "/customers/organizations/pricing", icon: Tags },
] as const;

export function OrganizationSectionNav({ active }: OrganizationSectionNavProps) {
  return (
    <nav aria-label="Khu vực tổ chức" className="mb-5 overflow-x-auto border-b border-slate-200">
      <div className="flex min-w-max gap-1">
        {sectionLinks.map(({ id, label, href, icon: Icon }) => (
          <Link
            key={id}
            href={href}
            aria-current={active === id ? "page" : undefined}
            className={cn(
              "inline-flex items-center gap-2 border-b-2 px-4 py-3 text-sm font-semibold transition-colors",
              active === id
                ? "border-sky-700 text-sky-800"
                : "border-transparent text-slate-500 hover:border-slate-300 hover:text-slate-800",
            )}
          >
            <Icon className="h-4 w-4" />
            {label}
          </Link>
        ))}
      </div>
    </nav>
  );
}
