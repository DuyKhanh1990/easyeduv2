import { useState, useRef, useEffect, useCallback } from "react";
import { useQuery } from "@tanstack/react-query";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useAuth } from "@/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  BookOpenCheck, Headphones, Mic, PenLine,
  FileText, ExternalLink, X, Volume2,
  Music, Video, Play, Pause, ChevronLeft, ChevronRight,
  Clock, CheckCircle2, AlertCircle, Send, Loader2, RefreshCw,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { isExclusiveChoiceSlotCorrect } from "@shared/exclusive-choice-scoring";
import { QuestionGroupHeading } from "@/pages/courses/QuestionGroupHeading";
import type { Exam, ExamSection, ExamQuestionGroup, Question, ExamSubmission } from "@shared/schema";

type SectionQuestionRow = {
  id: string;
  sectionId: string;
  questionId: string;
  orderIndex: number;
  question: Question;
  questionGroupBefore: ExamQuestionGroup | null;
};

type SectionWithQuestions = ExamSection & {
  questions: SectionQuestionRow[];
};

type ExamWithUsers = Exam & { createdByName: string | null; updatedByName: string | null };

type Answers = Record<string, string | string[] | Record<string, string>>;

function isSlotFillType(type: string): boolean {
  return type === "fill_blank" || type === "dropdown";
}

const SECTION_TYPE_META: Record<string, { label: string; icon: any; color: string }> = {
  listening: { label: "Nghe", icon: Headphones, color: "text-blue-600" },
  speaking:  { label: "Nói",  icon: Mic,         color: "text-green-600" },
  reading:   { label: "Đọc",  icon: BookOpenCheck, color: "text-orange-600" },
  writing:   { label: "Viết", icon: PenLine,      color: "text-purple-600" },
};

// ── Answer parsing helpers ─────────────────────────────────────────────────
// multiple_choice stores correctAnswer as "B,C,D" (comma-separated) OR JSON array
function parseMultipleChoiceAnswers(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const trimmed = raw.trim();
  try {
    const parsed = JSON.parse(trimmed);
    if (Array.isArray(parsed)) return parsed.map(s => String(s).trim().toUpperCase()).filter(Boolean);
  } catch {}
  return trimmed.split(",").map(s => s.trim().toUpperCase()).filter(Boolean);
}

function multipleChoiceIsCorrect(correctAnswer: string | null | undefined, given: string[]): boolean {
  const correct = parseMultipleChoiceAnswers(correctAnswer);
  const givenNorm = given.map(s => String(s).trim().toUpperCase());
  if (correct.length === 0 || correct.length !== givenNorm.length) return false;
  return correct.every(c => givenNorm.includes(c));
}

function getMultipleChoiceAnswerSlotCount(question: Question): number {
  if (!Array.isArray(question.options)) return 0;
  const option = (question.options as any[]).find((item) =>
    Number(item?.requiredSelectionCount) > 0 && Array.isArray(item?.answerSlotNumbers),
  );
  return Array.isArray(option?.answerSlotNumbers) ? option.answerSlotNumbers.length : 0;
}

function getMultipleChoiceCorrectSlotCount(
  question: Question,
  given: string[],
): number {
  const answerSlotCount = getMultipleChoiceAnswerSlotCount(question);
  if (!answerSlotCount) {
    return multipleChoiceIsCorrect(question.correctAnswer, given) ? 1 : 0;
  }
  const correct = parseMultipleChoiceAnswers(question.correctAnswer);
  const selected = new Set(given.map((value) => value.trim().toUpperCase()));
  return correct.filter((answer) => selected.has(answer)).length;
}

function calcMultipleChoiceEarned(question: Question, given: string[]): number {
  const required = getMultipleChoiceAnswerSlotCount(question);
  if (!required) {
    return multipleChoiceIsCorrect(question.correctAnswer, given)
      ? parseFloat(String(question.score)) || 0
      : 0;
  }
  const score = parseFloat(String(question.score)) || 0;
  return getMultipleChoiceCorrectSlotCount(question, given) * (score / required);
}

function getExclusiveChoiceSetId(question: Question): string | null {
  if (!Array.isArray(question.options)) return null;
  const option = (question.options as any[]).find((item) => item?.exclusiveChoiceSetId);
  return option ? String(option.exclusiveChoiceSetId) : null;
}

function getQuestionGroupRange(sq: SectionQuestionRow): { start: number; end: number } | null {
  const title = sq.questionGroupBefore?.title ?? "";
  const match = title.match(/questions?\s+(\d{1,3})\s*[–—-]\s*(\d{1,3})/i);
  if (!match) return null;
  const start = Number(match[1]);
  const end = Number(match[2]);
  return start > 0 && end >= start ? { start, end } : null;
}

function getFillBlankQuestionNumbers(sq: SectionQuestionRow, fallbackIndex: number): number[] {
  const options = Array.isArray(sq.question.options) ? sq.question.options : [];
  if (!options.length) return [];

  const contentNumbers = [...sq.question.content.matchAll(/\{(\d+)\}|\[\[\s*select\s*:\s*(\d+)\s*\]\]/gi)]
    .map((match) => Number(match[1] ?? match[2]))
    .filter((number) => Number.isInteger(number) && number > 0);
  if (
    contentNumbers.length === options.length &&
    contentNumbers.some((number, index) => number !== index + 1)
  ) {
    return [...new Set(contentNumbers)].sort((a, b) => a - b);
  }

  const groupRange = getQuestionGroupRange(sq);
  const optionNumbers = options
    .map((blank: any) => Number(blank?.id))
    .filter((number: number) => Number.isInteger(number) && number > 0);
  if (
    groupRange &&
    options.length === 1 &&
    optionNumbers.length === 1 &&
    optionNumbers[0] >= groupRange.start &&
    optionNumbers[0] <= groupRange.end
  ) {
    return optionNumbers;
  }
  if (groupRange) {
    return Array.from(
      { length: Math.min(options.length, groupRange.end - groupRange.start + 1) },
      (_, index) => groupRange.start + index,
    );
  }

  if (optionNumbers.length) {
    const sorted = [...new Set(optionNumbers)].sort((a, b) => a - b);
    const isLocalSequence = sorted.length === options.length &&
      sorted.every((number, index) => number === index + 1);
    if (isLocalSequence && fallbackIndex > 0) {
      return sorted.map((_, index) => fallbackIndex + index + 1);
    }
    return sorted;
  }

  return options.map((_, index) => fallbackIndex + index + 1);
}

function getQuestionNumberRange(
  sq: SectionQuestionRow,
  fallbackIndex: number,
  siblings: SectionQuestionRow[] = [],
): { start: number; end: number } {
  const question = sq.question;
  if (question.type === "multiple_choice" && Array.isArray(question.options)) {
    const slotNumbers = (question.options as any[]).find((option) =>
      Array.isArray(option?.answerSlotNumbers),
    )?.answerSlotNumbers;
    if (Array.isArray(slotNumbers) && slotNumbers.length > 0) {
      return { start: Math.min(...slotNumbers), end: Math.max(...slotNumbers) };
    }
  }
  if (isSlotFillType(question.type) && Array.isArray(question.options)) {
    const blankNumbers = getFillBlankQuestionNumbers(sq, fallbackIndex);
    if (blankNumbers.length) {
      return { start: Math.min(...blankNumbers), end: Math.max(...blankNumbers) };
    }
  }

  const choiceSetId = getExclusiveChoiceSetId(question);
  const choiceSetRange = choiceSetId?.match(/answers-(\d+)-(\d+)$/i);
  if (choiceSetRange) {
    const rangeStart = Number(choiceSetRange[1]);
    const rangeEnd = Number(choiceSetRange[2]);
    const setRows = siblings.filter((row) => getExclusiveChoiceSetId(row.question) === choiceSetId);
    const rowIndex = Math.max(0, setRows.findIndex((row) => row.id === sq.id));
    return { start: Math.min(rangeEnd, rangeStart + rowIndex), end: Math.min(rangeEnd, rangeStart + rowIndex) };
  }

  const leadingNumber = question.content.match(/^\s*(\d{1,3})(?:[.)])?\s+/);
  if (leadingNumber) {
    const number = Number(leadingNumber[1]);
    return { start: number, end: number };
  }

  if (question.type === "single_choice" && /\[\[\s*select(?:\s*:\s*\d+)?\s*\]\]/i.test(question.content)) {
    const inlineNumber = question.content.match(/\b(\d{1,3})\s*(?=\[\[\s*select(?:\s*:\s*\d+)?\s*\]\])/i);
    const markerNumber = question.content.match(/\[\[\s*select\s*:\s*(\d+)\s*\]\]/i);
    const numberValue = inlineNumber?.[1] ?? markerNumber?.[1];
    if (numberValue) {
      const number = Number(numberValue);
      return { start: number, end: number };
    }
  }

  return { start: fallbackIndex + 1, end: fallbackIndex + 1 };
}

function getQuestionSlotNumbers(
  sq: SectionQuestionRow,
  fallbackIndex: number,
  siblings: SectionQuestionRow[] = [],
): number[] {
  if (sq.question.type === "multiple_choice" && Array.isArray(sq.question.options)) {
    const slotNumbers = (sq.question.options as any[]).find((option) =>
      Array.isArray(option?.answerSlotNumbers),
    )?.answerSlotNumbers;
    if (Array.isArray(slotNumbers) && slotNumbers.length > 0) return slotNumbers.map(Number);
  }
  if (isSlotFillType(sq.question.type) && Array.isArray(sq.question.options)) {
    const questionNumbers = getFillBlankQuestionNumbers(sq, fallbackIndex);
    if (questionNumbers.length) return questionNumbers;
  }
  return [getQuestionNumberRange(sq, fallbackIndex, siblings).start];
}

function getQuestionRowFallbackIndex(
  rows: SectionQuestionRow[],
  rowIndex: number,
  sectionStartIndex: number,
): number {
  return rows.slice(0, rowIndex).reduce(
    (offset, row) => offset + getQuestionSlotNumbers(row, offset, rows).length,
    sectionStartIndex,
  );
}

function getAnsweredSlotCount(sq: SectionQuestionRow, answer: Answers[string]): number {
  if (isSlotFillType(sq.question.type) && Array.isArray(sq.question.options)) {
    const blankCount = sq.question.options.length;
    const values = String(answer ?? "").split("|||");
    return Array.from({ length: blankCount }, (_, index) => values[index]?.trim())
      .filter(Boolean).length;
  }
  if (!answer) return 0;
  if (sq.question.type === "multiple_choice" && Array.isArray(sq.question.options)) {
    const slots = (sq.question.options as any[]).find((option) =>
      Array.isArray(option?.answerSlotNumbers),
    )?.answerSlotNumbers;
    if (Array.isArray(slots)) return Math.min(slots.length, Array.isArray(answer) ? answer.length : 0);
  }
  if (Array.isArray(answer)) return answer.length > 0 ? 1 : 0;
  if (typeof answer === "object") return Object.keys(answer).length > 0 ? 1 : 0;
  return String(answer).trim() ? 1 : 0;
}

function isQuestionSlotAnswered(
  sq: SectionQuestionRow,
  questionNumber: number,
  answer: Answers[string],
  fallbackIndex: number,
  siblings: SectionQuestionRow[],
): boolean {
  if (isSlotFillType(sq.question.type) && Array.isArray(sq.question.options)) {
    const blankIndex = getQuestionSlotNumbers(sq, fallbackIndex, siblings).indexOf(questionNumber);
    return blankIndex >= 0 && Boolean(String(answer ?? "").split("|||")[blankIndex]?.trim());
  }
  if (sq.question.type === "multiple_choice" && Array.isArray(sq.question.options)) {
    const slots = (sq.question.options as any[]).find((option) =>
      Array.isArray(option?.answerSlotNumbers),
    )?.answerSlotNumbers;
    if (Array.isArray(slots)) {
      const slotIndex = slots.map(Number).indexOf(questionNumber);
      return slotIndex >= 0 && Array.isArray(answer) && answer.length > slotIndex;
    }
  }
  return getAnsweredSlotCount(sq, answer) > 0;
}

