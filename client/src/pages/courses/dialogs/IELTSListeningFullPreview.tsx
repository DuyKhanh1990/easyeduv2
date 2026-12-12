import React from "react";
import { BookOpen, CheckSquare, Headphones, Pencil, Circle } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { IELTSQuestionContent } from "@/pages/courses/IELTSQuestionContent";
import { getIELTSQuestionAnswerSlotCount, isIELTSMarkdownTable } from "@shared/ielts-import";

type PreviewQuestion = {
  type: string;
  title?: string | null;
  content: string;
  options: unknown;
  displayMode?: "radio" | "dropdown";
  questionNumbers?: number[];
};

type PreviewGroup = {
  title: string;
  instructions?: string | null;
  choiceBank?: Array<{ id: string; text: string }>;
  requiresVisualSupport?: boolean;
  questions: PreviewQuestion[];
};

type PreviewPart = {
  partNumber: number;
  sectionType: string;
  passageTitle?: string | null;
  passageText?: string;
  groups: PreviewGroup[];
};

type IELTSListeningFullPreviewProps = {
  fileName: string;
  parts: PreviewPart[];
  partAudioFiles: Record<number, File>;
  groupPreviewImages: Record<string, string>;
  onEditGroup: (partNumber: number, groupIndex: number) => void;
};

function getQuestionStartFromTitle(title: string): number | null {
  const match = title.match(/questions?\s*(\d{1,3})/i);
  return match ? Number(match[1]) : null;
}

function getQuestionNumberLabel(questionNumbers: number[], fallback: number): string {
  const numbers = questionNumbers.length ? questionNumbers : [fallback];
  return numbers.length > 1 ? `${numbers[0]}–${numbers[numbers.length - 1]}` : String(numbers[0]);
}

function getChoiceOptions(options: unknown): Array<{ id: string; text: string }> {
  if (!Array.isArray(options)) return [];
  return options
    .filter((option): option is Record<string, unknown> =>
      Boolean(option) && typeof option === "object" && "id" in option && "text" in option,
    )
    .map((option) => ({ id: String(option.id ?? ""), text: String(option.text ?? "") }))
    .filter((option) => option.id && option.text);
}

