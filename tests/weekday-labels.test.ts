import { describe, expect, it } from "vitest";
import { formatWeekdayLabel } from "../shared/weekday-labels";

describe("formatWeekdayLabel", () => {
  it("formats JavaScript weekdays and class-session weekdays consistently", () => {
    expect([0, 1, 2, 3, 4, 5, 6, 7].map((day) => formatWeekdayLabel(day))).toEqual([
      "CN", "T2", "T3", "T4", "T5", "T6", "T7", "CN",
    ]);
  });

  it("supports long labels and rejects invalid values", () => {
    expect(formatWeekdayLabel(7, "long")).toBe("Chủ nhật");
    expect(formatWeekdayLabel(0, "long")).toBe("Chủ nhật");
    expect(formatWeekdayLabel(7, "full")).toBe("Chủ Nhật");
    expect(formatWeekdayLabel(8)).toBe("");
    expect(formatWeekdayLabel(null)).toBe("");
    expect(formatWeekdayLabel("")).toBe("");
  });
});