function getQuestionDisplayContent(sq: SectionQuestionRow, questionNumber: number): string {
  const content = sq.question.content;
  const leadingNumber = content.match(/^\s*(\d{1,3})(?:[.)])?\s+/);
  if (leadingNumber && Number(leadingNumber[1]) === questionNumber) {
    return content.slice(leadingNumber[0].length);
  }

  if (sq.question.type === "single_choice" && /\[\[\s*select(?:\s*:\s*\d+)?\s*\]\]/i.test(content)) {
    return content.replace(
      new RegExp(`\\b${questionNumber}\\s*(?=\\[\\[\\s*select(?:\\s*:\\s*${questionNumber})?\\s*\\]\\])`, "i"),
      "",
    );
  }

  return content;
}

function getQuestionRangeForRows(
  rows: SectionQuestionRow[],
  fallbackStartIndex: number,
): { start: number; end: number } | null {
  if (!rows.length) return null;
  const ranges = rows.map((row, index) =>
    getQuestionNumberRange(row, getQuestionRowFallbackIndex(rows, index, fallbackStartIndex), rows),
  );
  return {
    start: Math.min(...ranges.map((range) => range.start)),
    end: Math.max(...ranges.map((range) => range.end)),
  };
}

function formatQuestionRange(range: { start: number; end: number } | null): string {
  if (!range) return "";
  return range.start === range.end ? String(range.start) : `${range.start}–${range.end}`;
}

function isSingleChoiceAnswerCorrect(
  sq: SectionQuestionRow,
  siblings: SectionQuestionRow[],
  answers: Answers,
): boolean {
  const selected = String(answers[sq.id] ?? "").trim().toUpperCase();
  if (!selected) return false;
  const setId = getExclusiveChoiceSetId(sq.question);
  if (!setId) {
    return Boolean(sq.question.correctAnswer) &&
      selected === sq.question.correctAnswer!.trim().toUpperCase();
  }

  const accepted = new Set(siblings
    .filter((row) => getExclusiveChoiceSetId(row.question) === setId)
    .flatMap((row) => parseMultipleChoiceAnswers(row.question.correctAnswer)));
  const currentIndex = siblings.findIndex((row) => row.id === sq.id);
  const previousSelections = siblings.slice(0, Math.max(0, currentIndex))
    .filter((row) => getExclusiveChoiceSetId(row.question) === setId)
    .map((row) => String(answers[row.id] ?? ""));
  return isExclusiveChoiceSlotCorrect(selected, [...accepted], previousSelections);
}

function renderSingleChoiceDropdown(
  content: string,
  selected: string,
  options: any[],
  onChange: (value: string) => void,
  disabled: boolean,
  correctAnswer: string | null,
  showResult: boolean,
  questionId: string,
  blockedOptionIds: string[],
  answerIsCorrect: boolean,
) {
  const acceptedAnswers = parseMultipleChoiceAnswers(correctAnswer);
  const isCorrect = showResult
    ? answerIsCorrect
    : Boolean(selected && acceptedAnswers.includes(selected.toUpperCase()));
  const showCorrectness = showResult && Boolean(correctAnswer);
  const select = (
    <Select value={selected || undefined} onValueChange={onChange} disabled={disabled}>
      <SelectTrigger
        aria-label="Chọn một đáp án"
        data-testid={`single-choice-select-${questionId}`}
        className={cn(
          "inline-flex h-9 min-w-[112px] max-w-[240px] align-middle",
          selected && !showCorrectness && "border-primary/40 bg-primary/10 font-semibold text-primary",
          showCorrectness
            ? isCorrect
              ? "border-green-500 bg-green-50 font-semibold text-green-800 dark:bg-green-950/30 dark:text-green-300"
              : selected
                ? "border-red-400 bg-red-50 font-semibold text-red-800 dark:bg-red-950/30 dark:text-red-300"
                : "border-amber-400"
            : "border-border",
          disabled && "cursor-not-allowed opacity-90",
        )}
      >
        {selected
          ? <SelectValue>{selected}</SelectValue>
          : <SelectValue placeholder="-- Chọn --" />}
      </SelectTrigger>
      <SelectContent
        align="start"
        position="popper"
        className="max-h-[min(70vh,400px)] w-[min(90vw,360px)]"
      >
        {options.map((option: any, index: number) => {
          const id = String(option.id ?? index + 1);
          const text = String(option.text ?? "").trim();
          return (
            <SelectItem
              key={id}
              value={id}
              disabled={blockedOptionIds.includes(id)}
              className="items-start whitespace-normal py-2.5 focus:bg-primary/10 focus:text-foreground data-[state=checked]:bg-primary/10"
            >
              <div className="flex min-w-0 items-start gap-1.5">
                <span className="shrink-0 font-semibold">{id}{text ? "." : ""}</span>
                {text && <span className="min-w-0 whitespace-normal break-words text-xs leading-relaxed text-muted-foreground">{text}</span>}
              </div>
            </SelectItem>
          );
        })}
      </SelectContent>
    </Select>
  );
  const parts = content.split(/(\[\[\s*select(?:\s*:\s*\d+)?\s*\]\])/gi);
  const isSelectToken = (part: string) => /^\[\[\s*select(?:\s*:\s*\d+)?\s*\]\]$/i.test(part);
  const hasInlineSelect = parts.some(isSelectToken);

  return (
    <span className="whitespace-pre-wrap">
      {parts.map((part, index) =>
        isSelectToken(part)
          ? <span key={index} className="mx-1 inline-block">{select}</span>
          : <span key={index}>{part}</span>
      )}
      {!hasInlineSelect && <span className="ml-2 inline-block">{select}</span>}
    </span>
  );
}

// fill_blank stores correctAnswer as "{1}: word1; {2}: word2" OR JSON array.
// q.options (FillBlankItem[]) is the most reliable source when available.
function parseFillBlankAnswers(raw: string | null | undefined, options?: unknown): string[] {
  // Prefer options array: [{ id, answers: string[], score }]
  if (Array.isArray(options) && options.length > 0 && options[0] && (options[0] as any).answers) {
    const blanks = options as { id: string; answers: string[]; score: number }[];
    const sorted = [...blanks].sort((a, b) => Number(a.id) - Number(b.id));
    return sorted.map(b => (b.answers?.[0] ?? "").trim());
  }
  if (!raw) return [];
  const trimmed = raw.trim();
  try {
    const parsed = JSON.parse(trimmed);
    if (Array.isArray(parsed)) return parsed.map(String);
  } catch {}
  // Parse "{1}: answer1; {2}: answer2" format
  return trimmed.split(";").map(s => {
    const colonIdx = s.indexOf(": ");
    return colonIdx >= 0 ? s.substring(colonIdx + 2).trim() : s.trim();
  }).filter(Boolean);
}
// Per-blank scoring: each blank in q.options has its own score.
// Returns how many points were earned for this fill_blank question.
function calcFillBlankEarned(q: { score: unknown; correctAnswer?: string | null; options?: unknown }, a: unknown): number {
  const given = ((a as string) || "").split("|||");
  if (Array.isArray(q.options) && q.options.length > 0 && (q.options[0] as any).answers !== undefined) {
    const blanks = q.options as { id: string; answers: string[]; score: number }[];
    const sorted = [...blanks].sort((ba, bb) => Number(ba.id) - Number(bb.id));
    let earned = 0;
    sorted.forEach((blank, i) => {
      const givenVal = (given[i] || "").trim().toLowerCase();
      if (!givenVal) return;
      if (blank.answers.some(ans => ans.trim().toLowerCase() === givenVal)) {
        earned += parseFloat(String(blank.score)) || 0;
      }
    });
    return earned;
  }
  const scoreVal = parseFloat(String(q.score)) || 0;
  const correct = parseFillBlankAnswers(q.correctAnswer, q.options);
  const allOk = correct.every((c, i) => c.trim().toLowerCase() === (given[i] || "").trim().toLowerCase());
  return allOk ? scoreVal : 0;
}

// Returns per-blank correctness array for visual highlighting.
function getFillBlankCorrectness(q: { correctAnswer?: string | null; options?: unknown }, a: unknown): boolean[] {
  const given = ((a as string) || "").split("|||");
  if (Array.isArray(q.options) && q.options.length > 0 && (q.options[0] as any).answers !== undefined) {
    const blanks = q.options as { id: string; answers: string[]; score: number }[];
    const sorted = [...blanks].sort((ba, bb) => Number(ba.id) - Number(bb.id));
    return sorted.map((blank, i) => {
      const givenVal = (given[i] || "").trim().toLowerCase();
      return blank.answers.some(ans => ans.trim().toLowerCase() === givenVal);
    });
  }
  const correct = parseFillBlankAnswers(q.correctAnswer, q.options);
  return correct.map((c, i) => c.trim().toLowerCase() === (given[i] || "").trim().toLowerCase());
}

function formatChoiceOption(opt: { id?: unknown; text?: unknown }): { label: string | null; text: string } {
  const id = opt.id == null ? "" : String(opt.id).trim();
  const text = typeof opt.text === "string" ? opt.text.trim() : "";
  const normalize = (value: string) => value
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLocaleLowerCase();
  const normalizedId = normalize(id);
  const normalizedText = normalize(text);
  const sameAsId = normalizedId !== "" && normalizedId === normalizedText;
  const isLongSemanticId = normalizedId.length > 2;

  return {
    label: id && (!text || (!sameAsId && !isLongSemanticId)) ? `${id}.` : null,
    text,
  };
}
// ──────────────────────────────────────────────────────────────────────────────

function isVideoFile(name: string) {
  return /\.(mp4|webm|ogg|mov|avi|mkv)$/i.test(name);
}

function isImageFile(name: string) {
  return /\.(jpg|jpeg|png|gif|webp|svg|bmp)$/i.test(name);
}

function InlineAudioPlayer({ url, name }: { url: string; name: string }) {
  const audioRef = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(1);
  const [hasError, setHasError] = useState(false);
  const [attempted, setAttempted] = useState(false);

  useEffect(() => {
    setHasError(false);
    setAttempted(false);
    setPlaying(false);
    setCurrentTime(0);
    setDuration(0);
  }, [url]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    const onTimeUpdate = () => setCurrentTime(audio.currentTime);
    const onDuration = () => setDuration(audio.duration);
    const onEnded = () => setPlaying(false);
    const onError = () => { if (attempted) { setHasError(true); } setPlaying(false); };
    audio.addEventListener("timeupdate", onTimeUpdate);
    audio.addEventListener("loadedmetadata", onDuration);
    audio.addEventListener("ended", onEnded);
    audio.addEventListener("error", onError);
    return () => {
      audio.removeEventListener("timeupdate", onTimeUpdate);
      audio.removeEventListener("loadedmetadata", onDuration);
      audio.removeEventListener("ended", onEnded);
      audio.removeEventListener("error", onError);
    };
  }, [url, attempted]);

  function togglePlay() {
    const audio = audioRef.current;
    if (!audio) return;
    if (hasError) return;
    if (playing) {
      audio.pause();
      setPlaying(false);
    } else {
      setAttempted(true);
      audio.load();
      audio.play().catch(() => { setHasError(true); setPlaying(false); });
      setPlaying(true);
    }
  }

  function formatTime(s: number) {
    if (!isFinite(s)) return "0:00";
    const m = Math.floor(s / 60);
    const sec = Math.floor(s % 60);
    return `${m}:${sec.toString().padStart(2, "0")}`;
  }

  if (hasError) {
    return (
      <div className="flex items-center gap-2 bg-slate-700/80 rounded-lg px-3 py-1.5 max-w-[360px] w-full">
        <Music className="w-3 h-3 text-white/40 shrink-0" />
        <span className="text-xs text-white/40 truncate">{name}</span>
        <span className="text-[11px] text-orange-400 ml-auto shrink-0">File không khả dụng</span>
      </div>
    );
  }

  return (
    <div className="flex items-center gap-2 bg-slate-700/80 rounded-lg px-3 py-1.5 max-w-[360px] w-full">
      <audio ref={audioRef} src={url} preload="none" />
      <button
        onClick={togglePlay}
        className="w-6 h-6 rounded-full bg-white/20 hover:bg-white/35 flex items-center justify-center transition-colors shrink-0"
        data-testid="btn-audio-play-pause"
      >
        {playing ? <Pause className="w-3 h-3 text-white" /> : <Play className="w-3 h-3 text-white ml-0.5" />}
      </button>
      <Music className="w-3 h-3 text-white/60 shrink-0" />
      <span className="text-xs text-white/70 truncate max-w-[70px] shrink-0">{name}</span>
      <span className="text-[11px] text-white/50 shrink-0 font-mono">{formatTime(currentTime)}</span>
      <input
        type="range" min={0} max={duration || 100} step={0.1} value={currentTime}
        onChange={e => {
          const t = Number(e.target.value);
          setCurrentTime(t);
          if (audioRef.current) audioRef.current.currentTime = t;
        }}
        className="flex-1 h-1 accent-emerald-400 cursor-pointer min-w-0"
        data-testid="audio-scrubber"
      />
      <span className="text-[11px] text-white/50 shrink-0 font-mono">{formatTime(duration)}</span>
      <Volume2 className="w-3 h-3 text-white/50 shrink-0" />
      <input
        type="range" min={0} max={1} step={0.05} value={volume}
        onChange={e => {
          const v = Number(e.target.value);
          setVolume(v);
          if (audioRef.current) audioRef.current.volume = v;
        }}
        className="w-12 h-1 accent-emerald-400 cursor-pointer shrink-0"
        data-testid="audio-volume"
      />
    </div>
  );
}

