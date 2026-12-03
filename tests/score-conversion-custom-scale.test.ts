import { describe, expect, it } from "vitest";
import {
  normalizeLegacyScoreSheetAssessment,
  scoreSheetAssessmentSchema,
} from "@shared/score-sheet-assessment";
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

  it("normalizes legacy conversion snapshots on an assessment without mutating stored data", () => {
    const now = new Date().toISOString();
    const conversionTemplateId = crypto.randomUUID();
    const sectionId = crypto.randomUUID();
    const scoreSheetTemplateId = crypto.randomUUID();
    const conversionTemplate = scoreConversionTemplateSchema.parse({
      id: conversionTemplateId,
      createdAt: now,
      updatedAt: now,
      typeKey: "custom",
      typeName: "IELTS WRITING",
      sections: [{
        id: sectionId,
        name: "TASK 1",
        rawMinScore: 0,
        rawMaxScore: 36,
        rawStep: 1,
        rawUnit: "điểm thô",
        convertedMinScore: 0,
        convertedMaxScore: 100,
        convertedStep: 0.5,
        convertedUnit: "band",
        mappings: [{
          id: crypto.randomUUID(),
          rawFrom: 22,
          rawTo: 24,
          internalScore: 7,
          convertedScore: 7,
        }],
      }],
      overallRule: {
        method: "average",
        formula: "",
        gradeBands: [],
        passThreshold: { enabled: false, minScore: 0, maxScore: 0, scoreSource: "overallConvertedScore" },
      },
    });
    const assessment = scoreSheetAssessmentSchema.parse({
      id: crypto.randomUUID(),
      code: "IELTS-WRITING-TEST",
      name: "IELTS Writing",
      scoreSheetTemplateId,
      creationMode: "session",
      manualSelectionMode: null,
      manualClassId: null,
      manualStudentIds: [],
      excludedManualStudentIds: [],
      scoreDeadlineAt: null,
      attemptCount: 1,
      scoringPolicy: "latest",
      templateSnapshot: {
        id: scoreSheetTemplateId,
        createdAt: now,
        updatedAt: now,
        code: "IELTS-WRITING",
        name: "IELTS Writing",
        scoreConversionTemplateId: conversionTemplateId,
        skills: [{
          id: sectionId,
          name: "TASK 1",
          sectionId,
          parts: [],
          partFormula: { method: "sum", formula: "" },
          rawMaxScore: 36,
        }],
        overallRule: { method: "average", formula: "" },
        evaluationCriteriaIds: [],
        attemptCount: 1,
        scoringPolicy: "latest",
      },
      conversionTemplateSnapshot: conversionTemplate,
      createdAt: now,
      updatedAt: now,
    });

    const effective = normalizeLegacyScoreSheetAssessment(assessment);

    expect(effective.conversionTemplateSnapshot?.sections[0].convertedMaxScore).toBe(7);
    expect(effective.conversionTemplateSnapshot?.scaleConfigVersion).toBe(1);
    expect(assessment.conversionTemplateSnapshot?.sections[0].convertedMaxScore).toBe(100);
  });
});
