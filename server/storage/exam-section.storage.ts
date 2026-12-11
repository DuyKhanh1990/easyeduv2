import { db, eq, asc, sql } from "./base";
import { examSections, examSectionQuestions, examQuestionGroups, questions } from "./base";
import type { ExamSection, InsertExamSection } from "./base";
import type { IELTSAnswerFormat } from "@shared/ielts-import";

export type IELTSImportQuestionInput = {
  type: string;
  title: string | null;
  content: string;
  mediaImageUrl?: string | null;
  mediaAudioUrl?: string | null;
  options: unknown;
  correctAnswer: string | null;
  score: string;
  difficulty: string | null;
  explanation: string | null;
  questionNumbers?: number[];
  answerFormat?: IELTSAnswerFormat;
};

function addIELTSAnswerMetadata(
  options: unknown,
  questionNumbers?: number[],
  answerFormat?: IELTSAnswerFormat,
): unknown {
  if (!Array.isArray(options) || (!questionNumbers?.length && !answerFormat)) return options;
  return options.map((option, index) => {
    if (!option || typeof option !== "object" || Array.isArray(option)) return option;
    const optionQuestionNumbers = questionNumbers?.length === options.length
      ? [questionNumbers[index]]
      : questionNumbers;
    return {
      ...option,
      ...(optionQuestionNumbers?.length ? { questionNumbers: optionQuestionNumbers } : {}),
      ...(answerFormat ? { answerFormat } : {}),
    };
  });
}

export type IELTSImportGroupInput = {
  title: string;
  instructions: string | null;
  questions: IELTSImportQuestionInput[];
};

export type IELTSImportPartInput = {
  partNumber: number;
  sectionType: "reading" | "listening" | "writing" | "speaking";
  passageText: string;
  readingPassageUrl?: string | null;
  readingPassageName?: string | null;
  sessionAudioUrl?: string | null;
  sessionAudioName?: string | null;
  groups: IELTSImportGroupInput[];
};

export async function migrateExamSectionsTable(): Promise<void> {
  // No-op: exam_sections and all columns are declared in shared/schema.ts
  // Apply via: npm run db:push  or  npx tsx scripts/push-db-direct.ts
}

export async function getExamSections(examId: string): Promise<ExamSection[]> {
  return db
    .select()
    .from(examSections)
    .where(eq(examSections.examId, examId))
    .orderBy(asc(examSections.orderIndex), asc(examSections.createdAt));
}

export async function getExamSection(id: string): Promise<ExamSection | undefined> {
  const [row] = await db.select().from(examSections).where(eq(examSections.id, id));
  return row;
}

export async function createExamSection(data: InsertExamSection): Promise<ExamSection> {
  const [row] = await db.insert(examSections).values(data).returning();
  return row;
}

export async function updateExamSection(id: string, data: Partial<InsertExamSection>): Promise<ExamSection | undefined> {
  const [row] = await db
    .update(examSections)
    .set({ ...data, updatedAt: new Date() })
    .where(eq(examSections.id, id))
    .returning();
  return row;
}

export async function deleteExamSection(id: string): Promise<void> {
  await db.delete(examSections).where(eq(examSections.id, id));
}

export async function getExamIdBySectionId(sectionId: string): Promise<string | null> {
  const [row] = await db
    .select({ examId: examSections.examId })
    .from(examSections)
    .where(eq(examSections.id, sectionId));
  return row?.examId ?? null;
}

