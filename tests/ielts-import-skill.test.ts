import { describe, expect, it } from "vitest";
import { IELTS_IMPORT_SKILLS, isIELTSImportSkill } from "../shared/ielts-import";

describe("IELTS import skill selection", () => {
  it("accepts all four IELTS skills", () => {
    for (const skill of IELTS_IMPORT_SKILLS) {
      expect(isIELTSImportSkill(skill)).toBe(true);
    }
  });

  it("rejects missing or unsupported skills", () => {
    expect(isIELTSImportSkill("")).toBe(false);
    expect(isIELTSImportSkill("grammar")).toBe(false);
    expect(isIELTSImportSkill(undefined)).toBe(false);
  });
});
