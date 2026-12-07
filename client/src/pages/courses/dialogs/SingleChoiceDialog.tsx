import { useState, useRef, useEffect } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import {
  Plus,
  Trash2,
  ImageIcon,
  Music,
  Circle,
  CheckCircle2,
  BarChart2,
  Lightbulb,
  X,
} from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { getAuthHeaders } from "@/lib/queryClient";
import { toMediaUrl } from "@/lib/media";

const OPTION_LABELS = ["A", "B", "C", "D", "E", "F", "G", "H"];
const DIFFICULTY_OPTIONS = [
  { value: "easy", label: "Dễ" },
  { value: "medium", label: "Trung bình" },
  { value: "hard", label: "Khó" },
];

type Option = {
  id: string;
  text: string;
  displayMode?: "radio" | "dropdown";
  dropdownLabelMode?: "id" | "full";
  exclusiveChoiceSetId?: string;
};

type FormState = {
  title: string;
  content: string;
  displayMode: "radio" | "dropdown";
  imageUrl: string;
  audioUrl: string;
  options: Option[];
  correctAnswer: string;
  score: string;
  difficulty: string;
  explanation: string;
};

const defaultForm = (): FormState => ({
  title: "",
  content: "",
  displayMode: "radio",
  imageUrl: "",
  audioUrl: "",
  options: [
    { id: "A", text: "" },
    { id: "B", text: "" },
    { id: "C", text: "" },
  ],
  correctAnswer: "",
  score: "1",
  difficulty: "",
  explanation: "",
});

export type SingleChoiceData = {
  id?: string;
  title: string;
  content: string;
  media: { image_url: string; audio_url: string };
  options: Option[];
  displayMode?: "radio" | "dropdown";
  correct_answer: string;
  score: number;
  difficulty: string | null;
  explanation: string;
  type: string;
};

interface SingleChoiceDialogProps {
  open: boolean;
  onClose: () => void;
  onSave: (data: SingleChoiceData) => void;
  initialData?: SingleChoiceData | null;
}

