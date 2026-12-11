import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { vi } from "date-fns/locale";
import {
  BarChart3,
  BookOpen,
  CalendarDays,
  CheckCircle2,
  ClipboardList,
  Circle,
  CircleDot,
  Clock3,
  Copy,
  Eye,
  Filter,
  MapPin,
  Pencil,
  Plus,
  Search,
  Trash2,
  UserRound,
  Users,
  X,
} from "lucide-react";
import { DashboardLayout } from "@/components/layout/DashboardLayout";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useMyPermissions } from "@/hooks/use-my-permissions";
import { apiRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import {
  SCORE_CONVERSION_ASSESSMENTS_PERMISSION,
  SCORE_CONVERSION_CONFIG_PERMISSION,
  SCORE_SHEET_TEMPLATE_PERMISSION,
} from "@shared/score-conversion-permissions";
import { SearchableMultiSelect } from "@/components/ui/searchable-multi-select";
import type {
  ScoreConversionTemplate,
  ScoreConversionTemplateInput,
  ScoreConversionTypeKey,
} from "@shared/score-conversion";
import type {
  ScoreSheetTemplate,
  ScoreSheetTemplateInput,
} from "@shared/score-sheet-template";
import {
  resolveScoreSheetAssessmentLifecycleStatus,
  resolveScoreSheetAssessmentDeadlineStatus,
  resolveScoreSheetAssessmentStatus,
  type ScoreSheetAssessmentDeadlineStatus,
  type ScoreSheetAssessmentStatus,
} from "@shared/score-sheet-assessment-status";
import { ScoreConversionTemplateDialog } from "./score-conversion/ScoreConversionTemplateDialog";
import { ScoreSheetTemplateDialog } from "./score-conversion/ScoreSheetTemplateDialog";
import {
  StaffScoreSheetAssessmentStudentsDialog,
  type StaffAssignedScoreSheetAssessment,
} from "@/components/education/StaffScoreSheetAssessmentStudentsDialog";
import { StaffScoreSheetAssessmentScoreDialog } from "@/components/education/StaffScoreSheetAssessmentScoreDialog";
import { ScoreSheetConversionSelector } from "@/components/education/ScoreSheetConversionSelector";
import {
  createScoreConversionTemplateCopy,
  SCORE_CONVERSION_TYPES,
} from "./score-conversion/score-conversion-presets";
import {
  keepLatestResultPerStudent,
  matchesStudentPassStatus,
  type StudentPassStatus,
} from "./score-conversion/student-results";

const TEMPLATE_ENDPOINT = "/api/score-conversion-templates";
const TEMPLATE_QUERY_KEY = [TEMPLATE_ENDPOINT];
const SCORE_SHEET_TEMPLATE_ENDPOINT = "/api/score-sheet-templates";
const SCORE_SHEET_TEMPLATE_QUERY_KEY = [`${SCORE_SHEET_TEMPLATE_ENDPOINT}?manage=1`];
const TEMPLATE_USAGE_ENDPOINT = "/api/score-template-usage?manage=1";
const TEMPLATE_USAGE_QUERY_KEY = [TEMPLATE_USAGE_ENDPOINT];
const ASSIGNED_SCORE_SHEET_ASSESSMENT_ENDPOINT = "/api/score-sheet-assessments/assigned";
const ASSIGNED_SCORE_SHEET_ASSESSMENT_QUERY_KEY = [ASSIGNED_SCORE_SHEET_ASSESSMENT_ENDPOINT];
const ASSIGNED_SCORE_SHEET_STUDENTS_ENDPOINT = "/api/score-sheet-assessments/assigned/students";

type ScoreTemplateUsage = {
  scoreSheetTemplateIdsInUse: string[];
  scoreConversionTemplateIdsInUse: string[];
  scoreSheetTemplateIdsWithPublishedScores: string[];
  scoreConversionTemplateIdsWithPublishedScores: string[];
};

type PendingTemplateDelete =
  | { kind: "conversion"; id: string; name: string }
  | { kind: "scoreSheet"; id: string; name: string };

type PendingStudentRemoval = {
  sessionId: string;
  studentId: string;
  studentName: string;
};

type PendingAssessmentRemoval = {
  sessionId: string;
  label: string;
};

type ScoreConversionViewMode = "assessments" | "students";
const SCORE_CONVERSION_VIEW_MODE_STORAGE_KEY = "score-conversion-view-mode";

function readSavedScoreConversionViewMode(): ScoreConversionViewMode {
  try {
    if (typeof window === "undefined") return "assessments";
    return window.localStorage.getItem(SCORE_CONVERSION_VIEW_MODE_STORAGE_KEY) === "students"
      ? "students"
      : "assessments";
  } catch {
    return "assessments";
  }
}

type ScoreConversionStudentResult = {
  sessionId: string;
  classId: string;
  classCode: string;
  className: string;
  locationId?: string | null;
  locationName?: string | null;
  teacherNames?: string | null;
  sessionIndex: number | null;
  examDate: string;
  assessmentId: string;
  assessmentCode: string | null;
  assessmentName: string | null;
  templateName: string | null;
  scoreDeadlineAt: string | null;
  attemptCount: number;
  scoringPolicy: "highest" | "latest";
  hasConversion: boolean;
  published: boolean;
  studentId: string;
  studentCode: string;
  studentName: string;
  attemptsTaken: number;
  attemptNumber: number | null;
  rawScore: number | null;
  convertedScore: number | null;
  gradeBandLabel: string | null;
  gradeBandColor: string | null;
  passStatus: "passed" | "failed" | null;
  inputComplete: boolean;
  individuallyPublished: boolean;
  hasPublishableScore: boolean;
  status: "not_entered" | "in_progress" | "complete";
};

type AssessmentStatusPresentation = {
  key: ScoreSheetAssessmentStatus;
  label: string;
  indicator: string;
  className: string;
}

type AssessmentStatusFilter = "all" | ScoreSheetAssessmentStatus;

const ASSESSMENT_STATUS_PRESENTATION: Record<
  ScoreSheetAssessmentStatus,
  AssessmentStatusPresentation
> = {
  not_started: {
    key: "not_started",
    label: "Chưa thi",
    indicator: "🟣",
    className: "border-violet-200 bg-violet-50 text-violet-700 dark:border-violet-900 dark:bg-violet-950/30 dark:text-violet-300",
  },
  in_progress: {
    key: "in_progress",
    label: "Đang thi",
    indicator: "🟢",
    className: "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-300",
  },
  processing: {
    key: "processing",
    label: "Đang xử lý",
    indicator: "🟠",
    className: "border-orange-200 bg-orange-50 text-orange-800 dark:border-orange-900 dark:bg-orange-950/30 dark:text-orange-300",
  },
  completed: {
    key: "completed",
    label: "Hoàn thành",
    indicator: "✅",
    className: "border-green-800 bg-green-800 text-white dark:border-green-700 dark:bg-green-700 dark:text-white",
  },
};

const ASSESSMENT_FILTER_COLORS: Record<
  ScoreSheetAssessmentStatus,
  { dot: string; idle: string; active: string }
> = {
  not_started: {
    dot: "bg-violet-500",
    idle: "border-violet-300 text-violet-700 hover:bg-violet-50 dark:border-violet-800 dark:text-violet-300 dark:hover:bg-violet-950/40",
    active: "border-violet-600 bg-violet-600 text-white hover:bg-violet-700",
  },
  in_progress: {
    dot: "bg-emerald-500",
    idle: "border-emerald-300 text-emerald-700 hover:bg-emerald-50 dark:border-emerald-800 dark:text-emerald-300 dark:hover:bg-emerald-950/40",
    active: "border-emerald-600 bg-emerald-600 text-white hover:bg-emerald-700",
  },
  processing: {
    dot: "bg-orange-500",
    idle: "border-orange-300 text-orange-800 hover:bg-orange-50 dark:border-orange-800 dark:text-orange-300 dark:hover:bg-orange-950/40",
    active: "border-orange-600 bg-orange-600 text-white hover:bg-orange-700",
  },
  completed: {
    dot: "bg-green-800",
    idle: "border-green-700 text-green-800 hover:bg-green-50 dark:border-green-700 dark:text-green-300 dark:hover:bg-green-950/40",
    active: "border-green-800 bg-green-800 text-white hover:bg-green-900",
  },
};

const ASSESSMENT_DEADLINE_STATUS_PRESENTATION: Record<
  ScoreSheetAssessmentDeadlineStatus,
  { label: string; className: string }
> = {
  within_deadline: {
    label: "Trong hạn",
    className: "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-300",
  },
  overdue: {
    label: "Quá hạn",
    className: "border-red-200 bg-red-50 text-red-700 dark:border-red-900 dark:bg-red-950/30 dark:text-red-300",
  },
};

function formatAssessmentDate(value: string | null | undefined): string {
  if (!value) return "—";
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  return match ? `${match[3]}/${match[2]}/${match[1]}` : "—";
}

function formatAssessmentDeadline(value: string | null | undefined): string {
  if (!value) return "—";
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
  return match ? `${match[3]}/${match[2]}/${match[1]} ${match[4]}:${match[5]}` : "—";
}

function formatScoreValue(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 2 }).format(value);
}

function getBangkokWallClockMs(date: Date): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Bangkok",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value])) as Record<string, string>;
  return Date.UTC(
    Number(values.year),
    Number(values.month) - 1,
    Number(values.day),
    Number(values.hour),
    Number(values.minute),
  );
}

function getAssessmentStatus(
  assessment: StaffAssignedScoreSheetAssessment,
  nowWallClockMs: number,
): AssessmentStatusPresentation | null {
  const status = resolveScoreSheetAssessmentStatus(assessment, nowWallClockMs);
  return status ? ASSESSMENT_STATUS_PRESENTATION[status] : null;
}

function getAssessmentLifecycleStatus(
  assessment: StaffAssignedScoreSheetAssessment,
  nowWallClockMs: number,
): AssessmentStatusPresentation | null {
  const status = resolveScoreSheetAssessmentLifecycleStatus(assessment, nowWallClockMs);
  return status ? ASSESSMENT_STATUS_PRESENTATION[status] : null;
}

function getCompletedStudentCount(
  assessment: Pick<StaffAssignedScoreSheetAssessment, "completedStudentCount" | "studentCount">,
): number {
  return Math.max(0, Math.min(assessment.completedStudentCount, assessment.studentCount));
}

function formatDateLabel(value: string): string {
  try {
    return format(new Date(value), "EEEE, dd/MM/yyyy", { locale: vi });
  } catch {
    return value;
  }
}

function getClassLabel(assessment: StaffAssignedScoreSheetAssessment): string {
  return assessment.className || assessment.classCode;
}

function getScoreSheetTemplateLabel(assessment: StaffAssignedScoreSheetAssessment): string {
  return assessment.templateName || "Bảng điểm chưa đặt tên";
}

function createScoreSheetTemplateCopy(
  template: ScoreSheetTemplate,
  existingTemplates: ScoreSheetTemplate[],
): ScoreSheetTemplate {
  const usedCodes = new Set(existingTemplates.map((item) => item.code.trim().toLocaleUpperCase()));
  const usedNames = new Set(existingTemplates.map((item) => item.name.trim().toLocaleLowerCase("vi")));

  let copyNumber = 1;
  let code = "";
  let name = "";
  while (true) {
    const codeSuffix = copyNumber === 1 ? "-COPY" : `-COPY-${copyNumber}`;
    const nameSuffix = copyNumber === 1 ? " (Bản sao)" : ` (Bản sao ${copyNumber})`;
    code = `${template.code.trim().slice(0, 40 - codeSuffix.length)}${codeSuffix}`;
    name = `${template.name.trim().slice(0, 120 - nameSuffix.length)}${nameSuffix}`;
    if (!usedCodes.has(code.toLocaleUpperCase()) && !usedNames.has(name.toLocaleLowerCase("vi"))) break;
    copyNumber += 1;
  }

  const now = new Date().toISOString();
  return {
    ...template,
    id: crypto.randomUUID(),
    code,
    name,
    skills: template.skills.map((skill) => ({
      ...skill,
      id: crypto.randomUUID(),
      parts: skill.parts.map((part) => ({ ...part, id: crypto.randomUUID() })),
      partFormula: skill.partFormula ? { ...skill.partFormula } : skill.partFormula,
    })),
    overallRule: template.overallRule ? { ...template.overallRule } : undefined,
    gradeBands: template.gradeBands?.map((band) => ({ ...band, id: crypto.randomUUID() })),
    passThreshold: template.passThreshold ? { ...template.passThreshold } : undefined,
    evaluationCriteriaIds: [...(template.evaluationCriteriaIds ?? [])],
    createdAt: now,
    updatedAt: now,
  };
}

function getTeacherNameList(assessment: StaffAssignedScoreSheetAssessment): string[] {
  return (assessment.teacherNames ?? "")
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean);
}

