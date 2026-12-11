import type { IELTSAnswerFormat } from "@shared/ielts-import";

export type IELTSReadingQuestionFamily =
  | "shared_bank_selection"
  | "multiple_selection"
  | "pair_matching"
  | "true_false_not_given"
  | "text_completion"
  | "single_choice"
  | "unknown";

export type IELTSReadingResponseMode =
  | "shared_bank_dropdown"
  | "checkboxes"
  | "radio"
  | "text_entry"
  | "matching_pairs"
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
  answerFormat: IELTSAnswerFormat;
};

export function buildIELTSSharedBankDropdownQuestions<T extends object>(
  template: T,
  start: number,
  end: number,
  choices: Array<{ id: string; text: string }>,
  reusePolicy: IELTSAnswerFormat["reusePolicy"] = "unique",
): Array<T & {
  type: "single_choice";
  title: null;
  content: string;
  options: Array<{ id: string; text: string }>;
  displayMode: "dropdown";
  dropdownLabelMode: "id";
  exclusiveChoiceSetId?: string;
  correctAnswer: null;
  score: string;
}> {
  const exclusiveChoiceSetId = `answers-${start}-${end}`;
  return Array.from({ length: end - start + 1 }, () => ({
    ...template,
    type: "single_choice",
    title: null,
    content: "[[select]]",
    options: choices,
    displayMode: "dropdown",
    dropdownLabelMode: "id",
    ...(reusePolicy === "unique" ? { exclusiveChoiceSetId } : {}),
    correctAnswer: null,
    score: "1",
  })) as Array<T & {
    type: "single_choice";
    title: null;
    content: string;
    options: Array<{ id: string; text: string }>;
    displayMode: "dropdown";
    dropdownLabelMode: "id";
    exclusiveChoiceSetId?: string;
    correctAnswer: null;
    score: string;
  }>;
}

export function buildIELTSSharedBankIndependentQuestions<T extends object>(
  template: T,
  stems: Array<{ questionNumber: number; content: string }>,
  choices: Array<{ id: string; text: string }>,
  reusePolicy: IELTSAnswerFormat["reusePolicy"] = "allow",
): Array<T & {
  type: "single_choice";
  title: null;
  content: string;
  options: Array<{ id: string; text: string }>;
  displayMode: "dropdown";
  dropdownLabelMode: "id";
  questionNumbers: number[];
  exclusiveChoiceSetId?: string;
  correctAnswer: null;
  score: string;
}> {
  return stems.map(({ questionNumber, content }) => ({
    ...template,
    type: "single_choice",
    title: null,
    content: `${content.trim()} [[select]]`,
    options: choices,
    displayMode: "dropdown",
    dropdownLabelMode: "id",
    questionNumbers: [questionNumber],
    ...(reusePolicy === "unique" ? { exclusiveChoiceSetId: `answers-${stems[0]?.questionNumber}-${stems.at(-1)?.questionNumber}` } : {}),
    correctAnswer: null,
    score: "1",
  })) as Array<T & {
    type: "single_choice";
    title: null;
    content: string;
    options: Array<{ id: string; text: string }>;
    displayMode: "dropdown";
    dropdownLabelMode: "id";
    questionNumbers: number[];
    exclusiveChoiceSetId?: string;
    correctAnswer: null;
    score: string;
  }>;
}

const RANGE_PATTERN = /\bquestions?\s*(\d{1,3})\s*[-–—]\s*(\d{1,3})/gi;

type NumberedQuestionMarker = {
  number: number;
  start: number;
  contentStart: number;
};

