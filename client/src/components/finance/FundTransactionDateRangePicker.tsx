import { useEffect, useState } from "react";
import { format } from "date-fns";
import { vi } from "date-fns/locale";
import { CalendarDays, ChevronDown } from "lucide-react";
import type { DateRange } from "react-day-picker";
import { Calendar } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { getTodayVietnamDate } from "@/types/invoice-types";

type Preset = {
  key: string;
  label: string;
  getRange: (today: Date) => DateRange | undefined;
};

const cloneDate = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate());
const startOfWeek = (date: Date) => {
  const start = cloneDate(date);
  start.setDate(start.getDate() - (start.getDay() === 0 ? 6 : start.getDay() - 1));
  return start;
};

const presets: Preset[] = [
  {
    key: "yesterday",
    label: "Ngày hôm qua",
    getRange: (today) => {
      const yesterday = cloneDate(today);
      yesterday.setDate(yesterday.getDate() - 1);
      return { from: yesterday, to: yesterday };
    },
  },
  {
    key: "last-7-days",
    label: "7 ngày gần nhất",
    getRange: (today) => {
      const from = cloneDate(today);
      from.setDate(from.getDate() - 6);
      return { from, to: cloneDate(today) };
    },
  },
  {
    key: "last-28-days",
    label: "28 ngày gần nhất",
    getRange: (today) => {
      const from = cloneDate(today);
      from.setDate(from.getDate() - 27);
      return { from, to: cloneDate(today) };
    },
  },
  {
    key: "this-week",
    label: "Tuần này",
    getRange: (today) => {
      const from = startOfWeek(today);
      const to = cloneDate(from);
      to.setDate(to.getDate() + 6);
      return { from, to };
    },
  },
  {
    key: "this-month",
    label: "Tháng này",
    getRange: (today) => ({
      from: new Date(today.getFullYear(), today.getMonth(), 1),
      to: new Date(today.getFullYear(), today.getMonth() + 1, 0),
    }),
  },
  {
    key: "this-year",
    label: "Năm nay",
    getRange: (today) => ({
      from: new Date(today.getFullYear(), 0, 1),
      to: new Date(today.getFullYear(), 11, 31),
    }),
  },
  {
    key: "last-week",
    label: "Tuần trước",
    getRange: (today) => {
      const to = startOfWeek(today);
      to.setDate(to.getDate() - 1);
      const from = cloneDate(to);
      from.setDate(from.getDate() - 6);
      return { from, to };
    },
  },
  {
    key: "last-month",
    label: "Tháng trước",
    getRange: (today) => ({
      from: new Date(today.getFullYear(), today.getMonth() - 1, 1),
      to: new Date(today.getFullYear(), today.getMonth(), 0),
    }),
  },
  { key: "all-time", label: "Toàn thời gian", getRange: () => undefined },
];

function formatDate(date?: Date) {
  return date ? format(date, "dd/MM/yyyy", { locale: vi }) : "";
}

export function FundTransactionDateRangePicker({
  value,
  onChange,
}: {
  value?: DateRange;
  onChange: (range?: DateRange) => void;
}) {
  const [open, setOpen] = useState(false);
  const [draftRange, setDraftRange] = useState<DateRange | undefined>();
  const [activePreset, setActivePreset] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setDraftRange(value ? { from: value.from, to: value.to } : undefined);
      setActivePreset(null);
    }
  }, [open, value?.from, value?.to]);

  const label = value?.from
    ? `${formatDate(value.from)}${value.to ? ` - ${formatDate(value.to)}` : ""}`
    : "Tất cả thời gian";

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label="Chọn khoảng thời gian"
          className="inline-flex h-8 items-center gap-1.5 rounded px-2 text-[11px] font-semibold uppercase tracking-[0.04em] text-[#4c5870] hover:bg-[#f3f4f5]"
        >
          <CalendarDays className="h-3.5 w-3.5 text-[#7e8794]" />
          {label}
          <ChevronDown className="h-3 w-3 text-[#818894]" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        sideOffset={6}
        className="w-[calc(100vw-24px)] max-w-[900px] p-0"
      >
        <div className="flex max-h-[min(620px,80vh)] overflow-auto">
          <div className="w-36 shrink-0 border-r py-2 sm:w-48">
            {presets.map((preset) => (
              <button
                key={preset.key}
                type="button"
                onClick={() => {
                  setDraftRange(preset.getRange(getTodayVietnamDate()));
                  setActivePreset(preset.key);
                }}
                className={`w-full px-3 py-2 text-left text-xs font-medium transition-colors sm:px-4 sm:text-sm ${
                  activePreset === preset.key
                    ? "bg-[#495eb2] text-white"
                    : "text-[#3d4654] hover:bg-[#f1f2f4]"
                }`}
              >
                {preset.label}
              </button>
            ))}
          </div>
          <div className="flex min-w-0 flex-1 flex-col p-2 sm:p-4">
            <Calendar
              mode="range"
              selected={draftRange}
              onSelect={(range) => {
                setDraftRange(range);
                setActivePreset(null);
              }}
              numberOfMonths={2}
              showOutsideDays={false}
              defaultMonth={draftRange?.from ?? getTodayVietnamDate()}
              locale={vi}
              className="mx-auto"
            />
            <div className="mt-auto border-t pt-3">
              <p className="mb-2 text-[10px] text-[#808895]">Ngày được hiển thị theo giờ Thái Lan.</p>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  className="h-8 min-w-24 rounded bg-[#eeeeee] px-4 text-[11px] font-semibold text-[#4e5662] hover:bg-[#e1e2e3]"
                >
                  Hủy
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onChange(draftRange);
                    setOpen(false);
                  }}
                  className="h-8 min-w-32 rounded bg-[#465bb0] px-4 text-[11px] font-semibold text-white hover:bg-[#394d9d]"
                >
                  Cập nhật
                </button>
              </div>
            </div>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}
