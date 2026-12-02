import { describe, expect, it } from "vitest";
import {
  groupTeacherSalaryRowsByLocation,
  resolveTeacherSalaryLocationIds,
} from "@shared/teacher-salary";

describe("resolveTeacherSalaryLocationIds", () => {
  it("keeps legacy tables scoped to their original primary center", () => {
    expect(resolveTeacherSalaryLocationIds([], "legacy-center")).toEqual(["legacy-center"]);
  });

  it("deduplicates configured centers and does not replace them with the legacy primary", () => {
    expect(resolveTeacherSalaryLocationIds(["center-a", "center-b", "center-a"], "center-a"))
      .toEqual(["center-a", "center-b"]);
  });

  it("keeps bulk payment rows grouped by their own center", () => {
    const rows = [
      { rowKey: "a1", locationId: "center-a" },
      { rowKey: "a2", locationId: "center-a" },
      { rowKey: "b1", locationId: "center-b" },
    ];
    expect(groupTeacherSalaryRowsByLocation(rows).map((group) => group.map((row) => row.rowKey)))
      .toEqual([["a1", "a2"], ["b1"]]);
  });
});
