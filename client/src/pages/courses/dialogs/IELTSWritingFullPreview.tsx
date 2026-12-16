import React from "react";
import { BookOpen, Pencil } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { IELTSQuestionContent } from "@/pages/courses/IELTSQuestionContent";

type WritingPreviewGroup = {
  title: string;
  instructions?: string | null;
  requiresVisualSupport?: boolean;
  questions: Array<{
    type: string;
    title?: string | null;
    content: string;
  }>;
};

type WritingPreviewPart = {
  partNumber: number;
  sectionType: string;
  passageTitle?: string | null;
  passageText?: string;
  groups: WritingPreviewGroup[];
};

type IELTSWritingFullPreviewProps = {
  fileName: string;
  parts: WritingPreviewPart[];
  groupPreviewImages: Record<string, string>;
  onEditGroup: (partNumber: number, groupIndex: number) => void;
};

export function IELTSWritingFullPreview({
  fileName,
  parts,
  groupPreviewImages,
  onEditGroup,
}: IELTSWritingFullPreviewProps) {
  const writingParts = parts
    .filter((part) => part.sectionType === "writing")
    .sort((left, right) => left.partNumber - right.partNumber);

  return (
    <div className="ielts-full-exam-preview mx-auto w-full max-w-5xl space-y-5 pb-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-muted/20 px-4 py-3">
        <div className="flex min-w-0 items-center gap-3">
          <BookOpen className="h-5 w-5 shrink-0 text-primary" />
          <div className="min-w-0">
            <p className="font-semibold">Xem toàn đề Writing</p>
            <p className="truncate text-xs text-muted-foreground" title={fileName}>{fileName}</p>
          </div>
        </div>
        <Badge variant="outline">Bản xem trước · Không hiển thị đáp án</Badge>
      </div>

      <div className="space-y-8 rounded-lg border bg-background p-4 shadow-sm sm:p-7">
        <div className="border-b pb-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-primary">IELTS Writing</p>
          <h2 className="mt-1 text-xl font-bold">Bài thi hoàn chỉnh</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Các Task và hình tư liệu theo thứ tự người học sẽ đọc.
          </p>
        </div>

        {writingParts.map((part) => (
          <section key={part.partNumber} className="space-y-5">
            <div className="border-b pb-2">
              <h3 className="text-lg font-bold">Part {part.partNumber}</h3>
              {part.passageTitle && (
                <p className="text-sm text-muted-foreground">{part.passageTitle}</p>
              )}
            </div>

            {part.passageText?.trim() && (
              <div className="space-y-2 rounded-lg border bg-muted/10 p-4">
                <h4 className="text-sm font-semibold">Tư liệu đề bài</h4>
                <IELTSQuestionContent
                  content={part.passageText}
                  className="whitespace-pre-wrap text-sm leading-7"
                />
              </div>
            )}

            {part.groups.map((group, groupIndex) => {
              const groupImage = groupPreviewImages[`${part.partNumber}-${groupIndex}`];
              return (
                <section
                  key={`${part.partNumber}-${groupIndex}`}
                  className="space-y-3 rounded-lg border p-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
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
                      Sửa Task
                    </Button>
                  </div>

                  {group.questions.map((question, questionIndex) => (
                    <div
                      key={`${group.title}-${questionIndex}`}
                      className="space-y-2 text-sm leading-7"
                    >
                      {question.title && <p className="font-medium">{question.title}</p>}
                      <IELTSQuestionContent
                        content={question.content}
                        className="whitespace-pre-wrap"
                      />
                    </div>
                  ))}

                  {group.requiresVisualSupport && (
                    groupImage ? (
                      <img
                        src={groupImage}
                        alt={`Hình tư liệu ${group.title}`}
                        className="max-h-96 w-full rounded-md border bg-white object-contain"
                      />
                    ) : (
                      <div className="rounded-md border border-dashed bg-muted/20 p-3 text-sm text-muted-foreground">
                        Chưa chọn được hình tư liệu cho {group.title}.
                      </div>
                    )
                  )}
                </section>
              );
            })}
          </section>
        ))}
      </div>
    </div>
  );
}
