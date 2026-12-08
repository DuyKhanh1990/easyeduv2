import { describe, expect, it } from "vitest";
import { detectIELTSImportPromptKind } from "../server/lib/ielts-import-classifier";

describe("detectIELTSImportPromptKind", () => {
  it("routes a Reading-only document to the Reading prompt", () => {
    expect(detectIELTSImportPromptKind(
      "Đề thi READING TEST 1\nREADING PASSAGE 1\nQuestions 1-13",
    )).toBe("reading");
  });

  it("keeps mixed or ambiguous documents on the general prompt", () => {
    expect(detectIELTSImportPromptKind(
      "READING PASSAGE 1\nIELTS Writing Task 1",
    )).toBe("general");
    expect(detectIELTSImportPromptKind("IELTS Listening Practice Test 1")).toBe("general");
    expect(detectIELTSImportPromptKind("Questions 1-10")).toBe("general");
  });
});