function renderFillBlankInteractive(
  content: string,
  value: string,
  onChange: (v: string) => void,
  blankCorrectness?: boolean[],
  blankOptions?: unknown,
  questionNumbers: number[] = [],
  reusePolicy: "allow" | "unique" | "not_applicable" | "unknown" = "unknown",
) {
  const parts = content.split(/(\{\d+\}|\[\[\s*select(?:\s*:\s*\d+)?\s*\]\])/gi);
  const isBlankToken = (part: string) =>
    /^\{\d+\}$/.test(part) || /^\[\[\s*select(?:\s*:\s*\d+)?\s*\]\]$/i.test(part);
  const inputs = parts.filter(isBlankToken);
  const sortedBlankOptions = Array.isArray(blankOptions)
    ? [...blankOptions]
        .filter((blank: any) => blank && typeof blank === "object")
        .sort((a: any, b: any) => Number(a.id) - Number(b.id))
    : [];
  const optionIds = sortedBlankOptions.map((blank: any) => String(blank.id));
  const blankIndexById = new Map(optionIds.map((id, index) => [id, index]));
  const values = value ? value.split("|||") : [];
  let nextBlankIndex = 0;

  return (
    <span className="leading-loose">
      {parts.map((part, i) => {
        if (isBlankToken(part)) {
          const tokenIndex = nextBlankIndex++;
          const explicitNumber = part.match(/^\{(\d+)\}$/)?.[1]
            ?? part.match(/^\[\[\s*select\s*:\s*(\d+)\s*\]\]$/i)?.[1];
          const explicitIndex = explicitNumber ? blankIndexById.get(explicitNumber) : undefined;
          const blankIdx = explicitIndex ?? tokenIndex;
          const questionNumber = questionNumbers[blankIdx] ??
            (Number(explicitNumber || optionIds[blankIdx]) || blankIdx + 1);
          const blankVal = values[blankIdx] || "";
          const result = blankCorrectness != null ? blankCorrectness[blankIdx] : null;
          const choices = Array.isArray(sortedBlankOptions[blankIdx]?.choices)
            ? sortedBlankOptions[blankIdx].choices
            : [];
          return (
            <span key={i} className="mx-1 inline-flex items-center align-middle">
              {questionNumbers.length > 1 && (
                <span className="mr-1 inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-bold text-primary-foreground">
                  {questionNumber}
                </span>
              )}
              {choices.length > 0 ? (
                <select
                  value={blankVal}
                  aria-label={`Câu ${questionNumber}`}
                  title={choices.find((choice: any) => String(choice.id) === blankVal)?.text ?? ""}
                  onChange={e => {
                    const newVals = [...values];
                    newVals[blankIdx] = e.target.value;
                    while (newVals.length < inputs.length) newVals.push("");
                    onChange(newVals.join("|||"));
                  }}
                  disabled={result !== null}
                  data-question-number={questionNumber}
                  className={cn(
                    "inline-block min-w-[100px] max-w-[220px] border-b-2 px-2 py-1 text-sm rounded-sm focus:outline-none",
                    result === null
                      ? "border-primary/60 bg-primary/5 focus:border-primary"
                      : result
                        ? "border-green-500 bg-green-50 text-green-700 font-medium"
                        : "border-red-400 bg-red-50 text-red-700"
                  )}
                  data-testid={`fill-blank-select-${blankIdx}`}
                >
                  <option value="">Chọn đáp án</option>
                  {choices.map((choice: any) => {
                    const choiceId = String(choice.id);
                    const alreadyUsed = reusePolicy === "unique" &&
                      values.some((selectedValue, selectedIndex) =>
                        selectedIndex !== blankIdx && String(selectedValue ?? "") === choiceId,
                      );
                    return (
                    <option key={choiceId} value={choiceId} disabled={alreadyUsed}>
                      {choice.id}
                    </option>
                    );
                  })}
                </select>
              ) : (
                <input
                  type="text"
                  value={blankVal}
                  aria-label={`Câu ${questionNumber}`}
                  onChange={e => {
                    const newVals = [...values];
                    newVals[blankIdx] = e.target.value;
                    while (newVals.length < inputs.length) newVals.push("");
                    onChange(newVals.join("|||"));
                  }}
                  disabled={result !== null}
                  data-question-number={questionNumber}
                  className={cn(
                    "inline-block min-w-[80px] max-w-[180px] border-b-2 px-2 py-0.5 text-sm rounded-sm focus:outline-none",
                    result === null
                      ? "border-primary/60 bg-primary/5 focus:border-primary"
                      : result
                        ? "border-green-500 bg-green-50 text-green-700 font-medium"
                        : "border-red-400 bg-red-50 text-red-700 line-through"
                  )}
                  data-testid={`fill-blank-input-${blankIdx}`}
                />
              )}
            </span>
          );
        }
        return <span key={i}>{part}</span>;
      })}
    </span>
  );
}

function isWordFile(name: string) {
  return /\.(doc|docx)$/i.test(name);
}

function PassageViewer({ url, name }: { url: string; name: string | null }) {
  const fileName = name || url.split("/").pop() || "file";
  const isVid = isVideoFile(fileName);
  const isImg = isImageFile(fileName);
  const isPdf = /\.pdf$/i.test(fileName);
  const isWord = isWordFile(fileName);
  const absoluteUrl = url.startsWith("http") ? url : `${window.location.origin}${url}`;

  if (isVid) {
    return (
      <div className="w-full h-full bg-black flex items-center justify-center">
        <video src={url} controls className="w-full h-full object-contain" />
      </div>
    );
  }

  if (isImg) {
    return (
      <div className="w-full h-full overflow-auto flex items-start justify-center">
        <img src={url} alt={fileName} className="w-full object-contain" />
      </div>
    );
  }

  if (isPdf) {
    return (
      <iframe
        src={`${url}#toolbar=0&navpanes=0&scrollbar=1&view=FitH`}
        className="w-full h-full"
        title={fileName}
      />
    );
  }

  if (isWord) {
    const officeUrl = `https://view.officeapps.live.com/op/embed.aspx?src=${encodeURIComponent(absoluteUrl)}`;
    return (
      <iframe
        src={officeUrl}
        className="w-full h-full"
        title={fileName}
      />
    );
  }

  return (
    <div className="flex flex-col items-center justify-center h-full gap-4 py-10 text-center">
      <FileText className="w-10 h-10 text-orange-400" />
      <div>
        <p className="font-medium text-sm">{fileName}</p>
        <p className="text-xs text-muted-foreground mt-1">File không thể xem trực tiếp</p>
      </div>
      <a href={url} target="_blank" rel="noopener noreferrer"
        className="flex items-center gap-2 px-4 py-2 bg-orange-100 hover:bg-orange-200 text-orange-700 rounded text-sm font-medium transition-colors">
        <ExternalLink className="w-4 h-4" />Mở trong tab mới
      </a>
    </div>
  );
}

interface QuestionCardProps {
  sq: SectionQuestionRow;
  globalIndex: number;
  answers: Answers;
  onAnswer: (sqId: string, value: string | string[] | Record<string, string>) => void;
  showResult: boolean;
  siblingRows?: SectionQuestionRow[];
  answerOnly?: boolean;
}

