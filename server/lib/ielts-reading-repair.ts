type QuestionRange = { start: number; end: number };

type RawFillBlankQuestion = {
  type?: string;
  title?: unknown;
  content?: unknown;
  options?: unknown;
  [key: string]: unknown;
};

export type ReadingFillBlankRepair = {
  questions: RawFillBlankQuestion[];
  repaired: boolean;
};

function extractSourceFillBlankContent(
  sourceText: string,
  range: QuestionRange,
): string | null {
  const rangePattern = new RegExp(
    `\\bquestions?\\s*${range.start}\\s*[-–—]\\s*${range.end}\\b`,
    "i",
  );
  const heading = rangePattern.exec(sourceText);
  if (!heading) return null;

  const rangeStart = heading.index + heading[0].length;
  const remainingText = sourceText.slice(rangeStart);
  const nextRange = /\bquestions?\s*\d{1,3}\s*[-–—]\s*\d{1,3}\b/i.exec(remainingText);
  const nextPassage = /\breading\s+passage\s+\d+\b/i.exec(remainingText);
  const nextBoundary = [nextRange?.index, nextPassage?.index]
    .filter((index): index is number => typeof index === "number")
    .sort((a, b) => a - b)[0];
  let sectionText = nextBoundary === undefined
    ? remainingText
    : remainingText.slice(0, nextBoundary);

  const answerInstruction = new RegExp(
    `write your answers in boxes\\s*${range.start}\\s*[-–—]\\s*${range.end}\\s*on your answer sheet\\.?`,
    "i",
  ).exec(sectionText);
  if (!answerInstruction) return null;
  sectionText = sectionText.slice(answerInstruction.index + answerInstruction[0].length);

  sectionText = sectionText
    .replace(/---\s*PAGE\s+\d+\s*---/gi, " ")
    .replace(/IELTS Fighter\s*[–-][\s\S]*?(?=\bREADING PASSAGE\b|\bQuestions?\s+\d+\s*[-–—]\s*\d+\b|$)/gi, " ")
    .replace(/\s+/g, " ")
    .trim();

  const blankPattern = /\b(\d{1,3})\s*(\.{3,}|_{3,}|…{2,})/g;
  const blankIds = [...sectionText.matchAll(blankPattern)].map((match) => Number(match[1]));
  const expectedIds = Array.from(
    { length: range.end - range.start + 1 },
    (_, index) => range.start + index,
  );
  if (expectedIds.some((id) => !blankIds.includes(id))) return null;

  return sectionText.replace(blankPattern, (_match, id: string) => `{${id}}`).trim() || null;
}

function normalizeQuestionOptions(
  rawOptions: unknown,
  expectedId: string,
): Array<{ id: string; score: number; answers: string[] }> {
  const options = Array.isArray(rawOptions) ? rawOptions : [];
  const matchingOption = options.find((option: any) => String(option?.id ?? "") === expectedId);
  const answers = Array.isArray(matchingOption?.answers)
    ? matchingOption.answers.filter((answer: unknown) => typeof answer === "string")
    : [];
  return [{
    id: expectedId,
    score: Number(matchingOption?.score) > 0 ? Number(matchingOption.score) : 1,
    answers,
  }];
}

function repairIndividuallyNumberedQuestions(
  questions: RawFillBlankQuestion[],
  range: QuestionRange,
): RawFillBlankQuestion[] | null {
  const expectedIds = Array.from(
    { length: range.end - range.start + 1 },
    (_, index) => String(range.start + index),
  );
  if (questions.length !== expectedIds.length) return null;

  const numberedQuestions = questions.map((question) => {
    const content = typeof question.content === "string" ? question.content : "";
    const prefixMatch = content.match(/(^|\n)([ \t]*\d{1,3}[.)][ \t]*)/);
    if (!prefixMatch) return null;
    const numberMatch = prefixMatch[0].match(/\d{1,3}/);
    if (!numberMatch) return null;
    const id = numberMatch[0];
    const prefixIndex = prefixMatch.index ?? 0;
    const before = content.slice(0, prefixIndex);
    const prefix = prefixMatch[0];
    const after = content
      .slice(prefixIndex + prefix.length)
      .replace(/\{\d+\}/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    return {
      question,
      id,
      content: `${before}${prefix}{${id}}${after ? ` ${after}` : ""}`.trim(),
    };
  });

  if (
    numberedQuestions.some((entry) => !entry) ||
    numberedQuestions.map((entry) => entry!.id).join(",") !== expectedIds.join(",")
  ) {
    return null;
  }

  return numberedQuestions.map((entry) => ({
    ...entry!.question,
    content: entry!.content,
    options: normalizeQuestionOptions(entry!.question.options, entry!.id),
  }));
}

export function repairReadingFillBlankQuestions(
  rawQuestions: RawFillBlankQuestion[],
  range: QuestionRange,
  sourceText: string,
): ReadingFillBlankRepair {
  if (!rawQuestions.length || rawQuestions.some((question) => question?.type !== "fill_blank")) {
    return { questions: rawQuestions, repaired: false };
  }

  if (rawQuestions.length === range.end - range.start + 1) {
    const repairedQuestions = repairIndividuallyNumberedQuestions(rawQuestions, range);
    if (repairedQuestions) return { questions: repairedQuestions, repaired: true };
  }

  if (rawQuestions.length === 1) {
    const sourceContent = extractSourceFillBlankContent(sourceText, range);
    if (sourceContent) {
      const expectedIds = Array.from(
        { length: range.end - range.start + 1 },
        (_, index) => String(range.start + index),
      );
      return {
        questions: [{
          ...rawQuestions[0],
          content: sourceContent,
          options: expectedIds.flatMap((id) => normalizeQuestionOptions(rawQuestions[0].options, id)),
        }],
        repaired: true,
      };
    }
  }

  return { questions: rawQuestions, repaired: false };
}
