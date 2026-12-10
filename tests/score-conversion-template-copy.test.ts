import { describe, expect, it } from "vitest";
import type { ScoreConversionTemplate } from "@shared/score-conversion";
import { createScoreConversionTemplateCopy } from "../client/src/pages/education/score-conversion/score-conversion-presets";

const sourceTemplate: ScoreConversionTemplate = {
  id: "00000000-0000-4000-8000-000000000001",
  typeKey: "ket",
  typeName: "KET",
  sections: [{
    id: "00000000-0000-4000-8000-000000000002",
    name: "Reading",
    rawMinScore: 0,
    rawMaxScore: 2,
    rawStep: 0,
    rawUnit: "điểm thô",
    convertedMinScore: 100,
    convertedMaxScore: 150,
    convertedStep: 1,
    convertedUnit: "điểm",
    mappings: [{
      id: "00000000-0000-4000-8000-000000000003",
      rawFrom: 1,
      rawTo: 1,
      internalScore: 1,
      convertedScore: 120,
    }],
  }],
  overallRule: {
    method: "average",
    formula: "",
    roundingRule: {
      mode: "custom",
      rules: [
        { fractionFrom: 0.1, fractionTo: 0.4, fractionTarget: 0 },
        { fractionFrom: 0.5, fractionTo: 0.9, fractionTarget: 1 },
      ],
    },
    gradeBands: [{
      id: "00000000-0000-4000-8000-000000000004",
      label: "Đạt",
      color: "#2563EB",
      minScore: 100,
      maxScore: 150,
    }],
    passThreshold: {
      enabled: true,
      minScore: 100,
      maxScore: 150,
      scoreSource: "overallConvertedScore",
    },
  },
  createdAt: "2026-12-02T00:00:00.000Z",
  updatedAt: "2026-12-02T00:00:00.000Z",
  createdByUserId: null,
};

describe("createScoreConversionTemplateCopy", () => {
  it("creates a separate custom draft and preserves all mapping values", () => {
    const copy = createScoreConversionTemplateCopy(sourceTemplate, [sourceTemplate]);

    expect(copy.typeKey).toBe("custom");
    expect(copy.typeName).toBe("KET (Bản sao)");
    expect(copy.id).not.toBe(sourceTemplate.id);
    expect(copy.sections[0].id).not.toBe(sourceTemplate.sections[0].id);
    expect(copy.sections[0].mappings[0].id).not.toBe(sourceTemplate.sections[0].mappings[0].id);
    expect(copy.sections[0].mappings[0]).toMatchObject({
      rawFrom: 1,
      rawTo: 1,
      internalScore: 1,
      convertedScore: 120,
    });
    expect(copy.overallRule.gradeBands[0].id).not.toBe(sourceTemplate.overallRule.gradeBands[0].id);
    expect(copy.overallRule.passThreshold).toEqual(sourceTemplate.overallRule.passThreshold);
    expect(copy.overallRule.roundingRule).toEqual(sourceTemplate.overallRule.roundingRule);
  });

  it("chooses a unique custom type name on later copies", () => {
    const existingCopy = createScoreConversionTemplateCopy(sourceTemplate, [sourceTemplate]);
    const secondCopy = createScoreConversionTemplateCopy(sourceTemplate, [sourceTemplate, existingCopy]);

    expect(secondCopy.typeName).toBe("KET (Bản sao 2)");
  });
});