function findNumberedQuestionSeries(
  text: string,
  start: number,
  end: number,
): NumberedQuestionMarker[] | null {
  const findMarker = (questionNumber: number, fromIndex: number) => {
    const marker = new RegExp(
      `(?:^|\\s)(${questionNumber})[.)]?\\s+(?=[A-Z])`,
      "g",
    );
    marker.lastIndex = fromIndex;
    return marker.exec(text);
  };

  for (let fromIndex = 0; fromIndex < text.length;) {
    const first = findMarker(start, fromIndex);
    if (!first) return null;

    const matches = [first];
    let cursor = first.index + first[0].length;
    let completeSeries = true;
    for (let questionNumber = start + 1; questionNumber <= end; questionNumber++) {
      const next = findMarker(questionNumber, cursor);
      if (!next) {
        completeSeries = false;
        break;
      }
      matches.push(next);
      cursor = next.index + next[0].length;
    }

    if (completeSeries) {
      return matches.map((match, index) => ({
        number: start + index,
        start: match.index + match[0].indexOf(match[1]),
        contentStart: match.index + match[0].length,
      }));
    }
    fromIndex = first.index + first[0].length;
  }

  return null;
}

function findNumberedQuestionSeriesStart(
  text: string,
  start: number,
  end: number,
): number {
  return findNumberedQuestionSeries(text, start, end)?.[0]?.start ?? -1;
}

type IELTSReadingQuestionClassificationBase = Omit<
  IELTSReadingQuestionClassification,
  "answerFormat"
>;

