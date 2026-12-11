export type IELTSReadingQuestionFamily =
  | "shared_bank_selection"
  | "multiple_selection"
  | "true_false_not_given"
  | "text_completion"
  | "single_choice"
  | "unknown";

export type IELTSReadingResponseMode =
  | "shared_bank_dropdown"
  | "checkboxes"
  | "radio"
  | "text_entry"
  | "unknown";

export type IELTSReadingLayout =
  | "continuous_text"
  | "independent_items"
  | "diagram"
  | "unknown";

export type IELTSReadingQuestionClassification = {
  start: number;
  end: number;
  family: IELTSReadingQuestionFamily;
  responseMode: IELTSReadingResponseMode;
  layout: IELTSReadingLayout;
  confidence: "high" | "low";
  evidence: string;
};

const RANGE_PATTERN = /\bquestions?\s*(\d{1,3})\s*[-–—]\s*(\d{1,3})/gi;

function classifyQuestionRange(
  start: number,
  end: number,
  sectionText: string,
): IELTSReadingQuestionClassification {
  const text = sectionText.replace(/\s+/g, " ").trim().slice(0, 2_000);
  const hasLetterBank = /\b[A-H]\s*[-–—]\s*[A-H]\b/i.test(text) ||
    /\b[A-H][.)]\s+\S+/i.test(text) ||
    /any letter more than once/i.test(text);
  const hasMatchInstruction = /\bmatch(?:ing)?\b/i.test(text) ||
    /\bwhich\s+(?:paragraph|university|person|research result|statement)\b/i.test(text);

  if (/choose\s+(?:two|2)\s+(?:correct\s+)?letters?\b/i.test(text)) {
    return {
      start, end, family: "multiple_selection", responseMode: "shared_bank_dropdown",
      layout: "independent_items", confidence: "high", evidence: "đề yêu cầu chọn hai chữ cái",
    };
  }

  if (
    /do the following statements agree/i.test(text) &&
    /\btrue\b[\s\S]*?\bfalse\b[\s\S]*?\bnot given\b/i.test(text)
  ) {
    return {
      start, end, family: "true_false_not_given", responseMode: "radio",
      layout: "independent_items", confidence: "high", evidence: "hướng dẫn TRUE/FALSE/NOT GIVEN",
    };
  }

  if (hasMatchInstruction && hasLetterBank) {
    const layout: IELTSReadingLayout = /\b\d{1,3}\s*\.{3,}|\bboxes\s+\d+\s*[-–—]\s*\d+/i.test(text)
      ? "continuous_text"
      : "independent_items";
    return {
      start, end, family: "shared_bank_selection", responseMode: "shared_bank_dropdown",
      layout, confidence: "high", evidence: "hướng dẫn matching kèm danh sách chữ cái dùng chung",
    };
  }

  if (
    /\bcomplete\b[\s\S]*?\b(?:summary|diagram|notes?|table|flow[\s-]?chart|sentences?)\b/i.test(text) ||
    /\bchoose\s+(?:one\s+word|no more than|up to)\b[\s\S]*?\bwords?\b/i.test(text) ||
    /\bno more than\s+\d+\s+words?\b/i.test(text)
  ) {
    const layout: IELTSReadingLayout = /\bdiagram\b/i.test(text)
      ? "diagram"
      : /summary|notes?|table|flow[\s-]?chart/i.test(text)
        ? "continuous_text"
        : "independent_items";
    return {
      start, end, family: "text_completion", responseMode: "text_entry",
      layout, confidence: "high", evidence: "hướng dẫn yêu cầu hoàn thành nội dung hoặc giới hạn số từ",
    };
  }

  if (/\bchoose\s+(?:the\s+)?(?:correct|best)\s+(?:letter|answer)\b/i.test(text)) {
    return {
      start, end, family: "single_choice", responseMode: "radio",
      layout: "independent_items", confidence: "high", evidence: "đề yêu cầu chọn một đáp án",
    };
  }

  return {
    start, end, family: "unknown", responseMode: "unknown",
    layout: "unknown", confidence: "low", evidence: "không đủ dấu hiệu để phân loại chắc chắn",
  };
}

/**
 * Classifies each explicitly printed IELTS Reading range before the AI call.
 * Unknown groups remain unclassified instead of being guessed.
 */
export function classifyIELTSReadingQuestionRanges(
  sourceText: string,
): IELTSReadingQuestionClassification[] {
  const headings = [...sourceText.matchAll(RANGE_PATTERN)];
  return headings.map((heading, index) => {
    const start = Number(heading[1]);
    const end = Number(heading[2]);
    const rangeEnd = (heading.index ?? 0) + heading[0].length;
    const nextHeading = headings[index + 1];
    const sectionEnd = nextHeading?.index ?? sourceText.length;
    return classifyQuestionRange(start, end, sourceText.slice(rangeEnd, sectionEnd));
  });
}

export function extractIELTSReadingLetterBank(
  sourceText: string,
  start: number,
  end: number,
): Array<{ id: string; text: string }> {
  const headings = [...sourceText.matchAll(RANGE_PATTERN)];
  const index = headings.findIndex((heading) =>
    Number(heading[1]) === start && Number(heading[2]) === end,
  );
  if (index < 0) return [];
  const heading = headings[index];
  const sectionStart = (heading.index ?? 0) + heading[0].length;
  const sectionEnd = headings[index + 1]?.index ?? sourceText.length;
  const section = sourceText.slice(sectionStart, sectionEnd)
    .replace(/---\s*PAGE\s+\d+\s*---/gi, " ");
  const labels = [...section.matchAll(/(?:^|\s)([A-H])[.)]\s+/gi)];
  if (labels.length < 2) return [];

  return labels.slice(0, 8).flatMap((match, optionIndex) => {
    const id = String(match[1]).toUpperCase();
    const startIndex = (match.index ?? 0) + match[0].length;
    const next = labels[optionIndex + 1];
    const endIndex = next?.index ?? section.length;
    const text = section.slice(startIndex, endIndex).replace(/\s+/g, " ").trim();
    return text ? [{ id, text: text.slice(0, 500) }] : [];
  });
}
