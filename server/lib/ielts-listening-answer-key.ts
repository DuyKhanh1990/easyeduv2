export type IELTSListeningAnswerKey = {
  answers: Map<number, string[]>;
  text: string;
  startIndex: number;
  detectedBy: "explicit_heading" | "after_question_40";
};

type NumberedAnswerSequence = {
  answers: Map<number, string[]>;
  startIndex: number;
  text: string;
};

const FINAL_QUESTION_RANGE = /\bquestions?\s+(?:\d{1,3}\s*(?:[-–—]|to|and)\s*)?40\b/i;
const PAGE_MARKER = /---\s*PAGE\s+\d+\s*---/gi;
const NUMBERED_ANSWER_MARKER = /(^|\s)(\d{1,2})\s*[.)]\s*/g;
const EXPLICIT_ANSWER_HEADING =
  /\b(?:answer\s*keys?|answers?)\b\s*:?\s*(?=\s*(?:\d{1,2}\s*[.)]|section\s+\d+|part\s+\d+))/i;

function expandAcceptedAnswer(value: string): string[] {
  const cleaned = value
    .replace(PAGE_MARKER, " ")
    .replace(/^[\s:;–—-]+|[\s;]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return [];

  const optionalPlural = cleaned.match(/^(.*?)\s*\((s|es)\)$/i);
  if (optionalPlural?.[1]?.trim()) {
    const base = optionalPlural[1].trim();
    const suffix = optionalPlural[2];
    return [...new Set([base, `${base}${suffix}`])];
  }
  return [cleaned];
}

function findBestNumberedSequence(
  text: string,
  baseIndex: number,
  minimumEntries: number,
): NumberedAnswerSequence | null {
  const markers = [...text.matchAll(NUMBERED_ANSWER_MARKER)].map((match) => ({
    index: match.index ?? 0,
    valueStart: (match.index ?? 0) + match[0].length,
    number: Number(match[2]),
  }));
  let best: NumberedAnswerSequence | null = null;

  for (let start = 0; start < markers.length; start += 1) {
    if (markers[start].number !== 1) continue;
    const answers = new Map<number, string[]>();
    let expectedNumber = 1;
    let startOffset = markers[start].index;

    for (let cursor = start; cursor < markers.length; cursor += 1) {
      const marker = markers[cursor];
      if (marker.number !== expectedNumber) break;
      const nextMarker = markers[cursor + 1];
      const rawValue = text.slice(marker.valueStart, nextMarker?.index ?? text.length);
      const accepted = expandAcceptedAnswer(rawValue);
      if (!accepted.length) break;

      answers.set(expectedNumber, accepted);
      expectedNumber += 1;
    }

    if (answers.size < minimumEntries) continue;
    if (!best || answers.size > best.answers.size) {
      const keyText = text.slice(startOffset).replace(PAGE_MARKER, " ").trim();
      best = {
        answers,
        startIndex: baseIndex + startOffset,
        text: keyText,
      };
    }
  }

  return best;
}

function getFinalQuestionArea(sourceText: string): { text: string; startIndex: number } | null {
  const pageMarkers = [...sourceText.matchAll(/---\s*PAGE\s+\d+\s*---/gi)];
  if (pageMarkers.length > 0) {
    let lastQuestionPageStart: number | null = null;
    for (let index = 0; index < pageMarkers.length; index += 1) {
      const startIndex = pageMarkers[index].index ?? 0;
      const endIndex = pageMarkers[index + 1]?.index ?? sourceText.length;
      if (FINAL_QUESTION_RANGE.test(sourceText.slice(startIndex, endIndex))) {
        lastQuestionPageStart = startIndex;
      }
    }
    if (lastQuestionPageStart !== null) {
      return {
        text: sourceText.slice(lastQuestionPageStart),
        startIndex: lastQuestionPageStart,
      };
    }
  }

  const finalRangeMatches = [...sourceText.matchAll(new RegExp(FINAL_QUESTION_RANGE.source, "gi"))];
  const finalRange = finalRangeMatches.at(-1);
  if (!finalRange || finalRange.index === undefined) return null;
  return {
    text: sourceText.slice(finalRange.index),
    startIndex: finalRange.index,
  };
}

export function extractIELTSListeningAnswerKey(sourceText: string): IELTSListeningAnswerKey | null {
  if (!sourceText.trim()) return null;

  const explicitHeading = EXPLICIT_ANSWER_HEADING.exec(sourceText);
  if (explicitHeading && explicitHeading.index !== undefined) {
    const answerTextStart = explicitHeading.index + explicitHeading[0].length;
    const sequence = findBestNumberedSequence(
      sourceText.slice(answerTextStart),
      answerTextStart,
      1,
    );
    if (sequence) {
      return {
        ...sequence,
        startIndex: explicitHeading.index,
        text: sourceText.slice(explicitHeading.index).replace(PAGE_MARKER, " ").trim(),
        detectedBy: "explicit_heading",
      };
    }
  }

  const finalQuestionArea = getFinalQuestionArea(sourceText);
  if (!finalQuestionArea) return null;
  const sequence = findBestNumberedSequence(finalQuestionArea.text, finalQuestionArea.startIndex, 8);
  if (!sequence) return null;
  return { ...sequence, detectedBy: "after_question_40" };
}

export function getIELTSListeningQuestionPaperText(sourceText: string): string {
  const answerKey = extractIELTSListeningAnswerKey(sourceText);
  return answerKey ? sourceText.slice(0, answerKey.startIndex) : sourceText;
}

export type IELTSListeningQuestionWithAnswers = {
  type: string;
  content: string;
  correctAnswer: string | null;
  questionNumbers?: number[];
  options?: unknown;
  reviewNotes?: string[];
};

function normalizeChoiceAnswer(
  answer: string,
  options: Array<{ id?: unknown; text?: unknown }>,
): string | null {
  const normalizedAnswer = answer.trim().toLocaleLowerCase();
  const option = options.find((candidate) =>
    String(candidate.id ?? "").trim().toLocaleLowerCase() === normalizedAnswer,
  ) ?? options.find((candidate) =>
    String(candidate.text ?? "").trim().toLocaleLowerCase() === normalizedAnswer,
  );
  return option ? String(option.id) : null;
}

export function applyIELTSListeningAnswerKey<T extends IELTSListeningQuestionWithAnswers>(
  questions: T[],
  answerKey: ReadonlyMap<number, string[]>,
  appliedNumbers?: Set<number>,
): T[] {
  if (!answerKey.size) return questions;

  return questions.map((question) => {
    const options = Array.isArray(question.options) ? question.options as any[] : [];

    if (question.type === "multiple_choice") {
      const answerSlotNumbers = options.find((option) =>
        Array.isArray(option?.answerSlotNumbers),
      )?.answerSlotNumbers?.map(Number).filter(Number.isInteger) as number[] | undefined;
      if (!answerSlotNumbers?.length) return question;

      const correctAnswers = answerSlotNumbers.flatMap((number) => {
        const answer = answerKey.get(number)?.[0];
        if (!answer) return [];
        const choiceId = normalizeChoiceAnswer(answer, options);
        return choiceId ? [choiceId] : [];
      });
      if (correctAnswers.length !== answerSlotNumbers.length) return question;
      answerSlotNumbers.forEach((number) => appliedNumbers?.add(number));

      const reviewNotes = (question.reviewNotes ?? []).filter((note) =>
        note !== "Tài liệu không có đáp án đúng rõ ràng; cần kiểm tra.",
      );
      return { ...question, correctAnswer: correctAnswers.join(","), reviewNotes } as T;
    }

    if (question.type === "single_choice") {
      const questionNumber = question.questionNumbers?.[0];
      const answer = questionNumber ? answerKey.get(questionNumber)?.[0] : undefined;
      if (!questionNumber || !answer) return question;
      const choiceId = normalizeChoiceAnswer(answer, options);
      if (!choiceId) return question;
      appliedNumbers?.add(questionNumber);

      const reviewNotes = (question.reviewNotes ?? []).filter((note) =>
        note !== "Tài liệu không có đáp án đúng rõ ràng; cần kiểm tra.",
      );
      return { ...question, correctAnswer: choiceId, reviewNotes } as T;
    }

    if (question.type !== "fill_blank" && question.type !== "dropdown") return question;

    const questionNumbers = question.questionNumbers ?? [];
    let changed = false;
    const updatedOptions = options.map((option, index) => {
      const optionNumber = Number(option?.id);
      const questionNumber = Number.isInteger(optionNumber) && optionNumber > 0
        ? optionNumber
        : questionNumbers[index];
      const validQuestionNumber = typeof questionNumber === "number" &&
        Number.isInteger(questionNumber) &&
        questionNumber > 0
        ? questionNumber
        : null;
      const acceptedAnswers = validQuestionNumber === null
        ? undefined
        : answerKey.get(validQuestionNumber);
      if (validQuestionNumber === null || !acceptedAnswers?.length) return option;
      changed = true;
      appliedNumbers?.add(validQuestionNumber);
      return { ...option, answers: acceptedAnswers };
    });
    if (!changed) return question;

    const allBlanksHaveAnswers = updatedOptions.length > 0 &&
      updatedOptions.every((option) => Array.isArray(option?.answers) && option.answers.length > 0);
    const reviewNotes = allBlanksHaveAnswers
      ? (question.reviewNotes ?? []).filter((note) =>
          note !== "Kiểm tra vị trí chỗ trống và các đáp án được chấp nhận.",
        )
      : question.reviewNotes;
    return { ...question, options: updatedOptions, reviewNotes } as T;
  });
}
