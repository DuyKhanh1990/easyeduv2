import { describe, expect, it } from "vitest";
import { isExclusiveChoiceSlotCorrect } from "../client/src/lib/exclusive-choice-scoring";

describe("isExclusiveChoiceSlotCorrect", () => {
  const accepted = ["B", "D"];

  it("accepts the two shared-bank answers in either order", () => {
    expect(isExclusiveChoiceSlotCorrect("D", accepted, [])).toBe(true);
    expect(isExclusiveChoiceSlotCorrect("B", accepted, ["D"])).toBe(true);
  });

  it("does not award the same correct choice twice", () => {
    expect(isExclusiveChoiceSlotCorrect("B", accepted, ["B"])).toBe(false);
  });

  it("rejects a choice outside the answer key", () => {
    expect(isExclusiveChoiceSlotCorrect("C", accepted, ["B"])).toBe(false);
  });
});