function QuestionCard({
  sq,
  globalIndex,
  answers,
  onAnswer,
  showResult,
  siblingRows = [],
  answerOnly = false,
}: QuestionCardProps) {
  const q = sq.question;
  const questionRange = getQuestionNumberRange(sq, globalIndex, siblingRows);
  const questionSlotNumbers = getQuestionSlotNumbers(sq, globalIndex, siblingRows);
  const displayContent = getQuestionDisplayContent(sq, questionRange.start);
  const answer = answers[sq.id];
  const singleChoiceOptions = Array.isArray(q.options) ? q.options as any[] : [];
  const requiredSelectionCount = q.type === "multiple_choice"
    ? Number(singleChoiceOptions.find((option: any) => Number(option?.requiredSelectionCount) > 0)?.requiredSelectionCount ?? 0)
    : 0;
  const isDropdownChoice = q.type === "single_choice" &&
    (
      /\[\[\s*select(?:\s*:\s*\d+)?\s*\]\]/i.test(q.content) ||
      singleChoiceOptions.some((option: any) => option?.displayMode === "dropdown")
    );
  const exclusiveChoiceSetId = getExclusiveChoiceSetId(q);
  const blockedOptionIds = exclusiveChoiceSetId
    ? siblingRows
        .filter((row) => row.id !== sq.id && getExclusiveChoiceSetId(row.question) === exclusiveChoiceSetId)
        .map((row) => String(answers[row.id] ?? "").trim())
        .filter(Boolean)
    : [];

  function isCorrect(): boolean {
    if (q.type === "essay") return false;
    if (q.type === "matching") {
      if (!Array.isArray(q.options) || (q.options as any[]).length === 0) return false;
      const matchAnswers = ((answer as Record<string, string>) || {});
      return (q.options as any[]).every((pair: any, oi: number) => {
        const sel = String(matchAnswers[pair.id] ?? "");
        return sel !== "" && sel === String(oi);
      });
    }
    if (isSlotFillType(q.type)) {
      const correctness = getFillBlankCorrectness(q, answer);
      return correctness.length > 0 && correctness.every(Boolean);
    }
    if (!q.correctAnswer) return false;
    if (q.type === "single_choice") {
      return isSingleChoiceAnswerCorrect(sq, siblingRows, answers);
    }
    if (q.type === "multiple_choice") {
      return multipleChoiceIsCorrect(q.correctAnswer, (answer as string[]) || []);
    }
    return false;
  }

  const isEssay = q.type === "essay";
  const isPending = showResult && isEssay;
  const correct = showResult && !isEssay ? isCorrect() : null;
  const fillBlankCorrectness = showResult && isSlotFillType(q.type)
    ? getFillBlankCorrectness(q, answer)
    : undefined;
  const fillBlankReusePolicy = Array.isArray(q.options)
    ? (q.options as any[]).find((option) => option?.answerFormat?.reusePolicy)
      ?.answerFormat?.reusePolicy
    : undefined;

  return (
    <div
      className={cn(
        answerOnly ? "p-0 space-y-2" : "p-5 space-y-4",
        answerOnly ? "" : "transition-all",
        !answerOnly && showResult
          ? isPending
            ? "border rounded-xl border-yellow-300 bg-yellow-50/50 dark:bg-yellow-950/20"
            : correct
            ? "border rounded-xl border-green-400 bg-green-50/50 dark:bg-green-950/20"
            : "border rounded-xl border-red-300 bg-red-50/50 dark:bg-red-950/20"
          : !answerOnly ? "bg-transparent" : ""
      )}
      data-testid={`question-card-${sq.id}`}
    >
      {!answerOnly && <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-2">
          <span className={cn(
            "shrink-0 min-h-7 min-w-7 rounded-full px-1 flex items-center justify-center text-xs font-bold",
            showResult
              ? isPending ? "bg-yellow-400 text-white"
                : correct ? "bg-green-500 text-white" : "bg-red-400 text-white"
              : "bg-primary text-primary-foreground"
          )}>
            {questionSlotNumbers.length > 1
              ? `${questionRange.start}–${questionRange.end}`
              : questionRange.start}
          </span>
          <div className="space-y-1">
            {q.title && <p className="text-xs font-semibold text-muted-foreground">{q.title}</p>}
            <div className="text-sm font-medium leading-relaxed">
              {isDropdownChoice
                ? renderSingleChoiceDropdown(
                    displayContent,
                    String(answer ?? ""),
                    singleChoiceOptions,
                    (value) => onAnswer(sq.id, value),
                    showResult,
                    q.correctAnswer,
                    showResult,
                    sq.id,
                    blockedOptionIds,
                    isCorrect(),
                  )
                : isSlotFillType(q.type)
                ? renderFillBlankInteractive(
                    q.content,
                    (answer as string) || "",
                    v => onAnswer(sq.id, v),
                    fillBlankCorrectness,
                    q.options,
                    questionSlotNumbers,
                    fillBlankReusePolicy,
                  )
                : displayContent}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {showResult && (
            isPending
              ? <Clock className="w-4 h-4 text-yellow-500" />
              : correct
              ? <CheckCircle2 className="w-4 h-4 text-green-500" />
              : <AlertCircle className="w-4 h-4 text-red-400" />
          )}
          <span className="text-xs font-semibold text-muted-foreground">{q.score}đ</span>
        </div>
      </div>}

      {!answerOnly && q.mediaImageUrl && (
        <img src={q.mediaImageUrl} alt="question media" className="max-h-[32rem] max-w-full rounded-lg object-contain border" />
      )}
      {!answerOnly && q.mediaAudioUrl && (
        <div className="bg-slate-800 rounded-lg px-3 py-2">
          <InlineAudioPlayer url={q.mediaAudioUrl} name="Audio câu hỏi" />
        </div>
      )}

      {(q.type === "single_choice") && Array.isArray(q.options) && !isDropdownChoice && (
        <div className="space-y-2 pl-9">
          {(q.options as any[]).map((opt: any) => {
            const isSelected = answer === opt.id;
            const isCorrectOpt = showResult && parseMultipleChoiceAnswers(q.correctAnswer).includes(String(opt.id).toUpperCase());
            const isWrongSelected = showResult && isSelected && !isCorrectOpt;
            const displayOption = formatChoiceOption(opt);
            return (
              <label
                key={opt.id}
                data-testid={`option-${sq.id}-${opt.id}`}
                className={cn(
                  "flex items-center gap-3 px-3 py-2.5 rounded-lg cursor-pointer transition-all select-none",
                  showResult
                    ? isCorrectOpt ? "border border-green-400 bg-green-50 dark:bg-green-950/30 text-green-700 dark:text-green-300 font-medium"
                      : isWrongSelected ? "border border-red-400 bg-red-50 dark:bg-red-950/30 text-red-700"
                      : "border border-border"
                    : isSelected ? "bg-primary/5 text-primary"
                    : "hover:bg-muted/30"
                )}
              >
                <input
                  type="radio"
                  name={`q-${sq.id}`}
                  value={opt.id}
                  checked={isSelected}
                  onChange={() => !showResult && onAnswer(sq.id, opt.id)}
                  disabled={showResult}
                  className="accent-primary"
                />
                {displayOption.label && (
                  <span className={cn("text-sm shrink-0 whitespace-nowrap", isSelected ? "font-bold" : "font-medium")}>
                    {displayOption.label}
                  </span>
                )}
                <span className={cn("text-sm min-w-0", isSelected && "font-bold")}>{displayOption.text}</span>
              </label>
            );
          })}
        </div>
      )}

      {(q.type === "multiple_choice") && Array.isArray(q.options) && (
        <div className="space-y-2 pl-9">
          <p className="text-xs text-muted-foreground mb-2">
            {requiredSelectionCount > 0
              ? `Chọn đúng ${requiredSelectionCount} đáp án`
              : "Chọn tất cả đáp án đúng"}
          </p>
          {(q.options as any[]).map((opt: any) => {
            const selected = ((answer as string[]) || []).includes(opt.id);
            const correctAnswers = parseMultipleChoiceAnswers(q.correctAnswer);
            const isCorrectOpt = showResult && correctAnswers.includes(String(opt.id).trim().toUpperCase());
            const isWrongSelected = showResult && selected && !isCorrectOpt;
            const displayOption = formatChoiceOption(opt);
            return (
              <label
                key={opt.id}
                data-testid={`option-${sq.id}-${opt.id}`}
                className={cn(
                  "flex items-center gap-3 px-3 py-2.5 rounded-lg cursor-pointer transition-all select-none",
                  showResult
                    ? isCorrectOpt ? "border border-green-400 bg-green-50 dark:bg-green-950/30 text-green-700 dark:text-green-300 font-medium"
                      : isWrongSelected ? "border border-red-400 bg-red-50 dark:bg-red-950/30 text-red-700"
                      : "border border-border"
                    : selected ? "bg-primary/5 text-primary"
                    : "hover:bg-muted/30"
                )}
              >
                <input
                  type="checkbox"
                  checked={selected}
                  onChange={() => {
                    if (showResult) return;
                    const current = ((answer as string[]) || []);
                    if (selected) onAnswer(sq.id, current.filter(x => x !== opt.id));
                    else if (!requiredSelectionCount || current.length < requiredSelectionCount) {
                      onAnswer(sq.id, [...current, opt.id]);
                    }
                  }}
                  disabled={showResult || (!selected && requiredSelectionCount > 0 && ((answer as string[]) || []).length >= requiredSelectionCount)}
                  className="accent-primary"
                />
                {displayOption.label && (
                  <span className={cn("text-sm shrink-0 whitespace-nowrap", selected ? "font-bold" : "font-medium")}>
                    {displayOption.label}
                  </span>
                )}
                <span className={cn("text-sm min-w-0", selected && "font-bold")}>{displayOption.text}</span>
              </label>
            );
          })}
        </div>
      )}

      {(q.type === "essay") && (
        <div className={answerOnly ? "space-y-1" : "pl-9"}>
          <textarea
            value={(answer as string) || ""}
            onChange={e => !showResult && onAnswer(sq.id, e.target.value)}
            disabled={showResult}
            placeholder="Nhập câu trả lời của bạn..."
            rows={answerOnly ? 18 : 5}
            className={cn(
              "w-full rounded-lg border border-border bg-background text-sm p-3 focus:outline-none focus:ring-2 focus:ring-primary/30 disabled:opacity-70",
              answerOnly ? "min-h-[50vh] resize-y" : "resize-none",
            )}
            data-testid={`essay-input-${sq.id}`}
          />
          {(() => {
            let constraints = { minWords: 0, maxWords: 0 };
            try { constraints = JSON.parse(q.correctAnswer || "{}"); } catch {}
            const wordCount = ((answer as string) || "").trim().split(/\s+/).filter(Boolean).length;
            return (
              <p className="text-xs text-muted-foreground mt-1">
                {wordCount} từ
                {constraints.minWords > 0 && ` · Tối thiểu ${constraints.minWords} từ`}
                {constraints.maxWords > 0 && ` · Tối đa ${constraints.maxWords} từ`}
              </p>
            );
          })()}
          {showResult && (
            <div className="mt-2 flex items-start gap-2 px-3 py-2 rounded-lg bg-yellow-50 dark:bg-yellow-950/30 border border-yellow-200 dark:border-yellow-700">
              <Clock className="w-3.5 h-3.5 text-yellow-600 shrink-0 mt-0.5" />
              <p className="text-xs text-yellow-700 dark:text-yellow-300">
                Các câu tự luận sẽ được giáo viên xem lại và trả điểm sau.
              </p>
            </div>
          )}
        </div>
      )}

      {(q.type === "matching") && Array.isArray(q.options) && (
        <div className="pl-9 space-y-2">
          <p className="text-xs text-muted-foreground mb-2">Nối mỗi cột bên trái với cột bên phải tương ứng</p>
          {(q.options as any[]).map((pair: any, oi: number) => {
            const matchAnswers = ((answer as Record<string, string>) || {});
            const rightOptions = (q.options as any[]).map((p: any) => p.right);
            if (showResult) {
              const selectedVal = String(matchAnswers[pair.id] ?? "");
              const isPairCorrect = selectedVal !== "" && selectedVal === String(oi);
              const selectedRight = selectedVal !== "" ? rightOptions[Number(selectedVal)] : null;
              const correctRight = rightOptions[oi];
              return (
                <div key={pair.id ?? oi} className="space-y-1">
                  <div className="flex items-center gap-3">
                    <div className="flex-1 px-3 py-2 rounded-lg border bg-muted/20 text-sm font-medium">
                      {pair.left?.text || "—"}
                    </div>
                    <ChevronRight className="w-4 h-4 text-muted-foreground shrink-0" />
                    <div className={cn(
                      "flex-1 px-3 py-2 rounded-lg border text-sm",
                      isPairCorrect
                        ? "border-green-400 bg-green-50 dark:bg-green-950/30 text-green-700 dark:text-green-300"
                        : selectedVal === ""
                        ? "border-border bg-muted/20 text-muted-foreground italic"
                        : "border-red-400 bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-300 line-through"
                    )}>
                      {selectedVal === "" ? "— Chưa chọn —" : (selectedRight?.text || "—")}
                    </div>
                    {isPairCorrect
                      ? <CheckCircle2 className="w-4 h-4 text-green-500 shrink-0" />
                      : <AlertCircle className="w-4 h-4 text-red-400 shrink-0" />
                    }
                  </div>
                  {!isPairCorrect && (
                    <div className="flex items-center gap-3">
                      <div className="flex-1" />
                      <ChevronRight className="w-4 h-4 opacity-0 shrink-0" />
                      <div className="flex-1 px-3 py-2 rounded-lg border border-green-400 bg-green-50 dark:bg-green-950/30 text-green-700 dark:text-green-300 text-sm flex items-center gap-1.5">
                        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                        <span className="text-xs font-medium">Đáp án đúng:</span>
                        <span>{correctRight?.text || "—"}</span>
                      </div>
                      <div className="w-4 shrink-0" />
                    </div>
                  )}
                </div>
              );
            }
            return (
              <div key={pair.id ?? oi} className="flex items-center gap-3">
                <div className="flex-1 px-3 py-2 rounded-lg border bg-muted/20 text-sm">
                  {pair.left?.text || "—"}
                </div>
                <ChevronRight className="w-4 h-4 text-muted-foreground shrink-0" />
                <select
                  value={matchAnswers[pair.id] || ""}
                  onChange={e => {
                    onAnswer(sq.id, { ...matchAnswers, [pair.id]: e.target.value });
                  }}
                  className="flex-1 px-3 py-2 rounded-lg border border-border bg-background text-sm focus:outline-none focus:ring-2 focus:ring-primary/30"
                  data-testid={`matching-select-${sq.id}-${oi}`}
                >
                  <option value="">-- Chọn --</option>
                  {rightOptions.map((r: any, ri: number) => (
                    <option key={ri} value={r?.id || ri}>{r?.text || "—"}</option>
                  ))}
                </select>
              </div>
            );
          })}
        </div>
      )}

      {showResult && q.explanation && (
        <div className="pl-9 mt-2 p-3 rounded-lg bg-blue-50 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-800">
          <p className="text-xs font-semibold text-blue-700 dark:text-blue-300 mb-1">Giải thích</p>
          <p className="text-xs text-blue-600 dark:text-blue-400">{q.explanation}</p>
        </div>
      )}
    </div>
  );
}

interface Props {
  exam: ExamWithUsers;
  open: boolean;
  onClose: () => void;
  onSubmitSuccess?: () => void;
  readonlySubmission?: ExamSubmission | null;
  classId?: string;
}

type Phase = "intro" | "taking" | "submitted";

