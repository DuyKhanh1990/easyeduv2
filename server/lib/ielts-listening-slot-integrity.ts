export type IELTSListeningRawQuestion = {
  type?: unknown;
  title?: unknown;
  content?: unknown;
  questionNumbers?: unknown;
  options?: unknown;
  [key: string]: unknown;
};

export type IELTSListeningSlotRange = { start: number; end: number };

export function reconcileIELTSListeningQuestionRange(
  declaredRange: IELTSListeningSlotRange | null,
  sourceRange: IELTSListeningSlotRange | null,
  rawSlotCount: number,
): { range: IELTSListeningSlotRange | null; corrected: boolean } {
  if (!declaredRange || !sourceRange || declaredRange.start !== sourceRange.start) {
    return { range: declaredRange, corrected: false };
  }

  if (declaredRange.end > sourceRange.end) {
    return { range: sourceRange, corrected: true };
  }

  const sourceSlotCount = sourceRange.end - sourceRange.start + 1;
  if (
    declaredRange.end < sourceRange.end &&
    Number.isInteger(rawSlotCount) &&
    rawSlotCount === sourceSlotCount
  ) {
    return { range: sourceRange, corrected: true };
  }

  return { range: declaredRange, corrected: false };
}

export type IELTSListeningSlotReconciliation = {
  questions: IELTSListeningRawQuestion[];
  repaired: boolean;
  safe: boolean;
};

export type IELTSListeningInventoryValidation = {
  valid: boolean;
  duplicated: number[];
  missing: number[];
  unexpected: number[];
};

const ANSWER_MARKER = /\{\d+\}|\[\[\s*select(?:\s*:\s*\d+)?\s*\]\]|\.{3,}|_{3,}|…{2,}/gi;

function expectedNumbers(range: IELTSListeningSlotRange): number[] {
  return Array.from(
    { length: range.end - range.start + 1 },
    (_, index) => range.start + index,
  );
}

function numericIds(values: unknown): number[] | null {
  if (!Array.isArray(values)) return null;
  const numbers = values.map((value) => Number(value?.id ?? value));
  return numbers.every((number) => Number.isInteger(number) && number > 0)
    ? numbers
    : null;
}

function reconcileOneAggregateTextQuestion(
  question: IELTSListeningRawQuestion,
  expected: number[],
): IELTSListeningSlotReconciliation {
  const options = Array.isArray(question.options) ? question.options : null;
  const content = typeof question.content === "string" ? question.content : "";
  const markers = [...content.matchAll(ANSWER_MARKER)];
  const hasTooManyMarkers = markers.length > expected.length + 1;
  const hasTooFewMarkers = markers.length > 0 && markers.length < expected.length;
  if (
    !options && markers.length < expected.length ||
    options && (
      options.length > expected.length + 1 ||
      options.length < expected.length && markers.length < expected.length
    ) ||
    hasTooManyMarkers ||
    hasTooFewMarkers ||
    !options && markers.length === 0
  ) {
    return { questions: [question], repaired: false, safe: false };
  }

  const optionIds = options ? numericIds(options) : null;
  const declaredIds = Array.isArray(question.questionNumbers)
    ? question.questionNumbers.map(Number)
    : null;
  const markerIds = markers.map((match) => {
    const token = match[0];
    const id = token.match(/^\{(\d+)\}$/)?.[1] ??
      token.match(/^\[\[\s*select\s*:\s*(\d+)\s*\]\]$/i)?.[1];
    return id ? Number(id) : null;
  });
  const needsRepair =
    options !== null && (
      options.length !== expected.length ||
      !optionIds?.every((number, index) => number === expected[index])
    ) ||
    declaredIds !== null && (
      declaredIds.length !== expected.length ||
      !declaredIds.every((number, index) => number === expected[index])
    ) ||
    markers.length !== 0 && (
      markers.length !== expected.length ||
      markerIds.some((number, index) => number !== null && number !== expected[index])
    );

  const nextQuestion: IELTSListeningRawQuestion = {
    ...question,
    questionNumbers: expected,
    ...(options
      ? {
          options: options.slice(0, expected.length).map((option: any, index) => ({
            ...option,
            id: String(expected[index]),
          })),
        }
      : {}),
  };

  if (typeof question.content === "string" && markers.length > 0) {
    let markerIndex = 0;
    nextQuestion.content = content.replace(ANSWER_MARKER, () => {
      const id = markerIndex < expected.length ? expected[markerIndex] : null;
      markerIndex += 1;
      return id === null ? "" : `{${id}}`;
    });
  }
  return { questions: [nextQuestion], repaired: needsRepair, safe: true };
}

