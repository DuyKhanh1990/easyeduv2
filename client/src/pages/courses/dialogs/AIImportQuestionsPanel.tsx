import { useRef, useState } from "react";
import { AlertCircle, FileText, Image as ImageIcon, Loader2, Sparkles, Trash2, Upload, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";

const QUESTION_TYPES = [
  { value: "single_choice", label: "Trắc nghiệm một đáp án" },
  { value: "multiple_choice", label: "Trắc nghiệm nhiều đáp án" },
  { value: "fill_blank", label: "Điền vào chỗ trống" },
  { value: "essay", label: "Tự luận" },
  { value: "matching", label: "Câu hỏi nối" },
];

const TYPE_LABELS = Object.fromEntries(QUESTION_TYPES.map((type) => [type.value, type.label]));
const MAX_FILE_SIZE = 15 * 1024 * 1024;

export type AIImportedQuestion = {
  type: string;
  title: string | null;
  content: string;
  options: any;
  correctAnswer: string | null;
  score: string;
  difficulty: string | null;
  explanation: string | null;
  reviewNotes: string[];
};

type Props = {
  isSaving: boolean;
  onImport: (questions: AIImportedQuestion[]) => Promise<unknown>;
  onCancel: () => void;
};

function makeOptionId(index: number) {
  return index < 26 ? String.fromCharCode(65 + index) : `O${index + 1}`;
}

function isStructurallyReady(question: AIImportedQuestion) {
  if (!question.content.trim()) return false;
  const score = Number(question.score);
  if (!Number.isFinite(score) || score <= 0 || score > 999.99) return false;
  if (question.type === "single_choice" || question.type === "multiple_choice") {
    if (!Array.isArray(question.options)) return false;
    const options = question.options.filter((option: any) => option?.text?.trim());
    if (options.length < 2 || !question.correctAnswer?.trim()) return false;
    const validIds = new Set(options.map((option: any) => String(option.id).toUpperCase()));
    const answerIds = question.correctAnswer.toUpperCase().split(/[,;\s]+/).filter(Boolean);
    return answerIds.length > 0 && answerIds.every((answer) => validIds.has(answer));
  }
  if (question.type === "fill_blank") {
    return Array.isArray(question.options) && question.options.length > 0
      && question.options.every((blank: any) => Array.isArray(blank?.answers) && blank.answers.some((answer: string) => answer.trim()));
  }
  if (question.type === "matching") {
    return Array.isArray(question.options) && question.options.filter((pair: any) => pair?.left?.text?.trim() && pair?.right?.text?.trim()).length >= 2;
  }
  return question.type === "essay";
}

export function AIImportQuestionsPanel({ isSaving, onImport, onCancel }: Props) {
  const { toast } = useToast();
  const inputRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [isDragOver, setIsDragOver] = useState(false);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [questions, setQuestions] = useState<AIImportedQuestion[]>([]);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [fileWarnings, setFileWarnings] = useState<string[]>([]);

  function updateQuestion(index: number, patch: Partial<AIImportedQuestion>) {
    setQuestions((current) => current.map((question, i) => i === index ? { ...question, ...patch } : question));
  }

  function resetFile() {
    setFile(null);
    setQuestions([]);
    setSelected(new Set());
    setFileWarnings([]);
    if (inputRef.current) inputRef.current.value = "";
  }

  async function analyzeFile(nextFile: File) {
    const supported = /\.(pdf|docx|png|jpe?g|webp)$/i.test(nextFile.name);
    if (!supported) {
      toast({ title: "Chỉ hỗ trợ ảnh PNG/JPG/WEBP, PDF và Word DOCX", variant: "destructive" });
      return;
    }
    if (nextFile.size > MAX_FILE_SIZE) {
      toast({ title: "File vượt quá giới hạn 15 MB", variant: "destructive" });
      return;
    }

    setFile(nextFile);
    setQuestions([]);
    setSelected(new Set());
    setFileWarnings([]);
    setIsAnalyzing(true);
    try {
      const formData = new FormData();
      formData.append("file", nextFile);
      const response = await fetch("/api/ai/import-questions", {
        method: "POST",
        body: formData,
        credentials: "include",
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data?.message || "Không thể nhận diện câu hỏi từ file.");
      const normalized: AIImportedQuestion[] = Array.isArray(data.questions) ? data.questions : [];
      if (!normalized.length) throw new Error("AI chưa nhận diện được câu hỏi trong file.");
      setQuestions(normalized);
      setSelected(new Set(normalized.map((_, index) => index)));
      setFileWarnings(Array.isArray(data.warnings) ? data.warnings.filter((warning: unknown) => typeof warning === "string") : []);
      toast({ title: `AI nhận diện được ${normalized.length} câu hỏi`, description: "Kiểm tra và chỉnh sửa trước khi lưu." });
    } catch (error: any) {
      toast({
        title: error?.message || "Không thể nhận diện câu hỏi từ file.",
        variant: "destructive",
      });
    } finally {
      setIsAnalyzing(false);
    }
  }

  function handleFileInput(event: React.ChangeEvent<HTMLInputElement>) {
    const nextFile = event.target.files?.[0];
    if (nextFile) void analyzeFile(nextFile);
  }

  function handleDrop(event: React.DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setIsDragOver(false);
    const nextFile = event.dataTransfer.files?.[0];
    if (nextFile) void analyzeFile(nextFile);
  }

  async function handleSaveSelected() {
    const chosen = questions.filter((_, index) => selected.has(index));
    if (!chosen.length) {
      toast({ title: "Chọn ít nhất một câu hỏi để nhập", variant: "destructive" });
      return;
    }
    const invalidIndexes = chosen
      .map((question, index) => ({ question, index }))
      .filter(({ question }) => !isStructurallyReady(question));
    if (invalidIndexes.length) {
      toast({
        title: `${invalidIndexes.length} câu còn thiếu nội dung, đáp án hoặc cấu trúc hợp lệ`,
        description: "Hãy kiểm tra các câu được đánh dấu trước khi lưu.",
        variant: "destructive",
      });
      return;
    }
    try {
      await onImport(chosen);
    } catch {
      // The parent import mutation owns the user-facing error toast.
    }
  }

  function toggleSelected(index: number) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  }

  function removeQuestion(index: number) {
    setQuestions((current) => current.filter((_, i) => i !== index));
    setSelected((current) => {
      const next = new Set<number>();
      for (const oldIndex of current) {
        if (oldIndex < index) next.add(oldIndex);
        else if (oldIndex > index) next.add(oldIndex - 1);
      }
      return next;
    });
  }

  function changeQuestionType(index: number, type: string) {
    const current = questions[index];
    let options = current.options;
    if (type === "essay") options = null;
    else if (type === "single_choice" || type === "multiple_choice") {
      options = current.type === "single_choice" || current.type === "multiple_choice"
        ? current.options
        : [{ id: "A", text: "" }, { id: "B", text: "" }];
    } else if (type === "fill_blank" && current.type !== "fill_blank") {
      options = [{ id: "1", score: 1, answers: [] }];
    } else if (type === "matching" && current.type !== "matching") {
      options = [{ id: "pair-1", left: { text: "" }, right: { text: "" } }, { id: "pair-2", left: { text: "" }, right: { text: "" } }];
    }
    const preserveAnswer = current.type === "single_choice" && type === "multiple_choice"
      || current.type === "multiple_choice" && type === "single_choice";
    updateQuestion(index, { type, options, correctAnswer: type === current.type || preserveAnswer ? current.correctAnswer : null });
  }

  function addChoiceOption(index: number) {
    const question = questions[index];
    const options = Array.isArray(question.options) ? [...question.options] : [];
    if (options.length >= 8) return;
    options.push({ id: makeOptionId(options.length), text: "" });
    updateQuestion(index, { options });
  }

  function addBlank(index: number) {
    const question = questions[index];
    const options = Array.isArray(question.options) ? [...question.options] : [];
    options.push({ id: String(options.length + 1), score: 1, answers: [] });
    updateQuestion(index, { options });
  }

  function addMatchingPair(index: number) {
    const question = questions[index];
    const options = Array.isArray(question.options) ? [...question.options] : [];
    options.push({
      id: `pair-${options.length + 1}`,
      left: { text: "" },
      right: { text: "" },
    });
    updateQuestion(index, { options });
  }

  const selectedCount = selected.size;
  const isBusy = isAnalyzing || isSaving;
  const hasResults = questions.length > 0;

  function renderInfoCard() {
    return (
      <div className="rounded-lg border border-violet-200 bg-violet-50/70 p-4 dark:border-violet-900 dark:bg-violet-950/20">
        <div className="flex items-start gap-3">
          <Sparkles className="mt-0.5 h-5 w-5 shrink-0 text-violet-600" />
          <div className="space-y-1">
            <p className="text-sm font-semibold text-violet-900 dark:text-violet-200">Nhận diện câu hỏi bằng AI</p>
            <p className="text-xs leading-relaxed text-muted-foreground">
              Tải ảnh, PDF hoặc Word có sẵn. AI sẽ tự tách câu và nhận diện loại câu hỏi; bạn có thể sửa từng câu trước khi nhập.
            </p>
            <p className="text-[11px] text-muted-foreground">
              File được gửi tới AI đang cấu hình để xử lý; hệ thống không lưu file gốc. Hình minh họa không tự gắn vào câu đã nhập. Giới hạn 15 MB.
            </p>
          </div>
        </div>
      </div>
    );
  }

  function renderFileCard() {
    if (!file) return null;
    return (
      <div className="flex items-center gap-3 rounded-lg border bg-background p-3">
        {/\.(png|jpe?g|webp)$/i.test(file.name)
          ? <ImageIcon className="h-5 w-5 shrink-0 text-blue-600" />
          : <FileText className="h-5 w-5 shrink-0 text-blue-600" />}
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium">{file.name}</p>
          <p className="text-xs text-muted-foreground">
            {(file.size / 1024).toFixed(1)} KB
            {isAnalyzing ? " · Đang đọc và tách câu hỏi..." : questions.length ? ` · ${questions.length} câu được nhận diện` : ""}
          </p>
        </div>
        {isAnalyzing ? <Loader2 className="h-4 w-4 animate-spin text-violet-600" /> : (
          <div className="flex items-center gap-1">
            {questions.length === 0 && (
              <Button variant="outline" size="sm" onClick={() => void analyzeFile(file)} disabled={isBusy}>
                Thử lại
              </Button>
            )}
            <Button variant="ghost" size="icon" className="h-8 w-8" onClick={resetFile} disabled={isBusy} aria-label="Xóa file">
              <X className="h-4 w-4" />
            </Button>
          </div>
        )}
      </div>
    );
  }

  function renderWarnings() {
    if (fileWarnings.length === 0) return null;
    return (
      <div className="space-y-1 rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 dark:bg-amber-950/20 dark:text-amber-200">
        {fileWarnings.map((warning, index) => <p key={index}>{warning}</p>)}
      </div>
    );
  }

  function renderDropZone() {
    return (
      <div
        onDrop={handleDrop}
        onDragOver={(event) => { event.preventDefault(); setIsDragOver(true); }}
        onDragLeave={() => setIsDragOver(false)}
        onClick={() => inputRef.current?.click()}
        data-testid="ai-import-drop-zone"
        className={`flex min-h-44 cursor-pointer flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed p-6 text-center transition-colors ${
          isDragOver ? "border-violet-500 bg-violet-50 dark:bg-violet-950/20" : "border-border hover:border-violet-400 hover:bg-muted/30"
        }`}
      >
        <Upload className={`h-8 w-8 ${isDragOver ? "text-violet-600" : "text-muted-foreground"}`} />
        <p className="text-sm font-medium">
          Kéo thả tài liệu vào đây hoặc <span className="text-violet-700 underline underline-offset-2">chọn file</span>
        </p>
        <p className="text-xs text-muted-foreground">Ảnh PNG/JPG/WEBP · PDF · Word DOCX</p>
        <input
          ref={inputRef}
          type="file"
          accept=".pdf,.docx,.png,.jpg,.jpeg,.webp"
          className="hidden"
          onChange={handleFileInput}
          data-testid="input-ai-import-file"
        />
      </div>
    );
  }

  return (
    <div className={hasResults ? "flex min-h-0 flex-1 flex-col" : "space-y-4"}>
      {hasResults ? (
        <div className="grid min-h-0 flex-1 gap-4 lg:grid-cols-[260px_minmax(0,1fr)]">
          <aside className="flex min-h-0 flex-col gap-3 overflow-y-auto pr-1">
            {renderInfoCard()}
            {renderFileCard()}
            {renderWarnings()}
          </aside>

          <section className="flex min-h-0 min-w-0 flex-col gap-3">
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
            <div>
              <p className="text-sm font-semibold">Kiểm tra câu hỏi nhận diện được</p>
              <p className="text-xs text-muted-foreground">Có thể sửa nội dung và loại câu trước khi lưu.</p>
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setSelected(selected.size === questions.length ? new Set() : new Set(questions.map((_, index) => index)))}
              disabled={isBusy}
            >
              {selected.size === questions.length ? "Bỏ chọn tất cả" : "Chọn tất cả"}
            </Button>
          </div>

          <div className="max-h-[45vh] min-h-0 flex-1 space-y-3 overflow-y-auto pr-1 lg:max-h-none">
            {questions.map((question, index) => {
              const ready = isStructurallyReady(question);
              const questionOptions = Array.isArray(question.options) ? question.options : [];
              return (
                <section key={index} className={`rounded-lg border p-3 ${ready ? "bg-background" : "border-amber-300 bg-amber-50/50 dark:bg-amber-950/10"}`}>
                  <div className="mb-3 flex items-start gap-2">
                    <Checkbox checked={selected.has(index)} onCheckedChange={() => toggleSelected(index)} className="mt-1" />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-xs font-semibold text-muted-foreground">Câu {index + 1}</span>
                        <Badge variant="outline" className="text-[10px]">{TYPE_LABELS[question.type] || question.type}</Badge>
                        {!ready && <Badge variant="outline" className="border-amber-400 text-amber-700">Cần kiểm tra</Badge>}
                      </div>
                    </div>
                    <Button variant="ghost" size="icon" className="h-7 w-7 shrink-0 text-muted-foreground hover:text-destructive" onClick={() => removeQuestion(index)} aria-label={`Xóa câu ${index + 1}`}>
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>

                  <div className="space-y-3 pl-6">
                    {question.reviewNotes?.length > 0 && (
                      <div className="space-y-1 rounded-md border border-amber-200 bg-amber-50 p-2 text-xs text-amber-800 dark:bg-amber-950/20 dark:text-amber-200">
                        {question.reviewNotes.map((note, noteIndex) => (
                          <p key={noteIndex} className="flex gap-1.5">
                            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />{note}
                          </p>
                        ))}
                      </div>
                    )}

                    <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_220px]">
                      <div className="space-y-1">
                        <Label className="text-xs">Loại câu hỏi</Label>
                        <Select value={question.type} onValueChange={(type) => changeQuestionType(index, type)}>
                          <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
                          <SelectContent>
                            {QUESTION_TYPES.map((type) => <SelectItem key={type.value} value={type.value}>{type.label}</SelectItem>)}
                          </SelectContent>
                        </Select>
                      </div>
                      <div className="space-y-1">
                        <Label className="text-xs">Điểm</Label>
                        <Input type="number" min="0.01" max="999.99" step="0.01" value={question.score} onChange={(event) => updateQuestion(index, { score: event.target.value })} className="h-9" />
                      </div>
                    </div>

                    <div className="space-y-1">
                      <Label className="text-xs">Tiêu đề (không bắt buộc)</Label>
                      <Input value={question.title ?? ""} onChange={(event) => updateQuestion(index, { title: event.target.value || null })} className="h-9" />
                    </div>

                    <div className="space-y-1">
                      <Label className="text-xs">Nội dung câu hỏi</Label>
                      <Textarea value={question.content} onChange={(event) => updateQuestion(index, { content: event.target.value })} rows={3} />
                    </div>

                    {(question.type === "single_choice" || question.type === "multiple_choice") && (
                      <div className="space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <Label className="text-xs">Các lựa chọn</Label>
                          <Button type="button" variant="outline" size="sm" className="h-7 text-xs" onClick={() => addChoiceOption(index)} disabled={questionOptions.length >= 8}>
                            Thêm lựa chọn
                          </Button>
                        </div>
                        {questionOptions.map((option: any, optionIndex: number) => (
                          <div key={optionIndex} className="flex items-center gap-2">
                            <Badge variant="secondary" className="w-8 justify-center">{option.id || makeOptionId(optionIndex)}</Badge>
                            <Input
                              value={option.text ?? ""}
                              onChange={(event) => {
                                const options = [...questionOptions];
                                options[optionIndex] = { ...option, id: option.id || makeOptionId(optionIndex), text: event.target.value };
                                updateQuestion(index, { options });
                              }}
                              className="h-8"
                              aria-label={`Lựa chọn ${option.id || makeOptionId(optionIndex)}`}
                            />
                            <Button type="button" variant="ghost" size="icon" className="h-7 w-7 shrink-0 text-muted-foreground hover:text-destructive" onClick={() => updateQuestion(index, { options: questionOptions.filter((_: any, i: number) => i !== optionIndex) })} aria-label="Xóa lựa chọn">
                              <X className="h-3.5 w-3.5" />
                            </Button>
                          </div>
                        ))}
                        <div className="space-y-1">
                          <Label className="text-xs">Đáp án đúng (ví dụ: A hoặc A,C)</Label>
                          <Input value={question.correctAnswer ?? ""} onChange={(event) => updateQuestion(index, { correctAnswer: event.target.value || null })} className="h-8" />
                        </div>
                      </div>
                    )}

                    {question.type === "fill_blank" && (
                      <div className="space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <Label className="text-xs">Chỗ trống và đáp án chấp nhận</Label>
                          <Button type="button" variant="outline" size="sm" className="h-7 text-xs" onClick={() => addBlank(index)}>Thêm chỗ trống</Button>
                        </div>
                        {questionOptions.map((blank: any, blankIndex: number) => (
                          <div key={blankIndex} className="grid gap-2 rounded-md border p-2 sm:grid-cols-[64px_1fr_72px_auto]">
                            <Input value={blank.id ?? String(blankIndex + 1)} onChange={(event) => {
                              const options = [...questionOptions];
                              options[blankIndex] = { ...blank, id: event.target.value };
                              updateQuestion(index, { options });
                            }} aria-label="Số thứ tự chỗ trống" className="h-8" />
                            <Input value={Array.isArray(blank.answers) ? blank.answers.join(", ") : ""} onChange={(event) => {
                              const options = [...questionOptions];
                              options[blankIndex] = { ...blank, answers: event.target.value.split(",").map((answer: string) => answer.trim()).filter(Boolean) };
                              const correctAnswer = options
                                .map((item: any) => {
                                  const firstAnswer = Array.isArray(item.answers) ? item.answers[0] : "";
                                  return firstAnswer ? `{${item.id}}: ${firstAnswer}` : "";
                                })
                                .filter(Boolean)
                                .join("; ");
                              updateQuestion(index, { options, correctAnswer: correctAnswer || null });
                            }} placeholder="Các đáp án, cách nhau bằng dấu phẩy" className="h-8" />
                            <Input type="number" min="0.01" step="0.01" value={blank.score ?? 1} onChange={(event) => {
                              const options = [...questionOptions];
                              options[blankIndex] = { ...blank, score: Number(event.target.value) || 1 };
                              updateQuestion(index, { options });
                            }} aria-label="Điểm chỗ trống" className="h-8" />
                            <Button type="button" variant="ghost" size="icon" className="h-8 w-8 text-muted-foreground hover:text-destructive" onClick={() => updateQuestion(index, { options: questionOptions.filter((_: any, i: number) => i !== blankIndex) })} aria-label="Xóa chỗ trống">
                              <X className="h-3.5 w-3.5" />
                            </Button>
                          </div>
                        ))}
                      </div>
                    )}

                    {question.type === "matching" && (
                      <div className="space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <Label className="text-xs">Các cặp nối</Label>
                          <Button type="button" variant="outline" size="sm" className="h-7 text-xs" onClick={() => addMatchingPair(index)}>Thêm cặp</Button>
                        </div>
                        {questionOptions.map((pair: any, pairIndex: number) => (
                          <div key={pairIndex} className="grid gap-2 rounded-md border p-2 sm:grid-cols-[1fr_1fr_auto]">
                            <Input value={pair?.left?.text ?? ""} onChange={(event) => {
                              const options = [...questionOptions];
                              options[pairIndex] = { ...pair, id: pair.id || `pair-${pairIndex + 1}`, left: { ...(pair.left ?? {}), text: event.target.value }, right: pair.right ?? { text: "" } };
                              updateQuestion(index, { options });
                            }} placeholder="Vế trái" className="h-8" />
                            <Input value={pair?.right?.text ?? ""} onChange={(event) => {
                              const options = [...questionOptions];
                              options[pairIndex] = { ...pair, id: pair.id || `pair-${pairIndex + 1}`, left: pair.left ?? { text: "" }, right: { ...(pair.right ?? {}), text: event.target.value } };
                              updateQuestion(index, { options });
                            }} placeholder="Vế phải" className="h-8" />
                            <Button type="button" variant="ghost" size="icon" className="h-8 w-8 text-muted-foreground hover:text-destructive" onClick={() => updateQuestion(index, { options: questionOptions.filter((_: any, i: number) => i !== pairIndex) })} aria-label="Xóa cặp nối">
                              <X className="h-3.5 w-3.5" />
                            </Button>
                          </div>
                        ))}
                      </div>
                    )}

                    {question.type !== "essay" && question.type !== "single_choice" && question.type !== "multiple_choice" && (
                      <div className="space-y-1">
                        <Label className="text-xs">Đáp án / cấu hình đáp án</Label>
                        <Input value={question.correctAnswer ?? ""} onChange={(event) => updateQuestion(index, { correctAnswer: event.target.value || null })} className="h-8" />
                      </div>
                    )}

                    <div className="grid gap-3 sm:grid-cols-[180px_minmax(0,1fr)]">
                      <div className="space-y-1">
                        <Label className="text-xs">Độ khó</Label>
                        <Select value={question.difficulty ?? "none"} onValueChange={(value) => updateQuestion(index, { difficulty: value === "none" ? null : value })}>
                          <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
                          <SelectContent>
                            <SelectItem value="none">Chưa xác định</SelectItem>
                            <SelectItem value="easy">Dễ</SelectItem>
                            <SelectItem value="medium">Trung bình</SelectItem>
                            <SelectItem value="hard">Khó</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                      <div className="space-y-1">
                        <Label className="text-xs">Giải thích / hướng dẫn chấm</Label>
                        <Textarea value={question.explanation ?? ""} onChange={(event) => updateQuestion(index, { explanation: event.target.value || null })} rows={2} />
                      </div>
                    </div>
                  </div>
                </section>
              );
            })}
          </div>

          <div className="flex shrink-0 items-center justify-between gap-3 border-t pt-3">
            <p className="text-xs text-muted-foreground">{selectedCount} câu đã chọn</p>
            <div className="flex gap-2">
              <Button variant="outline" onClick={onCancel} disabled={isBusy}>Hủy</Button>
              <Button onClick={() => void handleSaveSelected()} disabled={isBusy || selectedCount === 0} className="gap-2" data-testid="btn-save-ai-imported-questions">
                {isSaving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
                {isSaving ? "Đang lưu..." : `Nhập ${selectedCount} câu`}
              </Button>
            </div>
          </div>
          </section>
        </div>
      ) : (
        <div className="space-y-4">
          {renderInfoCard()}
          {file ? renderFileCard() : renderDropZone()}
          {renderWarnings()}
        </div>
      )}
    </div>
  );
}