export default function ScoreConversion() {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const { data: myPermissions } = useMyPermissions();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingTemplate, setEditingTemplate] = useState<ScoreConversionTemplate | null>(null);
  const [viewingConversionTemplate, setViewingConversionTemplate] = useState<ScoreConversionTemplate | null>(null);
  const [initialConversionTemplate, setInitialConversionTemplate] = useState<ScoreConversionTemplate | null>(null);
  const [scoreSheetDialogOpen, setScoreSheetDialogOpen] = useState(false);
  const [manualCreateOpen, setManualCreateOpen] = useState(false);
  const [editingScoreSheetTemplate, setEditingScoreSheetTemplate] = useState<ScoreSheetTemplate | null>(null);
  const [viewingScoreSheetTemplate, setViewingScoreSheetTemplate] = useState<ScoreSheetTemplate | null>(null);
  const [initialScoreSheetTemplate, setInitialScoreSheetTemplate] = useState<ScoreSheetTemplate | null>(null);
  const [pendingTemplateDelete, setPendingTemplateDelete] = useState<PendingTemplateDelete | null>(null);
  const [pendingStudentRemoval, setPendingStudentRemoval] = useState<PendingStudentRemoval | null>(null);
  const [pendingAssessmentRemoval, setPendingAssessmentRemoval] = useState<PendingAssessmentRemoval | null>(null);
  const [selectedAssessment, setSelectedAssessment] = useState<StaffAssignedScoreSheetAssessment | null>(null);
  const [studentDialogTarget, setStudentDialogTarget] = useState<{
    mode: "view" | "edit";
    assessment: StaffAssignedScoreSheetAssessment;
    student: ScoreConversionStudentResult;
  } | null>(null);
  const [viewMode, setViewMode] = useState<ScoreConversionViewMode>(readSavedScoreConversionViewMode);
  const handleViewModeChange = (nextMode: ScoreConversionViewMode) => {
    setViewMode(nextMode);
    try {
      window.localStorage.setItem(SCORE_CONVERSION_VIEW_MODE_STORAGE_KEY, nextMode);
    } catch {
      toast({
        title: "Không thể lưu loại xem",
        description: "Chế độ xem đã đổi nhưng trình duyệt không cho phép lưu lựa chọn này.",
      });
    }
  };
  const [assessmentStatusFilter, setAssessmentStatusFilter] = useState<AssessmentStatusFilter>("all");
  const [assessmentSearchInput, setAssessmentSearchInput] = useState("");
  const [assessmentSearchTerm, setAssessmentSearchTerm] = useState("");
  const [filterDialogOpen, setFilterDialogOpen] = useState(false);
  const [locationFilters, setLocationFilters] = useState<string[]>([]);
  const [classFilters, setClassFilters] = useState<string[]>([]);
  const [teacherFilters, setTeacherFilters] = useState<string[]>([]);
  const [assessmentFilters, setAssessmentFilters] = useState<string[]>([]);
  const [classificationFilters, setClassificationFilters] = useState<string[]>([]);
  const [studentPassStatusFilters, setStudentPassStatusFilters] = useState<StudentPassStatus[]>([]);
  const [latestStudentResultOnly, setLatestStudentResultOnly] = useState(true);
  const [activeStudentsOnly, setActiveStudentsOnly] = useState(true);
  const [statusFilters, setStatusFilters] = useState<ScoreSheetAssessmentStatus[]>([]);
  const [deadlineStatusFilters, setDeadlineStatusFilters] = useState<ScoreSheetAssessmentDeadlineStatus[]>([]);
  const [examDateFrom, setExamDateFrom] = useState("");
  const [examDateTo, setExamDateTo] = useState("");
  const [deadlineDateFrom, setDeadlineDateFrom] = useState("");
  const [deadlineDateTo, setDeadlineDateTo] = useState("");
  const [conversionKeyword, setConversionKeyword] = useState("");
  const [conversionPartFilters, setConversionPartFilters] = useState<string[]>([]);
  const [conversionMethodFilters, setConversionMethodFilters] = useState<string[]>([]);
  const [scoreSheetKeyword, setScoreSheetKeyword] = useState("");
  const [scoreSheetConversionFilters, setScoreSheetConversionFilters] = useState<string[]>([]);
  const [activeConfigTab, setActiveConfigTab] = useState("international");
  const currentAssessmentPermissions =
    myPermissions?.permissions[SCORE_CONVERSION_ASSESSMENTS_PERMISSION];
  const assessmentPermissionSources = currentAssessmentPermissions
    ? [currentAssessmentPermissions]
    : [
        myPermissions?.permissions["/score-conversion"],
        myPermissions?.permissions["/assessments#list"],
      ];
  const assessmentPermissions = {
    canView: assessmentPermissionSources.some((permission) => permission?.canView),
    canViewAll: assessmentPermissionSources.some((permission) => permission?.canViewAll),
    canCreate: assessmentPermissionSources.some((permission) => permission?.canCreate),
    canEdit: assessmentPermissionSources.some((permission) => permission?.canEdit),
    canDelete: assessmentPermissionSources.some((permission) => permission?.canDelete),
  };
  const canCreate = Boolean(myPermissions?.isSuperAdmin || assessmentPermissions?.canCreate);
  const canEdit = Boolean(myPermissions?.isSuperAdmin || assessmentPermissions?.canEdit);
  const canDelete = Boolean(myPermissions?.isSuperAdmin || assessmentPermissions?.canDelete);
  const conversionConfigPermissions = myPermissions?.permissions[SCORE_CONVERSION_CONFIG_PERMISSION];
  const scoreSheetTemplatePermissions = myPermissions?.permissions[SCORE_SHEET_TEMPLATE_PERMISSION];
  const canCreateManualScoreSheet = canCreate;
  const canViewConversionConfig = Boolean(myPermissions?.isSuperAdmin || conversionConfigPermissions?.canView || conversionConfigPermissions?.canViewAll);
  const canViewScoreSheetTemplates = Boolean(myPermissions?.isSuperAdmin || scoreSheetTemplatePermissions?.canView || scoreSheetTemplatePermissions?.canViewAll);
  const canCreateConversionConfig = Boolean(myPermissions?.isSuperAdmin || conversionConfigPermissions?.canCreate);
  const canEditConversionConfig = Boolean(myPermissions?.isSuperAdmin || conversionConfigPermissions?.canEdit);
  const canDeleteConversionConfig = Boolean(myPermissions?.isSuperAdmin || conversionConfigPermissions?.canDelete);
  const canCreateScoreSheetTemplate = Boolean(myPermissions?.isSuperAdmin || scoreSheetTemplatePermissions?.canCreate);
  const canEditScoreSheetTemplate = Boolean(myPermissions?.isSuperAdmin || scoreSheetTemplatePermissions?.canEdit);
  const canDeleteScoreSheetTemplate = Boolean(myPermissions?.isSuperAdmin || scoreSheetTemplatePermissions?.canDelete);
  const canViewAssessmentList = Boolean(myPermissions?.isSuperAdmin || assessmentPermissions?.canView || assessmentPermissions?.canViewAll);

  useEffect(() => {
    const firstAvailableTab = canViewConversionConfig
      ? "international"
      : canViewScoreSheetTemplates
        ? "sample"
        : canViewAssessmentList
          ? "scores"
          : "";
    const activeTabAllowed = activeConfigTab === "international"
      ? canViewConversionConfig
      : activeConfigTab === "sample"
        ? canViewScoreSheetTemplates
        : canViewAssessmentList;
    if (!activeTabAllowed) setActiveConfigTab(firstAvailableTab);
  }, [activeConfigTab, canViewAssessmentList, canViewConversionConfig, canViewScoreSheetTemplates]);

  const templatesQuery = useQuery<ScoreConversionTemplate[]>({
    queryKey: TEMPLATE_QUERY_KEY,
    enabled: canViewConversionConfig,
    queryFn: async () => {
      const response = await apiRequest("GET", TEMPLATE_ENDPOINT);
      return response.json();
    },
  });
  const templateUsageQuery = useQuery<ScoreTemplateUsage>({
    queryKey: TEMPLATE_USAGE_QUERY_KEY,
    enabled:
      canEditConversionConfig
      || canDeleteConversionConfig
      || canEditScoreSheetTemplate
      || canDeleteScoreSheetTemplate,
    queryFn: async () => {
      const response = await apiRequest("GET", TEMPLATE_USAGE_ENDPOINT);
      return response.json();
    },
    refetchInterval: 30_000,
  });
  const scoreSheetTemplatesQuery = useQuery<ScoreSheetTemplate[]>({
    queryKey: SCORE_SHEET_TEMPLATE_QUERY_KEY,
    enabled: canViewScoreSheetTemplates,
    queryFn: async () => {
      const response = await apiRequest("GET", `${SCORE_SHEET_TEMPLATE_ENDPOINT}?manage=1`);
      return response.json();
    },
  });
  const assignedScoreSheetAssessmentsQuery = useQuery<StaffAssignedScoreSheetAssessment[]>({
    queryKey: ASSIGNED_SCORE_SHEET_ASSESSMENT_QUERY_KEY,
    enabled: canViewAssessmentList,
    queryFn: async () => {
      const response = await apiRequest("GET", ASSIGNED_SCORE_SHEET_ASSESSMENT_ENDPOINT);
      return response.json();
    },
    refetchInterval: 60_000,
  });
  const locationsQuery = useQuery<{ id: string; name: string }[]>({
    queryKey: ["/api/locations"],
    queryFn: async () => {
      const response = await apiRequest("GET", "/api/locations");
      return response.json();
    },
    staleTime: 60_000,
  });
  const assignedScoreSheetStudentsQuery = useQuery<ScoreConversionStudentResult[]>({
    queryKey: [ASSIGNED_SCORE_SHEET_STUDENTS_ENDPOINT],
    enabled: viewMode === "students" && canViewAssessmentList,
    queryFn: async () => {
      const response = await apiRequest("GET", ASSIGNED_SCORE_SHEET_STUDENTS_ENDPOINT);
      return response.json();
    },
    refetchInterval: 60_000,
  });
  const scoreConversionStudentIds = useMemo(
    () => Array.from(new Set((assignedScoreSheetStudentsQuery.data ?? []).map((student) => student.studentId))).sort(),
    [assignedScoreSheetStudentsQuery.data],
  );
  const studentLearningStatusesQuery = useQuery<Record<string, string>>({
    queryKey: ["/api/students/learning-statuses", "score-conversion", scoreConversionStudentIds.join(",")],
    enabled: viewMode === "students" && scoreConversionStudentIds.length > 0,
    queryFn: async () => {
      const idBatches = Array.from(
        { length: Math.ceil(scoreConversionStudentIds.length / 100) },
        (_, index) => scoreConversionStudentIds.slice(index * 100, (index + 1) * 100),
      );
      const statusBatches = await Promise.all(idBatches.map(async (ids) => {
        const response = await fetch(
          `/api/students/learning-statuses?ids=${encodeURIComponent(ids.join(","))}`,
          { credentials: "include" },
        );
        if (!response.ok) {
          throw new Error("Không thể tải trạng thái học viên.");
        }
        return response.json() as Promise<Record<string, string>>;
      }));
      return Object.assign({}, ...statusBatches);
    },
    staleTime: 60_000,
    refetchInterval: 60_000,
  });
  const nowWallClockMs = getBangkokWallClockMs(new Date());
  const conversionAssessments = (assignedScoreSheetAssessmentsQuery.data ?? [])
    .filter((assessment) => assessment.hasConversion);
  const classFilterOptions = useMemo(() => {
    const options = new Map<string, { value: string; label: string; sublabel?: string }>();
    for (const assessment of conversionAssessments) {
      if (!options.has(assessment.classId)) {
        options.set(assessment.classId, {
          value: assessment.classId,
          label: getClassLabel(assessment),
          sublabel: assessment.classCode,
        });
      }
    }
    return Array.from(options.values()).sort((a, b) => a.label.localeCompare(b.label, "vi"));
  }, [conversionAssessments]);
  const locationFilterOptions = useMemo(
    () => (locationsQuery.data ?? [])
      .map((location) => ({ value: location.id, label: location.name }))
      .sort((a, b) => a.label.localeCompare(b.label, "vi")),
    [locationsQuery.data],
  );
  const teacherFilterOptions = useMemo(() => {
    const names = new Set<string>();
    conversionAssessments.forEach((assessment) => getTeacherNameList(assessment).forEach((name) => names.add(name)));
    return Array.from(names)
      .sort((a, b) => a.localeCompare(b, "vi"))
      .map((name) => ({ value: name, label: name }));
  }, [conversionAssessments]);
  const assessmentFilterOptions = useMemo(() => {
    const options = new Map<string, { value: string; label: string }>();
    for (const assessment of conversionAssessments) {
      const templateLabel = getScoreSheetTemplateLabel(assessment);
      if (!options.has(templateLabel)) {
        options.set(templateLabel, {
          value: templateLabel,
          label: templateLabel,
        });
      }
    }
    return Array.from(options.values()).sort((a, b) => a.label.localeCompare(b.label, "vi"));
  }, [conversionAssessments]);
  const classificationFilterOptions = useMemo(() => {
    const labels = new Set(
      (assignedScoreSheetStudentsQuery.data ?? [])
        .map((student) => student.gradeBandLabel)
        .filter((label): label is string => Boolean(label)),
    );
    return Array.from(labels)
      .sort((a, b) => a.localeCompare(b, "vi"))
      .map((label) => ({ value: label, label }));
  }, [assignedScoreSheetStudentsQuery.data]);
  const filteredConversionAssessments = conversionAssessments.filter((assessment) => {
    const dateKey = assessment.examDate.substring(0, 10);
    const status = getAssessmentStatus(assessment, nowWallClockMs);
    const lifecycleStatus = getAssessmentLifecycleStatus(assessment, nowWallClockMs);
    const deadlineStatusKey = resolveScoreSheetAssessmentDeadlineStatus(
      assessment.scoreDeadlineAt,
      nowWallClockMs,
    );
    const deadlineDateKey = assessment.scoreDeadlineAt?.substring(0, 10) ?? "";
    if (assessmentStatusFilter !== "all" && lifecycleStatus?.key !== assessmentStatusFilter) return false;
    if (
      locationFilters.length > 0
      && (!assessment.locationId || !locationFilters.includes(assessment.locationId))
    ) return false;
    if (classFilters.length > 0 && !classFilters.includes(assessment.classId)) return false;
    if (
      teacherFilters.length > 0
      && !teacherFilters.some((teacher) => getTeacherNameList(assessment).includes(teacher))
    ) return false;
    if (
      assessmentFilters.length > 0
      && !assessmentFilters.includes(getScoreSheetTemplateLabel(assessment))
    ) return false;
    if (
      statusFilters.length > 0
      && !statusFilters.some((filter) => filter === "processing"
        ? status?.key === "processing"
        : lifecycleStatus?.key === filter)
    ) return false;
    if (
      deadlineStatusFilters.length > 0
      && (!deadlineStatusKey || !deadlineStatusFilters.includes(deadlineStatusKey))
    ) return false;
    const searchTerm = viewMode === "assessments"
      ? assessmentSearchTerm.trim().toLocaleLowerCase("vi")
      : "";
    const searchableFields = [
      assessment.classCode,
      assessment.className,
      assessment.locationName,
      assessment.teacherNames,
      assessment.assessmentCode,
      assessment.assessmentName,
      assessment.templateName,
    ];
    if (
      searchTerm
      && !searchableFields.some((value) => value?.toLocaleLowerCase("vi").includes(searchTerm))
    ) return false;
    if (examDateFrom && dateKey < examDateFrom) return false;
    if (examDateTo && dateKey > examDateTo) return false;
    if (deadlineDateFrom && (!deadlineDateKey || deadlineDateKey < deadlineDateFrom)) return false;
    if (deadlineDateTo && (!deadlineDateKey || deadlineDateKey > deadlineDateTo)) return false;
    return true;
  });
  const eligibleAssessmentSessionIds = new Set(filteredConversionAssessments.map((assessment) => assessment.sessionId));
  const studentSearchTerm = assessmentSearchTerm.trim().toLocaleLowerCase("vi");
  const matchingStudentResults = (assignedScoreSheetStudentsQuery.data ?? []).filter((student) => {
    if (!eligibleAssessmentSessionIds.has(student.sessionId)) return false;
    if (
      activeStudentsOnly
      && studentLearningStatusesQuery.data?.[student.studentId] !== "dang_hoc"
    ) return false;
    if (
      classificationFilters.length > 0
      && (!student.gradeBandLabel || !classificationFilters.includes(student.gradeBandLabel))
    ) return false;
    if (
      studentSearchTerm
      && ![
        student.studentCode,
        student.studentName,
        student.classCode,
        student.className,
        student.locationName,
        student.teacherNames,
        student.assessmentCode,
        student.assessmentName,
        student.templateName,
      ].some((value) => value?.toLocaleLowerCase("vi").includes(studentSearchTerm))
    ) return false;
    return true;
  });
  const latestStudentResults = latestStudentResultOnly
    ? keepLatestResultPerStudent(matchingStudentResults)
    : matchingStudentResults;
  const filteredStudentResults = latestStudentResults.filter((student) =>
    matchesStudentPassStatus(student.passStatus, studentPassStatusFilters),
  );
  const studentResultsByDate = filteredStudentResults.reduce<
    Record<string, Record<string, { assessment: ScoreConversionStudentResult; students: ScoreConversionStudentResult[] }>>
  >((grouped, student) => {
    const dateKey = student.examDate.substring(0, 10);
    const dateGroup = grouped[dateKey] ??= {};
    const sessionGroup = dateGroup[student.sessionId] ??= { assessment: student, students: [] };
    sessionGroup.students.push(student);
    return grouped;
  }, {});
  const sortedStudentDates = Object.keys(studentResultsByDate).sort((a, b) => b.localeCompare(a));
  const assessmentsByDate = filteredConversionAssessments.reduce<Record<string, StaffAssignedScoreSheetAssessment[]>>(
    (grouped, assessment) => {
      const dateKey = assessment.examDate.substring(0, 10);
      (grouped[dateKey] ??= []).push(assessment);
      return grouped;
    },
    {},
  );
  const sortedAssessmentDates = Object.keys(assessmentsByDate).sort((a, b) => b.localeCompare(a));
  const activeFilterCount = [
    locationFilters.length > 0,
    classFilters.length > 0,
    teacherFilters.length > 0,
    assessmentFilters.length > 0,
    classificationFilters.length > 0,
    studentPassStatusFilters.length > 0,
    statusFilters.length > 0,
    deadlineStatusFilters.length > 0,
    Boolean(examDateFrom || examDateTo),
    Boolean(deadlineDateFrom || deadlineDateTo),
  ].filter(Boolean).length;
  const clearAssessmentFilters = () => {
    setLocationFilters([]);
    setClassFilters([]);
    setTeacherFilters([]);
    setAssessmentFilters([]);
    setClassificationFilters([]);
    setStudentPassStatusFilters([]);
    setLatestStudentResultOnly(true);
    setActiveStudentsOnly(true);
    setStatusFilters([]);
    setAssessmentStatusFilter("all");
    setDeadlineStatusFilters([]);
    setExamDateFrom("");
    setExamDateTo("");
    setDeadlineDateFrom("");
    setDeadlineDateTo("");
  };
  const savedTemplates = templatesQuery.data ?? [];
  const scoreSheetTemplates = scoreSheetTemplatesQuery.data ?? [];
  const conversionPartOptions = useMemo(
    () => [...new Set(savedTemplates.flatMap((template) =>
      template.sections.map((section) => section.name.trim()).filter(Boolean),
    ))]
      .sort((a, b) => a.localeCompare(b, "vi"))
      .map((name) => ({ value: name, label: name })),
    [savedTemplates],
  );
  const conversionMethodOptions = [
    { value: "average", label: "Trung bình các phần thi" },
    { value: "sum", label: "Cộng điểm các phần thi" },
    { value: "custom", label: "Tùy chỉnh công thức" },
  ];
  const scoreSheetConversionOptions = useMemo(
    () => [
      ...(scoreSheetTemplates.some((template) => !template.scoreConversionTemplateId)
        ? [{ value: "__none__", label: "Không áp dụng" }]
        : []),
      ...savedTemplates.map((template) => ({ value: template.id, label: template.typeName })),
    ].sort((a, b) => a.label.localeCompare(b.label, "vi")),
    [savedTemplates, scoreSheetTemplates],
  );
  const normalizeFilterText = (value: string) => value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toLocaleLowerCase("vi")
    .trim();
  const normalizedConversionKeyword = normalizeFilterText(conversionKeyword);
  const filteredConversionTemplates = savedTemplates.filter((template) => {
    const searchableText = normalizeFilterText([
      template.typeName,
      template.typeKey,
      ...template.sections.map((section) => section.name),
    ].join(" "));
    const matchesKeyword = !normalizedConversionKeyword || searchableText.includes(normalizedConversionKeyword);
    const matchesParts = conversionPartFilters.length === 0
      || template.sections.some((section) => conversionPartFilters.includes(section.name.trim()));
    const matchesMethod = conversionMethodFilters.length === 0
      || conversionMethodFilters.includes(template.overallRule.method);
    return matchesKeyword && matchesParts && matchesMethod;
  });
  const normalizedScoreSheetKeyword = normalizeFilterText(scoreSheetKeyword);
  const filteredScoreSheetTemplates = scoreSheetTemplates.filter((template) => {
    const conversion = savedTemplates.find((item) => item.id === template.scoreConversionTemplateId);
    const searchableText = normalizeFilterText([
      template.code,
      template.name,
      conversion?.typeName ?? (template.scoreConversionTemplateId ? "Không tìm thấy bảng quy đổi" : "Không áp dụng"),
    ].join(" "));
    const matchesKeyword = !normalizedScoreSheetKeyword || searchableText.includes(normalizedScoreSheetKeyword);
    const matchesConversion = scoreSheetConversionFilters.length === 0
      || scoreSheetConversionFilters.includes(template.scoreConversionTemplateId ?? "__none__");
    return matchesKeyword && matchesConversion;
  });
  const initialTypeKey: ScoreConversionTypeKey =
    SCORE_CONVERSION_TYPES.find((type) =>
      type.value !== "custom" && !savedTemplates.some((template) => template.typeKey === type.value),
    )?.value ?? "custom";

  const saveMutation = useMutation({
    mutationFn: async ({ id, draft }: { id: string | null; draft: ScoreConversionTemplateInput }) => {
      const response = await apiRequest(
        id ? "PUT" : "POST",
        id ? `${TEMPLATE_ENDPOINT}/${id}` : TEMPLATE_ENDPOINT,
        draft,
      );
      return response.json() as Promise<ScoreConversionTemplate>;
    },
    onSuccess: async (_saved, variables) => {
      await queryClient.invalidateQueries({ queryKey: TEMPLATE_QUERY_KEY });
      setDialogOpen(false);
      setInitialConversionTemplate(null);
      toast({
        title: variables.id ? "Đã cập nhật cấu hình" : "Đã lưu cấu hình",
        description: "Bảng quy đổi đã sẵn sàng để áp dụng cho các bài kiểm tra.",
      });
    },
  });

  const saveScoreSheetTemplateMutation = useMutation({
    mutationFn: async ({ id, draft }: { id: string | null; draft: ScoreSheetTemplateInput }) => {
      const response = await apiRequest(
        id ? "PUT" : "POST",
        id ? `${SCORE_SHEET_TEMPLATE_ENDPOINT}/${id}` : SCORE_SHEET_TEMPLATE_ENDPOINT,
        draft,
      );
      return response.json() as Promise<ScoreSheetTemplate>;
    },
    onSuccess: async (_saved, variables) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: SCORE_SHEET_TEMPLATE_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: ["/api/score-sheet-assessments"] }),
        queryClient.invalidateQueries({ queryKey: ["/api/score-sheet-assessments/assigned"] }),
      ]);
      setScoreSheetDialogOpen(false);
      setInitialScoreSheetTemplate(null);
      toast({
        title: variables.id ? "Đã cập nhật bảng điểm mẫu" : "Đã lưu bảng điểm mẫu",
      });
    },
  });

  const deleteConversionTemplateMutation = useMutation({
    mutationFn: async (id: string) => {
      await apiRequest("DELETE", `${TEMPLATE_ENDPOINT}/${id}`);
    },
    onSuccess: async () => {
      setPendingTemplateDelete(null);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: TEMPLATE_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: TEMPLATE_USAGE_QUERY_KEY }),
      ]);
      toast({ title: "Đã xóa cấu hình điểm quy đổi" });
    },
    onError: (error) => {
      toast({
        title: "Không thể xóa cấu hình điểm quy đổi",
        description: error instanceof Error ? error.message : "Vui lòng thử lại.",
        variant: "destructive",
      });
    },
  });

  const deleteScoreSheetTemplateMutation = useMutation({
    mutationFn: async (id: string) => {
      await apiRequest("DELETE", `${SCORE_SHEET_TEMPLATE_ENDPOINT}/${id}`);
    },
    onSuccess: async () => {
      setPendingTemplateDelete(null);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: SCORE_SHEET_TEMPLATE_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: TEMPLATE_USAGE_QUERY_KEY }),
      ]);
      toast({ title: "Đã xóa bảng điểm mẫu" });
    },
    onError: (error) => {
      toast({
        title: "Không thể xóa bảng điểm mẫu",
        description: error instanceof Error ? error.message : "Vui lòng thử lại.",
        variant: "destructive",
      });
    },
  });

  const removeAssessmentStudentMutation = useMutation({
    mutationFn: async ({ sessionId, studentId }: PendingStudentRemoval) => {
      const response = await fetch(
        `/api/my-space/score-sheet/staff-assessments/${encodeURIComponent(sessionId)}` +
        `/students/${encodeURIComponent(studentId)}`,
        { method: "DELETE", credentials: "include" },
      );
      if (!response.ok) {
        const payload = await response.json().catch(() => null) as { message?: string } | null;
        throw new Error(payload?.message ?? "Không thể xóa học viên khỏi bảng điểm");
      }
      return response.json();
    },
    onSuccess: async (_result, variables) => {
      setPendingStudentRemoval(null);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: [ASSIGNED_SCORE_SHEET_STUDENTS_ENDPOINT] }),
        queryClient.invalidateQueries({ queryKey: ASSIGNED_SCORE_SHEET_ASSESSMENT_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: ["/api/my-space/score-sheet/staff-assessments"] }),
        queryClient.invalidateQueries({ queryKey: ["/api/my-space/score-sheet/staff"] }),
        queryClient.invalidateQueries({
          queryKey: ["/api/my-space/score-sheet/staff-assessments", variables.sessionId, "students"],
        }),
      ]);
      toast({
        title: "Đã xóa học viên khỏi bảng điểm",
        description: "Điểm đã nhập được giữ lại; bạn có thể thêm học viên lại sau.",
      });
    },
    onError: (error) => {
      toast({
        title: "Không thể xóa học viên",
        description: error instanceof Error ? error.message : "Đã xảy ra lỗi.",
        variant: "destructive",
      });
    },
  });

  const removeAssessmentMutation = useMutation({
    mutationFn: async (sessionId: string) => {
      const response = await fetch(
        `/api/my-space/score-sheet/staff-assessments/${encodeURIComponent(sessionId)}`,
        { method: "DELETE", credentials: "include" },
      );
      if (!response.ok) {
        const payload = await response.json().catch(() => null) as { message?: string } | null;
        throw new Error(payload?.message ?? "Không thể xóa bảng điểm");
      }
      return response.json();
    },
    onSuccess: async () => {
      setPendingAssessmentRemoval(null);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ASSIGNED_SCORE_SHEET_ASSESSMENT_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: [ASSIGNED_SCORE_SHEET_STUDENTS_ENDPOINT] }),
        queryClient.invalidateQueries({ queryKey: ["/api/my-space/score-sheet/staff-assessments"] }),
        queryClient.invalidateQueries({ queryKey: ["/api/my-space/score-sheet/staff"] }),
      ]);
      toast({
        title: "Đã xóa hoàn toàn bảng điểm",
        description: "Bảng điểm và toàn bộ kết quả của buổi học này đã được xóa.",
      });
    },
    onError: (error) => {
      toast({
        title: "Không thể xóa bảng điểm",
        description: error instanceof Error ? error.message : "Đã xảy ra lỗi.",
        variant: "destructive",
      });
    },
  });

  const conversionTemplateIdsInUse = new Set(
    templateUsageQuery.data?.scoreConversionTemplateIdsInUse ?? [],
  );
  const scoreSheetTemplateIdsInUse = new Set(
    templateUsageQuery.data?.scoreSheetTemplateIdsInUse ?? [],
  );
  const conversionTemplateIdsWithPublishedScores = new Set(
    templateUsageQuery.data?.scoreConversionTemplateIdsWithPublishedScores ?? [],
  );
  const scoreSheetTemplateIdsWithPublishedScores = new Set(
    templateUsageQuery.data?.scoreSheetTemplateIdsWithPublishedScores ?? [],
  );
  const templateUsageUnavailable =
    !templateUsageQuery.isSuccess || !templateUsageQuery.data;

  const openCreateDialog = () => {
    setEditingTemplate(null);
    setViewingConversionTemplate(null);
    setInitialConversionTemplate(null);
    setDialogOpen(true);
  };

  const openEditDialog = (template: ScoreConversionTemplate) => {
    setEditingTemplate(template);
    setViewingConversionTemplate(null);
    setInitialConversionTemplate(null);
    setDialogOpen(true);
  };

  const openViewConversionTemplate = (template: ScoreConversionTemplate) => {
    setEditingTemplate(null);
    setViewingConversionTemplate(template);
    setInitialConversionTemplate(null);
    setDialogOpen(true);
  };

  const openCopyConversionTemplateDialog = (template: ScoreConversionTemplate) => {
    setEditingTemplate(null);
    setViewingConversionTemplate(null);
    setInitialConversionTemplate(createScoreConversionTemplateCopy(template, savedTemplates));
    setDialogOpen(true);
  };

  const handleSave = async (draft: ScoreConversionTemplateInput) => {
    await saveMutation.mutateAsync({ id: editingTemplate?.id ?? null, draft });
  };

  const openCreateScoreSheetTemplateDialog = () => {
    setEditingScoreSheetTemplate(null);
    setViewingScoreSheetTemplate(null);
    setInitialScoreSheetTemplate(null);
    setScoreSheetDialogOpen(true);
  };

  const openEditScoreSheetTemplateDialog = (template: ScoreSheetTemplate) => {
    setEditingScoreSheetTemplate(template);
    setViewingScoreSheetTemplate(null);
    setInitialScoreSheetTemplate(null);
    setScoreSheetDialogOpen(true);
  };

  const openViewScoreSheetTemplate = (template: ScoreSheetTemplate) => {
    setEditingScoreSheetTemplate(null);
    setViewingScoreSheetTemplate(template);
    setInitialScoreSheetTemplate(null);
    setScoreSheetDialogOpen(true);
  };

  const openCopyScoreSheetTemplateDialog = (template: ScoreSheetTemplate) => {
    setEditingScoreSheetTemplate(null);
    setViewingScoreSheetTemplate(null);
    setInitialScoreSheetTemplate(createScoreSheetTemplateCopy(
      template,
      scoreSheetTemplatesQuery.data ?? [],
    ));
    setScoreSheetDialogOpen(true);
  };

  const handleSaveScoreSheetTemplate = async (draft: ScoreSheetTemplateInput) => {
    await saveScoreSheetTemplateMutation.mutateAsync({
      id: editingScoreSheetTemplate?.id ?? null,
      draft,
    });
  };

  const confirmTemplateDelete = () => {
    if (!pendingTemplateDelete) return;
    if (pendingTemplateDelete.kind === "conversion") {
      deleteConversionTemplateMutation.mutate(pendingTemplateDelete.id);
    } else {
      deleteScoreSheetTemplateMutation.mutate(pendingTemplateDelete.id);
    }
  };

  const deletingTemplate =
    deleteConversionTemplateMutation.isPending || deleteScoreSheetTemplateMutation.isPending;

  return (
    <DashboardLayout>
      <div className="p-4 md:p-6">
        <Tabs value={activeConfigTab} onValueChange={setActiveConfigTab} className="space-y-4">
          <TabsList
            className="flex h-auto flex-wrap justify-start gap-2 rounded-none bg-transparent p-0"
            data-page-guide-anchor
          >
            {canViewConversionConfig && <TabsTrigger
              value="international"
              className="gap-1.5 rounded-md border border-border bg-background px-3 py-2 text-xs text-foreground shadow-none data-[state=active]:border-primary data-[state=active]:bg-primary data-[state=active]:text-primary-foreground data-[state=active]:shadow-none"
            >
              <BarChart3 className="h-3.5 w-3.5" />
              Cấu hình điểm Quy đổi
            </TabsTrigger>}
            {canViewScoreSheetTemplates && <TabsTrigger
              value="sample"
              className="gap-1.5 rounded-md border border-border bg-background px-3 py-2 text-xs text-foreground shadow-none data-[state=active]:border-primary data-[state=active]:bg-primary data-[state=active]:text-primary-foreground data-[state=active]:shadow-none"
            >
              <ClipboardList className="h-3.5 w-3.5" />
              Bảng điểm mẫu
            </TabsTrigger>}
            {canViewAssessmentList && <TabsTrigger
              value="scores"
              className="gap-1.5 rounded-md border border-border bg-background px-3 py-2 text-xs text-foreground shadow-none data-[state=active]:border-primary data-[state=active]:bg-primary data-[state=active]:text-primary-foreground data-[state=active]:shadow-none"
            >
              <BookOpen className="h-3.5 w-3.5" />
              Danh sách Bảng điểm Quy đổi
            </TabsTrigger>}
          </TabsList>
          {canViewConversionConfig && <TabsContent value="international" className="space-y-4">
            {canCreateConversionConfig && (
              <div className="flex justify-end">
                <Button onClick={openCreateDialog}>
                  <Plus className="mr-2 h-4 w-4" />
                  Thêm mới
                </Button>
              </div>
            )}
            <Card>
              <CardContent className="p-0">
                <div className="grid gap-3 border-b bg-background p-3 md:grid-cols-3">
                  <div className="space-y-1">
                    <label htmlFor="filter-conversion-keyword" className="text-xs font-medium text-muted-foreground">
                      Tìm kiếm từ khóa
                    </label>
                    <div className="relative">
                      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                      <Input
                        id="filter-conversion-keyword"
                        value={conversionKeyword}
                        onChange={(event) => setConversionKeyword(event.target.value)}
                        placeholder="Tên loại bài kiểm tra, phần thi..."
                        className="h-9 pl-9"
                        data-testid="input-filter-conversion-keyword"
                      />
                    </div>
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-muted-foreground">Phần thi</label>
                    <SearchableMultiSelect
                      options={conversionPartOptions}
                      value={conversionPartFilters}
                      onChange={setConversionPartFilters}
                      placeholder="Tất cả phần thi"
                      searchPlaceholder="Tìm phần thi..."
                      compactSelectionLabel="phần thi"
                      data-testid="filter-conversion-parts"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-muted-foreground">Cách tính điểm tổng</label>
                    <SearchableMultiSelect
                      options={conversionMethodOptions}
                      value={conversionMethodFilters}
                      onChange={setConversionMethodFilters}
                      placeholder="Tất cả cách tính"
                      searchPlaceholder="Tìm cách tính..."
                      compactSelectionLabel="cách tính"
                      data-testid="filter-conversion-methods"
                    />
                  </div>
                </div>
                {templatesQuery.isLoading ? (
                  <div className="flex min-h-48 items-center justify-center text-sm text-muted-foreground">
                    Đang tải cấu hình...
                  </div>
                ) : templatesQuery.isError ? (
                  <div className="flex min-h-48 flex-col items-center justify-center gap-3 p-6 text-center">
                    <p className="text-sm text-destructive">
                      {templatesQuery.error instanceof Error
                        ? templatesQuery.error.message
                        : "Không thể tải cấu hình bài kiểm tra."}
                    </p>
                    <Button variant="outline" size="sm" onClick={() => templatesQuery.refetch()}>
                      Thử lại
                    </Button>
                  </div>
                ) : savedTemplates.length ? (
                  filteredConversionTemplates.length ? (
                  <div className="max-h-[min(70vh,680px)] overflow-auto">
                    <table className="w-full min-w-[760px] text-left text-sm">
                      <thead className="sticky top-0 z-10 border-b bg-muted/95 text-muted-foreground">
                        <tr>
                          <th className="px-4 py-3 font-medium">Loại bài kiểm tra</th>
                          <th className="px-4 py-3 font-medium">Phần thi</th>
                          <th className="px-4 py-3 font-medium">Khoảng quy đổi</th>
                          <th className="px-4 py-3 font-medium">Cách tính điểm tổng</th>
                          {(canViewConversionConfig || canCreateConversionConfig || canEditConversionConfig || canDeleteConversionConfig) && <th className="w-40 px-4 py-3" />}
                        </tr>
                      </thead>
                      <tbody>
                        {filteredConversionTemplates.map((template) => {
                          const viewOnly = !canEditConversionConfig
                            || !canDeleteConversionConfig
                            || templateUsageUnavailable
                            || conversionTemplateIdsWithPublishedScores.has(template.id)
                            || conversionTemplateIdsInUse.has(template.id);
                          return (
                          <tr key={template.id} className="border-b last:border-0">
                            <td className="px-4 py-3 font-medium">{template.typeName}</td>
                            <td className="px-4 py-3">
                              <div className="flex flex-wrap gap-1.5">
                                {template.sections.map((section) => (
                                  <span key={section.id} className="rounded-md bg-muted px-2 py-1 text-xs">
                                    {section.name}
                                  </span>
                                ))}
                              </div>
                            </td>
                            <td className="px-4 py-3">
                              {template.sections.reduce((total, section) => total + section.mappings.length, 0)}
                            </td>
                            <td className="max-w-sm px-4 py-3">
                              <span className="font-medium">
                                {template.overallRule.method === "sum"
                                  ? "Cộng điểm các phần thi"
                                  : template.overallRule.method === "custom"
                                    ? "Tùy chỉnh công thức"
                                    : "Trung bình các phần thi"}
                              </span>
                            </td>
                            {(canViewConversionConfig || canCreateConversionConfig || canEditConversionConfig || canDeleteConversionConfig) && (
                              <td className="px-4 py-3">
                                <div className="flex items-center justify-end gap-1">
                                  {canViewConversionConfig && viewOnly && (
                                    <Button
                                      variant="ghost"
                                      size="icon"
                                      aria-label={`Xem bảng ${template.typeName}`}
                                      title="Xem chi tiết cấu hình điểm quy đổi"
                                      onClick={() => openViewConversionTemplate(template)}
                                    >
                                      <Eye className="h-4 w-4" />
                                    </Button>
                                  )}
                                  {canCreateConversionConfig && (
                                    <Button
                                      variant="ghost"
                                      size="icon"
                                      aria-label={`Sao chép bảng ${template.typeName}`}
                                      title="Sao chép bảng quy đổi thành loại tùy chỉnh"
                                      onClick={() => openCopyConversionTemplateDialog(template)}
                                    >
                                      <Copy className="h-4 w-4" />
                                    </Button>
                                  )}
                                  {canEditConversionConfig && (
                                    <Button
                                      variant="ghost"
                                      size="icon"
                                      aria-label={`Sửa bảng ${template.typeName}`}
                                      title={
                                        templateUsageQuery.isError
                                          ? "Không thể xác nhận trạng thái công bố."
                                          : templateUsageUnavailable
                                            ? "Đang kiểm tra trạng thái công bố."
                                            : conversionTemplateIdsWithPublishedScores.has(template.id)
                                              ? "Thu hồi tất cả bảng điểm đã công bố liên quan trước khi sửa."
                                              : "Sửa bảng quy đổi"
                                      }
                                      disabled={
                                        templateUsageUnavailable
                                        || conversionTemplateIdsWithPublishedScores.has(template.id)
                                        || saveMutation.isPending
                                      }
                                      onClick={() => openEditDialog(template)}
                                    >
                                      <Pencil className="h-4 w-4" />
                                    </Button>
                                  )}
                                  {canDeleteConversionConfig && (
                                    <Button
                                      variant="ghost"
                                      size="icon"
                                      className="text-destructive hover:text-destructive"
                                      aria-label={`Xóa bảng ${template.typeName}`}
                                      title={
                                        templateUsageQuery.isError
                                            ? "Không thể xác nhận trạng thái công bố."
                                          : templateUsageUnavailable
                                            ? "Đang kiểm tra trạng thái sử dụng."
                                              : conversionTemplateIdsWithPublishedScores.has(template.id)
                                                ? "Thu hồi tất cả bảng điểm đã công bố liên quan trước khi xóa."
                                                : conversionTemplateIdsInUse.has(template.id)
                                              ? "Đang được gán vào lịch học nên không thể xóa."
                                              : "Xóa cấu hình điểm quy đổi"
                                      }
                                      disabled={
                                        templateUsageUnavailable ||
                                        conversionTemplateIdsWithPublishedScores.has(template.id) ||
                                        conversionTemplateIdsInUse.has(template.id) ||
                                        deleteConversionTemplateMutation.isPending
                                      }
                                      onClick={() => setPendingTemplateDelete({
                                        kind: "conversion",
                                        id: template.id,
                                        name: template.typeName,
                                      })}
                                    >
                                      <Trash2 className="h-4 w-4" />
                                    </Button>
                                  )}
                                </div>
                              </td>
                            )}
                          </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                  ) : (
                    <div className="flex min-h-40 items-center justify-center p-6 text-center text-sm text-muted-foreground">
                      Không tìm thấy cấu hình điểm quy đổi phù hợp.
                    </div>
                  )
                ) : (
                  <div className="flex min-h-52 flex-col items-center justify-center gap-3 p-6 text-center">
                    <div className="rounded-full bg-muted p-3">
                      <BarChart3 className="h-5 w-5 text-muted-foreground" />
                    </div>
                    <div>
                      <p className="font-medium">Chưa có bảng điểm quy đổi</p>
                      <p className="mt-1 text-sm text-muted-foreground">
                        Tạo bảng quy đổi dùng chung theo loại bài kiểm tra.
                      </p>
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>}
          {canViewScoreSheetTemplates && <TabsContent value="sample" className="space-y-4">
            {canCreateScoreSheetTemplate && (
              <div className="flex justify-end">
                <Button onClick={openCreateScoreSheetTemplateDialog}>
                  <Plus className="mr-2 h-4 w-4" />
                  Thêm mới
                </Button>
              </div>
            )}
            <Card>
              <CardContent className="p-0">
                <div className="grid gap-3 border-b bg-background p-3 md:grid-cols-2">
                  <div className="space-y-1">
                    <label htmlFor="filter-score-sheet-keyword" className="text-xs font-medium text-muted-foreground">
                      Tìm kiếm từ khóa
                    </label>
                    <div className="relative">
                      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                      <Input
                        id="filter-score-sheet-keyword"
                        value={scoreSheetKeyword}
                        onChange={(event) => setScoreSheetKeyword(event.target.value)}
                        placeholder="Mã hoặc tên bảng điểm..."
                        className="h-9 pl-9"
                        data-testid="input-filter-score-sheet-keyword"
                      />
                    </div>
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-muted-foreground">Bảng quy đổi</label>
                    <SearchableMultiSelect
                      options={scoreSheetConversionOptions}
                      value={scoreSheetConversionFilters}
                      onChange={setScoreSheetConversionFilters}
                      placeholder="Tất cả bảng quy đổi"
                      searchPlaceholder="Tìm bảng quy đổi..."
                      compactSelectionLabel="bảng quy đổi"
                      data-testid="filter-score-sheet-conversions"
                    />
                  </div>
                </div>
                {scoreSheetTemplatesQuery.isLoading ? (
                  <div className="flex min-h-48 items-center justify-center text-sm text-muted-foreground">
                    Đang tải bảng điểm mẫu...
                  </div>
                ) : scoreSheetTemplatesQuery.isError ? (
                  <div className="flex min-h-48 flex-col items-center justify-center gap-3 p-6 text-center">
                    <p className="text-sm text-destructive">
                      {scoreSheetTemplatesQuery.error instanceof Error
                        ? scoreSheetTemplatesQuery.error.message
                        : "Không thể tải bảng điểm mẫu."}
                    </p>
                    <Button variant="outline" size="sm" onClick={() => scoreSheetTemplatesQuery.refetch()}>
                      Thử lại
                    </Button>
                  </div>
                ) : scoreSheetTemplates.length ? (
                  filteredScoreSheetTemplates.length ? (
                  <div className="max-h-[min(70vh,680px)] overflow-auto">
                    <table className="w-full min-w-[680px] text-left text-sm">
                      <thead className="sticky top-0 z-10 border-b bg-muted/95 text-muted-foreground">
                        <tr>
                          <th className="px-4 py-3 font-medium">Mã</th>
                          <th className="px-4 py-3 font-medium">Tên bảng điểm</th>
                          <th className="px-4 py-3 font-medium">Bảng quy đổi</th>
                          <th className="px-4 py-3 font-medium">Kỹ năng</th>
                          {(canViewScoreSheetTemplates || canEditScoreSheetTemplate || canDeleteScoreSheetTemplate || canCreateScoreSheetTemplate) && <th className="w-40 px-4 py-3" />}
                        </tr>
                      </thead>
                      <tbody>
                        {filteredScoreSheetTemplates.map((template) => {
                          const conversion = savedTemplates.find(
                            (item) => item.id === template.scoreConversionTemplateId,
                          );
                          const viewOnly = !canEditScoreSheetTemplate
                            || !canDeleteScoreSheetTemplate
                            || templateUsageUnavailable
                            || scoreSheetTemplateIdsWithPublishedScores.has(template.id)
                            || scoreSheetTemplateIdsInUse.has(template.id);
                          return (
                            <tr key={template.id} className="border-b last:border-0">
                              <td className="px-4 py-3 font-medium">{template.code}</td>
                              <td className="px-4 py-3">{template.name}</td>
                              <td className="px-4 py-3">
                                {conversion?.typeName ?? (template.scoreConversionTemplateId ? "Không tìm thấy bảng quy đổi" : "Không áp dụng")}
                              </td>
                              <td className="px-4 py-3">{conversion?.sections.length ?? template.skills.length}</td>
                              {(canViewScoreSheetTemplates || canCreateScoreSheetTemplate || canEditScoreSheetTemplate || canDeleteScoreSheetTemplate) && (
                                <td className="px-4 py-3">
                                  <div className="flex items-center justify-end gap-1">
                                    {canViewScoreSheetTemplates && viewOnly && (
                                      <Button
                                        variant="ghost"
                                        size="icon"
                                        aria-label={`Xem bảng điểm mẫu ${template.name}`}
                                        title="Xem đầy đủ thông tin bảng điểm mẫu"
                                        onClick={() => openViewScoreSheetTemplate(template)}
                                      >
                                        <Eye className="h-4 w-4" />
                                      </Button>
                                    )}
                                    {canCreateScoreSheetTemplate && (
                                      <Button
                                        variant="ghost"
                                        size="icon"
                                        aria-label={`Sao chép bảng điểm mẫu ${template.name}`}
                                        title="Sao chép bảng điểm mẫu"
                                        onClick={() => openCopyScoreSheetTemplateDialog(template)}
                                      >
                                        <Copy className="h-4 w-4" />
                                      </Button>
                                    )}
                                    {canEditScoreSheetTemplate && (
                                      <Button
                                        variant="ghost"
                                        size="icon"
                                        aria-label={`Sửa bảng điểm mẫu ${template.name}`}
                                        title={
                                          templateUsageQuery.isError
                                            ? "Không thể xác nhận trạng thái công bố."
                                            : templateUsageUnavailable
                                              ? "Đang kiểm tra trạng thái công bố."
                                              : scoreSheetTemplateIdsWithPublishedScores.has(template.id)
                                                ? "Thu hồi tất cả bảng điểm đã công bố liên quan trước khi sửa."
                                                : "Sửa bảng điểm mẫu"
                                        }
                                        disabled={
                                          templateUsageUnavailable
                                          || scoreSheetTemplateIdsWithPublishedScores.has(template.id)
                                          || saveScoreSheetTemplateMutation.isPending
                                        }
                                        onClick={() => openEditScoreSheetTemplateDialog(template)}
                                      >
                                        <Pencil className="h-4 w-4" />
                                      </Button>
                                    )}
                                    {canDeleteScoreSheetTemplate && (
                                      <Button
                                        variant="ghost"
                                        size="icon"
                                        className="text-destructive hover:text-destructive"
                                        aria-label={`Xóa bảng điểm mẫu ${template.name}`}
                                        title={
                                          templateUsageQuery.isError
                                              ? "Không thể xác nhận trạng thái công bố."
                                            : templateUsageUnavailable
                                              ? "Đang kiểm tra trạng thái sử dụng."
                                                : scoreSheetTemplateIdsWithPublishedScores.has(template.id)
                                                  ? "Thu hồi tất cả bảng điểm đã công bố liên quan trước khi xóa."
                                                  : scoreSheetTemplateIdsInUse.has(template.id)
                                                ? "Đang được gán vào lịch học nên không thể xóa."
                                                : "Xóa bảng điểm mẫu"
                                        }
                                        disabled={
                                          templateUsageUnavailable ||
                                            scoreSheetTemplateIdsWithPublishedScores.has(template.id) ||
                                          scoreSheetTemplateIdsInUse.has(template.id) ||
                                          deleteScoreSheetTemplateMutation.isPending
                                        }
                                        onClick={() => setPendingTemplateDelete({
                                          kind: "scoreSheet",
                                          id: template.id,
                                          name: template.name,
                                        })}
                                      >
                                        <Trash2 className="h-4 w-4" />
                                      </Button>
                                    )}
                                  </div>
                                </td>
                              )}
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                  ) : (
                    <div className="flex min-h-40 items-center justify-center p-6 text-center text-sm text-muted-foreground">
                      Không tìm thấy bảng điểm mẫu phù hợp.
                    </div>
                  )
                ) : (
                  <div className="flex min-h-52 flex-col items-center justify-center gap-3 p-6 text-center">
                    <div className="rounded-full bg-muted p-3">
                      <BarChart3 className="h-5 w-5 text-muted-foreground" />
                    </div>
                    <div>
                      <p className="font-medium">Chưa có bảng điểm mẫu</p>
                      <p className="mt-1 text-sm text-muted-foreground">
                        Tạo bảng điểm mẫu và tùy chọn liên kết với bảng quy đổi quốc tế.
                      </p>
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>}
          {canViewAssessmentList && <TabsContent value="scores" className="space-y-4">
            {assignedScoreSheetAssessmentsQuery.isLoading ? (
              <div className="flex min-h-48 items-center justify-center text-sm text-muted-foreground">
                Đang tải danh sách bảng điểm Quy đổi...
              </div>
            ) : assignedScoreSheetAssessmentsQuery.isError ? (
              <div className="flex min-h-48 flex-col items-center justify-center gap-3 rounded-xl border p-6 text-center">
                <p className="text-sm text-destructive">
                  {assignedScoreSheetAssessmentsQuery.error instanceof Error
                    ? assignedScoreSheetAssessmentsQuery.error.message
                    : "Không thể tải danh sách bảng điểm Quy đổi."}
                </p>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => assignedScoreSheetAssessmentsQuery.refetch()}
                >
                  Thử lại
                </Button>
              </div>
            ) : conversionAssessments.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-3 py-24 text-muted-foreground">
                <BookOpen className="h-10 w-10 opacity-25" />
                <p className="text-sm">Chưa có bảng điểm Quy đổi nào được gán vào buổi học</p>
              </div>
            ) : (
              <div className="overflow-hidden rounded-2xl border border-border bg-background">
                <div
                  className="flex flex-wrap items-center gap-3 border-b border-border px-3 py-3 sm:px-4"
                  data-testid="score-conversion-filter-bar"
                >
                  <div className="flex shrink-0 items-center rounded-md border bg-muted/40 p-0.5">
                    <button
                      type="button"
                      className={`h-8 rounded border px-3 text-xs font-semibold transition-colors ${
                        viewMode === "assessments"
                          ? "border-blue-600 bg-blue-600 text-white shadow-sm"
                          : "border-transparent text-muted-foreground hover:bg-background hover:text-foreground"
                      }`}
                      aria-pressed={viewMode === "assessments"}
                      onClick={() => handleViewModeChange("assessments")}
                    >
                      Theo bảng điểm
                    </button>
                    <button
                      type="button"
                      className={`h-8 rounded border px-3 text-xs font-semibold transition-colors ${
                        viewMode === "students"
                          ? "border-blue-600 bg-blue-600 text-white shadow-sm"
                          : "border-transparent text-muted-foreground hover:bg-background hover:text-foreground"
                      }`}
                      aria-pressed={viewMode === "students"}
                      onClick={() => handleViewModeChange("students")}
                    >
                      Theo học viên
                    </button>
                  </div>
                  <form
                    className="relative min-w-0 flex-1 sm:max-w-[280px]"
                    onSubmit={(event) => {
                      event.preventDefault();
                      setAssessmentSearchTerm(assessmentSearchInput);
                    }}
                  >
                    <input
                      type="search"
                      aria-label={viewMode === "students" ? "Tìm kiếm học viên" : "Tìm kiếm bảng điểm"}
                      data-testid="search-score-conversion"
                      placeholder={viewMode === "students" ? "Tìm học viên hoặc bảng điểm" : "Nhấn enter để tìm kiếm"}
                      value={assessmentSearchInput}
                      onChange={(event) => setAssessmentSearchInput(event.target.value)}
                      className="h-9 w-full rounded-full border border-slate-300 bg-background pl-4 pr-10 text-sm text-foreground outline-none transition focus:border-primary focus:ring-2 focus:ring-primary/20 dark:border-slate-700"
                    />
                    <button
                      type="submit"
                      aria-label="Tìm kiếm"
                      className="absolute inset-y-0 right-0 flex w-9 items-center justify-center text-muted-foreground hover:text-foreground"
                    >
                      <Search className="h-4 w-4" />
                    </button>
                  </form>

                  {viewMode === "assessments" ? (
                    <div className="flex min-w-0 items-center gap-2 overflow-x-auto py-0.5 sm:flex-wrap">
                      {([
                        { value: "all", label: "Tất cả" },
                        { value: "in_progress", label: "Đang thi" },
                        { value: "completed", label: "Hoàn thành" },
                        { value: "not_started", label: "Chưa thi" },
                      ] as const).map((filter) => {
                        const isSelected = filter.value === "all"
                          ? statusFilters.length === 0
                          : assessmentStatusFilter === filter.value && statusFilters.length === 1;
                        return (
                          <button
                            key={filter.value}
                            type="button"
                            aria-pressed={isSelected}
                            data-testid={`filter-score-conversion-${filter.value}`}
                            onClick={() => {
                              if (filter.value === "all") {
                                setAssessmentStatusFilter("all");
                                setStatusFilters([]);
                              } else {
                                setAssessmentStatusFilter(filter.value);
                                setStatusFilters([filter.value]);
                              }
                            }}
                            className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md border px-3 text-[13px] font-semibold transition-colors ${
                              filter.value === "all"
                                ? isSelected
                                  ? "border-blue-600 bg-blue-600 text-white shadow-sm"
                                  : "border-blue-300 bg-background text-blue-700 hover:bg-blue-50 dark:border-blue-800 dark:text-blue-300 dark:hover:bg-blue-950/40"
                                : isSelected
                                  ? ASSESSMENT_FILTER_COLORS[filter.value].active
                                  : `bg-background ${ASSESSMENT_FILTER_COLORS[filter.value].idle}`
                            }`}
                          >
                            {filter.value !== "all" && (
                              <span
                                className={`h-1.5 w-1.5 rounded-full ${
                                  isSelected
                                    ? "bg-white"
                                    : ASSESSMENT_FILTER_COLORS[filter.value].dot
                                }`}
                              />
                            )}
                            {filter.label}
                          </button>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="flex min-w-0 items-center gap-2 overflow-x-auto py-0.5 sm:flex-wrap">
                      <button
                        type="button"
                        aria-pressed={studentPassStatusFilters.length === 0}
                        data-testid="filter-score-conversion-student-all"
                        onClick={() => setStudentPassStatusFilters([])}
                        className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md border px-3 text-[13px] font-semibold transition-colors ${
                          studentPassStatusFilters.length === 0
                            ? "border-blue-600 bg-blue-600 text-white shadow-sm"
                            : "border-blue-300 bg-background text-blue-700 hover:bg-blue-50 dark:border-blue-800 dark:text-blue-300 dark:hover:bg-blue-950/40"
                        }`}
                      >
                        Tất cả
                      </button>
                      <button
                        type="button"
                        aria-pressed={latestStudentResultOnly}
                        data-testid="filter-score-conversion-student-latest"
                        onClick={() => setLatestStudentResultOnly((current) => !current)}
                        className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md border px-3 text-[13px] font-semibold transition-colors ${
                          latestStudentResultOnly
                            ? "border-violet-600 bg-violet-600 text-white"
                            : "border-violet-300 bg-background text-violet-700 hover:bg-violet-50 dark:border-violet-800 dark:text-violet-300 dark:hover:bg-violet-950/40"
                        }`}
                      >
                        Bảng điểm gần nhất
                      </button>
                      <button
                        type="button"
                        aria-pressed={activeStudentsOnly}
                        aria-label="Chỉ hiển thị học viên đang học"
                        data-testid="filter-score-conversion-student-active"
                        disabled={studentLearningStatusesQuery.isLoading}
                        onClick={() => setActiveStudentsOnly((current) => !current)}
                        className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md border px-3 text-[13px] font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                          activeStudentsOnly
                            ? "border-emerald-600 bg-emerald-600 text-white"
                            : "border-emerald-300 bg-background text-emerald-700 hover:bg-emerald-50 dark:border-emerald-800 dark:text-emerald-300 dark:hover:bg-emerald-950/40"
                        }`}
                      >
                        Đang học
                      </button>
                      <span aria-hidden="true" className="select-none px-1 text-muted-foreground/70">|</span>
                      {([
                        { value: "passed", label: "Đạt" },
                        { value: "failed", label: "Không đạt" },
                      ] as const).map((filter) => {
                        const isSelected = studentPassStatusFilters.includes(filter.value);
                        return (
                          <button
                            key={filter.value}
                            type="button"
                            aria-pressed={isSelected}
                            data-testid={`filter-score-conversion-student-${filter.value}`}
                            onClick={() => setStudentPassStatusFilters((current) =>
                              isSelected
                                ? current.filter((value) => value !== filter.value)
                                : [...current, filter.value],
                            )}
                            className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md border px-3 text-[13px] font-semibold transition-colors ${
                              isSelected
                                ? filter.value === "passed"
                                  ? "border-emerald-600 bg-emerald-600 text-white"
                                  : "border-red-600 bg-red-600 text-white"
                                : filter.value === "passed"
                                  ? "border-emerald-300 bg-background text-emerald-700 hover:bg-emerald-50 dark:border-emerald-800 dark:text-emerald-300 dark:hover:bg-emerald-950/40"
                                  : "border-red-300 bg-background text-red-700 hover:bg-red-50 dark:border-red-800 dark:text-red-300 dark:hover:bg-red-950/40"
                            }`}
                          >
                            {filter.label}
                          </button>
                        );
                      })}
                    </div>
                  )}

                  <div className="ml-auto flex items-center gap-2">
                    {activeFilterCount > 0 && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-9 gap-1.5 text-muted-foreground"
                        onClick={clearAssessmentFilters}
                      >
                        <X className="h-3.5 w-3.5" />
                        Xóa lọc
                      </Button>
                    )}
                    {canCreateManualScoreSheet && (
                      <Button
                        type="button"
                        size="sm"
                        className="h-9 gap-2"
                        data-testid="button-add-manual-score-sheet"
                        onClick={() => setManualCreateOpen(true)}
                      >
                        <Plus className="h-4 w-4" />
                        Thêm mới
                      </Button>
                    )}
                    <Dialog open={filterDialogOpen} onOpenChange={setFilterDialogOpen}>
                      <Button
                        type="button"
                        variant="outline"
                        className="h-9 gap-2"
                        data-testid="open-score-conversion-filters"
                        onClick={() => setFilterDialogOpen(true)}
                      >
                        <Filter className="h-4 w-4" />
                        Bộ lọc
                        {activeFilterCount > 0 && (
                          <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1.5 text-[11px] font-semibold text-primary-foreground">
                            {activeFilterCount}
                          </span>
                        )}
                      </Button>
                      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl">
                        <DialogHeader>
                          <DialogTitle>Bộ lọc bảng điểm quy đổi</DialogTitle>
                          <DialogDescription>
                            Chọn một hoặc nhiều điều kiện để lọc danh sách đang hiển thị.
                          </DialogDescription>
                        </DialogHeader>
                        <div className="grid gap-4 py-2 sm:grid-cols-2">
                          <div className="space-y-1.5">
                            <label className="text-sm font-medium">Cơ sở</label>
                            <SearchableMultiSelect
                              options={locationFilterOptions}
                              value={locationFilters}
                              onChange={setLocationFilters}
                              placeholder="Chọn cơ sở"
                              searchPlaceholder="Tìm cơ sở..."
                              data-testid="filter-score-conversion-location"
                            />
                          </div>
                          <div className="space-y-1.5">
                            <label className="text-sm font-medium">Lớp</label>
                            <SearchableMultiSelect
                              options={classFilterOptions}
                              value={classFilters}
                              onChange={setClassFilters}
                              placeholder="Chọn lớp"
                              searchPlaceholder="Tìm lớp..."
                              data-testid="filter-score-conversion-class"
                            />
                          </div>
                          <div className="space-y-1.5">
                            <label className="text-sm font-medium">Giáo viên</label>
                            <SearchableMultiSelect
                              options={teacherFilterOptions}
                              value={teacherFilters}
                              onChange={setTeacherFilters}
                              placeholder="Chọn giáo viên"
                              searchPlaceholder="Tìm giáo viên..."
                              data-testid="filter-score-conversion-teacher"
                            />
                          </div>
                          <div className="space-y-1.5">
                            <label className="text-sm font-medium">Bảng điểm</label>
                            <SearchableMultiSelect
                              options={assessmentFilterOptions}
                              value={assessmentFilters}
                              onChange={setAssessmentFilters}
                              placeholder="Chọn bảng điểm"
                              searchPlaceholder="Tìm bảng điểm..."
                              data-testid="filter-score-conversion-assessment"
                            />
                          </div>
                          <div className="space-y-1.5">
                            <label className="text-sm font-medium">Trạng thái</label>
                            <SearchableMultiSelect
                              options={Object.values(ASSESSMENT_STATUS_PRESENTATION).map((status) => ({
                                value: status.key,
                                label: status.label,
                              }))}
                              value={statusFilters}
                              onChange={(values) => {
                                const nextStatuses = values as ScoreSheetAssessmentStatus[];
                                setStatusFilters(nextStatuses);
                                setAssessmentStatusFilter(
                                  nextStatuses.length === 1 && nextStatuses[0] !== "processing"
                                    ? nextStatuses[0]
                                    : "all",
                                );
                              }}
                              placeholder="Chọn trạng thái"
                              searchPlaceholder="Tìm trạng thái..."
                              data-testid="filter-score-conversion-status"
                            />
                          </div>
                          <div className="space-y-1.5">
                            <label className="text-sm font-medium">Ngày thi</label>
                            <div className="grid grid-cols-2 gap-2">
                              <label className="space-y-1 text-xs text-muted-foreground">
                                <span>Từ</span>
                                <input
                                  type="date"
                                  aria-label="Lọc ngày thi từ"
                                  value={examDateFrom}
                                  onChange={(event) => setExamDateFrom(event.target.value)}
                                  className="h-9 w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm text-foreground"
                                />
                              </label>
                              <label className="space-y-1 text-xs text-muted-foreground">
                                <span>Đến</span>
                                <input
                                  type="date"
                                  aria-label="Lọc ngày thi đến"
                                  value={examDateTo}
                                  onChange={(event) => setExamDateTo(event.target.value)}
                                  className="h-9 w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm text-foreground"
                                />
                              </label>
                            </div>
                          </div>
                          <div className="space-y-1.5">
                            <label className="text-sm font-medium">Hạn trả</label>
                            <div className="grid grid-cols-2 gap-2">
                              <label className="space-y-1 text-xs text-muted-foreground">
                                <span>Từ</span>
                                <input
                                  type="date"
                                  aria-label="Lọc hạn trả từ"
                                  value={deadlineDateFrom}
                                  onChange={(event) => setDeadlineDateFrom(event.target.value)}
                                  className="h-9 w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm text-foreground"
                                />
                              </label>
                              <label className="space-y-1 text-xs text-muted-foreground">
                                <span>Đến</span>
                                <input
                                  type="date"
                                  aria-label="Lọc hạn trả đến"
                                  value={deadlineDateTo}
                                  onChange={(event) => setDeadlineDateTo(event.target.value)}
                                  className="h-9 w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm text-foreground"
                                />
                              </label>
                            </div>
                          </div>
                          <div className="space-y-1.5 sm:col-span-2">
                            <label className="text-sm font-medium">Tình trạng</label>
                            <SearchableMultiSelect
                              options={[
                                { value: "within_deadline", label: "Trong hạn" },
                                { value: "overdue", label: "Quá hạn" },
                              ]}
                              value={deadlineStatusFilters}
                              onChange={(values) => setDeadlineStatusFilters(values as ScoreSheetAssessmentDeadlineStatus[])}
                              placeholder="Chọn tình trạng"
                              searchPlaceholder="Tìm tình trạng..."
                              data-testid="filter-score-conversion-deadline-status"
                            />
                          </div>
                          {viewMode === "students" && (
                            <div className="space-y-1.5 sm:col-span-2">
                              <label className="text-sm font-medium">Phân loại</label>
                              <SearchableMultiSelect
                                options={classificationFilterOptions}
                                value={classificationFilters}
                                onChange={setClassificationFilters}
                                placeholder="Chọn phân loại"
                                searchPlaceholder="Tìm phân loại..."
                                data-testid="filter-score-conversion-classification"
                              />
                            </div>
                          )}
                        </div>
                        <DialogFooter>
                          <Button type="button" variant="outline" onClick={clearAssessmentFilters}>
                            Xóa tất cả
                          </Button>
                          <Button type="button" onClick={() => setFilterDialogOpen(false)}>
                            Áp dụng
                          </Button>
                        </DialogFooter>
                      </DialogContent>
                    </Dialog>
                  </div>
                </div>

                {viewMode === "students" ? (
                  <div className="max-h-[min(70vh,680px)] overflow-auto overscroll-contain">
                    {assignedScoreSheetStudentsQuery.isLoading ? (
                      <div className="flex min-h-52 items-center justify-center text-sm text-muted-foreground">
                        Đang tải danh sách học viên...
                      </div>
                    ) : assignedScoreSheetStudentsQuery.isError ? (
                      <div className="flex min-h-52 flex-col items-center justify-center gap-3 p-6 text-center">
                        <p className="text-sm text-destructive">
                          {assignedScoreSheetStudentsQuery.error instanceof Error
                            ? assignedScoreSheetStudentsQuery.error.message
                            : "Không thể tải danh sách học viên."}
                        </p>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => assignedScoreSheetStudentsQuery.refetch()}
                        >
                          Thử lại
                        </Button>
                      </div>
                    ) : sortedStudentDates.length === 0 ? (
                      <div className="flex min-h-52 items-center justify-center p-6 text-sm text-muted-foreground">
                        Không có học viên phù hợp với bộ lọc.
                      </div>
                    ) : (
                      <div className="space-y-4 p-3 sm:p-4">
                        {sortedStudentDates.map((dateKey) => {
                        const sessionGroups = Object.values(studentResultsByDate[dateKey] ?? {});
                        const totalStudents = sessionGroups.reduce(
                          (total, group) => total + group.students.length,
                          0,
                        );
                        return (
                          <section key={dateKey} className="overflow-hidden rounded-xl border border-border">
                            <div className="flex flex-wrap items-center gap-3 border-b bg-violet-50/60 px-4 py-2.5 dark:bg-violet-950/30">
                              <div className="h-2.5 w-2.5 shrink-0 rounded-full bg-violet-500 ring-4 ring-violet-100 dark:ring-violet-900/40" />
                              <span className="text-xs font-semibold text-violet-700 dark:text-violet-400">
                                {formatDateLabel(dateKey)}
                              </span>
                              <span className="rounded-full bg-violet-100 px-2 py-0.5 text-[11px] font-medium text-violet-700 dark:bg-violet-900/30 dark:text-violet-400">
                                {sessionGroups.length} bảng điểm · {totalStudents} học viên
                              </span>
                            </div>
                            <div className="divide-y">
                              {sessionGroups.map((group) => {
                                const assessment = group.assessment;
                                const assessmentForDialog = assignedScoreSheetAssessmentsQuery.data?.find(
                                  (item) => item.sessionId === assessment.sessionId,
                                );
                                return (
                                  <div key={assessment.sessionId} className="bg-background">
                                    <div className="flex flex-wrap items-start justify-between gap-3 border-b bg-muted/20 px-4 py-3">
                                      <div className="min-w-0">
                                        <p className="font-semibold text-foreground">
                                          {assessment.className || assessment.classCode}
                                          {assessment.sessionIndex != null && (
                                            <span className="ml-1 font-normal text-muted-foreground">
                                              (Buổi {assessment.sessionIndex})
                                            </span>
                                          )}
                                        </p>
                                        <p className="mt-0.5 text-xs text-muted-foreground">
                                          {assessment.classCode}
                                          {assessment.locationName ? ` · ${assessment.locationName}` : ""}
                                          {assessment.teacherNames ? ` · ${assessment.teacherNames}` : ""}
                                        </p>
                                      </div>
                                      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                                        <span className="font-medium text-foreground">
                                          {assessment.templateName || "Bảng điểm chưa đặt tên"}
                                        </span>
                                        <span>Hạn trả {formatAssessmentDeadline(assessment.scoreDeadlineAt)}</span>
                                      </div>
                                    </div>
                                    <div className="overflow-x-auto">
                                      <table className="w-full min-w-[1100px] text-left text-xs">
                                        <thead className="bg-muted/40 text-muted-foreground">
                                          <tr>
                                            <th className="min-w-[210px] px-3 py-2 font-semibold">Học viên</th>
                                            <th className="min-w-[90px] px-3 py-2 text-center font-semibold">Lịch học</th>
                                            <th className="min-w-[120px] px-3 py-2 font-semibold">Ngày thi</th>
                                            <th className="min-w-[125px] px-3 py-2 font-semibold">Ngày phải trả</th>
                                            <th className="min-w-[90px] px-3 py-2 text-center font-semibold">Lần thi</th>
                                            <th className="min-w-[110px] px-3 py-2 font-semibold">Điểm quy đổi</th>
                                            <th className="min-w-[100px] px-3 py-2 font-semibold">Phân loại</th>
                                            <th className="min-w-[100px] px-3 py-2 font-semibold">Kết quả</th>
                                            <th className="min-w-[110px] px-3 py-2 font-semibold">Tình trạng</th>
                                            <th className="min-w-[120px] px-3 py-2 text-center font-semibold">Quản lý</th>
                                          </tr>
                                        </thead>
                                        <tbody>
                                          {group.students.map((student) => (
                                            <tr key={student.studentId} className="border-t border-border">
                                              <td className="px-3 py-2.5 font-medium">
                                                <div className="flex flex-wrap items-center gap-1.5">
                                                  <span>{student.studentCode} - {student.studentName}</span>
                                                  {student.hasPublishableScore
                                                    && (student.published || student.individuallyPublished) && (
                                                      <span
                                                        className="inline-flex items-center gap-1 rounded border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300"
                                                        data-testid={`badge-student-result-published-${student.studentId}`}
                                                      >
                                                        <CheckCircle2 className="h-3 w-3" />
                                                        Đã công bố
                                                      </span>
                                                    )}
                                                </div>
                                              </td>
                                              <td className="px-3 py-2.5 text-center">
                                                {student.sessionIndex != null ? `Buổi ${student.sessionIndex}` : "—"}
                                              </td>
                                              <td className="px-3 py-2.5">{formatAssessmentDate(student.examDate)}</td>
                                              <td className="px-3 py-2.5">{formatAssessmentDeadline(student.scoreDeadlineAt)}</td>
                                              <td className="px-3 py-2.5 text-center">
                                                {student.attemptNumber
                                                  ? `${student.attemptNumber}/${student.attemptCount}`
                                                  : "—"}
                                              </td>
                                              <td className="px-3 py-2.5 font-medium tabular-nums">
                                                {formatScoreValue(student.convertedScore)}
                                              </td>
                                              <td
                                                className="px-3 py-2.5"
                                                style={{ color: student.gradeBandColor ?? undefined }}
                                              >
                                                {student.gradeBandLabel ?? "—"}
                                              </td>
                                              <td className={`px-3 py-2.5 font-bold ${
                                                student.passStatus === "passed"
                                                  ? "text-green-600 dark:text-green-400"
                                                  : student.passStatus === "failed"
                                                    ? "text-red-600 dark:text-red-400"
                                                    : "text-muted-foreground"
                                              }`}>
                                                {student.passStatus === "passed"
                                                  ? "Đạt"
                                                  : student.passStatus === "failed"
                                                    ? "Không đạt"
                                                    : "—"}
                                              </td>
                                              <td className="px-3 py-2.5">
                                                <span className={`inline-flex rounded px-2 py-1 font-normal ${
                                                  student.status === "complete"
                                                    ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300"
                                                    : "bg-muted text-muted-foreground"
                                                }`}>
                                                  {student.status === "complete"
                                                    ? "Đã nhập"
                                                    : student.status === "in_progress"
                                                      ? "Đang nhập"
                                                      : "Chưa nhập"}
                                                </span>
                                              </td>
                                              <td className="px-3 py-2.5 text-center">
                                                <div className="inline-flex items-center gap-1">
                                                  <Button
                                                    variant="ghost"
                                                    size="icon"
                                                    className="h-8 w-8 text-primary"
                                                    disabled={!assessmentForDialog}
                                                    onClick={() => {
                                                      if (!assessmentForDialog) return;
                                                      setStudentDialogTarget({
                                                        mode: "view",
                                                        assessment: assessmentForDialog,
                                                        student,
                                                      });
                                                    }}
                                                    title={`Xem bảng điểm của ${student.studentName}`}
                                                    aria-label={`Xem bảng điểm của ${student.studentName}`}
                                                    data-testid={`button-view-student-score-${student.studentId}`}
                                                  >
                                                    <Eye className="h-4 w-4" />
                                                  </Button>
                                                  {canEdit && (
                                                    <Button
                                                      variant="ghost"
                                                      size="icon"
                                                      className="h-8 w-8"
                                                      disabled={
                                                        !assessmentForDialog
                                                        || getAssessmentStatus(assessmentForDialog, nowWallClockMs)?.key === "not_started"
                                                      }
                                                      onClick={() => {
                                                        if (
                                                          !assessmentForDialog
                                                          || getAssessmentStatus(assessmentForDialog, nowWallClockMs)?.key === "not_started"
                                                        ) return;
                                                        setStudentDialogTarget({
                                                          mode: "edit",
                                                          assessment: assessmentForDialog,
                                                          student,
                                                        });
                                                      }}
                                                      title={assessmentForDialog
                                                        && getAssessmentStatus(assessmentForDialog, nowWallClockMs)?.key === "not_started"
                                                        ? "Chưa thi — chưa thể nhập điểm"
                                                        : `Nhập điểm cho ${student.studentName}`}
                                                      aria-label={`Nhập điểm cho ${student.studentName}`}
                                                      data-testid={`button-edit-student-score-${student.studentId}`}
                                                    >
                                                      <Pencil className="h-4 w-4" />
                                                    </Button>
                                                  )}
                                                  {canDelete && (
                                                    <Button
                                                      variant="ghost"
                                                      size="icon"
                                                      className="h-8 w-8 text-destructive hover:text-destructive disabled:opacity-40"
                                                      disabled={
                                                        removeAssessmentStudentMutation.isPending
                                                        || student.published
                                                        || student.individuallyPublished
                                                      }
                                                      onClick={() => {
                                                        if (student.published || student.individuallyPublished) return;
                                                        setPendingStudentRemoval({
                                                          sessionId: student.sessionId,
                                                          studentId: student.studentId,
                                                          studentName: student.studentName,
                                                        });
                                                      }}
                                                      title={
                                                        student.published || student.individuallyPublished
                                                          ? "Thu hồi công bố trước khi xóa"
                                                          : `Xóa ${student.studentName} khỏi bảng điểm`
                                                      }
                                                      aria-label={`Xóa ${student.studentName} khỏi bảng điểm`}
                                                      data-testid={`button-remove-student-score-${student.studentId}`}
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
                                  </div>
                                );
                              })}
                            </div>
                          </section>
                        );
                        })}
                      </div>
                    )}
                  </div>
                ) : (
                <div className="max-h-[min(70vh,680px)] overflow-auto">
                  <table
                    className="w-full min-w-[1435px] border-separate border-spacing-0 text-left text-xs"
                    data-testid="table-score-conversion-assessments"
                  >
                    <thead>
                      <tr className="bg-muted/70 text-muted-foreground">
                        <th className="sticky left-0 top-0 z-30 w-[260px] min-w-[260px] border-b border-r border-border bg-muted/95 px-3 py-2.5 font-semibold shadow-[2px_0_4px_-2px_rgba(0,0,0,0.12)]">
                          Lớp
                        </th>
                        <th className="sticky top-0 z-20 w-[180px] min-w-[180px] border-b border-r border-border bg-muted/95 px-3 py-2.5 font-semibold">
                          Giáo viên
                        </th>
                        <th className="sticky top-0 z-20 w-[190px] min-w-[190px] border-b border-r border-border bg-muted/95 px-3 py-2.5 font-semibold">
                          Bảng điểm
                        </th>
                        <th className="sticky top-0 z-20 w-[200px] min-w-[200px] border-b border-r border-border bg-muted/95 px-3 py-2.5 font-semibold">
                          Số học viên / Đã nhập / Chưa nhập
                        </th>
                        <th className="sticky top-0 z-20 w-[120px] min-w-[120px] border-b border-r border-border bg-muted/95 px-3 py-2.5 font-semibold">
                          Ngày thi
                        </th>
                        <th className="sticky top-0 z-20 w-[145px] min-w-[145px] border-b border-r border-border bg-muted/95 px-3 py-2.5 font-semibold">
                          Hạn trả
                        </th>
                        <th className="sticky top-0 z-20 w-[140px] min-w-[140px] border-b border-r border-border bg-muted/95 px-3 py-2.5 font-semibold">
                          Trạng thái
                        </th>
                        <th className="sticky top-0 z-20 w-[125px] min-w-[125px] border-b border-r border-border bg-muted/95 px-3 py-2.5 font-semibold">
                          Tình trạng
                        </th>
                        <th className="sticky right-0 top-0 z-30 w-[80px] min-w-[80px] border-b border-border bg-muted/95 px-3 py-2.5 text-center font-semibold shadow-[-2px_0_4px_-2px_rgba(0,0,0,0.12)]">
                          Xem
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {sortedAssessmentDates.length === 0 ? (
                        <tr>
                          <td colSpan={9} className="px-4 py-12 text-center text-sm text-muted-foreground">
                            Không có bảng điểm phù hợp với bộ lọc.
                          </td>
                        </tr>
                      ) : (
                        sortedAssessmentDates.flatMap((dateKey) => {
                          const assessments = assessmentsByDate[dateKey] ?? [];
                          return [
                            <tr
                              key={`date-${dateKey}`}
                              className="border-b border-t border-violet-200/60 bg-violet-50/60 dark:border-violet-800/30 dark:bg-violet-900/10"
                              data-testid={`row-score-conversion-date-${dateKey}`}
                            >
                              <td colSpan={9} className="sticky left-0 z-20 bg-violet-50/60 py-2.5 dark:bg-violet-950/30">
                                <div className="flex items-center gap-3 px-4">
                                  <div className="h-2.5 w-2.5 shrink-0 rounded-full bg-violet-500 ring-4 ring-violet-100 dark:ring-violet-900/40" />
                                  <span className="whitespace-nowrap text-xs font-semibold text-violet-700 dark:text-violet-400">
                                    {formatDateLabel(dateKey)}
                                  </span>
                                  <span className="inline-flex whitespace-nowrap rounded-full bg-violet-100 px-2 py-0.5 text-[11px] font-medium text-violet-700 dark:bg-violet-900/30 dark:text-violet-400">
                                    {assessments.length} bảng điểm
                                  </span>
                                </div>
                              </td>
                            </tr>,
                            ...assessments.map((assessment) => {
                              const status = getAssessmentStatus(assessment, nowWallClockMs);
                              const lifecycleStatus = getAssessmentLifecycleStatus(
                                assessment,
                                nowWallClockMs,
                              );
                              const deadlineStatusKey = resolveScoreSheetAssessmentDeadlineStatus(
                                assessment.scoreDeadlineAt,
                                nowWallClockMs,
                              );
                              const deadlineStatus = deadlineStatusKey
                                ? ASSESSMENT_DEADLINE_STATUS_PRESENTATION[deadlineStatusKey]
                                : null;
                              const completedStudentCount = getCompletedStudentCount(assessment);
                              const notCompletedStudentCount = Math.max(
                                0,
                                assessment.studentCount - completedStudentCount,
                              );
                              const hasIndividuallyPublishedStudents =
                                (assessment.individuallyPublishedStudentCount ?? 0) > 0;
                              const assessmentRemovalBlocked =
                                Boolean(assessment.published) || hasIndividuallyPublishedStudents;
                              const classLabel =
                                assessment.className !== assessment.classCode
                                  ? assessment.className
                                  : assessment.assessmentName ?? assessment.className;
                              return (
                                <tr
                                  key={assessment.sessionId}
                                  className="group"
                                  data-testid={`row-score-conversion-assessment-${assessment.sessionId}`}
                                >
                                  <td className="sticky left-0 z-10 min-w-[260px] border-b border-r border-border bg-card px-3 py-2.5 shadow-[2px_0_4px_-2px_rgba(0,0,0,0.12)] group-hover:bg-accent/50">
                                    <p className="flex min-w-0 items-center gap-1.5 font-semibold text-foreground">
                                      <span
                                        className="min-w-0 truncate"
                                        title={`${classLabel}${assessment.sessionIndex != null ? ` (Buổi ${assessment.sessionIndex})` : ""}`}
                                      >
                                        {classLabel}
                                        {assessment.sessionIndex != null && (
                                          <span className="ml-1 font-normal text-muted-foreground">
                                            (Buổi {assessment.sessionIndex})
                                          </span>
                                        )}
                                      </span>
                                      {assessment.allStudentsIndividuallyPublished && (
                                        <span
                                          className="inline-flex shrink-0 items-center gap-1 rounded border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300"
                                          data-testid={`badge-assessment-published-${assessment.sessionId}`}
                                        >
                                          <CheckCircle2 className="h-3 w-3" />
                                          Đã công bố
                                        </span>
                                      )}
                                    </p>
                                    <p className="mt-0.5 truncate text-[11px] text-muted-foreground" title={assessment.classCode}>
                                      {assessment.classCode}
                                    </p>
                                    <p
                                      className="mt-1 flex min-w-0 items-center gap-1 truncate text-[11px] text-muted-foreground"
                                      title={assessment.locationName ?? "Chưa xác định cơ sở"}
                                    >
                                      <MapPin className="h-3 w-3 shrink-0" />
                                      <span className="truncate">
                                        {assessment.locationName ?? "Chưa xác định cơ sở"}
                                      </span>
                                    </p>
                                  </td>
                                  <td className="max-w-[180px] border-b border-r border-border px-3 py-2.5 group-hover:bg-accent/50">
                                    <span className="flex items-center gap-1.5">
                                      <UserRound className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                                      <span className="truncate" title={assessment.teacherNames ?? undefined}>
                                        {assessment.teacherNames ?? "Chưa phân công"}
                                      </span>
                                    </span>
                                  </td>
                                  <td className="max-w-[190px] border-b border-r border-border px-3 py-2.5 group-hover:bg-accent/50">
                                      <p className="truncate font-medium" title={getScoreSheetTemplateLabel(assessment)}>
                                        {getScoreSheetTemplateLabel(assessment)}
                                    </p>
                                  </td>
                                  <td className="border-b border-r border-border px-3 py-2 group-hover:bg-accent/50">
                                    <div className="space-y-1 whitespace-nowrap">
                                      <span className="flex items-center gap-1.5 font-medium text-foreground">
                                        <Users className="h-3.5 w-3.5 text-muted-foreground" />
                                        {assessment.studentCount} học viên
                                      </span>
                                      <span className="flex items-center gap-1.5 font-medium text-emerald-700 dark:text-emerald-400">
                                        <CheckCircle2 className="h-3.5 w-3.5" />
                                        Đã nhập: {completedStudentCount}
                                      </span>
                                      <span className="flex items-center gap-1.5 text-muted-foreground">
                                        <Circle className="h-3.5 w-3.5" />
                                        Chưa nhập: {notCompletedStudentCount}
                                      </span>
                                      {status?.key === "processing" && (
                                        <span
                                          className={`inline-flex items-center gap-1 whitespace-nowrap rounded border px-1.5 py-0.5 text-[11px] font-medium ${status.className}`}
                                          data-testid={`row-score-conversion-processing-${assessment.sessionId}`}
                                        >
                                          {status.indicator} {status.label}
                                        </span>
                                      )}
                                    </div>
                                  </td>
                                  <td className="whitespace-nowrap border-b border-r border-border px-3 py-2.5 group-hover:bg-accent/50">
                                    <span className="inline-flex items-center gap-1.5">
                                      <CalendarDays className="h-3.5 w-3.5 text-muted-foreground" />
                                      {formatAssessmentDate(assessment.examDate)}
                                    </span>
                                  </td>
                                  <td className="whitespace-nowrap border-b border-r border-border px-3 py-2.5 text-muted-foreground group-hover:bg-accent/50">
                                    <span className="inline-flex items-center gap-1.5">
                                      <Clock3 className="h-3.5 w-3.5" />
                                      {formatAssessmentDeadline(assessment.scoreDeadlineAt)}
                                    </span>
                                  </td>
                                  <td className="border-b border-r border-border px-3 py-2.5 group-hover:bg-accent/50">
                                    {lifecycleStatus ? (
                                      <span className={`inline-flex items-center gap-1 whitespace-nowrap rounded border px-1.5 py-0.5 text-[11px] font-medium ${lifecycleStatus.className}`}>
                                        {lifecycleStatus.indicator} {lifecycleStatus.label}
                                      </span>
                                    ) : (
                                      <span className="text-muted-foreground" aria-label="Chưa có trạng thái">—</span>
                                    )}
                                  </td>
                                  <td className="border-b border-r border-border px-3 py-2 group-hover:bg-accent/50">
                                    {deadlineStatus ? (
                                      <span className={`inline-flex items-center whitespace-nowrap rounded border px-1.5 py-0.5 text-[11px] font-medium ${deadlineStatus.className}`}>
                                        {deadlineStatus.label}
                                      </span>
                                    ) : (
                                      <span className="text-muted-foreground" aria-label="Chưa có hạn trả">—</span>
                                    )}
                                  </td>
                                  <td className="sticky right-0 z-10 border-b border-border bg-card px-2 py-2 text-center shadow-[-2px_0_4px_-2px_rgba(0,0,0,0.12)] group-hover:bg-accent/50">
                                    <div className="flex flex-col items-center gap-1">
                                      <Button
                                        variant="ghost"
                                        size="sm"
                                        className="h-8 px-2 text-primary"
                                        aria-label={`Xem danh sách học viên: ${getScoreSheetTemplateLabel(assessment)} - ${assessment.classCode}`}
                                        onClick={() => setSelectedAssessment(assessment)}
                                      >
                                        <Eye className="mr-1 h-3.5 w-3.5" />
                                        Xem
                                      </Button>
                                      {canDelete && (
                                        <Button
                                          variant="ghost"
                                          size="icon"
                                          className="h-7 w-7 text-destructive hover:text-destructive disabled:opacity-40"
                                          disabled={
                                            removeAssessmentMutation.isPending
                                            || assessmentRemovalBlocked
                                          }
                                          onClick={() => {
                                            if (assessmentRemovalBlocked) return;
                                            setPendingAssessmentRemoval({
                                              sessionId: assessment.sessionId,
                                              label: `${getScoreSheetTemplateLabel(assessment)} — ${assessment.classCode}${assessment.sessionIndex != null ? `, buổi ${assessment.sessionIndex}` : ""}`,
                                            });
                                          }}
                                          title={
                                            assessment.published
                                              ? "Thu hồi công bố toàn bảng trước khi xóa"
                                              : hasIndividuallyPublishedStudents
                                                ? "Thu hồi công bố riêng của tất cả học viên trước khi xóa"
                                                : "Xóa hoàn toàn bảng điểm của buổi này"
                                          }
                                          aria-label={`Xóa bảng điểm ${getScoreSheetTemplateLabel(assessment)} - ${assessment.classCode}`}
                                          data-testid={`button-delete-score-assessment-${assessment.sessionId}`}
                                        >
                                          <Trash2 className="h-4 w-4" />
                                        </Button>
                                      )}
                                    </div>
                                  </td>
                                </tr>
                              );
                            }),
                          ];
                        })
                      )}
                    </tbody>
                  </table>
                </div>
                )}
              </div>
            )}
          </TabsContent>}
        </Tabs>
      </div>
      <ScoreConversionTemplateDialog
        open={dialogOpen}
        template={viewingConversionTemplate ?? editingTemplate}
        initialTemplate={initialConversionTemplate}
        readOnly={Boolean(viewingConversionTemplate)}
        templates={savedTemplates}
        initialTypeKey={initialTypeKey}
        saving={saveMutation.isPending}
        onOpenChange={(open) => {
          setDialogOpen(open);
          if (!open) {
            setInitialConversionTemplate(null);
            setViewingConversionTemplate(null);
          }
        }}
        onSave={handleSave}
      />
      <ScoreSheetTemplateDialog
        open={scoreSheetDialogOpen}
        template={viewingScoreSheetTemplate ?? editingScoreSheetTemplate}
        initialTemplate={initialScoreSheetTemplate}
        readOnly={Boolean(viewingScoreSheetTemplate)}
        conversionTemplates={savedTemplates}
        conversionTemplatesLoading={templatesQuery.isLoading}
        saving={saveScoreSheetTemplateMutation.isPending}
        onOpenChange={(open) => {
          setScoreSheetDialogOpen(open);
          if (!open) {
            setInitialScoreSheetTemplate(null);
            setViewingScoreSheetTemplate(null);
          }
        }}
        onSave={handleSaveScoreSheetTemplate}
      />
      <Dialog open={manualCreateOpen} onOpenChange={setManualCreateOpen}>
        <DialogContent className="flex h-[85vh] max-h-[900px] flex-col overflow-hidden p-0 sm:max-w-2xl">
          <DialogHeader className="shrink-0 px-6 pt-6">
            <DialogTitle>Thêm bảng điểm thủ công</DialogTitle>
            <DialogDescription>
              Chọn lớp hoặc học viên, sau đó chọn bảng điểm mẫu để tạo bảng điểm quy đổi.
            </DialogDescription>
          </DialogHeader>
          <ScoreSheetConversionSelector
            enabled={manualCreateOpen}
            onCancel={() => setManualCreateOpen(false)}
            onSaved={() => {
              setManualCreateOpen(false);
              void queryClient.invalidateQueries({
                queryKey: ASSIGNED_SCORE_SHEET_ASSESSMENT_QUERY_KEY,
              });
            }}
          />
        </DialogContent>
      </Dialog>
      <AlertDialog
        open={Boolean(pendingTemplateDelete)}
        onOpenChange={(open) => {
          if (!open && !deletingTemplate) setPendingTemplateDelete(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {pendingTemplateDelete?.kind === "conversion"
                ? "Xóa cấu hình điểm quy đổi?"
                : "Xóa bảng điểm mẫu?"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {pendingTemplateDelete && (
                <>
                  Bạn có chắc muốn xóa <strong>{pendingTemplateDelete.name}</strong>? Thao tác này không thể hoàn tác.
                  Bảng đã được gán vào buổi học sẽ không thể xóa.
                </>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deletingTemplate}>Hủy</AlertDialogCancel>
            <Button
              variant="destructive"
              onClick={confirmTemplateDelete}
              disabled={!pendingTemplateDelete || deletingTemplate}
            >
              {deletingTemplate ? "Đang xóa..." : "Xóa"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog
        open={Boolean(pendingStudentRemoval)}
        onOpenChange={(open) => {
          if (!open && !removeAssessmentStudentMutation.isPending) {
            setPendingStudentRemoval(null);
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Xóa học viên khỏi bảng điểm?</AlertDialogTitle>
            <AlertDialogDescription>
              Xóa {pendingStudentRemoval?.studentName ?? "học viên"} khỏi bảng điểm của buổi thi này?
              <br />
              Điểm đã nhập được giữ lại và học viên có thể được thêm lại sau.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={removeAssessmentStudentMutation.isPending}>Hủy</AlertDialogCancel>
            <Button
              variant="destructive"
              disabled={!pendingStudentRemoval || removeAssessmentStudentMutation.isPending}
              onClick={() => {
                if (pendingStudentRemoval) {
                  removeAssessmentStudentMutation.mutate(pendingStudentRemoval);
                }
              }}
            >
              {removeAssessmentStudentMutation.isPending ? "Đang xóa…" : "Xóa"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog
        open={Boolean(pendingAssessmentRemoval)}
        onOpenChange={(open) => {
          if (!open && !removeAssessmentMutation.isPending) {
            setPendingAssessmentRemoval(null);
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Xóa hoàn toàn bảng điểm của buổi này?</AlertDialogTitle>
            <AlertDialogDescription>
              Bảng điểm <strong>{pendingAssessmentRemoval?.label ?? ""}</strong> và toàn bộ điểm đã nhập sẽ bị xóa.
              Bảng điểm mẫu và các buổi học khác không bị ảnh hưởng. Học viên và giáo viên sẽ không còn thấy bảng điểm này.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={removeAssessmentMutation.isPending}>Hủy</AlertDialogCancel>
            <Button
              variant="destructive"
              disabled={!pendingAssessmentRemoval || removeAssessmentMutation.isPending}
              onClick={() => {
                if (pendingAssessmentRemoval) {
                  removeAssessmentMutation.mutate(pendingAssessmentRemoval.sessionId);
                }
              }}
            >
              {removeAssessmentMutation.isPending ? "Đang xóa…" : "Xóa hoàn toàn"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <StaffScoreSheetAssessmentStudentsDialog
        assessment={selectedAssessment}
        open={!!selectedAssessment}
        canManageScores={canEdit}
        canDeleteRoster={canDelete}
        canEnterScores={
          canCreate
          && selectedAssessment !== null
          && getAssessmentStatus(selectedAssessment, nowWallClockMs)?.key !== "not_started"
        }
        canEditScores={
          canEdit
          && selectedAssessment !== null
          && getAssessmentStatus(selectedAssessment, nowWallClockMs)?.key !== "not_started"
        }
        canManagePublication
        onOpenChange={(open) => {
          if (!open) setSelectedAssessment(null);
        }}
      />
      <StaffScoreSheetAssessmentScoreDialog
        assessment={studentDialogTarget?.assessment ?? null}
        student={studentDialogTarget ? {
          studentId: studentDialogTarget.student.studentId,
          code: studentDialogTarget.student.studentCode,
          fullName: studentDialogTarget.student.studentName,
          individuallyPublished: studentDialogTarget.student.individuallyPublished,
          hasPublishableScore: studentDialogTarget.student.hasPublishableScore,
        } : null}
        mode={studentDialogTarget?.mode ?? "edit"}
        canManagePublication={canEdit}
        open={!!studentDialogTarget}
        onOpenChange={(open) => {
          if (!open) setStudentDialogTarget(null);
        }}
        onSaved={() => {
          void assignedScoreSheetStudentsQuery.refetch();
          void assignedScoreSheetAssessmentsQuery.refetch();
          void queryClient.invalidateQueries({ queryKey: TEMPLATE_USAGE_QUERY_KEY });
        }}
      />
    </DashboardLayout>
  );
}