/**
 * Uses the printed PDF range as the authority for text-entry slots. It assigns
 * IDs by reading order when enough slot markers exist and removes at most one
 * trailing overrun; missing or substantially ambiguous output is rejected.
 */
export function reconcileIELTSListeningTextSlots(
  rawQuestions: IELTSListeningRawQuestion[],
  range: IELTSListeningSlotRange,
): IELTSListeningSlotReconciliation {
  const expected = expectedNumbers(range);
  if (
    expected.length < 1 ||
    rawQuestions.some((question) => !["fill_blank", "dropdown"].includes(String(question.type)))
  ) {
    return { questions: rawQuestions, repaired: false, safe: false };
  }

  if (rawQuestions.length === 1) {
    return reconcileOneAggregateTextQuestion(rawQuestions[0], expected);
  }

  if (rawQuestions.length < expected.length || rawQuestions.length > expected.length + 1) {
    return { questions: rawQuestions, repaired: false, safe: false };
  }
  for (let index = 0; index < expected.length; index += 1) {
    const question = rawQuestions[index];
    const options = Array.isArray(question.options) ? question.options : null;
    const markers = typeof question.content === "string"
      ? [...question.content.matchAll(ANSWER_MARKER)]
      : [];
    if (
      options && options.length > 1 ||
      markers.length > 1 ||
      options?.length !== 1 && markers.length !== 1
    ) {
      return { questions: rawQuestions, repaired: false, safe: false };
    }
  }

  const keptQuestions = rawQuestions.slice(0, expected.length).map((question, index) => ({
    ...question,
    questionNumbers: [expected[index]],
    ...(Array.isArray(question.options) && question.options.length === 1
      ? {
          options: question.options.map((option: any) => ({
            ...option,
            id: String(expected[index]),
          })),
        }
      : {}),
    ...(typeof question.content === "string"
      ? {
          content: question.content.replace(ANSWER_MARKER, `{${expected[index]}}`),
        }
      : {}),
  }));
  return {
    questions: keptQuestions,
    repaired: keptQuestions.length !== rawQuestions.length ||
      rawQuestions.some((question, index) =>
        Number((question.options as any[])?.[0]?.id) !== expected[index] ||
        Number((question.questionNumbers as number[] | undefined)?.[0]) !== expected[index],
      ),
    safe: true,
  };
}

export function assignIELTSListeningQuestionNumbers<T extends IELTSListeningRawQuestion>(
  questions: T[],
  range: IELTSListeningSlotRange,
  getSlotCount: (question: T) => number,
): { questions: T[]; numbers: number[]; safe: boolean } {
  const expected = expectedNumbers(range);
  let nextNumber = range.start;
  const normalized: T[] = [];

  for (const question of questions) {
    const count = getSlotCount(question);
    if (!Number.isInteger(count) || count < 1 || nextNumber + count - 1 > range.end) {
      return { questions, numbers: [], safe: false };
    }
    const questionNumbers = Array.from({ length: count }, (_, index) => nextNumber + index);
    normalized.push({ ...question, questionNumbers });
    nextNumber += count;
  }

  if (nextNumber !== range.end + 1) {
    return { questions, numbers: [], safe: false };
  }
  return { questions: normalized, numbers: expected, safe: true };
}

export function validateIELTSListeningQuestionInventory(
  expectedNumbers: number[],
  assignedNumbers: number[],
): IELTSListeningInventoryValidation {
  const expectedSet = new Set(expectedNumbers);
  const counts = new Map<number, number>();
  for (const number of assignedNumbers) {
    counts.set(number, (counts.get(number) ?? 0) + 1);
  }
  const duplicated = [...counts.entries()]
    .filter(([, count]) => count > 1)
    .map(([number]) => number);
  const missing = expectedNumbers.filter((number) => !counts.has(number));
  const unexpected = [...counts.keys()].filter((number) => !expectedSet.has(number));
  return {
    valid: duplicated.length === 0 && missing.length === 0 && unexpected.length === 0,
    duplicated,
    missing,
    unexpected,
  };
}

