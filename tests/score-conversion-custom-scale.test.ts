import { describe, expect, it } from "vitest";
import { scoreConversionTemplateInputSchema } from "@shared/score-conversion";
import {
  createDefaultDraft,
  prepareScoreConversionTemplateForSave,
} from "../client/src/pages/education/score-conversion/score-conversion-presets";

describe("custom score conversion scales", () => {
  it("keeps the configured converted maximum instead of widening it to the old default", () => {
    const draft = createDefaultDraft("custom");
    draft.typeName = "IELTS WRITING";
    draft.sections[0] = {
      ...draft.sections[0],
      convertedMinScore: 0,
      convertedMaxScore: 9,
      convertedStep: 0.5,
      convertedUnit: "band",
      mappings: [{
        id: crypto.randomUUID(),
        rawFrom: 22,
        rawTo: 24,
        internalScore: 7,
        convertedScore: 7,
      }],
    };

    const savedDraft = prepareScoreConversionTemplateForSave(draft);

    expect(savedDraft.sections[0].convertedMaxScore).toBe(9);
    expect(savedDraft.sections[0].convertedUnit).toBe("band");
    expect(scoreConversionTemplateInputSchema.safeParse(savedDraft).success).toBe(true);
  });

  it("rejects mapping values outside the configured converted scale", () => {
    const draft = createDefaultDraft("custom");
    draft.typeName = "IELTS WRITING";
    draft.sections[0] = {
      ...draft.sections[0],
      convertedMaxScore: 9,
      mappings: [{
        id: crypto.randomUUID(),
        rawFrom: 22,
        rawTo: 24,
        internalScore: 7,
        convertedScore: 10,
      }],
    };

    expect(scoreConversionTemplateInputSchema.safeParse(
      prepareScoreConversionTemplateForSave(draft),
    ).success).toBe(false);
  });
});
