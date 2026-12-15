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
  selectionCount?: number;
  expectedChoiceCount?: number;
  answerBoxRange?: { start: number; end: number };
  confidence: "high" | "low";
  evidence: string;
  answerFormat: IELTSAnswerFormat;
};

const SELECTION_COUNT_WORDS: Record<string, number> = {
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  "2": 2,
  "3": 3,
  "4": 4,
  "5": 5,
  "6": 6,
  "7": 7,
  "8": 8,
};

function getExplicitSelectionCount(text: string): number | null {
  const match = text.match(
    /\bchoose\s+(?:(?:the|correct)\s+)*(two|three|four|five|six|seven|eight|2|3|4|5|6|7|8)\s+(?:correct\s+)?(?:letters?|answers?)\b/i,
  );
  return match ? SELECTION_COUNT_WORDS[match[1].toLowerCase()] ?? null : null;
}

function countPrintedLetterOptions(text: string): number {
  return [...text.matchAll(/(?<!\S)([A-H])(?:[.)]\s+|\s{2,})(?=\S)/g)].length;
}

function getDeclaredChoiceCount(text: string): number | null {
  const romanValues = ["i", "ii", "iii", "iv", "v", "vi", "vii", "viii", "ix", "x", "xi", "xii"];
  const romanRange = text.match(
    /\b(xii|xi|viii|vii|vi|iv|iii|ii|ix|x|v|i)\s*[-–—]\s*(xii|xi|viii|vii|vi|iv|iii|ii|ix|x|v|i)\b/i,
  );
  if (romanRange && /list of headings|choose the correct heading|headings? for paragraphs?/i.test(text)) {
    const start = romanValues.indexOf(romanRange[1].toLowerCase());
    const end = romanValues.indexOf(romanRange[2].toLowerCase());
    if (start >= 0 && end >= start) return end - start + 1;
  }

  const letterRange = text.match(/\bA\s*[-–—]\s*([B-K])\b/i);
  if (letterRange) return letterRange[1].toUpperCase().charCodeAt(0) - "A".charCodeAt(0) + 1;
  return null;
}

function getPrintedAnswerBoxRange(text: string): { start: number; end: number } | null {
  const match = text.match(/\bboxes?\s+(\d{1,3})\s*[-–—]\s*(\d{1,3})\b/i);
  if (!match) return null;
  const start = Number(match[1]);
  const end = Number(match[2]);
  return start > 0 && end >= start ? { start, end } : null;
}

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

