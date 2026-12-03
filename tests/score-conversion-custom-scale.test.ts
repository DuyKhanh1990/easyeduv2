import { describe, expect, it } from "vitest";
import {
  normalizeLegacyCustomScoreConversionTemplate,
  scoreConversionTemplateInputSchema,
  scoreConversionTemplateSchema,
} from "@shared/score-conversion";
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
    expect(savedDraft.scaleConfigVersion).toBe(1);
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

  it("corrects legacy custom scales from their saved mapping values without mutating the source", () => {
    const legacy = scoreConversionTemplateSchema.parse({
      id: crypto.randomUUID(),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      typeKey: "custom",
      typeName: "IELTS WRITING",
      sections: [{
        id: crypto.randomUUID(),
        name: "TASK 1",
        rawMinScore: 1,
        rawMaxScore: 36,
        rawStep: 1,
        rawUnit: "điểm thô",
        convertedMinScore: 0,
        convertedMaxScore: 100,
        convertedStep: 1,
        convertedUnit: "điểm",
        mappings: [{
          id: crypto.randomUUID(),
          rawFrom: 22,
          rawTo: 24,
          internalScore: 7,
          convertedScore: 9,
        }],
      }],
      overallRule: {
        method: "average",
        formula: "",
        gradeBands: [],
        passThreshold: { enabled: false, minScore: 0, maxScore: 0, scoreSource: "overallConvertedScore" },
      },
    });

    const effective = normalizeLegacyCustomScoreConversionTemplate(legacy);

    expect(effective.sections[0].convertedMaxScore).toBe(9);
    expect(legacy.sections[0].convertedMaxScore).toBe(100);
    expect(effective.scaleConfigVersion).toBe(1);
  });

  it("does not rewrite a custom scale explicitly saved by the new editor", () => {
    const explicit = scoreConversionTemplateSchema.parse({
      id: crypto.randomUUID(),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      typeKey: "custom",
      typeName: "Custom 100-point scale",
      scaleConfigVersion: 1,
      sections: [{
        id: crypto.randomUUID(),
        name: "Section 1",
        rawMinScore: 1,
        rawMaxScore: 10,
        rawStep: 1,
        rawUnit: "raw",
        convertedMinScore: 0,
        convertedMaxScore: 100,
        convertedStep: 1,
        convertedUnit: "points",
        mappings: [{
          id: crypto.randomUUID(),
          rawFrom: 10,
          rawTo: 10,
          internalScore: 7,
          convertedScore: 9,
        }],
      }],
      overallRule: {
        method: "average",
        formula: "",
        gradeBands: [],
        passThreshold: { enabled: false, minScore: 0, maxScore: 0, scoreSource: "overallConvertedScore" },
      },
    });

    expect(normalizeLegacyCustomScoreConversionTemplate(explicit).sections[0].convertedMaxScore).toBe(100);
  });
});
