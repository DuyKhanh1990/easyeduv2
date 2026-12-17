export type WeekdayLabelStyle = "short" | "long" | "full";

const SHORT_WEEKDAY_LABELS: Record<number, string> = {
  0: "CN",
  1: "T2",
  2: "T3",
  3: "T4",
  4: "T5",
  5: "T6",
  6: "T7",
  7: "CN",
};

const LONG_WEEKDAY_LABELS: Record<number, string> = {
  0: "Chủ nhật",
  1: "Thứ 2",
  2: "Thứ 3",
  3: "Thứ 4",
  4: "Thứ 5",
  5: "Thứ 6",
  6: "Thứ 7",
  7: "Chủ nhật",
};

const FULL_WEEKDAY_LABELS: Record<number, string> = {
  0: "Chủ Nhật",
  1: "Thứ Hai",
  2: "Thứ Ba",
  3: "Thứ Tư",
  4: "Thứ Năm",
  5: "Thứ Sáu",
  6: "Thứ Bảy",
  7: "Chủ Nhật",
};

/**
 * Supports both JavaScript weekdays (0–6) and class-session weekdays (1–7).
 * Both conventions use the same labels for 1–6; 0 and 7 are both Sunday.
 */
export function formatWeekdayLabel(
  value: unknown,
  style: WeekdayLabelStyle = "short",
): string {
  if (
    value === null ||
    value === undefined ||
    (typeof value !== "number" && typeof value !== "string")
  ) {
    return "";
  }
  if (typeof value === "string" && value.trim() === "") return "";
  const weekday = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(weekday) || weekday < 0 || weekday > 7) return "";
  const labels =
    style === "full"
      ? FULL_WEEKDAY_LABELS
      : style === "long"
        ? LONG_WEEKDAY_LABELS
        : SHORT_WEEKDAY_LABELS;
  return labels[weekday] ?? "";
}