export function buildIELTSMultiSelectQuestion<T extends object>(
  template: T,
  start: number,
  end: number,
  choices: Array<{ id: string; text: string }>,
  selectionCount: number,
): T & {
  type: "multiple_choice";
  title: null;
  questionNumbers: number[];
  options: Array<{ id: string; text: string; requiredSelectionCount: number; answerSlotNumbers: number[] }>;
  correctAnswer: null;
  score: string;
} {
  const answerSlotNumbers = Array.from(
    { length: end - start + 1 },
    (_, offset) => start + offset,
  );
  return {
    ...template,
    type: "multiple_choice",
    title: null,
    questionNumbers: answerSlotNumbers,
    options: choices.map((choice) => ({
      ...choice,
      requiredSelectionCount: selectionCount,
      answerSlotNumbers,
    })),
    correctAnswer: null,
    score: String(selectionCount),
  } as T & {
    type: "multiple_choice";
    title: null;
    questionNumbers: number[];
    options: Array<{ id: string; text: string; requiredSelectionCount: number; answerSlotNumbers: number[] }>;
    correctAnswer: null;
    score: string;
  };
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

const RANGE_PATTERN = /\bquestions?\s*(\d{1,3})(?:\s*[-–—]\s*(\d{1,3}))?/gi;

type QuestionRangeHeading = RegExpMatchArray & { index: number };

function getQuestionRangeEnd(heading: QuestionRangeHeading): number {
  return Number(heading[2] || heading[1]);
}

function getUniqueQuestionRangeHeadings(sourceText: string): QuestionRangeHeading[] {
  const seenRanges = new Set<string>();
  const unique: QuestionRangeHeading[] = [];
  for (const match of sourceText.matchAll(RANGE_PATTERN)) {
    const start = Number(match[1]);
    const end = Number(match[2] || match[1]);
    const key = `${start}-${end}`;
    if (!start || end < start || seenRanges.has(key) || typeof match.index !== "number") continue;
    seenRanges.add(key);
    unique.push(match as QuestionRangeHeading);
  }
  return unique.filter((heading) => {
    const start = Number(heading[1]);
    const end = getQuestionRangeEnd(heading);
    const prefix = sourceText.slice(Math.max(0, heading.index - 220), heading.index)
      .replace(/\s+/g, " ");
    if (/you should spend\b[\s\S]{0,140}\bon\s*$/i.test(prefix)) return false;

    const containedRanges = unique
      .filter((candidate) => candidate !== heading)
      .map((candidate) => ({
        start: Number(candidate[1]),
        end: getQuestionRangeEnd(candidate),
      }))
      .filter((range) => range.start >= start && range.end <= end && (range.start > start || range.end < end))
      .sort((a, b) => a.start - b.start || b.end - a.end);
    if (containedRanges.length < 2) return true;
    let nextUncovered = start;
    for (const range of containedRanges) {
      if (range.start > nextUncovered) break;
      if (range.end >= nextUncovered) nextUncovered = range.end + 1;
    }
    return nextUncovered <= end;
  });
}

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
      `(?:^|\\s)(${questionNumber})[.)]?\\s+(?=[A-Za-z])`,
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

function hasRepeatedPerQuestionChoiceSets(text: string, start: number, end: number): boolean {
  const markers = findNumberedQuestionSeries(text, start, end);
  const hasLocalOptions = (questionBlock: string) =>
    [...questionBlock.matchAll(/(?:^|\s)[A-K][.)]\s+\S+/g)].length >= 2;
  if (markers && markers.length > 1) {
    return markers.every((marker, index) => {
      const nextStart = markers[index + 1]?.start ?? text.length;
      return hasLocalOptions(text.slice(marker.contentStart, nextStart));
    });
  }
  if (start !== end || /\bmatch(?:ing)?\b|\bheadings?\b|\bparagraphs?\b/i.test(text)) return false;
  return hasLocalOptions(text);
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
  const hasLetterBank = /\bA\s*[-–—]\s*[B-K]\b/i.test(text) ||
    /\b[A-K][.)]\s+\S+/i.test(text) ||
    /\b(?:following|from)\s+A\s*,\s*B\b/i.test(text) ||
    /\bparagraphs?\b[\s\S]{0,20}\b([A-K])\s*[-–—]\s*[A-K]\b/i.test(text) ||
    /any letter more than once/i.test(text);
  const hasRomanHeadingBank = /(?:list of headings|choose the correct heading|headings? for paragraphs?)/i.test(text) &&
    /(?:^|\s)(?:xii|xi|viii|iii|ii|ix|vi|iv|vii|v|x|i)(?:[.)]\s*|\s+)(?=[A-Z])/.test(text);
  const hasPerQuestionChoiceSets = hasRepeatedPerQuestionChoiceSets(text, start, end);
  const hasSharedBank = (hasLetterBank || hasRomanHeadingBank) && !hasPerQuestionChoiceSets;
  const hasMatchInstruction = !hasPerQuestionChoiceSets && (
    /\bmatch(?:ing)?\b/i.test(text) ||
    /\bwhich\s+(?:paragraph|university|person|researcher|research result|statement)\b/i.test(text) ||
    /\bchoose\s+the\s+correct\s+heading\b/i.test(text) ||
    /\bbelongs?\s+to\s+(?:the\s+)?(?:visitor\s+)?categor(?:y|ies)\b/i.test(text) ||
    /\bcorrect\s+ending\b/i.test(text)
  );
  const hasSingleSelectBankInstruction =
    hasMatchInstruction ||
    /choose\s+(?:(?:the\s+)?(?:correct\s+)?(?:letter|heading)|(?:two|2)\s+(?:correct\s+)?letters?)\b[\s\S]{0,160}\b(?:from|list|below|A\s*[-–—]\s*[B-K])\b/i.test(text) ||
    /complete\s+(?:(?:the\s+)?following\s+|the\s+)?(?:summary|sentences?)\b[\s\S]{0,300}\b(?:letter|ending|list|A\s*[-–—]\s*[B-K])\b/i.test(text);
  const isYesNoOrTrueFalseNotGiven =
    /do the following statements agree/i.test(text) &&
    /\b(?:true|yes)\b[\s\S]*?\b(?:false|no)\b[\s\S]*?\bnot given\b/i.test(text);

  if (isYesNoOrTrueFalseNotGiven) {
    return {
      start, end, family: "true_false_not_given", responseMode: "radio",
      layout: "independent_items", confidence: "high", evidence: "hướng dẫn TRUE/FALSE/NOT GIVEN hoặc YES/NO/NOT GIVEN",
    };
  }

  const explicitSelectionCount = getExplicitSelectionCount(text);
  const isExplicitMultiSelect = explicitSelectionCount !== null;
  if (isExplicitMultiSelect && end === start) {
    return {
      start, end, family: "multiple_selection", responseMode: "checkboxes",
      layout: "independent_items", selectionCount: explicitSelectionCount!,
      confidence: "high", evidence: "một ô câu hỏi yêu cầu chọn nhiều đáp án",
    };
  }

  if (hasSingleSelectBankInstruction && hasSharedBank) {
    const isDiagram = /\bdiagram\b/i.test(text);
    const hasInlineBlanks = /(?:\.{3,}|_{3,}|…{2,}|\{\d+\})/.test(text);
    const hasNumberedSeparateItems = findNumberedQuestionSeries(text, start, end) !== null;
    const isInlineSummary = hasInlineBlanks && !hasNumberedSeparateItems;
    const layout: IELTSReadingLayout = isDiagram
      ? "diagram"
      : isInlineSummary
        ? "continuous_text"
        : "independent_items";
    const isChooseTwoAcrossMultipleSlots = isExplicitMultiSelect && end > start;
    return {
      start,
      end,
      family: isChooseTwoAcrossMultipleSlots ? "multiple_selection" : "shared_bank_selection",
      responseMode: "shared_bank_dropdown",
      layout,
      ...(isChooseTwoAcrossMultipleSlots && explicitSelectionCount
        ? { selectionCount: explicitSelectionCount }
        : {}),
      confidence: "high",
      evidence: "mỗi số câu chọn một đáp án từ ngân hàng lựa chọn dùng chung",
    };
  }

  const expectedAnswerSlotCount = end - start + 1;
  const hasOneMultiSelectPrompt = explicitSelectionCount !== null &&
    explicitSelectionCount > 1 &&
    explicitSelectionCount === expectedAnswerSlotCount &&
    !hasPerQuestionChoiceSets &&
    countPrintedLetterOptions(sectionText) >= explicitSelectionCount;
  if (hasOneMultiSelectPrompt) {
    return {
      start,
      end,
      family: "multiple_selection",
      responseMode: "checkboxes",
      layout: "independent_items",
      selectionCount: explicitSelectionCount!,
      confidence: "high",
      evidence: `một câu dẫn yêu cầu chọn ${explicitSelectionCount} đáp án trong ${expectedAnswerSlotCount} ô`,
    };
  }

  if (hasSingleSelectBankInstruction && !hasSharedBank && !hasPerQuestionChoiceSets) {
    return {
      start, end, family: "unknown", responseMode: "unknown",
      layout: "unknown", confidence: "low",
      evidence: "có dạng ghép/chọn nhưng chưa trích được ngân hàng lựa chọn",
    };
  }

  if (
    /\bcomplete\b[\s\S]*?\b(?:summary|diagram|notes?|table|flow[\s-]?chart|sentences?)\b/i.test(text) ||
    /\bchoose\s+(?:one\s+word|no more than|up to)\b[\s\S]*?\bwords?\b/i.test(text) ||
    /\bno more than\s+\d+\s+words?\b/i.test(text)
  ) {
    const hasInlineBlanks = /(?:\.{3,}|_{3,}|…{2,}|\{\d+\})/.test(text);
    const hasNumberedSeparateItems = findNumberedQuestionSeries(text, start, end) !== null;
    const layout: IELTSReadingLayout = /\bdiagram\b/i.test(text)
      ? "diagram"
      : hasInlineBlanks && !hasNumberedSeparateItems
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
  const responseType: IELTSAnswerFormat["responseType"] =
    family === "text_completion"
      ? "text_entry"
      : family === "multiple_selection" && responseMode === "checkboxes"
        ? "multi_select"
        : family === "unknown"
          ? "unknown"
          : "single_select";
  const choiceSource: IELTSAnswerFormat["choiceSource"] =
    responseType === "text_entry"
      ? "none"
      : family === "unknown"
        ? "unknown"
        : family === "shared_bank_selection" ||
            family === "pair_matching" ||
            (family === "multiple_selection" && responseMode === "shared_bank_dropdown")
          ? "shared_bank"
          : responseType === "single_select" || responseType === "multi_select"
            ? "per_question"
            : "unknown";
  const control: IELTSAnswerFormat["control"] =
    responseType === "text_entry"
      ? "text"
      : responseType === "multi_select"
        ? "checkboxes"
        : responseType === "single_select"
          ? choiceSource === "shared_bank"
            ? "dropdown"
            : choiceSource === "per_question"
              ? "radio"
              : "unknown"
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
  const headings = getUniqueQuestionRangeHeadings(sourceText);
  return headings.map((heading, index) => {
    const start = Number(heading[1]);
    const end = getQuestionRangeEnd(heading);
    const rangeEnd = (heading.index ?? 0) + heading[0].length;
    const nextHeading = headings[index + 1];
    const sectionEnd = nextHeading?.index ?? sourceText.length;
    const sectionText = sourceText.slice(rangeEnd, sectionEnd);
    const classification = classifyQuestionRange(start, end, sectionText);
    const answerFormat = getCanonicalAnswerFormat(classification, sectionText);
    const extractedBankCount = answerFormat.choiceSource === "shared_bank"
      ? extractIELTSReadingLetterBank(sourceText, start, end).length
      : 0;
    const expectedChoiceCount = getDeclaredChoiceCount(sectionText) ??
      (extractedBankCount > 0 ? extractedBankCount : null);
    const answerBoxRange = getPrintedAnswerBoxRange(sectionText);
    return {
      ...classification,
      ...(expectedChoiceCount !== null ? { expectedChoiceCount } : {}),
      ...(answerBoxRange ? { answerBoxRange } : {}),
      answerFormat,
    };
  });
}

