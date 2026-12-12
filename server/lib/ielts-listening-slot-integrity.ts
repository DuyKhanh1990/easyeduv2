export type IELTSListeningRawQuestion = {
  type?: unknown;
  title?: unknown;
  content?: unknown;
  questionNumbers?: unknown;
  options?: unknown;
  [key: string]: unknown;
};

export type IELTSListeningSlotRange = { start: number; end: number };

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

function isExpectedPrefix(ids: number[], expected: number[]): boolean {
  const extras = ids.slice(expected.length);
  return ids.length <= expected.length + 1 &&
    expected.every((number, index) => ids[index] === number) &&
    extras.every((number, index) => number === expected[expected.length - 1] + index + 1);
}

function getQuestionSlotIdentity(question: IELTSListeningRawQuestion): number | null {
  const candidates: number[] = [];
  if (Array.isArray(question.questionNumbers)) {
    const declared = question.questionNumbers.map(Number);
    if (declared.length !== 1 || !Number.isInteger(declared[0])) return null;
    candidates.push(declared[0]);
  }

  const optionIds = numericIds(question.options);
  if (Array.isArray(question.options)) {
    if (!optionIds || optionIds.length !== 1) return null;
    candidates.push(optionIds[0]);
  }

  const content = typeof question.content === "string" ? question.content : "";
  const markers = [...content.matchAll(/\{(\d+)\}/g)].map((match) => Number(match[1]));
  if (markers.length > 1) return null;
  if (markers.length === 1) candidates.push(markers[0]);

  const title = typeof question.title === "string" ? question.title : "";
  const titleNumber = title.match(/^\s*(?:question|q)?\s*(\d{1,3})[.)]?\s*$/i)?.[1];
  if (titleNumber) candidates.push(Number(titleNumber));
  if (!candidates.length || candidates.some((number) => number !== candidates[0])) return null;
  return candidates[0];
}

function reconcileOneAggregateTextQuestion(
  question: IELTSListeningRawQuestion,
  expected: number[],
): IELTSListeningSlotReconciliation {
  const options = Array.isArray(question.options) ? question.options : null;
  const optionIds = options ? numericIds(options) : null;
  if (options && !optionIds) {
    return { questions: [question], repaired: false, safe: false };
  }

  const declaredIds = Array.isArray(question.questionNumbers)
    ? question.questionNumbers.map(Number)
    : null;
  if (declaredIds && !declaredIds.every((number) => Number.isInteger(number) && number > 0)) {
    return { questions: [question], repaired: false, safe: false };
  }

  const content = typeof question.content === "string" ? question.content : "";
  const markers = [...content.matchAll(ANSWER_MARKER)];
  const explicitMarkerIds = markers.map((match) => {
    const token = match[0];
    const id = token.match(/^\{(\d+)\}$/)?.[1] ??
      token.match(/^\[\[\s*select\s*:\s*(\d+)\s*\]\]$/i)?.[1];
    return id ? Number(id) : null;
  });
  const hasUnnumberedMarkers = explicitMarkerIds.some((id) => id === null);

  const dimensions = [optionIds, declaredIds].filter((ids): ids is number[] => ids !== null);
  const explicitIds = explicitMarkerIds.filter((id): id is number => id !== null);
  if (explicitIds.length) dimensions.push(explicitIds);

  const needsRepair = dimensions.some((ids) =>
    ids.length !== expected.length || ids.some((id, index) => id !== expected[index]),
  ) || markers.length > expected.length;
  if (!needsRepair) {
    return { questions: [question], repaired: false, safe: true };
  }

  if (dimensions.some((ids) => !isExpectedPrefix(ids, expected))) {
    return { questions: [question], repaired: false, safe: false };
  }
  if (
    hasUnnumberedMarkers &&
    markers.length !== expected.length &&
    markers.length !== optionIds?.length
  ) {
    return { questions: [question], repaired: false, safe: false };
  }

  const nextQuestion: IELTSListeningRawQuestion = {
    ...question,
    questionNumbers: expected,
    ...(options
      ? { options: options.filter((_option, index) => expected.includes(optionIds![index])) }
      : {}),
  };

  if (typeof question.content === "string" && markers.length > 0) {
    if (explicitIds.length === markers.length) {
      let markerIndex = 0;
      nextQuestion.content = content.replace(ANSWER_MARKER, (marker) =>
        expected.includes(explicitIds[markerIndex++]) ? marker : "",
      );
    } else if (
      markers.length === expected.length &&
      optionIds &&
      optionIds.length > expected.length
    ) {
      // The source already has exactly the expected number of blanks; only
      // the AI's option list and/or questionNumbers contain a trailing extra.
      nextQuestion.content = content;
    } else if (optionIds && markers.length === optionIds.length) {
      let markerIndex = 0;
      nextQuestion.content = content.replace(ANSWER_MARKER, (marker) =>
        expected.includes(optionIds[markerIndex++]) ? marker : "",
      );
    } else {
      return { questions: [question], repaired: false, safe: false };
    }
  }

  const repairedOptions = Array.isArray(nextQuestion.options) ? nextQuestion.options : [];
  if (repairedOptions.length && repairedOptions.length !== expected.length) {
    return { questions: [question], repaired: false, safe: false };
  }
  return { questions: [nextQuestion], repaired: true, safe: true };
}

/**
 * Uses the printed PDF range as the authority for text-entry slots. It only
 * removes a clearly numbered trailing overrun; ambiguous AI output is rejected
 * by the caller instead of being shown with duplicate or invented numbers.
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

  const identities = rawQuestions.map(getQuestionSlotIdentity);
  if (identities.some((identity) => identity === null)) {
    return { questions: rawQuestions, repaired: false, safe: false };
  }
  const numberedIdentities = identities as number[];
  if (!isExpectedPrefix(numberedIdentities, expected)) {
    return { questions: rawQuestions, repaired: false, safe: false };
  }
  for (let index = 0; index < expected.length; index += 1) {
    const question = rawQuestions[index];
    const explicitMarkers = typeof question.content === "string"
      ? [...question.content.matchAll(/\{(\d+)\}/g)].map((match) => Number(match[1]))
      : [];
    if (explicitMarkers.length && (explicitMarkers.length !== 1 || explicitMarkers[0] !== expected[index])) {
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
      ? { content: question.content.replace(/\{(\d+)\}/g, `{${expected[index]}}`) }
      : {}),
  }));
  return {
    questions: keptQuestions,
    repaired: keptQuestions.length !== rawQuestions.length ||
      rawQuestions.some((question, index) => getQuestionSlotIdentity(question) !== expected[index]),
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

