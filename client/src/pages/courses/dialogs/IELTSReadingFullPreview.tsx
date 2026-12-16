import React from "react";
import { BookOpen, Circle, CheckSquare, Pencil } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { IELTSQuestionContent } from "@/pages/courses/IELTSQuestionContent";
import { getIELTSQuestionAnswerSlotCount } from "@shared/ielts-import";

type ReadingQuestion = {
  type: string;
  title?: string | null;
  content: string;
  options: unknown;
  displayMode?: "radio" | "dropdown";
  questionNumbers?: number[];
};

type ReadingGroup = {
  title: string;
  instructions?: string | null;
  choiceBank?: Array<{ id: string; text: string }>;
  requiresVisualSupport?: boolean;
  questions: ReadingQuestion[];
};

type ReadingPart = {
  partNumber: number;
  sectionType: string;
  passageTitle?: string | null;
  passageText?: string;
  groups: ReadingGroup[];
};

type IELTSReadingFullPreviewProps = {
  fileName: string;
  parts: ReadingPart[];
  groupPreviewImages: Record<string, string>;
  onEditGroup: (partNumber: number, groupIndex: number) => void;
};

function getChoiceOptions(options: unknown): Array<{ id: string; text: string }> {
  if (!Array.isArray(options)) return [];
  return options
    .filter((option): option is Record<string, unknown> =>
      Boolean(option) && typeof option === "object" && "id" in option && "text" in option,
    )
    .map((option) => ({ id: String(option.id ?? ""), text: String(option.text ?? "") }))
    .filter((option) => option.id && option.text);
}

export function IELTSReadingFullPreview({
  fileName,
  parts,
  groupPreviewImages,
  onEditGroup,
}: IELTSReadingFullPreviewProps) {
  const readingParts = parts
    .filter((part) => part.sectionType === "reading")
    .sort((left, right) => left.partNumber - right.partNumber);

  return (
    <div className="ielts-full-exam-preview mx-auto w-full max-w-5xl space-y-5 pb-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-muted/20 px-4 py-3">
        <div className="flex min-w-0 items-center gap-3">
          <BookOpen className="h-5 w-5 shrink-0 text-primary" />
          <div className="min-w-0">
            <p className="font-semibold">Xem toàn đề Reading</p>
            <p className="truncate text-xs text-muted-foreground" title={fileName}>{fileName}</p>
          </div>
        </div>
        <Badge variant="outline">Bản xem trước · Không hiển thị đáp án đúng</Badge>
      </div>

      <div className="rounded-lg border bg-background p-4 shadow-sm sm:p-7">
        <div className="mb-7 border-b pb-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-primary">IELTS Reading</p>
          <h2 className="mt-1 text-xl font-bold">Bài thi hoàn chỉnh</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Bài đọc, bảng, hình minh họa và câu hỏi theo thứ tự người học sẽ làm.
          </p>
        </div>

        <div className="space-y-10">
          {readingParts.map((part) => (
            <section key={part.partNumber} className="space-y-5">
              <div className="border-b pb-2">
                <h3 className="text-lg font-bold">Part {part.partNumber}</h3>
                {part.passageTitle && <p className="text-sm text-muted-foreground">{part.passageTitle}</p>}
              </div>

              {part.passageText?.trim() && (
                <article className="rounded-md border bg-background p-4 text-sm leading-7">
                  <IELTSQuestionContent content={part.passageText} />
                </article>
              )}

              <div className="space-y-7">
                {part.groups.map((group, groupIndex) => {
                  const groupImage = groupPreviewImages[`${part.partNumber}-${groupIndex}`];
                  return (
                    <section
                      key={`${part.partNumber}-${groupIndex}`}
                      className="space-y-3 rounded-lg border p-4"
                    >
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

                      {group.choiceBank && group.choiceBank.length > 0 && (
                        <div className="rounded-md border bg-muted/10 p-3">
                          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                            Danh sách lựa chọn
                          </p>
                          <div className="grid gap-x-6 gap-y-1 sm:grid-cols-2">
                            {group.choiceBank.map((choice) => (
                              <p key={choice.id} className="text-sm leading-6">
                                <span className="mr-1.5 font-semibold">{choice.id}.</span>{choice.text}
                              </p>
                            ))}
                          </div>
                        </div>
                      )}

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

                      <div className="space-y-4">
                        {group.questions.map((question, questionIndex) => {
                          const slotCount = getIELTSQuestionAnswerSlotCount(question);
                          const start = question.questionNumbers?.[0] ??
                            group.questions.slice(0, questionIndex).reduce(
                              (total, previous) => total + getIELTSQuestionAnswerSlotCount(previous),
                              1,
                            );
                          const numbers = question.questionNumbers?.length
                            ? question.questionNumbers
                            : Array.from({ length: slotCount }, (_, index) => start + index);
                          const choices = getChoiceOptions(question.options);
                          const isDropdown = question.type === "dropdown" ||
                            (question.type === "single_choice" && question.displayMode === "dropdown");

                          return (
                            <div key={`${group.title}-${questionIndex}`} className="space-y-2 text-sm leading-7">
                              {question.title && <p className="font-medium">{question.title}</p>}
                              {question.content ? (
                                <IELTSQuestionContent
                                  content={question.content}
                                  renderMarker={({ index, questionNumber, token }) => {
                                    const number = questionNumber ?? numbers[index] ?? numbers[0];
                                    return isDropdown || token.startsWith("[[") ? (
                                      <span className="mx-1 inline-flex items-center rounded border border-primary/40 bg-primary/5 px-2 py-0.5 text-xs font-medium text-primary">
                                        {number ? `Câu ${number} ` : ""}▾
                                      </span>
                                    ) : (
                                      <span className="mx-1 inline-flex h-6 min-w-16 items-center justify-center rounded-sm border-b-2 border-foreground/40 bg-muted/10 px-1 text-xs text-muted-foreground">
                                        {number ?? ""}
                                      </span>
                                    );
                                  }}
                                />
                              ) : (
                                <p className="text-muted-foreground">Chưa có nội dung câu hỏi.</p>
                              )}
                              {isDropdown && !/\[\[\s*select(?:\s*:\s*\d+)?\s*\]\]/i.test(question.content) && (
                                <span className="ml-1 inline-flex flex-wrap gap-1">
                                  {numbers.map((number) => (
                                    <span
                                      key={number}
                                      className="inline-flex items-center rounded border border-primary/40 bg-primary/5 px-2 py-0.5 text-xs font-medium text-primary"
                                    >
                                      Câu {number} ▾
                                    </span>
                                  ))}
                                </span>
                              )}
                              {choices.length > 0 && question.type !== "dropdown" && !isDropdown && (
                                <div className="space-y-1 pl-1">
                                  {choices.map((choice) => (
                                    <div key={choice.id} className="flex items-start gap-2 text-sm leading-6">
                                      {question.type === "multiple_choice"
                                        ? <CheckSquare className="mt-1 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                                        : <Circle className="mt-1 h-3.5 w-3.5 shrink-0 text-muted-foreground" />}
                                      <span><span className="mr-1 font-medium">{choice.id}.</span>{choice.text}</span>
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
          ))}
        </div>
      </div>
    </div>
  );
}