export function SingleChoiceDialog({ open, onClose, onSave, initialData }: SingleChoiceDialogProps) {
  const { toast } = useToast();
  const [form, setForm] = useState<FormState>(defaultForm);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const audioInputRef = useRef<HTMLInputElement>(null);
  const [uploadingImage, setUploadingImage] = useState(false);
  const [uploadingAudio, setUploadingAudio] = useState(false);

  const isEditing = !!initialData;
  const isExclusiveChoicePair = form.options.some((option) => Boolean(option.exclusiveChoiceSetId));

  useEffect(() => {
    if (open) {
      if (initialData) {
        setForm({
          title: initialData.title ?? "",
          content: initialData.content ?? "",
          displayMode: initialData.displayMode ?? initialData.options?.[0]?.displayMode ?? "radio",
          imageUrl: initialData.media?.image_url ?? "",
          audioUrl: initialData.media?.audio_url ?? "",
          options: initialData.options?.length
            ? initialData.options.map(o => ({ ...o }))
            : [{ id: "A", text: "" }, { id: "B", text: "" }, { id: "C", text: "" }],
          correctAnswer: initialData.correct_answer ?? "",
          score: String(initialData.score ?? 1),
          difficulty: initialData.difficulty ?? "",
          explanation: initialData.explanation ?? "",
        });
      } else {
        setForm(defaultForm());
      }
    }
  }, [open, initialData]);

  function handleClose() {
    onClose();
  }

  function setField<K extends keyof FormState>(key: K, value: FormState[K]) {
    setForm(prev => ({ ...prev, [key]: value }));
  }

  function updateOption(index: number, text: string) {
    setForm(prev => {
      const options = [...prev.options];
      options[index] = { ...options[index], text };
      return { ...prev, options };
    });
  }

  function addOption() {
    setForm(prev => {
      if (prev.options.length >= OPTION_LABELS.length) return prev;
      const nextLabel = OPTION_LABELS[prev.options.length];
      return { ...prev, options: [...prev.options, { id: nextLabel, text: "" }] };
    });
  }

  function removeOption(index: number) {
    setForm(prev => {
      if (prev.options.length <= 2) return prev;
      const options = prev.options.filter((_, i) => i !== index);
      const acceptedAnswers = prev.correctAnswer.split(",").map((answer) => answer.trim()).filter(Boolean);
      const correctAnswer = acceptedAnswers
        .filter((answer) => answer !== prev.options[index].id)
        .join(",");
      return { ...prev, options, correctAnswer };
    });
  }

  async function handleImageUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadingImage(true);
    try {
      const formData = new FormData();
      formData.append("files", file);
      const response = await fetch("/api/upload", {
        method: "POST",
        headers: getAuthHeaders(),
        body: formData,
      });
      if (!response.ok) throw new Error("Image upload failed");
      const data = await response.json();
      const url = data.files?.[0]?.url;
      if (!url) throw new Error("No image URL returned");
      setField("imageUrl", url);
    } catch {
      toast({ title: "Tải ảnh lên thất bại", variant: "destructive" });
    } finally {
      setUploadingImage(false);
      e.target.value = "";
    }
  }

  async function handleAudioUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadingAudio(true);
    try {
      const formData = new FormData();
      formData.append("files", file);
      const response = await fetch("/api/upload", {
        method: "POST",
        headers: getAuthHeaders(),
        body: formData,
      });
      if (!response.ok) throw new Error("Audio upload failed");
      const data = await response.json();
      const url = data.files?.[0]?.url;
      if (!url) throw new Error("No audio URL returned");
      setField("audioUrl", url);
    } catch {
      toast({ title: "Tải audio lên thất bại", variant: "destructive" });
    } finally {
      setUploadingAudio(false);
      e.target.value = "";
    }
  }

  function handleSave() {
    if (!form.content.trim()) {
      toast({ title: "Vui lòng nhập nội dung câu hỏi", variant: "destructive" });
      return;
    }
    if (form.options.some(o => !o.text.trim())) {
      toast({ title: "Vui lòng điền đầy đủ nội dung các đáp án", variant: "destructive" });
      return;
    }
    if (!form.correctAnswer) {
      toast({ title: "Vui lòng chọn đáp án đúng", variant: "destructive" });
      return;
    }
    if (isExclusiveChoicePair) {
      const acceptedAnswers = form.correctAnswer.split(",").map((answer) => answer.trim()).filter(Boolean);
      if (
        acceptedAnswers.length !== 2 ||
        acceptedAnswers.some((answer) => !form.options.some((option) => option.id === answer))
      ) {
        toast({ title: "Cặp câu cần đúng hai chữ cái có trong danh sách đáp án", variant: "destructive" });
        return;
      }
    }
    const scoreNum = parseFloat(form.score);
    if (!form.score || isNaN(scoreNum) || scoreNum <= 0) {
      toast({ title: "Điểm câu hỏi phải lớn hơn 0", variant: "destructive" });
      return;
    }

    const payload: SingleChoiceData = {
      ...(initialData?.id ? { id: initialData.id } : {}),
      type: "single_choice",
      title: form.title.trim(),
      content: form.content.trim(),
      media: {
        image_url: form.imageUrl,
        audio_url: form.audioUrl,
      },
      options: form.options.map(o => ({ ...o, id: o.id, text: o.text.trim() })),
      displayMode: form.displayMode,
      correct_answer: form.correctAnswer,
      score: scoreNum,
      difficulty: form.difficulty || null,
      explanation: form.explanation.trim(),
    };

    onSave(payload);
    toast({ title: isEditing ? "Đã cập nhật câu hỏi thành công" : "Đã lưu câu hỏi thành công" });
    handleClose();
  }

  return (
    <Dialog open={open} onOpenChange={v => { if (!v) handleClose(); }}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <CheckCircle2 className="w-4 h-4 text-primary" />
            {isEditing ? "Sửa câu hỏi – Trắc nghiệm 1 đáp án" : "Thêm câu hỏi – Trắc nghiệm 1 đáp án"}
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-5 py-1">

          {/* Tiêu đề */}
          <div className="space-y-1.5">
            <Label className="text-sm font-medium">Tiêu đề</Label>
            <Input
              data-testid="input-question-title"
              placeholder="Nhập tiêu đề câu hỏi (tùy chọn)..."
              value={form.title}
              onChange={e => setField("title", e.target.value)}
              className="h-8 text-sm"
            />
          </div>

          {/* Nội dung câu hỏi */}
          <div className="space-y-1.5">
            <Label className="text-sm font-medium">
              Câu hỏi <span className="text-destructive">*</span>
            </Label>
            <Textarea
              data-testid="input-question-content"
              placeholder="Nhập nội dung câu hỏi..."
              className="min-h-[80px] resize-none"
              value={form.content}
              onChange={e => setField("content", e.target.value)}
            />
          </div>

          <div className="space-y-2">
            <Label className="text-sm font-medium">Cách chọn đáp án</Label>
            <div className="flex gap-2">
              {!isExclusiveChoicePair && (
                <Button
                  type="button"
                  size="sm"
                  variant={form.displayMode === "radio" ? "default" : "outline"}
                  onClick={() => setField("displayMode", "radio")}
                  data-testid="choice-display-radio"
                >
                  Hiện đáp án để tích chọn
                </Button>
              )}
              <Button
                type="button"
                size="sm"
                variant={form.displayMode === "dropdown" ? "default" : "outline"}
                onClick={() => setField("displayMode", "dropdown")}
                data-testid="choice-display-dropdown"
              >
                Dropdown chọn một đáp án
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              {isExclusiveChoicePair
                ? "Cặp câu này luôn dùng dropdown để hiển thị hai ô trả lời riêng."
                : "Cả hai cách đều là câu trắc nghiệm một đáp án; chỉ thay đổi cách hiển thị khi làm bài."}
            </p>
          </div>

          {/* Media */}
          <div className="space-y-1.5">
            <Label className="text-sm font-medium text-muted-foreground flex items-center gap-1.5">
              <ImageIcon className="w-3.5 h-3.5" />
              Media (tùy chọn)
            </Label>
            <div className="flex gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="flex items-center gap-1.5 text-xs"
                onClick={() => imageInputRef.current?.click()}
                disabled={uploadingImage || uploadingAudio}
                data-testid="btn-upload-image"
              >
                <ImageIcon className="w-3.5 h-3.5" />
                {uploadingImage ? "Đang tải ảnh..." : "Tải ảnh lên"}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="flex items-center gap-1.5 text-xs"
                onClick={() => audioInputRef.current?.click()}
                disabled={uploadingImage || uploadingAudio}
                data-testid="btn-upload-audio"
              >
                <Music className="w-3.5 h-3.5" />
                {uploadingAudio ? "Đang tải audio..." : "Tải audio lên"}
              </Button>
              <input ref={imageInputRef} type="file" accept="image/*" className="hidden" onChange={handleImageUpload} />
              <input ref={audioInputRef} type="file" accept="audio/*" className="hidden" onChange={handleAudioUpload} />
            </div>
            {form.imageUrl && (
              <div className="relative mt-2 w-fit">
                <img src={toMediaUrl(form.imageUrl)} alt="preview" className="max-h-40 rounded-md border object-contain" />
                <button
                  type="button"
                  onClick={() => setField("imageUrl", "")}
                  disabled={uploadingImage}
                  aria-label="Gỡ ảnh khỏi câu hỏi"
                  title="Gỡ ảnh khỏi câu hỏi"
                  className="absolute -right-2 -top-2 flex h-7 w-7 items-center justify-center rounded-full border bg-background text-muted-foreground shadow-sm transition-colors hover:bg-destructive hover:text-destructive-foreground disabled:opacity-50"
                  data-testid="btn-remove-question-image"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            )}
            {form.audioUrl && (
              <div className="mt-2 flex items-center gap-2">
                <audio src={toMediaUrl(form.audioUrl)} controls className="h-8 min-w-0 flex-1" />
                <button
                  type="button"
                  onClick={() => setField("audioUrl", "")}
                  disabled={uploadingAudio}
                  aria-label="Gỡ audio khỏi câu hỏi"
                  title="Gỡ audio khỏi câu hỏi"
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border bg-background text-muted-foreground transition-colors hover:bg-destructive hover:text-destructive-foreground disabled:opacity-50"
                  data-testid="btn-remove-question-audio"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            )}
          </div>

          {/* Đáp án */}
          <div className="space-y-2">
            <Label className="text-sm font-medium">
              {isExclusiveChoicePair ? "Các đáp án đúng của cặp câu" : "Đáp án"} <span className="text-destructive">*</span>
            </Label>
            {isExclusiveChoicePair && (
              <div className="space-y-1">
                <Input
                  value={form.correctAnswer}
                  onChange={(e) => setField("correctAnswer", e.target.value.toUpperCase().replace(/\s+/g, ""))}
                  placeholder="Ví dụ: A,C"
                  aria-label="Các chữ cái đáp án đúng"
                />
                <p className="text-xs text-muted-foreground">
                  Hai ô trong cặp chấp nhận các chữ cái này theo bất kỳ thứ tự nào; mỗi chữ cái chỉ được chọn một lần.
                </p>
              </div>
            )}
            <div className="space-y-2">
              {form.options.map((opt, idx) => (
                <div key={opt.id} className="flex items-center gap-2">
                  {!isExclusiveChoicePair && (
                    <button
                      type="button"
                      onClick={() => setField("correctAnswer", opt.id)}
                      data-testid={`radio-answer-${opt.id}`}
                      className="shrink-0"
                    >
                      {form.correctAnswer === opt.id
                        ? <CheckCircle2 className="w-4 h-4 text-primary" />
                        : <Circle className="w-4 h-4 text-muted-foreground" />
                      }
                    </button>
                  )}
                  <span className="w-5 text-xs font-semibold text-muted-foreground shrink-0">{opt.id}</span>
                  <Input
                    data-testid={`input-option-${opt.id}`}
                    placeholder={`Đáp án ${opt.id}...`}
                    value={opt.text}
                    onChange={e => updateOption(idx, e.target.value)}
                    className="h-8 text-sm"
                  />
                  {form.options.length > 2 && (
                    <button
                      type="button"
                      onClick={() => removeOption(idx)}
                      data-testid={`btn-remove-option-${opt.id}`}
                      className="shrink-0 text-muted-foreground hover:text-destructive transition-colors"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              ))}
            </div>
            {form.options.length < OPTION_LABELS.length && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="text-xs text-primary hover:text-primary gap-1 px-0"
                onClick={addOption}
                data-testid="btn-add-option"
              >
                <Plus className="w-3.5 h-3.5" />
                Thêm đáp án
              </Button>
            )}
          </div>

          {/* Đáp án đúng (hiển thị xác nhận) */}
          {form.correctAnswer && (
            <div className="rounded-md bg-primary/5 border border-primary/20 px-3 py-2 text-sm flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-primary shrink-0" />
              <span>
                {isExclusiveChoicePair ? "Đáp án của cặp:" : "Đáp án đúng:"}{" "}
                <strong>{form.correctAnswer}</strong>
                {!isExclusiveChoicePair && <> — {form.options.find(o => o.id === form.correctAnswer)?.text}</>}
              </span>
            </div>
          )}

          {/* Điểm + Độ khó */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label className="text-sm font-medium">
                Điểm câu hỏi <span className="text-destructive">*</span>
              </Label>
              <Input
                data-testid="input-score"
                type="number"
                min="0.01"
                step="0.25"
                placeholder="vd: 1, 2, 0.5"
                value={form.score}
                onChange={e => setField("score", e.target.value)}
                className="h-8 text-sm"
              />
            </div>

            <div className="space-y-1.5">
              <Label className="text-sm font-medium text-muted-foreground flex items-center gap-1">
                <BarChart2 className="w-3.5 h-3.5" />
                Độ khó (tùy chọn)
              </Label>
              <div className="flex gap-1">
                {DIFFICULTY_OPTIONS.map(d => (
                  <button
                    key={d.value}
                    type="button"
                    onClick={() => setField("difficulty", form.difficulty === d.value ? "" : d.value)}
                    data-testid={`btn-difficulty-${d.value}`}
                    className={cn(
                      "flex-1 text-xs py-1.5 rounded border font-medium transition-all",
                      form.difficulty === d.value
                        ? d.value === "easy"
                          ? "bg-green-100 border-green-400 text-green-700 dark:bg-green-900/40 dark:border-green-600 dark:text-green-300"
                          : d.value === "medium"
                          ? "bg-yellow-100 border-yellow-400 text-yellow-700 dark:bg-yellow-900/40 dark:border-yellow-600 dark:text-yellow-300"
                          : "bg-red-100 border-red-400 text-red-700 dark:bg-red-900/40 dark:border-red-600 dark:text-red-300"
                        : "bg-background border-border text-muted-foreground hover:bg-muted/50"
                    )}
                  >
                    {d.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Giải thích */}
          <div className="space-y-1.5">
            <Label className="text-sm font-medium text-muted-foreground flex items-center gap-1.5">
              <Lightbulb className="w-3.5 h-3.5" />
              Giải thích (tùy chọn)
            </Label>
            <Textarea
              data-testid="input-explanation"
              placeholder="Nhập giải thích đáp án (nếu có)..."
              className="min-h-[60px] resize-none text-sm"
              value={form.explanation}
              onChange={e => setField("explanation", e.target.value)}
            />
          </div>
        </div>

        <DialogFooter className="gap-2 sm:gap-0">
          <Button variant="outline" onClick={handleClose} data-testid="btn-cancel-question">
            Hủy
          </Button>
          <Button onClick={handleSave} data-testid="btn-save-question">
            {isEditing ? "Cập nhật" : "Lưu câu hỏi"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