function classifyQuestionRange(
  start: number,
  end: number,
  sectionText: string,
): IELTSReadingQuestionClassificationBase {
  const text = sectionText.replace(/\s+/g, " ").trim().slice(0, 2_000);
  const hasLetterBank = /\b[A-H]\s*[-–—]\s*[A-H]\b/i.test(text) ||
    /\b[A-H][.)]\s+\S+/i.test(text) ||
    /\b(?:following|from)\s+A\s*,\s*B\b/i.test(text) ||
    /any letter more than once/i.test(text);
  const hasMatchInstruction = /\bmatch(?:ing)?\b/i.test(text) ||
    /\bwhich\s+(?:paragraph|university|person|research result|statement)\b/i.test(text);

  if (/choose\s+(?:two|2)\s+(?:correct\s+)?letters?\b/i.test(text)) {
    const hasMultiplePrintedAnswerSlots = end - start + 1 > 1;
    if (hasLetterBank && hasMultiplePrintedAnswerSlots) {
      return {
        start, end, family: "multiple_selection", responseMode: "shared_bank_dropdown",
        layout: "independent_items", confidence: "high",
        evidence: "yêu cầu chọn nhiều chữ cái nhưng có một ô riêng cho từng số câu",
      };
    }
    return {
      start, end, family: "multiple_selection", responseMode: "checkboxes",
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

  if (hasMatchInstruction && !hasLetterBank) {
    return {
      start, end, family: "pair_matching", responseMode: "matching_pairs",
      layout: "independent_items", confidence: "high",
      evidence: "hướng dẫn nối hai cột, không có ngân hàng lựa chọn dạng chữ cái",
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

function getCanonicalAnswerFormat(
  classification: IELTSReadingQuestionClassificationBase,
  sectionText: string,
): IELTSAnswerFormat {
  const { family, responseMode, layout, start, end } = classification;
  const hasLetterBank = /\b[A-H]\s*[-–—]\s*[A-H]\b/i.test(sectionText) ||
    /\b[A-H][.)]\s+\S+/i.test(sectionText) ||
    /\b(?:following|from)\s+A\s*,\s*B\b/i.test(sectionText) ||
    /(?:choose|select)\s+(?:two|2)[\s\S]{0,80}\b[A-H]\b/i.test(sectionText);
  const responseType: IELTSAnswerFormat["responseType"] =
    family === "text_completion"
      ? "text_entry"
      : family === "pair_matching"
        ? "matching"
      : family === "multiple_selection" && responseMode === "checkboxes"
        ? "multi_select"
        : family === "unknown"
          ? "unknown"
          : "single_select";
  const choiceSource: IELTSAnswerFormat["choiceSource"] =
    responseType === "text_entry"
      ? "none"
      : responseType === "matching"
        ? "per_question"
      : family === "unknown"
        ? "unknown"
        : family === "shared_bank_selection" ||
            (family === "multiple_selection" && hasLetterBank)
          ? "shared_bank"
          : responseType === "single_select" || responseType === "multi_select"
            ? "per_question"
            : "unknown";
  const control: IELTSAnswerFormat["control"] =
    responseType === "text_entry"
      ? "text"
      : responseType === "matching"
        ? "matching_pairs"
      : responseType === "multi_select"
        ? "checkboxes"
        : responseMode === "shared_bank_dropdown"
          ? "dropdown"
          : responseMode === "radio"
            ? "radio"
            : "unknown";
  const normalizedLayout: IELTSAnswerFormat["layout"] =
    layout === "continuous_text"
      ? "inline"
      : layout === "independent_items"
        ? "separate_items"
        : layout === "diagram"
          ? "diagram"
          : "unknown";
  const reusePolicy: IELTSAnswerFormat["reusePolicy"] =
    responseType === "matching"
      ? "not_applicable"
      :
    /(?:may|can)\s+use\s+(?:any\s+)?(?:letter|answer|option)[\s\S]{0,60}\bmore than once\b|(?:letter|answer|option)s?\s+(?:may|can)\s+be used more than once/i.test(sectionText)
      ? "allow"
      : /(?:do not|don't|cannot|can't|must not)\s+use[\s\S]{0,40}\bmore than once\b|(?:each|every)\s+(?:letter|answer|option)[\s\S]{0,40}\bonly once\b|use each [A-H](?:\s*[-–—]\s*[A-H])? once/i.test(sectionText) ||
          (family === "multiple_selection" && responseMode === "shared_bank_dropdown" && end > start)
        ? "unique"
        : choiceSource === "shared_bank"
          ? "unknown"
          : choiceSource === "unknown"
            ? "unknown"
          : "not_applicable";

  return { responseType, choiceSource, control, layout: normalizedLayout, reusePolicy };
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
    const sectionText = sourceText.slice(rangeEnd, sectionEnd);
    const classification = classifyQuestionRange(start, end, sectionText);
    return {
      ...classification,
      answerFormat: getCanonicalAnswerFormat(classification, sectionText),
    };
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
  const allLabels = [...section.matchAll(/(?:^|\s)([A-H])[.)]\s+/gi)];
  const declaredParagraphRange = section.match(
    /\bparagraphs?\s+([A-H])\s*[-–—]\s*([A-H])\b/i,
  );
  const paragraphBank = declaredParagraphRange
    ? (() => {
        const first = declaredParagraphRange[1].toUpperCase().charCodeAt(0);
        const last = declaredParagraphRange[2].toUpperCase().charCodeAt(0);
        if (last < first || last - first > 7) return [];
        return Array.from({ length: last - first + 1 }, (_, offset) => {
          const id = String.fromCharCode(first + offset);
          return { id, text: `Paragraph ${id}` };
        });
      })()
    : [];
  const declaredLetterRange = section.match(/(?:listed|following|from)\s+(?:the\s+following\s+)?A\s*[-–—]\s*([B-H])\b/i);
  const declaredLetterList = section.match(/\bfollowing\s+A\s*,\s*B\s*,\s*C\s*,\s*D\s+or\s+([E-H])\b/i);
  const declaredEnd = declaredLetterList?.[1]?.toUpperCase() ?? declaredLetterRange?.[1]?.toUpperCase();

  const candidateChains = allLabels.flatMap((firstLabel, firstIndex) => {
    if (String(firstLabel[1]).toUpperCase() !== "A") return [];
    const chain = [firstLabel];
    let expectedCode = "B".charCodeAt(0);
    for (let labelIndex = firstIndex + 1; labelIndex < allLabels.length && chain.length < 8; labelIndex++) {
      const nextLabel = allLabels[labelIndex];
      const nextId = String(nextLabel[1]).toUpperCase();
      if (nextId !== String.fromCharCode(expectedCode)) break;
      chain.push(nextLabel);
      expectedCode += 1;
      if (declaredEnd && nextId === declaredEnd) break;
    }
    return chain.length >= 2 ? [chain] : [];
  });
  const labels = candidateChains.sort((a, b) => b.length - a.length)[0] ?? [];
  if (paragraphBank.length > labels.length) return paragraphBank;
  if (labels.length < 2) return [];

  return labels.flatMap((match, optionIndex) => {
    const id = String(match[1]).toUpperCase();
    const startIndex = (match.index ?? 0) + match[0].length;
    const next = labels[optionIndex + 1];
    let endIndex = next?.index ?? section.length;
    if (!next) {
      const remainder = section.slice(startIndex);
      const passageBoundary = remainder.search(/\bREADING\s+PASSAGE\s+\d+\b|\bQuestions?\s+\d{1,3}\s*[-–—]\s*\d{1,3}\b|IELTS\s*Fighter\b/i);
      if (passageBoundary >= 0) endIndex = startIndex + passageBoundary;
      const questionSeriesBoundary = findNumberedQuestionSeriesStart(remainder, start, end);
      if (questionSeriesBoundary >= 0) {
        endIndex = Math.min(endIndex, startIndex + questionSeriesBoundary);
      }
    }
    const text = section.slice(startIndex, endIndex).replace(/\s+/g, " ").trim();
    return text ? [{ id, text: text.slice(0, 500) }] : [];
  });
}

export function extractIELTSReadingIndependentQuestionStems(
  sourceText: string,
  start: number,
  end: number,
): Array<{ questionNumber: number; content: string }> {
  const headings = [...sourceText.matchAll(RANGE_PATTERN)];
  const headingIndex = headings.findIndex((heading) =>
    Number(heading[1]) === start && Number(heading[2]) === end,
  );
  if (headingIndex < 0) return [];

  const heading = headings[headingIndex];
  const sectionStart = (heading.index ?? 0) + heading[0].length;
  const sectionEnd = headings[headingIndex + 1]?.index ?? sourceText.length;
  const section = sourceText.slice(sectionStart, sectionEnd);
  const markers = findNumberedQuestionSeries(section, start, end);
  if (!markers) return [];

  return markers.flatMap((marker, index) => {
    const next = markers[index + 1];
    const rawContent = section.slice(marker.contentStart, next?.start ?? section.length);
    const content = rawContent
      .replace(/---\s*PAGE\s+\d+\s*---/gi, " ")
      .replace(/IELTS Fighter\s*[–-][\s\S]{0,500}?\bGroup:\s*\S+/gi, " ")
      .replace(/\s+/g, " ")
      .trim();
    return content ? [{ questionNumber: marker.number, content }] : [];
  });
}

export function extractIELTSReadingQuestionStem(
  sourceText: string,
  start: number,
  end: number,
): string {
  const headings = [...sourceText.matchAll(RANGE_PATTERN)];
  const index = headings.findIndex((heading) =>
    Number(heading[1]) === start && Number(heading[2]) === end,
  );
  if (index < 0) return "";
  const heading = headings[index];
  const sectionStart = (heading.index ?? 0) + heading[0].length;
  const sectionEnd = headings[index + 1]?.index ?? sourceText.length;
  const section = sourceText.slice(sectionStart, sectionEnd).replace(/\s+/g, " ").trim();
  const instructionEnd = section.search(/write (?:your answers|the appropriate letters?)[\s\S]{0,180}?answer sheet[.!?]?\s*/i);
  if (instructionEnd < 0) return "";
  const instruction = section.slice(instructionEnd).match(/write (?:your answers|the appropriate letters?)[\s\S]{0,180}?answer sheet[.!?]?\s*/i);
  if (!instruction) return "";
  const afterInstructions = section.slice(instructionEnd + instruction[0].length).trim();
  const firstOption = afterInstructions.search(/(?:^|\s)[A-H][.)]\s+/i);
  const stem = (firstOption >= 0 ? afterInstructions.slice(0, firstOption) : afterInstructions)
    .replace(/(?:^|\s)---\s*PAGE\s+\d+\s*---\s*$/gi, "")
    .trim();
  return stem.length >= 8 ? stem.slice(0, 4_000) : "";
}
