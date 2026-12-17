import { describe, expect, it } from "vitest";
import { formatWeekdayLabel } from "../shared/weekday-labels";
import {
  getClassSessionWeekdayQueryValues,
  normalizeWeekday,
  normalizeWeekdays,
  toClassSessionWeekdays,
} from "../shared/weekday-conventions";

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

describe("weekday convention normalization", () => {
  it("treats 0 and 7 as the same Sunday without changing other weekdays", () => {
    expect(normalizeWeekdays([0, 2, 5, 7])).toEqual([0, 2, 5]);
    expect(normalizeWeekdays([7, 2, 5])).toEqual([0, 2, 5]);
    expect(normalizeWeekdays([1, 2, 3, 4, 5, 6])).toEqual([1, 2, 3, 4, 5, 6]);
    expect(normalizeWeekday(8)).toBeNull();
  });

  it("matches legacy Sunday rows stored as either 0 or 7", () => {
    expect(getClassSessionWeekdayQueryValues([0, 2, 5])).toEqual([0, 2, 5, 7]);
    expect(getClassSessionWeekdayQueryValues([7, 2, 5])).toEqual([0, 2, 5, 7]);
  });

  it("preserves the current storage convention for newly created sessions", () => {
    expect(toClassSessionWeekdays([0, 2, 5, 7])).toEqual([2, 5, 7]);
  });
});
