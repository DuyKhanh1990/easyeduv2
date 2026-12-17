/**
 * Class schedules use JavaScript weekdays (0–6), while some class-session
 * records use 1–7. In both formats, 0 and 7 mean Sunday.
 */
export function normalizeWeekday(value: unknown): number | null {
  if (
    value === null ||
    value === undefined ||
    (typeof value !== "number" && typeof value !== "string")
  ) {
    return null;
  }

  if (typeof value === "string" && value.trim() === "") return null;
  const weekday = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(weekday) || weekday < 0 || weekday > 7) return null;
  return weekday === 7 ? 0 : weekday;
}

/** Return valid weekdays in JavaScript convention, without duplicate Sundays. */
export function normalizeWeekdays(values: readonly unknown[] | null | undefined): number[] {
  return [...new Set((values ?? [])
    .map(normalizeWeekday)
    .filter((weekday): weekday is number => weekday !== null))]
    .sort((a, b) => a - b);
}

/** Convert a JavaScript-convention weekday to class-session convention. */
export function toClassSessionWeekday(value: unknown): number | null {
  const weekday = normalizeWeekday(value);
  if (weekday === null) return null;
  return weekday === 0 ? 7 : weekday;
}

/** Convert a weekday set to the convention used for newly inserted sessions. */
export function toClassSessionWeekdays(values: readonly unknown[] | null | undefined): number[] {
  return normalizeWeekdays(values)
    .map((weekday) => toClassSessionWeekday(weekday) as number)
    .sort((a, b) => a - b);
}

/**
 * Build values for querying legacy class-session rows. Sunday may be stored as
 * either 0 or 7, so queries must match both representations.
 */
export function getClassSessionWeekdayQueryValues(
  values: readonly unknown[] | null | undefined,
): number[] {
  return [...new Set(normalizeWeekdays(values).flatMap((weekday) =>
    weekday === 0 ? [0, 7] : [weekday],
  ))].sort((a, b) => a - b);
}