export async function importIELTSParts(
  examId: string,
  parts: IELTSImportPartInput[],
  createdBy?: string | null,
): Promise<{ sectionIds: string[]; questionCount: number }> {
  return db.transaction(async (tx) => {
    const existingSections = await tx
      .select()
      .from(examSections)
      .where(eq(examSections.examId, examId))
      .orderBy(asc(examSections.orderIndex), asc(examSections.createdAt));

    let reusableEmptySection: ExamSection | undefined;
    if (existingSections.length === 1) {
      const onlySection = existingSections[0];
      const [linkedQuestion] = await tx
        .select({ id: examSectionQuestions.id })
        .from(examSectionQuestions)
        .where(eq(examSectionQuestions.sectionId, onlySection.id))
        .limit(1);
      if (
        !linkedQuestion &&
        !onlySection.readingPassageUrl &&
        !onlySection.readingPassageName &&
        !onlySection.readingPassageText &&
        !onlySection.sessionAudioUrl &&
        !onlySection.sessionAudioName
      ) {
        reusableEmptySection = onlySection;
      }
    }

    let nextOrderIndex = existingSections.length
      ? Math.max(...existingSections.map((section) => section.orderIndex)) + 1
      : 0;
    const sectionIds: string[] = [];
    let questionCount = 0;

    for (let partIndex = 0; partIndex < parts.length; partIndex++) {
      const part = parts[partIndex];
      let sectionId: string;

      if (partIndex === 0 && reusableEmptySection) {
        const [updated] = await tx
          .update(examSections)
          .set({
            name: `Part ${part.partNumber}`,
            type: part.sectionType,
            readingPassageText: part.passageText || null,
            readingPassageUrl: part.readingPassageUrl ?? null,
            readingPassageName: part.readingPassageName ?? null,
            sessionAudioUrl: part.sessionAudioUrl ?? null,
            sessionAudioName: part.sessionAudioName ?? null,
            updatedAt: new Date(),
          })
          .where(eq(examSections.id, reusableEmptySection.id))
          .returning({ id: examSections.id });
        sectionId = updated.id;
      } else {
        const [created] = await tx
          .insert(examSections)
          .values({
            examId,
            name: `Part ${part.partNumber}`,
            type: part.sectionType,
            orderIndex: nextOrderIndex++,
            readingPassageText: part.passageText || null,
            readingPassageUrl: part.readingPassageUrl ?? null,
            readingPassageName: part.readingPassageName ?? null,
            sessionAudioUrl: part.sessionAudioUrl ?? null,
            sessionAudioName: part.sessionAudioName ?? null,
          })
          .returning({ id: examSections.id });
        sectionId = created.id;
      }

      sectionIds.push(sectionId);
      const flattenedQuestions = part.groups.flatMap((group) => group.questions);
      const insertedQuestions = await tx
        .insert(questions)
        .values(flattenedQuestions.map((question) => ({
          type: question.type,
          title: question.title,
          content: question.content,
          mediaImageUrl: question.mediaImageUrl ?? null,
          mediaAudioUrl: question.mediaAudioUrl ?? null,
          options: addIELTSAnswerMetadata(
            question.options,
            question.questionNumbers,
            question.answerFormat,
          ),
          correctAnswer: question.correctAnswer,
          score: question.score,
          difficulty: question.difficulty,
          explanation: question.explanation,
          ...(createdBy ? { createdBy } : {}),
        })))
        .returning({ id: questions.id });

      const links = await tx
        .insert(examSectionQuestions)
        .values(insertedQuestions.map((question, index) => ({
          sectionId,
          questionId: question.id,
          orderIndex: index,
        })))
        .returning({ id: examSectionQuestions.id, questionId: examSectionQuestions.questionId });

      let questionOffset = 0;
      const questionLinkByQuestionId = new Map(links.map((link) => [link.questionId, link.id]));
      for (const group of part.groups) {
        const anchorQuestion = insertedQuestions[questionOffset];
        const anchorSectionQuestionId = anchorQuestion
          ? questionLinkByQuestionId.get(anchorQuestion.id)
          : undefined;
        if (anchorSectionQuestionId && group.title.trim()) {
          await tx.insert(examQuestionGroups).values({
            sectionId,
            anchorSectionQuestionId,
            title: group.title.slice(0, 255),
            instructions: group.instructions,
          });
        }
        questionOffset += group.questions.length;
      }

      questionCount += insertedQuestions.length;
    }

    return { sectionIds, questionCount };
  });
}
