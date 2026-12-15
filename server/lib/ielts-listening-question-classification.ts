import type { IELTSAnswerFormat } from "@shared/ielts-import";
import { getIELTSListeningQuestionPaperText } from "./ielts-listening-answer-key";

export type IELTSListeningQuestionClassification = {
  partNumber: number;
  start: number;
  end: number;
  answerFormat: IELTSAnswerFormat;
  selectionCount: number | null;
  expectedChoiceCount: number | null;
  confidence: "high" | "low";
  evidence: string;
};

const SECTION_NUMBER = new Map([
  ["1", 1], ["one", 1],
  ["2", 2], ["two", 2],
  ["3", 3], ["three", 3],
  ["4", 4], ["four", 4],
]);

const NUMBERED_TEXT_ENTRY_SLOT = /\(\s*(\d{1,2})\s*\)\s*(?:\.{3,}|…{2,}|_{3,})/g;

function findDeclaredChoiceCount(text: string): number | null {
  const range = text.match(/\b([A-H])\s*[-–—]\s*([A-H])\b/i);
  if (range) {
    const start = range[1].toUpperCase().charCodeAt(0);
    const end = range[2].toUpperCase().charCodeAt(0);
    if (end >= start) return end - start + 1;
  }

  const list = text.match(/\b([A-H]\s*,\s*)+[A-H](?:\s+(?:or|and)\s+[A-H])?/i)?.[0];
  if (!list) return null;
  return new Set(list.match(/[A-H]/gi)?.map((letter) => letter.toUpperCase()) ?? []).size || null;
}

function classifyInstruction(
  instructionText: string,
): Pick<IELTSListeningQuestionClassification, "answerFormat" | "selectionCount" | "expectedChoiceCount" | "confidence"> {
  const text = instructionText.replace(/\s+/g, " ").trim();
  const selectionMatch = text.match(/\bchoose\s+(two|three|2|3)\s+(?:of\s+the\s+following\s+)?(?:letters?|answers?|options?)\b/i);
  const selectionCount = selectionMatch
    ? Number(({ two: 2, three: 3 } as Record<string, number>)[selectionMatch[1].toLowerCase()] ?? selectionMatch[1])
    : null;
  const expectedChoiceCount = findDeclaredChoiceCount(text);
  const reusePolicy = /\b(?:may|can|could)\s+(?:be\s+)?(?:used|use)\s+(?:any\s+letter\s+)?more than once\b|\bmore than once\b/i.test(text)
    ? "allow"
    : /\b(?:use each|each letter|each option).{0,50}\bonly once\b|\bonce only\b/i.test(text)
      ? "unique"
      : "unknown";
  const usesSharedBank = /\bfrom\s+(?:the\s+)?(?:box|list|following|options)\b|\b(?:match|matching)\b|\bwrite\s+(?:(?:the\s+)?correct\s+)?letters?\b.{0,100}\bnext to\b|\bchoose\s+(?:your )?answers?\s+from\b/i.test(text);
  const isDiagram = /\b(?:map|plan|diagram)\s+label(?:ling|ing)?\b|\blabel(?:ling|ing)?\s+(?:the\s+)?(?:map|plan|diagram)\b/i.test(text);
  const isCompletion = /\b(?:complete|completion|fill in|write no more than|write your answers?)\b/i.test(text);
  const isExplicitSingleChoice = /\b(?:choose|select)\s+(?:the\s+)?correct\s+letter\b|\bwhich\s+(?:one|answer)\b/i.test(text);

  if (selectionCount !== null) {
    return {
      answerFormat: {
        responseType: "multi_select",
        choiceSource: usesSharedBank || expectedChoiceCount ? "shared_bank" : "per_question",
        control: "checkboxes",
        layout: "separate_items",
        reusePolicy: "not_applicable",
      },
      selectionCount,
      expectedChoiceCount,
      confidence: "high",
    };
  }

  if (usesSharedBank) {
    return {
      answerFormat: {
        responseType: "single_select",
        choiceSource: "shared_bank",
        control: "dropdown",
        layout: isDiagram ? "diagram" : "separate_items",
        reusePolicy,
      },
      selectionCount: null,
      expectedChoiceCount,
      confidence: "high",
    };
  }

  if (isExplicitSingleChoice) {
    return {
      answerFormat: {
        responseType: "single_select",
        choiceSource: "per_question",
        control: "radio",
        layout: "separate_items",
        reusePolicy: "not_applicable",
      },
      selectionCount: null,
      expectedChoiceCount,
      confidence: "high",
    };
  }

  if (isCompletion) {
    return {
      answerFormat: {
        responseType: "text_entry",
        choiceSource: "none",
        control: "text",
        layout: isDiagram ? "diagram" : /\b(?:summary|notes?|form|table|flow[\s-]?chart|sentences?)\b/i.test(text)
          ? "inline"
          : "separate_items",
        reusePolicy: "not_applicable",
      },
      selectionCount: null,
      expectedChoiceCount: null,
      confidence: "high",
    };
  }

  return {
    answerFormat: {
      responseType: "unknown",
      choiceSource: "unknown",
      control: "unknown",
      layout: "unknown",
      reusePolicy: "unknown",
    },
    selectionCount: null,
    expectedChoiceCount: null,
    confidence: "low",
  };
}

