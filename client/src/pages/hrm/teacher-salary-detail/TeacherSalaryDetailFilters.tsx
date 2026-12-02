import { Filter, Search, Send } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { MultiSelect } from "@/components/ui/multi-select";
import type { TeacherSalaryDetailRow } from "@/hooks/use-teacher-salary";
import type { TeacherSalaryPackage } from "@/hooks/use-teacher-salary-packages";

type Props = {
  rows: TeacherSalaryDetailRow[];
  filterLocation: string[];
  setFilterLocation: (v: string[]) => void;
  filterTeacher: string[];
  setFilterTeacher: (v: string[]) => void;
  filterPackage: string[];
  setFilterPackage: (v: string[]) => void;
  searchText: string;
  setSearchText: (v: string) => void;
  packages: TeacherSalaryPackage[];
  selectedCount: number;
  onPublish: () => void;
  isPublishing: boolean;
};

export function TeacherSalaryDetailFilters({
  rows,
  filterLocation,
  setFilterLocation,
  filterTeacher,
  setFilterTeacher,
  filterPackage,
  setFilterPackage,
  searchText,
  setSearchText,
  packages,
  selectedCount,
  onPublish,
  isPublishing,
}: Props) {
  const uniqueTeachers = Array.from(
    new Map(rows.map((r) => [r.teacherId, { id: r.teacherId, name: r.teacherName }])).values()
  ).sort((a, b) => a.name.localeCompare(b.name, "vi"));
  const uniqueLocations = Array.from(
    new Map(rows.map((r) => [r.locationId, { id: r.locationId, name: r.locationName }])).values()
  ).sort((a, b) => a.name.localeCompare(b.name, "vi"));
  const packageOptions = packages
    .map((pkg) => ({ value: pkg.id, label: pkg.name }))
    .sort((a, b) => a.label.localeCompare(b.label, "vi"));

  return (
    <div className="border-b border-slate-200 dark:border-gray-800 px-5 py-2 bg-white dark:bg-gray-950 shrink-0">
      <div className="flex items-center gap-2 flex-wrap">
        <div className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
          <Filter className="h-3.5 w-3.5" />
          <span className="font-semibold uppercase tracking-wide">Lọc:</span>
        </div>

        <MultiSelect
          options={uniqueLocations.map((location) => ({ value: location.id, label: location.name }))}
          defaultValue={filterLocation}
          onValueChange={setFilterLocation}
          placeholder="Tất cả cơ sở"
          searchPlaceholder="Tìm cơ sở..."
          maxCount={Math.max(uniqueLocations.length, 1)}
          modalPopover
          className="w-[240px] min-w-0 max-w-full shrink-0 min-h-11 h-auto items-start bg-slate-50 dark:bg-gray-900 text-xs"
          data-testid="filter-location"
        />

        <MultiSelect
          options={uniqueTeachers.map((teacher) => ({ value: teacher.id, label: teacher.name }))}
          defaultValue={filterTeacher}
          onValueChange={setFilterTeacher}
          placeholder="Tất cả giáo viên"
          searchPlaceholder="Tìm giáo viên..."
          maxCount={Math.max(uniqueTeachers.length, 1)}
          modalPopover
          className="w-[440px] min-w-0 max-w-full shrink-0 min-h-11 h-auto items-start bg-slate-50 dark:bg-gray-900 text-xs"
          data-testid="filter-teacher"
        />

        <MultiSelect
          options={packageOptions}
          defaultValue={filterPackage}
          onValueChange={setFilterPackage}
          placeholder="Tất cả gói lương"
          searchPlaceholder="Tìm gói lương..."
          maxCount={Math.max(packageOptions.length, 1)}
          modalPopover
          className="w-[480px] min-w-0 max-w-full shrink-0 min-h-11 h-auto items-start bg-slate-50 dark:bg-gray-900 text-xs"
          data-testid="filter-salary-package"
        />

        <div className="relative ml-auto flex items-center gap-2">
          <div className="relative">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-400 pointer-events-none" />
            <Input
              className="h-8 pl-8 w-[200px] text-xs bg-slate-50 dark:bg-gray-900 border-slate-200 dark:border-gray-700 hover:border-indigo-300 focus:border-indigo-400 transition-colors"
              placeholder="Tìm giáo viên..."
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              data-testid="input-search-teacher"
            />
          </div>
          <Button
            size="sm"
            className="h-8 gap-1.5 text-xs bg-indigo-600 hover:bg-indigo-700 text-white shadow-sm disabled:opacity-40 transition-colors"
            disabled={selectedCount === 0 || isPublishing}
            onClick={onPublish}
            data-testid="button-publish-rows"
          >
            <Send className="h-3.5 w-3.5" />
            Công bố{selectedCount > 0 ? ` (${selectedCount})` : ""}
          </Button>
        </div>
      </div>
    </div>
  );
}
