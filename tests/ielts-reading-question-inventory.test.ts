import { describe, expect, it } from "vitest";
import { getIELTSReadingQuestionInventory } from "../server/lib/ielts-reading-question-inventory";

describe("getIELTSReadingQuestionInventory", () => {
  it("merges passage totals and task ranges into the unique printed question numbers", () => {
    const sourceText = [
      "You should spend about 20 minutes on Questions 1-13.",
      "Question 1 - 5",
      "Questions 6 – 9",
      "Questions 10-13",
      "Questions 14-26",
      "Questions 14 - 16",
      "Questions 17-19",
      "Question 20 - 24",
      "Questions 25-26",
      "Questions 27 - 32",
      "Questions 33 - 40",
    ].join("\n");

    expect(getIELTSReadingQuestionInventory(sourceText)).toEqual(
      Array.from({ length: 40 }, (_, index) => index + 1),
    );
  });

  it("keeps genuinely disjoint ranges separate and rejects invalid ranges", () => {
    const sourceText = "Questions 4-5; Questions 9–10; Questions 12-11; Questions 2-999";

    expect(getIELTSReadingQuestionInventory(sourceText)).toEqual([4, 5, 9, 10]);
  });

  it("returns null when the PDF text has no printed ranges", () => {
    expect(getIELTSReadingQuestionInventory("Reading passage without question ranges")).toBeNull();
  });
});
