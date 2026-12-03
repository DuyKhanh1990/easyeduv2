import { X } from "lucide-react";

export type FundTransactionFilters = {
  locationId: string;
  kind: string;
  fundId: string;
};

type FilterOption = {
  id: string;
  name: string;
  code?: string;
};

export function FundTransactionFilterDrawer({
  open,
  value,
  locations,
  funds,
  onChange,
  onApply,
  onReset,
  onClose,
}: {
  open: boolean;
  value: FundTransactionFilters;
  locations: FilterOption[];
  funds: FilterOption[];
  onChange: (value: FundTransactionFilters) => void;
  onApply: () => void;
  onReset: () => void;
  onClose: () => void;
}) {
  if (!open) return null;

  const fieldClass = "h-9 w-full rounded border border-[#d9dce1] bg-white px-2.5 text-xs text-[#344052] outline-none focus:border-[#7c8bb8]";
  const fields: { label: string; value: string; key: keyof FundTransactionFilters; options: FilterOption[]; placeholder: string }[] = [
    { label: "Cơ sở", value: value.locationId, key: "locationId", options: locations, placeholder: "Tất cả cơ sở" },
    { label: "Loại phiếu", value: value.kind, key: "kind", options: [], placeholder: "Tất cả loại phiếu" },
    { label: "Quỹ", value: value.fundId, key: "fundId", options: funds, placeholder: "Tất cả quỹ" },
  ];

  return (
    <div className="fixed inset-0 z-[90] flex justify-end bg-[#18202e]/45" onMouseDown={(event) => {
      if (event.target === event.currentTarget) onClose();
    }}>
      <aside
        role="dialog"
        aria-modal="true"
        aria-labelledby="fund-filter-title"
        className="flex h-full w-[min(360px,92vw)] flex-col bg-[#fffefa] shadow-[-12px_0_36px_rgba(20,28,40,0.18)]"
      >
        <div className="flex h-12 items-center justify-between border-b border-[#e5e6e8] px-4">
          <h2 id="fund-filter-title" className="text-sm font-bold text-[#343d4a]">Bộ lọc</h2>
          <button type="button" aria-label="Đóng bộ lọc" onClick={onClose} className="rounded p-1.5 text-[#757e8a] hover:bg-[#f1f2f3]">
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="flex-1 space-y-3 overflow-auto p-4">
          {fields.map((field) => (
            <label key={field.key} className="block">
              <span className="sr-only">{field.label}</span>
              {field.key === "kind" ? (
                <select
                  aria-label={field.label}
                  value={value.kind}
                  onChange={(event) => onChange({ ...value, kind: event.target.value })}
                  className={fieldClass}
                >
                  <option value="">{field.placeholder}</option>
                  <option value="Nhập quỹ">Nhập quỹ</option>
                  <option value="Xuất quỹ">Xuất quỹ</option>
                  <option value="Chuyển quỹ">Chuyển quỹ</option>
                </select>
              ) : (
                <select
                  aria-label={field.label}
                  value={field.value}
                  onChange={(event) => onChange({ ...value, [field.key]: event.target.value })}
                  className={fieldClass}
                >
                  <option value="">{field.placeholder}</option>
                  {field.options.map((option) => (
                    <option key={option.id} value={option.id}>
                      {option.code ? `${option.code} - ${option.name}` : option.name}
                    </option>
                  ))}
                </select>
              )}
            </label>
          ))}
        </div>
        <div className="flex gap-2 border-t border-[#e5e6e8] p-4">
          <button
            type="button"
            onClick={onReset}
            className="h-9 flex-1 rounded bg-[#eeeeee] px-3 text-xs font-semibold text-[#505967] hover:bg-[#e1e2e3]"
          >
            Đặt lại
          </button>
          <button
            type="button"
            onClick={onApply}
            className="h-9 flex-1 rounded bg-[#465bb0] px-3 text-xs font-semibold text-white hover:bg-[#394d9d]"
          >
            Áp dụng
          </button>
        </div>
      </aside>
    </div>
  );
}