export function ExamTakingDialog({ exam, open, onClose, onSubmitSuccess, readonlySubmission, classId }: Props) {
  const { toast } = useToast();
  const { data: authUser } = useAuth();
  const { data: meInfo } = useQuery<{ fullName: string | null; code: string | null; type: string | null }>({
    queryKey: ["/api/my-space/me-info"],
    enabled: !!authUser,
  });
  const [phase, setPhase] = useState<Phase>("intro");
  const [activePartIdx, setActivePartIdx] = useState(0);
  const [activeResultPartIdx, setActiveResultPartIdx] = useState(0);
  const [answers, setAnswers] = useState<Answers>({});
  const [secondsLeft, setSecondsLeft] = useState<number | null>(null);
  const [showConfirm, setShowConfirm] = useState(false);
  const [splitPos, setSplitPos] = useState(50);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [showRestoreDialog, setShowRestoreDialog] = useState(false);
  const [draftToRestore, setDraftToRestore] = useState<Answers | null>(null);
  const startTimeRef = useRef<number | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const questionRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const splitContainerRef = useRef<HTMLDivElement | null>(null);
  const isDragging = useRef(false);
  const answersRef = useRef<Answers>({});
  const autoSaveIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const saveDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const handleDividerMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    isDragging.current = true;
    const onMouseMove = (ev: MouseEvent) => {
      if (!isDragging.current || !splitContainerRef.current) return;
      const rect = splitContainerRef.current.getBoundingClientRect();
      const pos = ((ev.clientX - rect.left) / rect.width) * 100;
      setSplitPos(Math.min(80, Math.max(20, pos)));
    };
    const onMouseUp = () => {
      isDragging.current = false;
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
    };
    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
  }, []);

  const { data: sections = [], isLoading } = useQuery<SectionWithQuestions[]>({
    queryKey: ["/api/exams", exam.id, "preview"],
    enabled: open,
    staleTime: 0,
    refetchOnMount: "always",
  });

  useEffect(() => {
    if (open) {
      if (readonlySubmission) {
        setPhase("submitted");
        setAnswers((readonlySubmission.answers as Answers) || {});
      } else {
        setPhase("intro");
        setAnswers({});
        answersRef.current = {};
      }
      setActivePartIdx(0);
      setActiveResultPartIdx(0);
      setSecondsLeft(null);
      setShowConfirm(false);
      setIsSubmitting(false);
      setShowRestoreDialog(false);
      setDraftToRestore(null);
      startTimeRef.current = null;
    }
  }, [open, readonlySubmission]);

  const allQuestions = sections.flatMap(s => s.questions);

  // localStorage draft key — per exam per user
  function draftKey() {
    return `exam_draft_${exam.id}_${authUser?.id ?? "guest"}`;
  }

  // Core start logic (called after draft decision)
  function doStartExam(restoredAnswers?: Answers) {
    startTimeRef.current = Date.now();
    if (restoredAnswers) {
      setAnswers(restoredAnswers);
      answersRef.current = restoredAnswers;
    }
    // P2: notify server of session start (fire-and-forget)
    apiRequest("POST", `/api/exams/${exam.id}/start-session`).catch(() => {});
    setPhase("taking");
    if (exam.timeLimitMinutes && exam.timeLimitMinutes > 0) {
      setSecondsLeft(exam.timeLimitMinutes * 60);
    }
  }

  // Check for saved draft before starting
  function startExam() {
    try {
      const raw = localStorage.getItem(draftKey());
      if (raw) {
        const draft = JSON.parse(raw);
        const ageHours = (Date.now() - new Date(draft.savedAt).getTime()) / 3_600_000;
        if (
          draft.examId === exam.id &&
          ageHours < 24 &&
          draft.answers &&
          Object.keys(draft.answers).length > 0
        ) {
          setDraftToRestore(draft.answers as Answers);
          setShowRestoreDialog(true);
          return;
        }
      }
    } catch {}
    doStartExam();
  }

  function handleRestoreDraft() {
    setShowRestoreDialog(false);
    doStartExam(draftToRestore ?? undefined);
    setDraftToRestore(null);
  }

  function handleStartFresh() {
    setShowRestoreDialog(false);
    setDraftToRestore(null);
    try { localStorage.removeItem(draftKey()); } catch {}
    doStartExam();
  }

  useEffect(() => {
    if (phase === "taking" && secondsLeft !== null) {
      timerRef.current = setInterval(() => {
        setSecondsLeft(prev => {
          if (prev === null || prev <= 1) {
            clearInterval(timerRef.current!);
            submitExam();
            return 0;
          }
          return prev - 1;
        });
      }, 1000);
    }
    return () => { if (timerRef.current) clearInterval(timerRef.current); };
  }, [phase]);

  const submitExam = useCallback(() => {
    if (timerRef.current) clearInterval(timerRef.current);
    if (autoSaveIntervalRef.current) clearInterval(autoSaveIntervalRef.current);
    if (saveDebounceRef.current) clearTimeout(saveDebounceRef.current);
    setPhase("submitted");
    setShowConfirm(false);
  }, []);

  const saveSubmission = useCallback(async (
    currentAnswers: Answers,
    currentSections: SectionWithQuestions[],
  ) => {
    setIsSubmitting(true);
    try {
      const timeTaken = startTimeRef.current ? Math.round((Date.now() - startTimeRef.current) / 1000) : null;
      const allQs = currentSections.flatMap(s => s.questions);

      let totalScore = 0;
      let totalEarned = 0;
      currentSections.forEach(s => {
        s.questions.forEach(sq => {
          const scoreVal = parseFloat(String(sq.question.score)) || 0;
          totalScore += scoreVal;
        });
      });

      allQs.forEach(sq => {
        const q = sq.question;
        const scoreVal = parseFloat(String(q.score)) || 0;
        const a = currentAnswers[sq.id];
        if (!a) return;
        if (q.type === "single_choice" && isSingleChoiceAnswerCorrect(sq, allQs, currentAnswers)) totalEarned += scoreVal;
        else if (q.type === "multiple_choice") {
          totalEarned += calcMultipleChoiceEarned(q, (a as string[]) || []);
        } else if (isSlotFillType(q.type)) {
          totalEarned += calcFillBlankEarned(q, a);
        }
      });

      const partScores = currentSections.map((s, idx) => {
        let partEarned = 0;
        let partCorrect = 0;
        let partTotal = 0;
        s.questions.forEach((sq, rowIndex) => {
          const q = sq.question;
          const scoreVal = parseFloat(String(q.score)) || 0;
          const rowFallbackIndex = getQuestionRowFallbackIndex(s.questions, rowIndex, sectionStartIndexes[idx] ?? 0);
          partTotal += getQuestionSlotNumbers(sq, rowFallbackIndex, s.questions).length;
          const a = currentAnswers[sq.id];
          if (!a) return;
          let correct = false;
          if (q.type === "single_choice") correct = isSingleChoiceAnswerCorrect(sq, s.questions, currentAnswers);
          else if (q.type === "multiple_choice") {
            correct = multipleChoiceIsCorrect(q.correctAnswer, (a as string[]) || []);
            partEarned += calcMultipleChoiceEarned(q, (a as string[]) || []);
            partCorrect += getMultipleChoiceCorrectSlotCount(q, (a as string[]) || []);
            return;
          } else if (isSlotFillType(q.type)) {
            const earned = calcFillBlankEarned(q, a);
            partEarned += earned;
            partCorrect += getFillBlankCorrectness(q, a).filter(Boolean).length;
            return;
          }
          if (correct) { partEarned += scoreVal; partCorrect++; }
        });
        return {
          partName: `Part ${idx + 1}: ${s.name}`,
          correct: partCorrect,
          total: partTotal,
          score: partEarned,
        };
      });

      await apiRequest("POST", "/api/exam-submissions", {
        examId: exam.id,
        answers: currentAnswers,
        score: totalEarned.toFixed(2),
        adjustedScore: totalEarned.toFixed(2),
        partScores,
        timeTakenSeconds: timeTaken,
        ...(classId ? { classId } : {}),
      });

      // Clear draft on successful submit
      try { localStorage.removeItem(`exam_draft_${exam.id}_${authUser?.id ?? "guest"}`); } catch {}

      queryClient.invalidateQueries({ queryKey: ["/api/exams", exam.id, "my-attempt-count"] });
      queryClient.invalidateQueries({ queryKey: ["/api/my-space/assignments/student"] });

      onSubmitSuccess?.();
    } catch (err: any) {
      console.error("Failed to save exam submission:", err);
      const serverMsg = err?.message || "";
      if (serverMsg.includes("đã hết")) {
        toast({ title: "Hết thời gian", description: serverMsg, variant: "destructive" });
      } else if (serverMsg.includes("chờ")) {
        toast({ title: "Nộp bài quá nhanh", description: serverMsg, variant: "destructive" });
      } else {
        toast({ title: "Lỗi nộp bài", description: "Không thể lưu bài làm. Vui lòng thử lại.", variant: "destructive" });
      }
    } finally {
      setIsSubmitting(false);
    }
  }, [exam.id, authUser?.id, onSubmitSuccess, toast]);

  function formatTimer(s: number) {
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    if (h > 0) return `${h}:${m.toString().padStart(2, "0")}:${sec.toString().padStart(2, "0")}`;
    return `${m.toString().padStart(2, "0")}:${sec.toString().padStart(2, "0")}`;
  }

  useEffect(() => {
    if (phase === "submitted" && !readonlySubmission && sections.length > 0) {
      saveSubmission(answers, sections);
    }
  }, [phase]);

  // Keep answersRef in sync with state (for stable closure access in effects)
  useEffect(() => {
    answersRef.current = answers;
  }, [answers]);

  // P1: Auto-save to localStorage every 30s while taking
  useEffect(() => {
    if (phase !== "taking") return;
    const key = `exam_draft_${exam.id}_${authUser?.id ?? "guest"}`;
    autoSaveIntervalRef.current = setInterval(() => {
      try {
        localStorage.setItem(key, JSON.stringify({
          examId: exam.id,
          answers: answersRef.current,
          savedAt: new Date().toISOString(),
        }));
      } catch {}
    }, 30_000);
    return () => {
      if (autoSaveIntervalRef.current) clearInterval(autoSaveIntervalRef.current);
    };
  }, [phase, exam.id, authUser?.id]);

  // P1: Auto-save on answer change (debounced 2s)
  useEffect(() => {
    if (phase !== "taking") return;
    const key = `exam_draft_${exam.id}_${authUser?.id ?? "guest"}`;
    if (saveDebounceRef.current) clearTimeout(saveDebounceRef.current);
    saveDebounceRef.current = setTimeout(() => {
      try {
        localStorage.setItem(key, JSON.stringify({
          examId: exam.id,
          answers,
          savedAt: new Date().toISOString(),
        }));
      } catch {}
    }, 2_000);
    return () => {
      if (saveDebounceRef.current) clearTimeout(saveDebounceRef.current);
    };
  }, [answers, phase, exam.id, authUser?.id]);

  // P1: Auto-save before page close/refresh
  useEffect(() => {
    if (phase !== "taking") return;
    const key = `exam_draft_${exam.id}_${authUser?.id ?? "guest"}`;
    const handleBeforeUnload = () => {
      try {
        localStorage.setItem(key, JSON.stringify({
          examId: exam.id,
          answers: answersRef.current,
          savedAt: new Date().toISOString(),
        }));
      } catch {}
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [phase, exam.id, authUser?.id]);

  function setAnswer(sqId: string, value: string | string[] | Record<string, string>) {
    setAnswers(prev => ({ ...prev, [sqId]: value }));
  }

  function scrollToQuestion(sqId: string) {
    questionRefs.current[sqId]?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  let globalQuestionIndex = 0;
  const sectionStartIndexes: number[] = [];
  sections.forEach(s => {
    sectionStartIndexes.push(globalQuestionIndex);
    globalQuestionIndex += s.questions.reduce(
      (count, row, index) =>
        count + getQuestionSlotNumbers(row, globalQuestionIndex + count, s.questions).length,
      0,
    );
  });
  const activeStartIndex = sectionStartIndexes[activePartIdx] ?? 0;
  const activePart = sections[activePartIdx] ?? null;
  const activePartQuestionRange = activePart
    ? getQuestionRangeForRows(activePart.questions, activeStartIndex)
    : null;
  const passageUrl = activePart?.readingPassageUrl || null;
  const passageName = activePart?.readingPassageName || null;
  const passageText = activePart?.readingPassageText?.trim() || "";
  const audioUrl = activePart?.sessionAudioUrl || null;
  const audioName = activePart?.sessionAudioName || null;
  const hasPassage = !!passageUrl || !!passageText;
  const isWritingPart = activePart?.type === "writing";
  const hasLeftPanel = hasPassage || isWritingPart;
  const writingPromptGroups = isWritingPart && activePart
    ? [...new Map(activePart.questions
        .map((row) => row.questionGroupBefore)
        .filter((group): group is ExamQuestionGroup => Boolean(group))
        .map((group) => [group.id, group] as const)).values()]
    : [];
  const normalizedPassageText = passageText.replace(/\s+/g, " ").trim().toLocaleLowerCase();
  const writingPromptTexts = isWritingPart && activePart
    ? activePart.questions
        .filter((row) => row.question.type === "essay")
        .map((row) => row.question.content.trim())
        .filter((content) => {
          const normalizedContent = content.replace(/\s+/g, " ").trim().toLocaleLowerCase();
          return normalizedContent && !normalizedPassageText.includes(normalizedContent);
        })
    : [];
  const hasAudio = !!(audioUrl && audioName);

  const answeredCount = allQuestions.reduce((count, sq) => count + getAnsweredSlotCount(sq, answers[sq.id]), 0);
  const totalCount = allQuestions.reduce(
    (count, sq, index) => count + getQuestionSlotNumbers(sq, index, allQuestions).length,
    0,
  );

  function calcScore() {
    let earned = 0;
    let total = 0;
    allQuestions.forEach(sq => {
      const q = sq.question;
      const scoreVal = parseFloat(String(q.score)) || 0;
      total += scoreVal;
      const a = answers[sq.id];
      if (q.type === "single_choice") {
        if (isSingleChoiceAnswerCorrect(sq, allQuestions, answers)) earned += scoreVal;
      } else if (q.type === "multiple_choice") {
        earned += calcMultipleChoiceEarned(q, (a as string[]) || []);
      } else if (isSlotFillType(q.type)) {
        earned += calcFillBlankEarned(q, a);
      }
    });
    return { earned, total };
  }

  if (!open) return null;

  const timerWarning = secondsLeft !== null && secondsLeft <= 300;
  const timerCritical = secondsLeft !== null && secondsLeft <= 60;

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-background" data-testid="exam-taking-fullscreen">
      {/* Header */}
      <div className={cn(
        "flex items-center gap-3 px-5 py-2.5 border-b shrink-0",
        phase === "taking" && hasAudio ? "bg-slate-800 text-white" : "bg-background"
      )}>
        {/* Left: exam name */}
        <div className="flex items-center gap-2 min-w-0 shrink-0">
          <h2 className={cn("text-sm font-bold truncate max-w-[180px]", phase === "taking" && hasAudio ? "text-white" : "")}>
            {exam.name}
          </h2>
          <Badge
            variant={exam.status === "published" ? "default" : "secondary"}
            className="text-xs shrink-0"
          >
            {exam.status === "published" ? "Công bố" : "Nháp"}
          </Badge>
          {phase === "taking" && (
            <span className={cn("text-xs shrink-0", phase === "taking" && hasAudio ? "text-white/60" : "text-muted-foreground")}>
              {answeredCount}/{totalCount} câu đã trả lời
            </span>
          )}
        </div>

        {/* Center: audio player (takes remaining space) */}
        <div className="flex-1 flex justify-center">
          {phase === "taking" && hasAudio && audioUrl && audioName && (
            <InlineAudioPlayer url={audioUrl} name={audioName} />
          )}
          {phase === "taking" && !hasAudio && (
            <div className="w-40 h-1.5 rounded-full bg-muted overflow-hidden self-center">
              <div
                className="h-full bg-primary rounded-full transition-all"
                style={{ width: totalCount > 0 ? `${(answeredCount / totalCount) * 100}%` : "0%" }}
              />
            </div>
          )}
        </div>

        {/* Right: timer + actions */}
        <div className="flex items-center gap-2 shrink-0">
          {phase === "taking" && secondsLeft !== null && (
            <div className={cn(
              "flex items-center gap-1.5 px-2.5 py-1 rounded-lg font-mono text-xs font-bold border",
              timerCritical
                ? "bg-red-600 text-white border-red-600 animate-pulse"
                : timerWarning
                  ? "bg-orange-100 text-orange-700 border-orange-300 dark:bg-orange-900/30 dark:text-orange-300"
                  : hasAudio
                    ? "bg-white/10 text-white border-white/20"
                    : "bg-muted text-foreground border-border"
            )}>
              <Clock className="w-3 h-3" />
              {formatTimer(secondsLeft)}
            </div>
          )}
          {phase === "taking" && (
            <Button
              size="sm"
              variant={hasAudio ? "secondary" : "default"}
              onClick={() => setShowConfirm(true)}
              className="flex items-center gap-1.5 text-xs h-7"
              data-testid="btn-submit-exam"
            >
              <Send className="w-3 h-3" />
              Nộp bài
            </Button>
          )}
          <button
            onClick={onClose}
            className={cn(
              "p-1.5 rounded transition-colors",
              hasAudio && phase === "taking"
                ? "text-white/60 hover:text-white hover:bg-white/10"
                : "text-muted-foreground hover:text-foreground hover:bg-muted/50"
            )}
            data-testid="btn-close-exam-taking"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* INTRO PHASE */}
      {phase === "intro" && (
        <div className="flex-1 min-h-0 overflow-y-auto p-3 sm:p-6 flex items-center justify-center">
          {isLoading ? (
            <p className="text-muted-foreground text-sm mt-16">Đang tải bài kiểm tra...</p>
          ) : (
            <div className="max-w-4xl w-full grid grid-cols-1 md:grid-cols-2 gap-6 bg-card border rounded-2xl p-5 sm:p-7 shadow-lg">
              <div className="space-y-5">
                <div className="text-center space-y-2">
                  <div className="w-14 h-14 rounded-full bg-primary/10 flex items-center justify-center mx-auto">
                    <BookOpenCheck className="w-7 h-7 text-primary" />
                  </div>
                  <h3 className="text-xl font-bold">{exam.name}</h3>
                  {exam.description && (
                    <p className="text-sm text-muted-foreground">{exam.description}</p>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-3">
                  {exam.timeLimitMinutes && (
                    <div className="px-4 py-3 rounded-xl border bg-muted/30 text-center">
                      <p className="text-xs text-muted-foreground mb-0.5">Thời gian</p>
                      <p className="text-lg font-bold text-primary">{exam.timeLimitMinutes} phút</p>
                    </div>
                  )}
                  <div className="px-4 py-3 rounded-xl border bg-muted/30 text-center">
                    <p className="text-xs text-muted-foreground mb-0.5">Số câu hỏi</p>
                    <p className="text-lg font-bold text-primary">{totalCount}</p>
                  </div>
                  {exam.passingScore && (
                    <div className="px-4 py-3 rounded-xl border bg-muted/30 text-center">
                      <p className="text-xs text-muted-foreground mb-0.5">Điểm đạt</p>
                      <p className="text-lg font-bold text-primary">{exam.passingScore}</p>
                    </div>
                  )}
                  <div className="px-4 py-3 rounded-xl border bg-muted/30 text-center">
                    <p className="text-xs text-muted-foreground mb-0.5">Số phần</p>
                    <p className="text-lg font-bold text-primary">{sections.length}</p>
                  </div>
                </div>
              </div>

              <div className="space-y-2 md:border-l md:pl-6">
                <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">Nội dung bài thi</p>
                {sections.length > 0 ? sections.map((s, i) => {
                  const meta = SECTION_TYPE_META[s.type] ?? SECTION_TYPE_META.reading;
                  const sectionQuestionCount = s.questions.reduce(
                    (count, row, index) =>
                      count + getQuestionSlotNumbers(row, getQuestionRowFallbackIndex(s.questions, index, sectionStartIndexes[i] ?? 0), s.questions).length,
                    0,
                  );
                  return (
                    <div key={s.id} className="flex items-center gap-2 text-sm px-3 py-2 rounded-lg bg-muted/20">
                      <meta.icon className={cn("w-4 h-4", meta.color)} />
                      <span className="font-medium flex-1">Part {i + 1}: {s.name}</span>
                      <span className="text-muted-foreground text-xs">{sectionQuestionCount} câu</span>
                    </div>
                  );
                }) : (
                  <p className="text-sm text-muted-foreground">Chưa có phần thi.</p>
                )}
              </div>

              <Button
                className="w-48 justify-self-center md:col-start-2"
                size="sm"
                onClick={startExam}
                disabled={totalCount === 0}
                data-testid="btn-start-exam"
              >
                {totalCount === 0 ? "Bài chưa có câu hỏi" : "Bắt đầu làm bài"}
              </Button>
            </div>
          )}
        </div>
      )}

      {/* TAKING PHASE */}
      {phase === "taking" && (
        <div className="flex flex-1 min-h-0 overflow-hidden">
          {/* Main: Questions Content */}
          <div className="flex-1 flex flex-col overflow-hidden">
            {/* Part header */}
            <div className="px-5 py-2.5 border-b bg-muted/10 shrink-0 flex items-center gap-3">
              {activePart && (() => {
                const meta = SECTION_TYPE_META[activePart.type] ?? SECTION_TYPE_META.reading;
                return (
                  <>
                    <meta.icon className={cn("w-4 h-4", meta.color)} />
                    <div>
                      <p className="text-xs font-bold text-muted-foreground uppercase">Part {activePartIdx + 1}</p>
                      <p className="text-sm font-semibold">{activePart.name}</p>
                    </div>
                    {activePart.questions.length > 0 && (
                      <span className="text-xs text-muted-foreground ml-auto">
                        Câu {formatQuestionRange(activePartQuestionRange)}
                      </span>
                    )}
                  </>
                );
              })()}
            </div>

            {/* Content area */}
            <div className="flex flex-1 min-h-0 overflow-hidden" ref={splitContainerRef}>
              {hasLeftPanel ? (
                <>
                  <div className="flex flex-col overflow-hidden" style={{ width: `${splitPos}%` }}>
                    <div className="flex h-full min-h-0 flex-col">
                      {isWritingPart ? (
                        <div className="flex-1 min-h-0 overflow-y-auto p-5 space-y-4">
                          {writingPromptGroups.map((group) => (
                            <QuestionGroupHeading key={group.id} group={group} />
                          ))}
                          {passageText && (
                            <div
                              className="text-sm leading-7 text-foreground whitespace-pre-wrap break-words"
                              data-testid="exam-writing-source-text"
                            >
                              {passageText}
                            </div>
                          )}
                          {writingPromptTexts.map((prompt, index) => (
                            <div
                              key={`${activePart?.id}-writing-prompt-${index}`}
                              className="whitespace-pre-wrap rounded-lg border bg-muted/20 p-4 text-sm leading-7 text-foreground"
                              data-testid={`exam-writing-prompt-${index}`}
                            >
                              {prompt}
                            </div>
                          ))}
                          {passageUrl && (
                            <div className="h-[45vh] min-h-[240px] overflow-hidden rounded-lg border">
                              <PassageViewer url={passageUrl} name={passageName} />
                            </div>
                          )}
                          {!passageText && writingPromptTexts.length === 0 && !passageUrl && (
                            <p className="text-sm text-muted-foreground">Chưa có đề bài hoặc tư liệu nguồn cho phần này.</p>
                          )}
                        </div>
                      ) : (
                        <>
                      {passageText && (
                        <div
                          className={`${passageUrl ? "max-h-[50%] border-b" : "flex-1"} overflow-y-auto p-5 text-sm leading-7 text-foreground whitespace-pre-wrap break-words`}
                          data-testid="exam-reading-passage-text"
                        >
                          {passageText}
                        </div>
                      )}
                      {passageUrl && (
                        <div className="min-h-0 flex-1 overflow-hidden">
                          <PassageViewer url={passageUrl} name={passageName} />
                        </div>
                      )}
                        </>
                      )}
                    </div>
                  </div>
                  {/* Draggable divider */}
                  <div
                    onMouseDown={handleDividerMouseDown}
                    className="w-1.5 shrink-0 cursor-col-resize flex items-center justify-center bg-border hover:bg-primary/30 transition-colors group relative z-10"
                    title="Kéo để thay đổi kích thước"
                  >
                    <div className="w-4 h-8 rounded-full bg-muted-foreground/30 group-hover:bg-primary/50 flex items-center justify-center transition-colors">
                      <div className="flex flex-col gap-0.5">
                        <div className="w-0.5 h-1 bg-current rounded-full" />
                        <div className="w-0.5 h-1 bg-current rounded-full" />
                        <div className="w-0.5 h-1 bg-current rounded-full" />
                      </div>
                    </div>
                  </div>
                  <div className="flex flex-col overflow-hidden flex-1">
                    <div className="flex-1 overflow-y-auto p-5 space-y-4">
                      {(activePart?.questions || []).map((sq, idx) => (
                        <div key={sq.id} className="space-y-3">
                          {!isWritingPart && sq.questionGroupBefore && <QuestionGroupHeading group={sq.questionGroupBefore} />}
                          <div ref={el => { questionRefs.current[sq.id] = el; }} className="scroll-mt-4">
                            <QuestionCard
                              sq={sq}
                              globalIndex={getQuestionRowFallbackIndex(activePart.questions, idx, activeStartIndex)}
                              answers={answers}
                              onAnswer={setAnswer}
                              showResult={false}
                              siblingRows={activePart?.questions ?? []}
                              answerOnly={isWritingPart}
                            />
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </>
              ) : (
                <div className="flex-1 overflow-y-auto p-5 space-y-4">
                  {!activePart || activePart.questions.length === 0 ? (
                    <div className="flex items-center justify-center h-32 text-muted-foreground text-sm">
                      Chưa có câu hỏi nào trong phần này.
                    </div>
                  ) : (
                    activePart.questions.map((sq, idx) => (
                      <div key={sq.id} className="space-y-3">
                        {!isWritingPart && sq.questionGroupBefore && <QuestionGroupHeading group={sq.questionGroupBefore} />}
                        <div ref={el => { questionRefs.current[sq.id] = el; }} className="scroll-mt-4">
                          <QuestionCard
                            sq={sq}
                            globalIndex={getQuestionRowFallbackIndex(activePart.questions, idx, activeStartIndex)}
                            answers={answers}
                            onAnswer={setAnswer}
                            showResult={false}
                            siblingRows={activePart?.questions ?? []}
                            answerOnly={isWritingPart}
                          />
                        </div>
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>

            {/* Part navigation footer */}
            <div className="border-t bg-background px-5 py-3 flex items-center justify-between shrink-0">
              <Button
                variant="outline" size="sm"
                disabled={activePartIdx === 0}
                onClick={() => setActivePartIdx(i => Math.max(0, i - 1))}
                data-testid="btn-prev-part"
              >
                <ChevronLeft className="w-4 h-4 mr-1" />
                Phần trước
              </Button>
              <div className="flex items-center gap-1.5">
                {sections.map((s, i) => (
                  <button
                    key={s.id}
                    onClick={() => setActivePartIdx(i)}
                    data-testid={`btn-part-${i}`}
                    className={cn(
                      "w-7 h-7 rounded-full text-xs font-bold transition-all border",
                      i === activePartIdx
                        ? "bg-primary text-primary-foreground border-primary"
                        : "bg-background text-muted-foreground border-border hover:border-primary/40"
                    )}
                  >
                    {i + 1}
                  </button>
                ))}
              </div>
              <Button
                variant="outline" size="sm"
                disabled={activePartIdx === sections.length - 1}
                onClick={() => setActivePartIdx(i => Math.min(sections.length - 1, i + 1))}
                data-testid="btn-next-part"
              >
                Phần tiếp
                <ChevronRight className="w-4 h-4 ml-1" />
              </Button>
            </div>
          </div>

          {/* Right: Question Navigator */}
          <div className="w-52 border-l flex flex-col bg-muted/10 shrink-0">
            <div className="px-3 py-3 border-b">
              <p className="text-xs font-bold text-muted-foreground uppercase tracking-wide">Câu hỏi</p>
            </div>
            <div className="flex-1 overflow-y-auto p-3 space-y-3">
              {sections.map((section, sIdx) => {
                const startIdx = sectionStartIndexes[sIdx] ?? 0;
                const meta = SECTION_TYPE_META[section.type] ?? SECTION_TYPE_META.reading;
                return (
                  <div key={section.id}>
                    <button
                      onClick={() => setActivePartIdx(sIdx)}
                      className={cn(
                        "w-full flex items-center gap-1.5 px-2 py-1.5 rounded-md text-xs font-semibold transition-colors mb-1.5 text-left",
                        activePartIdx === sIdx
                          ? "bg-primary/10 text-primary"
                          : "text-muted-foreground hover:bg-muted/50"
                      )}
                      data-testid={`nav-part-${sIdx}`}
                    >
                      <meta.icon className={cn("w-3 h-3 shrink-0", meta.color)} />
                      <span className="truncate">Part {sIdx + 1}: {section.name}</span>
                    </button>
                    <div className="flex flex-wrap gap-1 pl-1">
                      {section.questions.flatMap((sq, qi) => {
                        const fallbackIndex = getQuestionRowFallbackIndex(section.questions, qi, startIdx);
                        const questionNumbers = getQuestionSlotNumbers(sq, fallbackIndex, section.questions);
                        return questionNumbers.map((questionNumber, slotIndex) => {
                        const answered = isQuestionSlotAnswered(
                          sq,
                          questionNumber,
                          answers[sq.id],
                          fallbackIndex,
                          section.questions,
                        );
                        const isActivePart = sIdx === activePartIdx;
                        return (
                          <button
                            key={`${sq.id}-${questionNumber}`}
                            onClick={() => {
                              setActivePartIdx(sIdx);
                              setTimeout(() => {
                                scrollToQuestion(sq.id);
                                if (isSlotFillType(sq.question.type)) {
                                  const input = document.querySelector<HTMLInputElement>(
                                    `[data-question-number="${questionNumber}"]`,
                                  );
                                  input?.focus();
                                }
                              }, 50);
                            }}
                            data-testid={`nav-q-${sIdx}-${qi}-${slotIndex}`}
                            className={cn(
                              "w-7 h-7 rounded-md text-[11px] font-semibold flex items-center justify-center transition-all border",
                              answered
                                ? "bg-green-500 text-white border-green-500"
                                : isActivePart
                                  ? "bg-primary/10 text-primary border-primary/30"
                                  : "bg-background text-muted-foreground border-border hover:border-primary/30"
                            )}
                            title={`Câu ${questionNumber}${answered ? " (đã trả lời)" : ""}`}
                          >
                            {questionNumber}
                          </button>
                        );
                        });
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="border-t px-3 py-2 space-y-1">
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <div className="w-4 h-4 rounded bg-green-500" />
                Đã trả lời
              </div>
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <div className="w-4 h-4 rounded bg-background border border-border" />
                Chưa trả lời
              </div>
            </div>
          </div>
        </div>
      )}

      {/* SUBMITTED PHASE */}
      {phase === "submitted" && (
        <div className="flex-1 flex overflow-hidden">
          {(() => {
            const { earned, total } = calcScore();
            const passingScoreNum = parseFloat(String(exam.passingScore || "0"));
            const passed = passingScoreNum > 0 ? earned >= passingScoreNum : null;
            const answeredCountFinal = allQuestions.reduce(
              (count, sq) => count + getAnsweredSlotCount(sq, answers[sq.id]),
              0,
            );
            const canShowResult = !!readonlySubmission || !!(exam as any).showResult;

            let correctCount = 0;
            let wrongCount = 0;
            let essayCount = 0;
            allQuestions.forEach(sq => {
              const q = sq.question;
              const a = answers[sq.id];
              if (q.type === "essay") { essayCount++; return; }
              if (isSlotFillType(q.type)) {
                const values = String(a ?? "").split("|||");
                const correctness = getFillBlankCorrectness(q, a);
                correctness.forEach((isBlankCorrect, index) => {
                  if (!values[index]?.trim()) return;
                  if (isBlankCorrect) correctCount++;
                  else wrongCount++;
                });
                return;
              }
              if (!a || (Array.isArray(a) && a.length === 0)) return;
              let isCorrect = false;
              if (q.type === "single_choice") {
                isCorrect = isSingleChoiceAnswerCorrect(sq, allQuestions, answers);
              } else if (q.type === "multiple_choice") {
                isCorrect = multipleChoiceIsCorrect(q.correctAnswer, (a as string[]) || []);
                const correctSlots = getMultipleChoiceCorrectSlotCount(q, (a as string[]) || []);
                const answerSlots = getMultipleChoiceAnswerSlotCount(q) || 1;
                correctCount += correctSlots;
                wrongCount += Math.max(0, answerSlots - correctSlots);
                return;
              } else if (q.type === "matching" && Array.isArray(q.options)) {
                const matchAnswers = (a as Record<string, string>) || {};
                isCorrect = (q.options as any[]).every((pair: any, oi: number) => {
                  const sel = String(matchAnswers[pair.id] ?? "");
                  return sel !== "" && sel === String(oi);
                });
              }
              if (isCorrect) correctCount++;
              else wrongCount++;
            });

            const activeResultSection = sections[activeResultPartIdx] ?? sections[0];
            const activeResultStartIdx = sectionStartIndexes[activeResultPartIdx] ?? 0;

            function getAnswerKeyLabel(sq: SectionQuestionRow): string {
              const q = sq.question;
              const exclusiveChoiceSetId = q.type === "single_choice"
                ? getExclusiveChoiceSetId(q)
                : null;
              if (exclusiveChoiceSetId) {
                const answersForSet = [...new Set(activeResultSection.questions
                  .filter((row) => getExclusiveChoiceSetId(row.question) === exclusiveChoiceSetId)
                  .flatMap((row) => parseMultipleChoiceAnswers(row.question.correctAnswer)))];
                return answersForSet.length ? `${answersForSet.join(" / ")} (cặp)` : "—";
              }
              if (!q.correctAnswer && q.type !== "essay" && q.type !== "matching") return "—";
              if (q.type === "single_choice") {
                return q.correctAnswer || "—";
              }
              if (q.type === "multiple_choice") {
                return parseMultipleChoiceAnswers(q.correctAnswer).join(", ") || "—";
              }
              if (isSlotFillType(q.type)) {
                return parseFillBlankAnswers(q.correctAnswer, q.options).join(", ") || "—";
              }
              if (q.type === "essay") {
                return "Tự luận";
              }
              if (q.type === "matching") {
                return "Nối";
              }
              return "—";
            }

            function getAnswerKeyNode(sq: SectionQuestionRow, idx: number) {
              const q = sq.question;
              const questionRange = getQuestionNumberRange(
                sq,
                idx,
                activeResultSection?.questions ?? [],
              );
              if (q.type === "matching" && Array.isArray(q.options)) {
                const matchAnswers = ((answers[sq.id] as Record<string, string>) || {});
                return (
                  <div key={sq.id} className="py-1 border-b border-border/40 last:border-0 space-y-1">
                    <span className="text-xs text-muted-foreground font-semibold">{formatQuestionRange(questionRange)}.</span>
                    {(q.options as any[]).map((pair: any, oi: number) => {
                      const rightOptions = (q.options as any[]).map((p: any) => p.right);
                      const correctRight = rightOptions[oi];
                      const selectedVal = String(matchAnswers[pair.id] ?? "");
                      const isPairCorrect = selectedVal !== "" && selectedVal === String(oi);
                      return (
                        <div key={pair.id ?? oi} className={cn(
                          "text-[10px] leading-tight px-1.5 py-0.5 rounded",
                          isPairCorrect ? "text-green-700 dark:text-green-300" : "text-foreground"
                        )}>
                          <span className="font-medium">{pair.left?.text || "—"}</span>
                          <span className="text-muted-foreground mx-1">→</span>
                          <span>{correctRight?.text || "—"}</span>
                        </div>
                      );
                    })}
                  </div>
                );
              }
              return null;
            }

            return (
              <>
                {/* LEFT SIDEBAR: Student info */}
                <div className="w-[30%] border-r flex flex-col overflow-y-auto bg-muted/10 shrink-0">
                  <div className="flex-1 flex flex-col items-center justify-center p-8 gap-6">
                    {/* Student info */}
                    <div className="w-full text-center space-y-1">
                      <div className="text-xs text-muted-foreground uppercase tracking-wide font-semibold">Tên Học viên</div>
                      {(() => {
                        const name = readonlySubmission?.studentName ?? meInfo?.fullName ?? authUser?.username ?? "—";
                        const code = readonlySubmission?.studentCode ?? meInfo?.code;
                        return (
                          <div className="text-base font-bold">
                            {name}
                            {code && <span className="text-muted-foreground font-normal"> ({code})</span>}
                          </div>
                        );
                      })()}
                    </div>

                    {/* Divider */}
                    <div className="w-16 h-px bg-border" />

                    {/* Exam name */}
                    <div className="text-center">
                      <div className="text-xs text-muted-foreground uppercase tracking-wide font-semibold mb-1">Bài kiểm tra</div>
                      <div className="text-sm font-semibold">{exam.name}</div>
                    </div>

                    {/* Score + Pass/Fail */}
                    <div className={cn(
                      "w-full rounded-2xl p-6 text-center border",
                      passed === true ? "bg-green-50 border-green-200 dark:bg-green-950/30 dark:border-green-800"
                      : passed === false ? "bg-red-50 border-red-200 dark:bg-red-950/30 dark:border-red-800"
                      : "bg-muted/30 border-border"
                    )}>
                      <div className="text-5xl font-black text-primary mb-1">{earned.toFixed(1)}</div>
                      <div className="text-sm text-muted-foreground mb-3">/ {total.toFixed(1)} điểm</div>
                      {passed !== null && (
                        <div className={cn(
                          "inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full text-sm font-semibold",
                          passed ? "bg-green-100 text-green-700 dark:bg-green-900 dark:text-green-300"
                                 : "bg-red-100 text-red-700 dark:bg-red-900 dark:text-red-300"
                        )}>
                          {passed ? <CheckCircle2 className="w-4 h-4" /> : <AlertCircle className="w-4 h-4" />}
                          {passed ? "Đạt" : "Chưa đạt"}
                        </div>
                      )}
                    </div>

                    {/* Stats */}
                    <div className="text-center space-y-2">
                      <div className="flex items-center justify-center gap-1 text-sm text-muted-foreground">
                        <span className="font-medium text-foreground">Trả lời:</span>
                        <span>{answeredCountFinal}/{totalCount}</span>
                      </div>
                      {canShowResult && (
                        <div className="flex flex-col items-center gap-2 text-sm">
                          <div className="flex items-center justify-center gap-4">
                            <span className="flex items-center gap-1">
                              <CheckCircle2 className="w-4 h-4 text-green-500" />
                              <span className="font-medium">Đúng:</span>
                              <span className="text-green-600 font-bold">{correctCount}</span>
                            </span>
                            <span className="flex items-center gap-1">
                              <AlertCircle className="w-4 h-4 text-red-500" />
                              <span className="font-medium">Sai:</span>
                              <span className="text-red-600 font-bold">{wrongCount}</span>
                            </span>
                          </div>
                          {essayCount > 0 && (
                            <span className="flex items-center gap-1 text-xs text-yellow-600">
                              <Clock className="w-3.5 h-3.5" />
                              <span>{essayCount} câu tự luận chờ giáo viên chấm</span>
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                {canShowResult ? (
                  /* SHOW RESULT: Part tabs + questions + answer key sidebar */
                  <div className="flex-1 flex overflow-hidden">
                    {/* Middle: Part tabs + questions */}
                    <div className="flex-1 flex flex-col overflow-hidden">
                      {/* Part tab buttons */}
                      <div className="shrink-0 p-3 border-b flex flex-wrap gap-2 bg-background">
                        {sections.map((section, sIdx) => {
                          const meta = SECTION_TYPE_META[section.type] ?? SECTION_TYPE_META.reading;
                          const isActive = activeResultPartIdx === sIdx;
                          return (
                            <button
                              key={section.id}
                              onClick={() => setActiveResultPartIdx(sIdx)}
                              data-testid={`btn-result-part-${sIdx + 1}`}
                              className={cn(
                                "flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors",
                                isActive
                                  ? "bg-primary text-primary-foreground border-primary"
                                  : "bg-background text-foreground border-border hover:bg-muted"
                              )}
                            >
                              <meta.icon className="w-3.5 h-3.5" />
                              Part {sIdx + 1}
                            </button>
                          );
                        })}
                      </div>

                      {/* Questions for active part */}
                      <div className="flex-1 overflow-y-auto p-4 space-y-3">
                        {activeResultSection && (
                          <>
                            <div className="flex items-center gap-2 py-1 border-b mb-3">
                              {(() => {
                                const meta = SECTION_TYPE_META[activeResultSection.type] ?? SECTION_TYPE_META.reading;
                                return <meta.icon className={cn("w-4 h-4", meta.color)} />;
                              })()}
                              <span className="text-sm font-semibold">Part {activeResultPartIdx + 1}: {activeResultSection.name}</span>
                            </div>
                            {activeResultSection.questions.map((sq, qi) => (
                              <div key={sq.id} className="space-y-3">
                                {sq.questionGroupBefore && <QuestionGroupHeading group={sq.questionGroupBefore} />}
                                <QuestionCard
                                  sq={sq}
                                  globalIndex={getQuestionRowFallbackIndex(
                                    activeResultSection.questions,
                                    qi,
                                    activeResultStartIdx,
                                  )}
                                  answers={answers}
                                  onAnswer={() => {}}
                                  showResult={true}
                                  siblingRows={activeResultSection.questions}
                                />
                              </div>
                            ))}
                          </>
                        )}
                      </div>
                    </div>

                    {/* Right: Answer key sidebar */}
                    <div className="w-44 border-l flex flex-col bg-muted/5 shrink-0">
                      <div className="px-3 py-3 border-b bg-background">
                        <p className="text-xs font-bold text-muted-foreground uppercase tracking-wide">Đáp án</p>
                      </div>
                      <div className="flex-1 overflow-y-auto p-3 space-y-1">
                        {activeResultSection && activeResultSection.questions.map((sq, qi) => {
                          const matchingNode = getAnswerKeyNode(sq, activeResultStartIdx + qi);
                          if (matchingNode) return matchingNode;
                          const label = getAnswerKeyLabel(sq);
                          const questionRange = getQuestionNumberRange(
                            sq,
                            activeResultStartIdx + qi,
                            activeResultSection.questions,
                          );
                          return (
                            <div key={sq.id} className="flex items-start gap-2 py-1 border-b border-border/40 last:border-0">
                              <span className="text-xs text-muted-foreground font-semibold shrink-0 min-w-5 pt-0.5">{formatQuestionRange(questionRange)}</span>
                              <span className={cn(
                                "text-xs font-medium break-words leading-relaxed",
                                label === "Tự luận"
                                  ? "text-yellow-600 italic"
                                  : "text-foreground"
                              )}>{label}</span>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                ) : (
                  /* NO RESULT: Only score summary, no question details */
                  <div className="flex-1 flex items-center justify-center bg-muted/5">
                    <div className="max-w-sm w-full mx-auto text-center space-y-4 px-6">
                      <div className="w-16 h-16 rounded-full bg-primary/10 flex items-center justify-center mx-auto">
                        <CheckCircle2 className="w-8 h-8 text-primary" />
                      </div>
                      <div>
                        <h3 className="text-lg font-bold mb-1">Đã nộp bài thành công</h3>
                        <p className="text-sm text-muted-foreground">Bài làm của bạn đã được ghi nhận.</p>
                      </div>
                      <div className={cn(
                        "rounded-2xl p-6 text-center border",
                        passed === true ? "bg-green-50 border-green-200 dark:bg-green-950/30 dark:border-green-800"
                        : passed === false ? "bg-red-50 border-red-200 dark:bg-red-950/30 dark:border-red-800"
                        : "bg-muted/30 border-border"
                      )}>
                        <div className="text-4xl font-black text-primary mb-1">{earned.toFixed(1)}</div>
                        <div className="text-sm text-muted-foreground mb-3">/ {total.toFixed(1)} điểm</div>
                        {passed !== null && (
                          <div className={cn(
                            "inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full text-sm font-semibold",
                            passed ? "bg-green-100 text-green-700 dark:bg-green-900 dark:text-green-300"
                                   : "bg-red-100 text-red-700 dark:bg-red-900 dark:text-red-300"
                          )}>
                            {passed ? <CheckCircle2 className="w-4 h-4" /> : <AlertCircle className="w-4 h-4" />}
                            {passed ? "Đạt" : "Chưa đạt"}
                          </div>
                        )}
                      </div>
                      <p className="text-xs text-muted-foreground">Kết quả chi tiết không được hiển thị cho bài kiểm tra này.</p>
                    </div>
                  </div>
                )}
              </>
            );
          })()}
        </div>
      )}

      {/* Submit Confirm Dialog */}
      {showConfirm && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-4">
          <div className="bg-background rounded-2xl border shadow-xl p-6 max-w-sm w-full space-y-4">
            <div className="text-center space-y-2">
              <div className="w-12 h-12 rounded-full bg-orange-100 dark:bg-orange-900/40 flex items-center justify-center mx-auto">
                <Send className="w-5 h-5 text-orange-500" />
              </div>
              <h3 className="text-base font-bold">Xác nhận nộp bài</h3>
              <p className="text-sm text-muted-foreground">
                Bạn đã trả lời <strong>{answeredCount}/{totalCount}</strong> câu hỏi.
                {answeredCount < totalCount && (
                  <span className="text-orange-600 dark:text-orange-400"> Còn {totalCount - answeredCount} câu chưa làm.</span>
                )}
              </p>
              <p className="text-sm text-muted-foreground">Sau khi nộp bài bạn không thể sửa đổi câu trả lời. Bạn có chắc chắn muốn nộp?</p>
            </div>
            <div className="flex gap-3">
              <Button variant="outline" className="flex-1" onClick={() => setShowConfirm(false)} data-testid="btn-cancel-submit" disabled={isSubmitting}>
                Tiếp tục làm
              </Button>
              <Button
                className="flex-1"
                onClick={submitExam}
                disabled={isSubmitting}
                data-testid="btn-confirm-submit"
              >
                {isSubmitting ? (
                  <><Loader2 className="w-4 h-4 mr-1.5 animate-spin" />Đang nộp...</>
                ) : (
                  <>Nộp bài</>
                )}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* P1: Restore Draft Dialog */}
      {showRestoreDialog && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-4">
          <div className="bg-background rounded-2xl border shadow-xl p-6 max-w-sm w-full space-y-4">
            <div className="text-center space-y-2">
              <div className="w-12 h-12 rounded-full bg-blue-100 dark:bg-blue-900/40 flex items-center justify-center mx-auto">
                <RefreshCw className="w-5 h-5 text-blue-500" />
              </div>
              <h3 className="text-base font-bold">Tiếp tục bài làm cũ?</h3>
              <p className="text-sm text-muted-foreground">
                Hệ thống phát hiện bài làm chưa hoàn thành từ lần trước.
                Bạn muốn tiếp tục hay bắt đầu lại?
              </p>
            </div>
            <div className="flex gap-3">
              <Button variant="outline" className="flex-1" onClick={handleStartFresh} data-testid="btn-start-fresh">
                Bắt đầu lại
              </Button>
              <Button className="flex-1" onClick={handleRestoreDraft} data-testid="btn-restore-draft">
                Tiếp tục
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* P0: Saving indicator overlay (submitted phase) */}
      {phase === "submitted" && isSubmitting && (
        <div className="fixed bottom-4 right-4 z-[70] flex items-center gap-2 bg-background border rounded-xl shadow-lg px-4 py-2.5 text-sm">
          <Loader2 className="w-4 h-4 animate-spin text-primary" />
          <span className="text-muted-foreground">Đang lưu bài làm...</span>
        </div>
      )}
    </div>
  );
}