export function extractIELTSReadingLetterBank(
  sourceText: string,
  start: number,
  end: number,
): Array<{ id: string; text: string }> {
  const headings = getUniqueQuestionRangeHeadings(sourceText);
  const index = headings.findIndex((heading) =>
    Number(heading[1]) === start && getQuestionRangeEnd(heading) === end,
  );
  if (index < 0) return [];
  const heading = headings[index];
  const sectionStart = (heading.index ?? 0) + heading[0].length;
  const sectionEnd = headings[index + 1]?.index ?? sourceText.length;
  const section = sourceText.slice(sectionStart, sectionEnd)
    .replace(/---\s*PAGE\s+\d+\s*---/gi, " ")
    .replace(/IELTS\s*Fighter\s*[–-][\s\S]{0,500}?\bGroup:\s*\S+/gi, " ");
  const allLabels = [...section.matchAll(/(?<!\S)([A-K])(?:[.)]\s+|\s{2,})/gi)];
  const declaredParagraphRange = section.match(
    /\bparagraphs?\b[\s\S]{0,20}\b([A-K])\s*[-–—]\s*([A-K])\b/i,
  );
  const paragraphBank = declaredParagraphRange
    ? (() => {
        const first = declaredParagraphRange[1].toUpperCase().charCodeAt(0);
        const last = declaredParagraphRange[2].toUpperCase().charCodeAt(0);
        if (last < first || last - first > 10) return [];
        return Array.from({ length: last - first + 1 }, (_, offset) => {
          const id = String.fromCharCode(first + offset);
          return { id, text: `Paragraph ${id}` };
        });
      })()
    : [];
  const declaredLetterRange = section.match(/(?:listed|following|from)\s+(?:the\s+following\s+)?A\s*[-–—]\s*([B-K])\b/i);
  const declaredLetterList = section.match(/\bfollowing\s+A\s*,\s*B\s*,\s*C\s*,\s*D\s+or\s+([E-K])\b/i);
  const hasHeadingList = /(?:list of headings|choose the correct heading|headings? for paragraphs?)/i.test(section);
  const romanLabels = hasHeadingList
    ? [...section.matchAll(/(?<!\S)(xii|xi|viii|vii|vi|iv|iii|ii|ix|x|v|i)(?:[.)]\s*|\s+)(?=[A-Z])/gi)]
    : [];
  const romanValues = ["i", "ii", "iii", "iv", "v", "vi", "vii", "viii", "ix", "x", "xi", "xii"];
  const romanChain = romanLabels.flatMap((first, firstIndex) => {
    const chain = [first];
    const firstValue = String(first[1]).toLowerCase();
    let expected = romanValues.indexOf(firstValue) + 1;
    if (expected < 1) return [];
    for (let i = firstIndex + 1; i < romanLabels.length && chain.length < romanValues.length; i++) {
      if (String(romanLabels[i][1]).toLowerCase() !== romanValues[expected]) break;
      chain.push(romanLabels[i]);
      expected++;
    }
    return chain.length >= 3 ? [chain] : [];
  }).sort((a, b) => b.length - a.length)[0] ?? [];
  const declaredEnd = declaredLetterList?.[1]?.toUpperCase() ?? declaredLetterRange?.[1]?.toUpperCase();

  const candidateChains = allLabels.flatMap((firstLabel, firstIndex) => {
    if (String(firstLabel[1]).toUpperCase() !== "A") return [];
    const chain = [firstLabel];
    let expectedCode = "B".charCodeAt(0);
    for (let labelIndex = firstIndex + 1; labelIndex < allLabels.length && chain.length < 11; labelIndex++) {
      const nextLabel = allLabels[labelIndex];
      const nextId = String(nextLabel[1]).toUpperCase();
      if (nextId !== String.fromCharCode(expectedCode)) break;
      chain.push(nextLabel);
      expectedCode += 1;
      if (declaredEnd && nextId === declaredEnd) {
        const followingLabel = allLabels[labelIndex + 1];
        if (
          followingLabel &&
          String(followingLabel[1]).toUpperCase() === String.fromCharCode(expectedCode)
        ) {
          chain.push(followingLabel);
        }
        break;
      }
    }
    return chain.length >= 2 ? [chain] : [];
  });
  const completeLabels = candidateChains.sort((a, b) => b.length - a.length)[0] ?? [];
  const declaredEndIndex = declaredEnd
    ? completeLabels.findIndex((label) => String(label[1]).toUpperCase() === declaredEnd)
    : -1;
  const labels = declaredEndIndex >= 0
    ? completeLabels.slice(0, declaredEndIndex + 1)
    : completeLabels;
  if (romanChain.length > labels.length) {
    return romanChain.flatMap((match, optionIndex) => {
      const id = String(match[1]).toLowerCase();
      const startIndex = (match.index ?? 0) + match[0].length;
      const next = romanChain[optionIndex + 1];
      let endIndex = next?.index ?? section.length;
      if (!next) {
        const remainder = section.slice(startIndex);
        const passageBoundary = remainder.search(/\bREADING\s+PASSAGE\s+\d+\b|\bquestions?\s+\d{1,3}\s*[-–—]\s*\d{1,3}\b|IELTS\s*Fighter\b/i);
        if (passageBoundary >= 0) endIndex = startIndex + passageBoundary;
        const nextLetterBankBoundary = remainder.search(/(?:^|\s)[A-K][.)]\s+/i);
        if (nextLetterBankBoundary >= 0) {
          endIndex = Math.min(endIndex, startIndex + nextLetterBankBoundary);
        }
        const titleBeforeParagraph = remainder.match(/\s+([A-Z][a-z]+(?:\s+[a-z]+){0,5})\s+A[.)]\s+/);
        if (titleBeforeParagraph?.index !== undefined) {
          endIndex = Math.min(endIndex, startIndex + titleBeforeParagraph.index);
        }
        const questionSeriesBoundary = findNumberedQuestionSeriesStart(remainder, start, end);
        if (questionSeriesBoundary >= 0) {
          endIndex = Math.min(endIndex, startIndex + questionSeriesBoundary);
        }
      }
      const text = section.slice(startIndex, endIndex).replace(/\s+/g, " ").trim();
      return text ? [{ id, text: text.slice(0, 500) }] : [];
    });
  }
  if (paragraphBank.length > labels.length) return paragraphBank;
  if (labels.length < 2) return [];

  return labels.flatMap((match, optionIndex) => {
    const id = String(match[1]).toUpperCase();
    const startIndex = (match.index ?? 0) + match[0].length;
    const next = labels[optionIndex + 1];
    let endIndex = next?.index ?? section.length;
    if (!next) {
      const boundaryLabel = completeLabels.find((candidate) =>
        (candidate.index ?? -1) > (match.index ?? -1),
      );
      if (boundaryLabel) endIndex = boundaryLabel.index ?? endIndex;
    }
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
  const headings = getUniqueQuestionRangeHeadings(sourceText);
  const headingIndex = headings.findIndex((heading) =>
    Number(heading[1]) === start && getQuestionRangeEnd(heading) === end,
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
  const headings = getUniqueQuestionRangeHeadings(sourceText);
  const index = headings.findIndex((heading) =>
    Number(heading[1]) === start && getQuestionRangeEnd(heading) === end,
  );
  if (index < 0) return "";
  const heading = headings[index];
  const sectionStart = (heading.index ?? 0) + heading[0].length;
  const sectionEnd = headings[index + 1]?.index ?? sourceText.length;
  const section = sourceText.slice(sectionStart, sectionEnd)
    .replace(/---\s*PAGE\s+\d+\s*---/gi, " ")
    .trim();
  const answerSheetInstruction = /write (?:your answers|(?:the|your) (?:appropriate|correct) letters?)[\s\S]{0,180}?answer sheet[.!?]?\s*/i;
  const instructionEnd = section.search(answerSheetInstruction);
  if (instructionEnd < 0) return "";
  const instruction = section.slice(instructionEnd).match(answerSheetInstruction);
  if (!instruction) return "";
  const afterInstructions = section.slice(instructionEnd + instruction[0].length).trim();
  const punctuatedOption = afterInstructions.search(/(?:^|\s)[A-K][.)]\s+/i);
  const bareOption = afterInstructions.search(/(?:^|\n)[ \t]*[A-K][ \t]{2,}\S/im);
  const optionStarts = [punctuatedOption, bareOption].filter((index) => index >= 0);
  const firstOption = optionStarts.length ? Math.min(...optionStarts) : -1;
  const stem = (firstOption >= 0 ? afterInstructions.slice(0, firstOption) : afterInstructions)
    .replace(/(?:^|\s)---\s*PAGE\s+\d+\s*---\s*$/gi, "")
    .trim();
  return stem.length >= 8 ? stem.slice(0, 4_000) : "";
}