export function IELTSListeningFullPreview({
  fileName,
  parts,
  partAudioFiles,
  groupPreviewImages,
  onEditGroup,
}: IELTSListeningFullPreviewProps) {
  const listeningParts = parts
    .filter((part) => part.sectionType === "listening")
    .sort((a, b) => a.partNumber - b.partNumber);

  return (
    <div className="ielts-full-exam-preview mx-auto w-full max-w-5xl space-y-5 pb-4">
      <style>{`
        .ielts-import-dialog .ielts-full-exam-preview .text-xs { font-size: 12px !important; }
        .ielts-import-dialog .ielts-full-exam-preview .text-sm { font-size: 14px !important; }
        .ielts-import-dialog .ielts-full-exam-preview .text-lg { font-size: 18px !important; }
        .ielts-import-dialog .ielts-full-exam-preview .text-xl { font-size: 20px !important; }
      `}</style>
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-muted/20 px-4 py-3">
        <div className="flex min-w-0 items-center gap-3">
          <BookOpen className="h-5 w-5 shrink-0 text-primary" />
          <div className="min-w-0">
            <p className="font-semibold">Xem toàn đề Listening</p>
            <p className="truncate text-xs text-muted-foreground" title={fileName}>{fileName}</p>
          </div>
        </div>
        <Badge variant="outline">Bản xem trước · Không hiển thị đáp án đúng</Badge>
      </div>

      <div className="rounded-lg border bg-background p-4 shadow-sm sm:p-7">
        <div className="mb-7 border-b pb-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-primary">IELTS Listening</p>
          <h2 className="mt-1 text-xl font-bold">Bài thi hoàn chỉnh</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Nội dung theo đúng thứ tự các Part và nhóm câu hỏi đã nhận diện.
          </p>
        </div>

        <div className="space-y-10">
          {listeningParts.map((part) => {
            const audioFile = partAudioFiles[part.partNumber];
            const defaultStart = [1, 11, 21, 31][part.partNumber - 1] ?? 1;
            let nextQuestionNumber = getQuestionStartFromTitle(part.groups[0]?.title ?? "") ?? defaultStart;

            return (
              <section key={part.partNumber} className="space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-2">
                  <div>
                    <h3 className="text-lg font-bold">Part {part.partNumber}</h3>
                    {part.passageTitle && (
                      <p className="text-sm text-muted-foreground">{part.passageTitle}</p>
                    )}
                  </div>
                  {audioFile && (
                    <span className="inline-flex max-w-full items-center gap-1.5 truncate rounded-md border bg-muted/20 px-2.5 py-1.5 text-xs text-muted-foreground" title={audioFile.name}>
                      <Headphones className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">{audioFile.name}</span>
                    </span>
                  )}
                </div>

                {part.passageText?.trim() && (
                  <div className="whitespace-pre-wrap rounded-md bg-muted/20 p-3 text-sm leading-6">
                    {part.passageText}
                  </div>
                )}

                <div className="space-y-7">
                  {part.groups.map((group, groupIndex) => {
                    const groupStart = getQuestionStartFromTitle(group.title) ?? nextQuestionNumber;
                    const groupSlots = group.questions.reduce(
                      (total, question) => total + getIELTSQuestionAnswerSlotCount(question),
                      0,
                    );
                    nextQuestionNumber = groupStart + groupSlots;
                    const groupImage = groupPreviewImages[`${part.partNumber}-${groupIndex}`];

                    return (
                      <section key={`${part.partNumber}-${groupIndex}`} className="space-y-3">
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="min-w-0">
                            <h4 className="font-semibold">{group.title}</h4>
                            {group.instructions && (
                              <p className="mt-1 whitespace-pre-wrap text-sm leading-6 text-muted-foreground">
                                {group.instructions}
                              </p>
                            )}
                          </div>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="h-8 shrink-0"
                            onClick={() => onEditGroup(part.partNumber, groupIndex)}
                          >
                            <Pencil className="mr-1.5 h-3.5 w-3.5" />
                            Sửa nhóm
                          </Button>
                        </div>

                        {group.requiresVisualSupport && (
                          groupImage ? (
                            <img
                              src={groupImage}
                              alt={`Hình minh họa ${group.title}`}
                              className="max-h-80 w-full rounded-md border bg-white object-contain"
                            />
                          ) : (
                            <div className="rounded-md border border-dashed bg-muted/20 p-3 text-sm text-muted-foreground">
                              Nhóm này có hình hoặc sơ đồ nguồn; chưa có ảnh xem trước.
                            </div>
                          )
                        )}

                        {group.choiceBank && group.choiceBank.length > 0 && (
                          <div className="rounded-md border bg-muted/10 p-3">
                            <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                              Danh sách lựa chọn
                            </p>
                            <div className="grid gap-x-6 gap-y-1 sm:grid-cols-2">
                              {group.choiceBank.map((choice) => (
                                <p key={choice.id} className="text-sm leading-6">
                                  <span className="mr-1.5 font-semibold">{choice.id}.</span>
                                  {choice.text}
                                </p>
                              ))}
                            </div>
                          </div>
                        )}

                        <div className="space-y-4">
                          {group.questions.map((question, questionIndex) => {
                            const questionSlotCount = getIELTSQuestionAnswerSlotCount(question);
                            const suppliedNumbers = Array.isArray(question.questionNumbers)
                              ? question.questionNumbers
                              : [];
                            const questionNumbers = suppliedNumbers.length
                              ? suppliedNumbers
                              : Array.from({ length: questionSlotCount }, (_, index) => groupStart + index);
                            const questionNumberLabel = getQuestionNumberLabel(questionNumbers, groupStart);
                            const isDropdown = question.type === "dropdown" ||
                              (question.type === "single_choice" && question.displayMode === "dropdown");
                            const hasSelectMarker = /\[\[\s*select(?:\s*:\s*\d+)?\s*\]\]/i.test(question.content);
                            const options = getChoiceOptions(question.options);
                            const optionControl = question.type === "multiple_choice" ? "checkbox" : "radio";
                            const hasTableContent = isIELTSMarkdownTable(question.content);
                            const leadingQuestionNumber = questionSlotCount === 1 &&
                              !hasTableContent &&
                              !new RegExp(`^\\s*${questionNumbers[0]}[.)]?\\s`).test(question.content);
                            const questionContent = leadingQuestionNumber
                              ? `${questionNumbers[0]}. ${question.content}`
                              : question.content;

                            return (
                              <div key={`${questionNumberLabel}-${questionIndex}`} className="space-y-2">
                                {question.type === "essay" && question.title && (
                                  <p className="font-medium">{question.title}</p>
                                )}
                                <div className="text-sm leading-7 text-foreground">
                                  {question.content ? (
                                    <IELTSQuestionContent
                                      content={questionContent}
                                      renderMarker={({ index, questionNumber, token }) => {
                                        const displayNumber = questionNumber ?? questionNumbers[index] ?? questionNumbers[0];
                                        return isDropdown || token.startsWith("[[") ? (
                                          <span className="mx-1 inline-flex items-center rounded border border-primary/40 bg-primary/5 px-2 py-0.5 text-xs font-medium text-primary">
                                            {displayNumber ? `Câu ${displayNumber} ` : ""}▾
                                          </span>
                                        ) : (
                                          <span className="mx-1 inline-flex items-center gap-1 align-middle">
                                            {displayNumber && (
                                              <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-bold text-primary-foreground">
                                                {displayNumber}
                                              </span>
                                            )}
                                            <span className="inline-block h-5 min-w-20 rounded-sm border-b-2 border-foreground/40 bg-muted/10" />
                                          </span>
                                        );
                                      }}
                                    />
                                  ) : (
                                    <span className="text-muted-foreground">Chưa có nội dung câu hỏi.</span>
                                  )}
                                  {isDropdown && !hasSelectMarker && (
                                    <span className="ml-1 inline-flex flex-wrap gap-1">
                                      {questionNumbers.map((number) => (
                                        <span
                                          key={number}
                                          className="inline-flex items-center rounded border border-primary/40 bg-primary/5 px-2 py-0.5 text-xs font-medium text-primary"
                                        >
                                          Câu {number} ▾
                                        </span>
                                      ))}
                                    </span>
                                  )}
                                </div>

                                {options.length > 0 &&
                                  (question.type === "single_choice" || question.type === "multiple_choice") &&
                                  !isDropdown && (
                                    <div className="space-y-1 pl-1">
                                      {options.map((option) => (
                                        <div key={option.id} className="flex items-start gap-2 text-sm leading-6">
                                          {optionControl === "checkbox" ? (
                                            <CheckSquare className="mt-1 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                                          ) : (
                                            <Circle className="mt-1 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                                          )}
                                          <span>
                                            <span className="mr-1 font-medium">{option.id}.</span>
                                            {option.text}
                                          </span>
                                        </div>
                                      ))}
                                    </div>
                                  )}
                              </div>
                            );
                          })}
                        </div>
                      </section>
                    );
                  })}
                </div>
              </section>
            );
          })}
        </div>
      </div>
    </div>
  );
}
