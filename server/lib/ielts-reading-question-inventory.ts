export type IELTSQuestionRange = {
  start: number;
  end: number;
};

/**
 * Builds the authoritative answer-slot inventory from explicit question ranges
 * printed in the extracted PDF text. Overlapping and adjacent ranges are merged.
 */
export function getIELTSReadingQuestionInventory(sourceText: string): number[] | null {
  const ranges: IELTSQuestionRange[] = [...sourceText.matchAll(
    /\bquestions?\s*(\d{1,3})\s*[-–—]\s*(\d{1,3})/gi,
  )]
    .map((match) => ({ start: Number(match[1]), end: Number(match[2]) }))
    .filter(({ start, end }) => start > 0 && end >= start && end <= 200)
    .sort((a, b) => a.start - b.start || a.end - b.end);

  if (!ranges.length) return null;

  const merged: IELTSQuestionRange[] = [];
  for (const range of ranges) {
    const previous = merged.at(-1);
    if (!previous || range.start > previous.end + 1) {
      merged.push({ ...range });
      continue;
    }
    previous.end = Math.max(previous.end, range.end);
  }

  return merged.flatMap(({ start, end }) =>
    Array.from({ length: end - start + 1 }, (_, index) => start + index),
  );
}
