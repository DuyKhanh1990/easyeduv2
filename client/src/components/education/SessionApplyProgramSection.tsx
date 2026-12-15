import { useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import type { ScoreSheetTemplate } from "@shared/score-sheet-template";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { Check, ChevronsUpDown } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogDescription,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

interface SessionApplyProgramSectionProps {
  classId: string;
  classSessions: any[] | undefined;
  allEvaluationCriteria: any[] | undefined;
  allScoreSheetAssessments: any[] | undefined;
  selectedClassSessionId: string | null;
  isApplyProgramOpen: boolean;
  setIsApplyProgramOpen: (open: boolean) => void;
  applyProgramId: string;
  setApplyProgramId: (id: string) => void;
  applyProgramFromIdx: number;
  setApplyProgramFromIdx: (idx: number) => void;
  applyProgramToIdx: number;
  setApplyProgramToIdx: (idx: number) => void;
  isApplyCriteriaOpen: boolean;
  setIsApplyCriteriaOpen: (open: boolean) => void;
  applyCriteriaId: string;
  setApplyCriteriaId: (id: string) => void;
  applyCriteriaFromIdx: number;
  setApplyCriteriaFromIdx: (idx: number) => void;
  applyCriteriaToIdx: number;
  setApplyCriteriaToIdx: (idx: number) => void;
  isApplyScoreSheetOpen: boolean;
  setIsApplyScoreSheetOpen: (open: boolean) => void;
  applyScoreSheetId: string;
  setApplyScoreSheetId: (id: string) => void;
  applyScoreSheetFromIdx: number;
  setApplyScoreSheetFromIdx: (idx: number) => void;
  applyScoreSheetToIdx: number;
  setApplyScoreSheetToIdx: (idx: number) => void;
}

export function SessionApplyProgramSection({
  classId,
  classSessions,
  allEvaluationCriteria,
  allScoreSheetAssessments,
  selectedClassSessionId,
  isApplyProgramOpen,
  setIsApplyProgramOpen,
  applyProgramId,
  setApplyProgramId,
  applyProgramFromIdx,
  setApplyProgramFromIdx,
  applyProgramToIdx,
  setApplyProgramToIdx,
  isApplyCriteriaOpen,
  setIsApplyCriteriaOpen,
  applyCriteriaId,
  setApplyCriteriaId,
  applyCriteriaFromIdx,
  setApplyCriteriaFromIdx,
  applyCriteriaToIdx,
  setApplyCriteriaToIdx,
  isApplyScoreSheetOpen,
  setIsApplyScoreSheetOpen,
  applyScoreSheetId,
  setApplyScoreSheetId,
  applyScoreSheetFromIdx,
  setApplyScoreSheetFromIdx,
  applyScoreSheetToIdx,
  setApplyScoreSheetToIdx,
}: SessionApplyProgramSectionProps) {
  const { toast } = useToast();
  const [programPickerOpen, setProgramPickerOpen] = useState(false);
  const [scoreSheetPickerOpen, setScoreSheetPickerOpen] = useState(false);
  const [applyProgramContentStartSession, setApplyProgramContentStartSession] = useState(1);

  const {
    data: allCoursePrograms,
    isLoading: courseProgramsLoading,
    isError: courseProgramsError,
  } = useQuery<any[]>({
    queryKey: ["/api/course-programs"],
  });
  const selectedCourseProgram = (allCoursePrograms ?? []).find(
    (program: any) => program.id === applyProgramId,
  );
  const {
    data: selectedProgramContents,
    isLoading: selectedProgramContentsLoading,
  } = useQuery<any[]>({
    queryKey: [`/api/course-programs/${applyProgramId}/contents`],
    enabled: !!applyProgramId,
  });
  const programSessionCount = Math.floor(Number(selectedCourseProgram?.sessions ?? 0));
  const programSessionOptions = Array.from(
    { length: Math.min(Math.max(programSessionCount, 0), 500) },
    (_, index) => {
      const sessionNumber = index + 1;
      const titles = Array.from(new Set(
        (selectedProgramContents ?? [])
          .filter((content: any) => Math.round(Number(content.sessionNumber)) === sessionNumber)
          .map((content: any) => String(content.title ?? "").trim())
          .filter(Boolean),
      ));
      return { sessionNumber, titles };
    },
  );

  const { data: allScoreSheets } = useQuery<any[]>({
    queryKey: ["/api/score-sheets"],
  });

  const {
    data: allScoreSheetTemplates,
    isLoading: scoreSheetTemplatesLoading,
    isError: scoreSheetTemplatesError,
  } = useQuery<ScoreSheetTemplate[]>({
    queryKey: [`/api/classes/${classId}/score-sheet-templates`],
    enabled: !!classId,
  });

  // A session's business number is sessionIndex, not its position in the
  // response array. Keep all range selectors on the same canonical order.
  const orderedClassSessions = [...(classSessions || [])].sort((a, b) => {
    const indexA = a.sessionIndex ?? Number.MAX_SAFE_INTEGER;
    const indexB = b.sessionIndex ?? Number.MAX_SAFE_INTEGER;
    return indexA !== indexB ? indexA - indexB : a.id.localeCompare(b.id);
  });
  const normalizedScoreSheetSelection = applyScoreSheetId.includes(":")
    ? applyScoreSheetId
    : applyScoreSheetId
      ? `sheet:${applyScoreSheetId}`
      : "";
  const [selectedScoreSheetKind, selectedScoreSheetId] = normalizedScoreSheetSelection.split(":");
  const selectedLegacyScoreSheet = selectedScoreSheetKind === "sheet"
    ? allScoreSheets?.find((sheet: any) => sheet.id === selectedScoreSheetId)
    : null;
  const selectedAssessment = selectedScoreSheetKind === "assessment"
    ? allScoreSheetAssessments?.find((assessment: any) => assessment.id === selectedScoreSheetId)
    : null;
  const selectedScoreSheetTemplate = selectedScoreSheetKind === "template"
    ? allScoreSheetTemplates?.find((template) => template.id === selectedScoreSheetId)
    : null;
  const scoreSheetTemplateOptions = allScoreSheetTemplates ?? [];
  const selectedAssessmentTemplate =
    selectedAssessment?.currentTemplate ?? selectedAssessment?.templateSnapshot;
  const selectedAssessmentTemplateName =
    selectedAssessmentTemplate?.name
    ?? "Bảng điểm mẫu";
  const selectedAssessmentTemplateCode = selectedAssessmentTemplate?.code;
  const selectedScoreSheetLabel = selectedScoreSheetTemplate
    ? `${selectedScoreSheetTemplate.code} — ${selectedScoreSheetTemplate.name}`
    : selectedAssessment
    ? `${selectedAssessment.code} — ${selectedAssessment.name}${
        selectedAssessmentTemplateCode || selectedAssessmentTemplateName !== selectedAssessment.name
          ? ` · Mẫu: ${[selectedAssessmentTemplateCode, selectedAssessmentTemplateName].filter(Boolean).join(" — ")}`
          : ""
      }`
    : selectedLegacyScoreSheet?.name ?? "";

  const applyScoreSheetMutation = useMutation({
    mutationFn: async (data: {
      scoreSheetId?: string;
      scoreSheetAssessmentId?: string;
      scoreSheetTemplateId?: string;
      fromSessionIndex: number;
      toSessionIndex: number;
    }) => {
      return apiRequest("POST", `/api/classes/${classId}/apply-score-sheet`, data);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/classes"] });
      queryClient.invalidateQueries({ queryKey: [`/api/classes/${classId}`] });
      queryClient.invalidateQueries({ queryKey: [`/api/classes/${classId}/sessions`] });
      queryClient.invalidateQueries({ queryKey: ["/api/score-sheet-assessments"] });
      queryClient.invalidateQueries({ queryKey: ["/api/score-sheet-assessments/assigned"] });
      queryClient.invalidateQueries({ queryKey: ["/api/my-space/score-sheet/staff-assessments"] });
      toast({ title: "Áp dụng bảng điểm thành công" });
      setIsApplyScoreSheetOpen(false);
      setApplyScoreSheetId("");
    },
    onError: (err: any) => {
      toast({ title: "Lỗi", description: err.message || "Không thể áp dụng bảng điểm", variant: "destructive" });
    },
  });

  const applyProgramMutation = useMutation({
    mutationFn: async (data: {
      programId: string;
      programStartSessionNumber: number;
      fromSessionIndex: number;
      toSessionIndex: number;
    }) => {
      const response = await apiRequest("POST", `/api/classes/${classId}/apply-program`, data);
      return response.json();
    },
    onSuccess: (result: any) => {
      queryClient.invalidateQueries({ queryKey: [`/api/classes/${classId}/sessions`] });
      queryClient.invalidateQueries({ queryKey: ["/api/class-sessions"] });
      // Invalidate ALL session content queries so every session shows fresh content
      queryClient.invalidateQueries({
        predicate: (query) => {
          const key = query.queryKey[0];
          return typeof key === "string" && key.includes("/api/class-sessions/") && key.includes("/contents");
        },
      });
      toast({
        title: result?.activityLogSaved === false
          ? "Đã gán chương trình nhưng chưa lưu được nhật ký"
          : "Áp dụng chương trình thành công",
        description: result?.activityLogSaved === false
          ? "Nội dung đã được áp dụng. Vui lòng báo quản trị viên để kiểm tra lỗi ghi nhật ký."
          : undefined,
        variant: result?.activityLogSaved === false ? "destructive" : "default",
      });
      setIsApplyProgramOpen(false);
      setApplyProgramId("");
      setApplyProgramContentStartSession(1);
    },
    onError: (err: any) => {
      toast({ title: "Lỗi", description: err.message || "Không thể áp dụng chương trình", variant: "destructive" });
    },
  });

  const applyCriteriaMutation = useMutation({
    mutationFn: async (data: { criteriaId: string; fromSessionIndex: number; toSessionIndex: number }) => {
      return apiRequest("POST", `/api/classes/${classId}/apply-criteria`, data);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/classes"] });
      queryClient.invalidateQueries({ queryKey: [`/api/classes/${classId}`] });
      queryClient.invalidateQueries({ queryKey: [`/api/classes/${classId}/sessions`] });
      toast({ title: "Áp dụng tiêu chí thành công" });
      setIsApplyCriteriaOpen(false);
      setApplyCriteriaId("");
    },
    onError: (err: any) => {
      toast({ title: "Lỗi", description: err.message || "Không thể áp dụng tiêu chí", variant: "destructive" });
    },
  });

  return (
    <>
      {/* Apply Program Dialog */}
      <Dialog open={isApplyProgramOpen} onOpenChange={setIsApplyProgramOpen}>
        <DialogContent className="w-[80vw] max-w-[80vw]">
          <DialogHeader>
            <DialogTitle>Áp dụng chương trình học</DialogTitle>
            <DialogDescription>Chọn chương trình và phạm vi buổi học để áp dụng nội dung</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5 min-w-0">
                <label className="text-sm font-medium">Chương trình</label>
                <Popover open={programPickerOpen} onOpenChange={setProgramPickerOpen}>
                  <PopoverTrigger asChild>
                    <Button
                      type="button"
                      variant="outline"
                      role="combobox"
                      aria-expanded={programPickerOpen}
                      data-testid="select-apply-program"
                      className="w-full justify-between font-normal"
                    >
                      <span className="truncate">
                        {selectedCourseProgram?.name || "Chọn chương trình..."}
                      </span>
                      <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent className="w-[var(--radix-popover-trigger-width)] p-0" align="start">
                    <Command>
                      <CommandInput placeholder="Tìm theo tên hoặc mã chương trình..." />
                      <CommandList>
                        <CommandEmpty>
                          {courseProgramsLoading
                            ? "Đang tải danh sách chương trình..."
                            : courseProgramsError
                              ? "Không thể tải danh sách chương trình."
                              : "Không tìm thấy chương trình phù hợp với quyền cơ sở của bạn."}
                        </CommandEmpty>
                        <CommandGroup>
                          {(allCoursePrograms ?? []).map((program: any) => (
                            <CommandItem
                              key={program.id}
                              value={`${program.code ?? ""} ${program.name ?? ""}`}
                              onSelect={() => {
                                setApplyProgramId(program.id);
                                setApplyProgramContentStartSession(1);
                                setProgramPickerOpen(false);
                              }}
                            >
                              <Check
                                className={`mr-2 h-4 w-4 ${
                                  applyProgramId === program.id ? "opacity-100" : "opacity-0"
                                }`}
                              />
                              <span className="truncate">
                                {program.name}
                                {program.code ? ` · ${program.code}` : ""}
                              </span>
                            </CommandItem>
                          ))}
                        </CommandGroup>
                      </CommandList>
                    </Command>
                  </PopoverContent>
                </Popover>
              </div>
              <div className="space-y-1.5 min-w-0">
                <label className="text-sm font-medium">Nội dung bắt đầu</label>
                <Select
                  value={String(applyProgramContentStartSession)}
                  onValueChange={(value) => setApplyProgramContentStartSession(Number(value))}
                  disabled={!applyProgramId || selectedProgramContentsLoading || programSessionOptions.length === 0}
                >
                  <SelectTrigger data-testid="select-apply-program-content-start">
                    <SelectValue placeholder={applyProgramId ? "Chọn buổi nội dung..." : "Chọn chương trình trước"} />
                  </SelectTrigger>
                  <SelectContent className="max-w-[76vw]">
                    {programSessionOptions.map(({ sessionNumber, titles }) => (
                      <SelectItem key={sessionNumber} value={String(sessionNumber)}>
                        <span className="block max-w-[70vw] truncate">
                          Buổi {sessionNumber}{titles.length > 0 ? ` — ${titles.join(" · ")}` : " — Chưa có tiêu đề"}
                        </span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label className="text-sm font-medium">Từ buổi</label>
                <Select value={String(applyProgramFromIdx)} onValueChange={(v) => setApplyProgramFromIdx(Number(v))}>
                  <SelectTrigger data-testid="select-apply-program-from">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {orderedClassSessions.map((s: any) => (
                      <SelectItem key={s.id} value={String(s.sessionIndex)}>Buổi {s.sessionIndex}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <label className="text-sm font-medium">Đến buổi</label>
                <Select value={String(applyProgramToIdx)} onValueChange={(v) => setApplyProgramToIdx(Number(v))}>
                  <SelectTrigger data-testid="select-apply-program-to">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {orderedClassSessions.filter((s: any) => s.sessionIndex >= applyProgramFromIdx).map((s: any) => (
                      <SelectItem key={s.id} value={String(s.sessionIndex)}>Buổi {s.sessionIndex}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setIsApplyProgramOpen(false)}>Huỷ</Button>
            <Button
              data-testid="btn-confirm-apply-program"
              disabled={!applyProgramId || applyProgramMutation.isPending}
              onClick={() => {
                if (!applyProgramId) return;
                applyProgramMutation.mutate({
                  programId: applyProgramId,
                  programStartSessionNumber: applyProgramContentStartSession,
                  fromSessionIndex: applyProgramFromIdx,
                  toSessionIndex: applyProgramToIdx,
                });
              }}
            >
              {applyProgramMutation.isPending ? "Đang lưu..." : "Lưu lại"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Apply Criteria Dialog */}
      <Dialog open={isApplyCriteriaOpen} onOpenChange={setIsApplyCriteriaOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Áp dụng tiêu chí đánh giá</DialogTitle>
            <DialogDescription>Chọn tiêu chí và phạm vi buổi học để áp dụng</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="space-y-1.5">
              <label className="text-sm font-medium">Tiêu chí</label>
              <Select value={applyCriteriaId} onValueChange={setApplyCriteriaId}>
                <SelectTrigger data-testid="select-apply-criteria">
                  <SelectValue placeholder="Chọn tiêu chí..." />
                </SelectTrigger>
                <SelectContent>
                  {(allEvaluationCriteria || []).map((c: any) => (
                    <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label className="text-sm font-medium">Từ buổi</label>
                <Select value={String(applyCriteriaFromIdx)} onValueChange={(v) => setApplyCriteriaFromIdx(Number(v))}>
                  <SelectTrigger data-testid="select-apply-criteria-from">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {orderedClassSessions.map((s: any) => (
                      <SelectItem key={s.id} value={String(s.sessionIndex)}>Buổi {s.sessionIndex}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <label className="text-sm font-medium">Đến buổi</label>
                <Select value={String(applyCriteriaToIdx)} onValueChange={(v) => setApplyCriteriaToIdx(Number(v))}>
                  <SelectTrigger data-testid="select-apply-criteria-to">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {orderedClassSessions.filter((s: any) => s.sessionIndex >= applyCriteriaFromIdx).map((s: any) => (
                      <SelectItem key={s.id} value={String(s.sessionIndex)}>Buổi {s.sessionIndex}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setIsApplyCriteriaOpen(false)}>Huỷ</Button>
            <Button
              data-testid="btn-confirm-apply-criteria"
              disabled={!applyCriteriaId || applyCriteriaMutation.isPending}
              onClick={() => {
                if (!applyCriteriaId) return;
                applyCriteriaMutation.mutate({ criteriaId: applyCriteriaId, fromSessionIndex: applyCriteriaFromIdx, toSessionIndex: applyCriteriaToIdx });
              }}
            >
              {applyCriteriaMutation.isPending ? "Đang lưu..." : "Lưu lại"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {/* Apply Score Sheet Dialog */}
      <Dialog open={isApplyScoreSheetOpen} onOpenChange={setIsApplyScoreSheetOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Áp dụng bảng điểm</DialogTitle>
            <DialogDescription>
              Chọn bảng điểm và phạm vi buổi học để áp dụng. Với cấu hình bảng điểm, ngày thi thực tế lấy theo ngày của từng buổi.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="space-y-1.5">
              <label className="text-sm font-medium">Bảng điểm</label>
              <Popover open={scoreSheetPickerOpen} onOpenChange={setScoreSheetPickerOpen}>
                <PopoverTrigger asChild>
                  <Button
                    type="button"
                    variant="outline"
                    role="combobox"
                    aria-expanded={scoreSheetPickerOpen}
                    data-testid="select-apply-score-sheet"
                    className="w-full justify-between font-normal"
                  >
                    <span className="truncate">{selectedScoreSheetLabel || "Chọn bảng điểm..."}</span>
                    <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-[var(--radix-popover-trigger-width)] p-0" align="start">
                  <Command>
                    <CommandInput placeholder="Tìm mã hoặc tên bảng điểm..." />
                    <CommandList>
                      <CommandEmpty>
                        {scoreSheetTemplatesLoading
                          ? "Đang tải bảng điểm mẫu..."
                          : scoreSheetTemplatesError
                            ? "Không thể tải danh sách bảng điểm mẫu."
                            : "Không tìm thấy bảng điểm phù hợp."}
                      </CommandEmpty>
                      {(allScoreSheets?.length ?? 0) > 0 && (
                        <CommandGroup heading="Bảng điểm thường">
                          {allScoreSheets?.map((sheet: any) => (
                            <CommandItem
                              key={`sheet:${sheet.id}`}
                              value={`sheet ${sheet.name} ${sheet.id}`}
                              onSelect={() => {
                                setApplyScoreSheetId(`sheet:${sheet.id}`);
                                setScoreSheetPickerOpen(false);
                              }}
                            >
                              <Check className={`mr-2 h-4 w-4 ${normalizedScoreSheetSelection === `sheet:${sheet.id}` ? "opacity-100" : "opacity-0"}`} />
                              {sheet.name}
                            </CommandItem>
                          ))}
                        </CommandGroup>
                      )}
                      {scoreSheetTemplateOptions.length > 0 && (
                        <CommandGroup heading="Bảng điểm quy đổi">
                          {scoreSheetTemplateOptions.map((template) => (
                            <CommandItem
                              key={`template:${template.id}`}
                              value={[
                                template.code,
                                template.name,
                                template.id,
                              ].filter(Boolean).join(" ")}
                              onSelect={() => {
                                setApplyScoreSheetId(`template:${template.id}`);
                                setScoreSheetPickerOpen(false);
                              }}
                            >
                              <Check className={`mr-2 h-4 w-4 ${normalizedScoreSheetSelection === `template:${template.id}` ? "opacity-100" : "opacity-0"}`} />
                              <span className="min-w-0">
                                <span className="block truncate">{template.code} — {template.name}</span>
                                  <span className="block truncate text-xs text-muted-foreground">
                                    {template.scoreConversionTemplateId
                                      ? "Có bảng quy đổi"
                                      : "Không áp dụng bảng quy đổi"}
                                  </span>
                              </span>
                            </CommandItem>
                          ))}
                        </CommandGroup>
                      )}
                    </CommandList>
                  </Command>
                </PopoverContent>
              </Popover>
            </div>
            {(selectedAssessment || selectedScoreSheetTemplate) && (
              <p className="text-xs text-muted-foreground">
                Ngày thi thực tế của mỗi buổi sẽ lấy từ ngày học đã xếp trên lịch.
              </p>
            )}
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label className="text-sm font-medium">Từ buổi</label>
                <Select value={String(applyScoreSheetFromIdx)} onValueChange={(v) => setApplyScoreSheetFromIdx(Number(v))}>
                  <SelectTrigger data-testid="select-apply-score-sheet-from">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {orderedClassSessions.map((s: any) => (
                      <SelectItem key={s.id} value={String(s.sessionIndex)}>Buổi {s.sessionIndex}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <label className="text-sm font-medium">Đến buổi</label>
                <Select value={String(applyScoreSheetToIdx)} onValueChange={(v) => setApplyScoreSheetToIdx(Number(v))}>
                  <SelectTrigger data-testid="select-apply-score-sheet-to">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {orderedClassSessions.filter((s: any) => s.sessionIndex >= applyScoreSheetFromIdx).map((s: any) => (
                      <SelectItem key={s.id} value={String(s.sessionIndex)}>Buổi {s.sessionIndex}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setIsApplyScoreSheetOpen(false)}>Huỷ</Button>
            <Button
              data-testid="btn-confirm-apply-score-sheet"
              disabled={!applyScoreSheetId || applyScoreSheetMutation.isPending}
              onClick={() => {
                if (!applyScoreSheetId) return;
                const [kind, selectedId] = normalizedScoreSheetSelection.split(":");
                applyScoreSheetMutation.mutate({
                  ...(kind === "assessment"
                    ? { scoreSheetAssessmentId: selectedId }
                    : kind === "template"
                      ? { scoreSheetTemplateId: selectedId }
                    : { scoreSheetId: selectedId }),
                  fromSessionIndex: applyScoreSheetFromIdx,
                  toSessionIndex: applyScoreSheetToIdx,
                });
              }}
            >
              {applyScoreSheetMutation.isPending ? "Đang lưu..." : "Lưu lại"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
