export type IELTSReadingSlotRange = { start: number; end: number };

export type IELTSReadingSlotAssignment<T> = {
  questions: Array<T & { questionNumbers: number[] }>;
  numbers: number[];
  safe: boolean;
};

export type IELTSReadingInventoryValidation = {
  valid: boolean;
  duplicated: number[];
  missing: number[];
  unexpected: number[];
};

function expectedNumbers(range: IELTSReadingSlotRange): number[] {
  return Array.from(
    { length: range.end - range.start + 1 },
    (_, index) => range.start + index,
  );
}

/**
 * Assigns the printed Reading range in question order only when each question's
 * answer-slot count exactly covers the range.
 */
export function assignIELTSReadingQuestionNumbers<T extends object>(
  questions: T[],
  range: IELTSReadingSlotRange,
  getSlotCount: (question: T) => number,
): IELTSReadingSlotAssignment<T> {
  const expected = expectedNumbers(range);
  let nextNumber = range.start;
  const normalized: Array<T & { questionNumbers: number[] }> = [];

  for (const question of questions) {
    const count = getSlotCount(question);
    if (!Number.isInteger(count) || count < 1 || nextNumber + count - 1 > range.end) {
      return { questions: questions as Array<T & { questionNumbers: number[] }>, numbers: [], safe: false };
    }
    const questionNumbers = Array.from({ length: count }, (_, index) => nextNumber + index);
    normalized.push({ ...question, questionNumbers });
    nextNumber += count;
  }

  if (nextNumber !== range.end + 1) {
    return { questions: questions as Array<T & { questionNumbers: number[] }>, numbers: [], safe: false };
  }
  return { questions: normalized, numbers: expected, safe: true };
}

export function validateIELTSReadingQuestionInventory(
  expectedNumbersInput: number[],
  assignedNumbers: number[],
): IELTSReadingInventoryValidation {
  const expectedSet = new Set(expectedNumbersInput);
  const counts = new Map<number, number>();
  for (const number of assignedNumbers) {
    counts.set(number, (counts.get(number) ?? 0) + 1);
  }
  const duplicated = [...counts.entries()]
    .filter(([, count]) => count > 1)
    .map(([number]) => number);
  const missing = expectedNumbersInput.filter((number) => !counts.has(number));
  const unexpected = [...counts.keys()].filter((number) => !expectedSet.has(number));
  return {
    valid: duplicated.length === 0 && missing.length === 0 && unexpected.length === 0,
    duplicated,
    missing,
    unexpected,
  };
}