function parseQuestionRange(match: RegExpMatchArray): { start: number; end: number } {
  const start = Number(match[1]);
  const end = Number(match[2] ?? match[3] ?? match[1]);
  return { start, end };
}

/**
 * Classifies Listening question groups from the printed instructions, before AI normalization.
 * The answer-key section is excluded so answer references cannot create fake question ranges.
 */
export function classifyIELTSListeningQuestionRanges(sourceText: string): IELTSListeningQuestionClassification[] {
  const questionPaperText = getIELTSListeningQuestionPaperText(sourceText);
  const sectionPattern = /\b(?:section|part)\s+(1|2|3|4|one|two|three|four)\b/gi;
  const sections = [...questionPaperText.matchAll(sectionPattern)];
  const questionPattern = /\bquestions?\s+(\d{1,3})(?:\s*(?:[-–—]\s*(\d{1,3})|\band\s+(\d{1,3})))?/gi;
  const classifications: IELTSListeningQuestionClassification[] = [];

  sections.forEach((section, sectionIndex) => {
    const partNumber = SECTION_NUMBER.get(section[1].toLowerCase());
    if (!partNumber || section.index === undefined) return;
    const sectionStart = section.index + section[0].length;
    const sectionEnd = sections[sectionIndex + 1]?.index ?? questionPaperText.length;
    const sectionText = questionPaperText.slice(sectionStart, sectionEnd);
    const matches = [...sectionText.matchAll(questionPattern)];
    const seenRanges = new Set<string>();

    matches.forEach((match, index) => {
      if (match.index === undefined) return;
      let range = parseQuestionRange(match);
      if (range.start < 1 || range.end < range.start || range.end > 100) return;
      const rangeKey = `${range.start}-${range.end}`;
      if (seenRanges.has(rangeKey)) return;
      seenRanges.add(rangeKey);
      const nextMatch = matches[index + 1];
      const instructionEnd = nextMatch?.index ?? Math.min(sectionText.length, match.index + 4_000);
      const instructionText = sectionText.slice(match.index + match[0].length, instructionEnd);
      const classified = classifyInstruction(instructionText);
      if (classified.answerFormat.responseType === "text_entry") {
        const numberedSlots = [...instructionText.matchAll(NUMBERED_TEXT_ENTRY_SLOT)]
          .map((slot) => Number(slot[1]));
        const expectedCount = range.end - range.start + 1;
        const isCompleteSequentialForm = numberedSlots.length > expectedCount &&
          numberedSlots[0] === range.start &&
          numberedSlots.every((number, slotIndex) => number === range.start + slotIndex) &&
          numberedSlots.at(-1)! > range.end;
        if (isCompleteSequentialForm) {
          range = { start: range.start, end: numberedSlots.at(-1)! };
        }
      }
      classifications.push({
        partNumber,
        ...range,
        ...classified,
        evidence: instructionText.slice(0, 500).trim(),
      });
    });
  });

  return classifications;
}

export function getIELTSListeningQuestionInventory(sourceText: string): number[] | null {
  const classifications = classifyIELTSListeningQuestionRanges(sourceText);
  if (!classifications.length) return null;
  return [...new Set(classifications.flatMap(({ start, end }) =>
    Array.from({ length: end - start + 1 }, (_, index) => start + index),
  ))].sort((a, b) => a - b);
}
