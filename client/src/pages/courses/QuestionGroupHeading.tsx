import type { ExamQuestionGroup } from "@shared/schema";

export function QuestionGroupHeading({ group }: { group: ExamQuestionGroup }) {
  return (
    <section
      className="rounded-lg border border-primary/15 bg-primary/5 px-4 py-3"
      data-testid={`question-group-heading-${group.id}`}
    >
      <h3 className="text-sm font-semibold text-foreground">{group.title}</h3>
      {group.instructions && (
        <p className="mt-1 whitespace-pre-line text-sm leading-relaxed text-muted-foreground">
          {group.instructions}
        </p>
      )}
    </section>
  );
}
