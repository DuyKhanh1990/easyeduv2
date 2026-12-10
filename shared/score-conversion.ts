import { z } from "zod";
import { validateScoreConversionFormula } from "./score-conversion-formula";

export const SCORE_CONVERSION_TYPE_KEYS = [
  "starters",
  "movers",
  "flyers",
  "ket",
  "pet",
  "toeic",
  "ielts",
  "custom",
] as const;

export const scoreConversionMappingSchema = z.object({
  id: z.string().uuid(),
  rawFrom: z.number().finite(),
  rawTo: z.number().finite(),
  internalScore: z.number().finite().default(0),
  convertedScore: z.number().finite(),
}).refine((mapping) => mapping.rawTo >= mapping.rawFrom, {
  message: "Điểm thô đến phải lớn hơn hoặc bằng điểm thô từ.",
  path: ["rawTo"],
});

export const scoreConversionSectionSchema = z.object({
  id: z.string().uuid(),
  name: z.string().trim().min(1).max(120),
  rawMinScore: z.number().finite(),
  rawMaxScore: z.number().finite(),
  rawStep: z.number().nonnegative(),
  rawUnit: z.string().trim().min(1).max(40),
  convertedMinScore: z.number().finite(),
  convertedMaxScore: z.number().finite(),
  convertedStep: z.number().positive(),
  convertedUnit: z.string().trim().min(1).max(40),
  mappings: z.array(scoreConversionMappingSchema).max(500),
}).superRefine((section, context) => {
  if (section.rawMaxScore < section.rawMinScore) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Điểm thô tối đa phải lớn hơn hoặc bằng điểm tối thiểu.",
      path: ["rawMaxScore"],
    });
  }
  if (section.convertedMaxScore < section.convertedMinScore) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Điểm quy đổi tối đa phải lớn hơn hoặc bằng điểm tối thiểu.",
      path: ["convertedMaxScore"],
    });
  }
  const orderedMappings = section.mappings
    .map((mapping, index) => ({ mapping, index }))
    .sort((a, b) => a.mapping.rawFrom - b.mapping.rawFrom);
  for (const { mapping, index } of orderedMappings) {
    if (mapping.rawFrom < section.rawMinScore || mapping.rawTo > section.rawMaxScore) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Khoảng điểm thô phải nằm trong giới hạn của phần thi.",
        path: ["mappings", index, "rawFrom"],
      });
    }
    if (mapping.convertedScore < section.convertedMinScore || mapping.convertedScore > section.convertedMaxScore) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Điểm quy đổi phải nằm trong giới hạn của phần thi.",
        path: ["mappings", index, "convertedScore"],
      });
    }
  }
  for (let index = 1; index < orderedMappings.length; index += 1) {
    if (orderedMappings[index].mapping.rawFrom < orderedMappings[index - 1].mapping.rawTo) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Các khoảng điểm thô không được chồng lấn.",
        path: ["mappings", orderedMappings[index].index, "rawFrom"],
      });
    }
  }
});

export const SCORE_CONVERSION_DEFAULT_GRADE_BAND_COLOR = "#475569";

export const scoreConversionGradeBandSchema = z.object({
  id: z.string().uuid(),
  label: z.string().trim().min(1).max(80),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default(SCORE_CONVERSION_DEFAULT_GRADE_BAND_COLOR),
  minScore: z.number().finite(),
  maxScore: z.number().finite(),
}).refine((band) => band.maxScore >= band.minScore, {
  message: "Điểm tối đa phải lớn hơn hoặc bằng điểm tối thiểu.",
  path: ["maxScore"],
});

export const scoreConversionPassThresholdSchema = z.object({
  enabled: z.boolean().default(false),
  minScore: z.number().finite().default(0),
  maxScore: z.number().finite().default(0),
  scoreSource: z.enum(["overallRawScore", "overallConvertedScore"]).default("overallConvertedScore"),
});

const scoreConversionRoundingBandSchema = z.object({
  fractionFrom: z.number().finite().min(0).max(0.999999),
  fractionTo: z.number().finite().min(0).max(0.999999),
  fractionTarget: z.number().finite().min(0).max(1),
});

const scoreConversionRoundingRuleInputSchema = z.union([
  z.object({
    mode: z.literal("none"),
  }),
  z.object({
    mode: z.literal("custom"),
    rules: z.array(scoreConversionRoundingBandSchema).min(1).max(20),
  }),
  // Accept previously saved single-range configurations and normalize them.
  z.object({
    mode: z.literal("custom"),
    fractionFrom: z.number().finite().min(0).max(0.999999),
    fractionTo: z.number().finite().min(0).max(0.999999),
    fractionTarget: z.number().finite().min(0).max(1),
  }),
]);

export const scoreConversionRoundingRuleSchema = scoreConversionRoundingRuleInputSchema.transform((rule) => {
  if (rule.mode === "none" || "rules" in rule) return rule;
  return {
    mode: "custom" as const,
    rules: [{
      fractionFrom: rule.fractionFrom,
      fractionTo: rule.fractionTo,
      fractionTarget: rule.fractionTarget,
    }],
  };
});

export const scoreConversionRuleSchema = z.object({
  method: z.enum(["sum", "average", "custom"]),
  formula: z.string().trim().max(1000).default(""),
  roundingRule: scoreConversionRoundingRuleSchema.default({ mode: "none" }),
  gradeBands: z.array(scoreConversionGradeBandSchema).max(20).default([]),
  passThreshold: scoreConversionPassThresholdSchema.default({
    enabled: false,
    minScore: 0,
    maxScore: 0,
    scoreSource: "overallConvertedScore",
  }),
}).superRefine((rule, context) => {
  if (rule.roundingRule.mode === "custom") {
    const orderedRoundingRules = rule.roundingRule.rules
      .map((roundingRule, index) => ({ roundingRule, index }))
      .sort((left, right) => left.roundingRule.fractionFrom - right.roundingRule.fractionFrom);
    orderedRoundingRules.forEach(({ roundingRule: band, index }) => {
      if (band.fractionTo < band.fractionFrom) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Mốc đến phải lớn hơn hoặc bằng mốc từ.",
          path: ["roundingRule", "rules", index, "fractionTo"],
        });
      }
    });
    for (let index = 1; index < orderedRoundingRules.length; index += 1) {
      const current = orderedRoundingRules[index];
      const previous = orderedRoundingRules[index - 1];
      if (current.roundingRule.fractionFrom <= previous.roundingRule.fractionTo + SCORE_RANGE_EPSILON) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Các khoảng làm tròn không được chồng lấn hoặc dùng chung mốc.",
          path: ["roundingRule", "rules", current.index, "fractionFrom"],
        });
      }
    }
  }
  if (rule.passThreshold.enabled && rule.passThreshold.maxScore < rule.passThreshold.minScore) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Điểm đến ngưỡng Đạt phải lớn hơn hoặc bằng điểm từ.",
      path: ["passThreshold", "maxScore"],
    });
  }
});

const legacyScoreConversionRuleSchema = z.object({
  method: z.enum(["sum", "average"]),
  minScore: z.number().finite(),
  maxScore: z.number().finite(),
  roundingStep: z.number().positive().nullable(),
  unit: z.string().trim().min(1).max(40),
  description: z.string().trim().max(1000),
  gradeBands: z.array(scoreConversionGradeBandSchema).max(20),
}).refine((rule) => rule.maxScore >= rule.minScore, {
  message: "Điểm tối đa phải lớn hơn hoặc bằng điểm tối thiểu.",
  path: ["maxScore"],
});

const scoreConversionTemplateBaseSchema = z.object({
  typeKey: z.enum(SCORE_CONVERSION_TYPE_KEYS),
  typeName: z.string().trim().min(1).max(100),
  scaleConfigVersion: z.literal(1).optional(),
  sections: z.array(scoreConversionSectionSchema).min(1).max(20),
  overallRule: scoreConversionRuleSchema,
});

function validateCustomRule(
  template: {
    sections: Array<{ name: string }>;
    overallRule: { method: string; formula: string };
  },
  context: z.RefinementCtx,
) {
  if (template.overallRule.method !== "custom") return;

  const formulaError = validateScoreConversionFormula(
    template.overallRule.formula,
    template.sections.map((section) => section.name),
  );
  if (formulaError) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: formulaError,
      path: ["overallRule", "formula"],
    });
  }
}

function validateNonOverlappingRanges(
  template: {
    sections: Array<{ mappings: Array<{ rawFrom: number; rawTo: number }> }>;
  },
  context: z.RefinementCtx,
) {
  template.sections.forEach((section, sectionIndex) => {
    const orderedMappings = section.mappings
      .map((mapping, index) => ({ mapping, index }))
      .sort((left, right) => left.mapping.rawFrom - right.mapping.rawFrom);
    for (let index = 1; index < orderedMappings.length; index += 1) {
      const current = orderedMappings[index];
      const previous = orderedMappings[index - 1];
      if (current.mapping.rawFrom <= previous.mapping.rawTo + SCORE_RANGE_EPSILON) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Các khoảng điểm thô không được chồng lấn hoặc dùng chung mốc.",
          path: ["sections", sectionIndex, "mappings", current.index, "rawFrom"],
        });
      }
    }
  });
}

export const scoreConversionTemplateInputSchema = scoreConversionTemplateBaseSchema.superRefine((template, context) => {
  validateCustomRule(template, context);
  validateNonOverlappingRanges(template, context);
});

export const scoreConversionTemplateSchema = scoreConversionTemplateBaseSchema.extend({
  id: z.string().uuid(),
  createdAt: z.string(),
  updatedAt: z.string(),
  createdByUserId: z.string().uuid().nullable().optional(),
}).superRefine(validateCustomRule);

export const legacyScoreConversionTemplateSchema = z.object({
  id: z.string().uuid(),
  name: z.string().trim().min(1).max(255),
  typeKey: z.enum(SCORE_CONVERSION_TYPE_KEYS),
  typeName: z.string().trim().min(1).max(100),
  sections: z.array(z.object({
    id: z.string().uuid(),
    name: z.string().trim().min(1).max(120),
    minScore: z.number().finite(),
    maxScore: z.number().finite(),
    step: z.number().positive(),
    unit: z.string().trim().min(1).max(40),
  })),
  overallRule: legacyScoreConversionRuleSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type ScoreConversionTemplateInput = z.infer<typeof scoreConversionTemplateInputSchema>;
export type ScoreConversionTemplate = z.infer<typeof scoreConversionTemplateSchema>;
export type ScoreConversionTypeKey = typeof SCORE_CONVERSION_TYPE_KEYS[number];

export function normalizeLegacyCustomScoreConversionTemplate(
  template: ScoreConversionTemplate,
): ScoreConversionTemplate {
  if (template.typeKey !== "custom" || template.scaleConfigVersion === 1) return template;

  return {
    ...template,
    scaleConfigVersion: 1,
    sections: template.sections.map((section) => {
      if (section.mappings.length === 0) return section;
      const mappedMaximum = Math.max(...section.mappings.map((mapping) => mapping.convertedScore));
      if (mappedMaximum <= section.convertedMinScore) return section;
      return { ...section, convertedMaxScore: mappedMaximum };
    }),
  };
}

const SCORE_RANGE_EPSILON = 1e-8;

export function getRawScoreIncrement(rawStep: number): number {
  if (rawStep > 0 && rawStep < 1) return rawStep;
  const scale = 1_000_000;
  let left = scale;
  let right = Math.round(Math.abs(rawStep) * scale);
  if (!Number.isSafeInteger(right)) return 1;
  while (right !== 0) {
    [left, right] = [right, left % right];
  }
  return left / scale;
}

function isSameScore(left: number, right: number): boolean {
  return Math.abs(left - right) <= SCORE_RANGE_EPSILON;
}

function getConfiguredRawScoreIncrement(
  section: ScoreConversionTemplate["sections"][number],
): number {
  const scores = [
    section.rawMinScore,
    section.rawMaxScore,
    ...section.mappings.flatMap((mapping) => [mapping.rawFrom, mapping.rawTo]),
  ];
  if (scores.every(Number.isInteger)) return 1;

  const scale = 1_000_000;
  const scaledScores = scores.map((score) => Math.round(score * scale));
  if (scaledScores.some((score) => !Number.isSafeInteger(score))) return 1;
  let increment = 0;
  for (const score of scaledScores) {
    let left = increment;
    let right = Math.abs(score);
    while (right !== 0) {
      [left, right] = [right, left % right];
    }
    increment = left;
  }
  return increment > 0 ? increment / scale : 1;
}

function getRawScoreCoverageIssue(
  section: ScoreConversionTemplate["sections"][number],
): string | null {
  if (section.mappings.length === 0) return "chưa có khoảng quy đổi";

  const mappings = [...section.mappings].sort(
    (left, right) => left.rawFrom - right.rawFrom || left.rawTo - right.rawTo,
  );
  // rawStep is only a convenience for generating rows; readiness is derived
  // from the actual score scale and configured mapping values.
  const rawScoreIncrement = getConfiguredRawScoreIncrement(section);
  const mayStartAtOne = isSameScore(section.rawMinScore, 0)
    && isSameScore(rawScoreIncrement, 1);
  const firstAllowedScore = mayStartAtOne ? 1 : section.rawMinScore;
  const startsAtConfiguredMinimum = isSameScore(mappings[0].rawFrom, section.rawMinScore);
  const startsAtOneWhenZeroIsOptional = mayStartAtOne
    && isSameScore(mappings[0].rawFrom, firstAllowedScore);
  if (!startsAtConfiguredMinimum && !startsAtOneWhenZeroIsOptional) {
    return mappings[0].rawFrom > section.rawMinScore
      ? `thiếu điểm đầu ${firstAllowedScore}–${mappings[0].rawFrom - rawScoreIncrement}`
      : `khoảng đầu nằm ngoài giới hạn (${mappings[0].rawFrom} < ${section.rawMinScore})`;
  }
  const lastMapping = mappings[mappings.length - 1];
  if (!isSameScore(lastMapping.rawTo, section.rawMaxScore)) {
    return lastMapping.rawTo < section.rawMaxScore
      ? `thiếu điểm cuối ${lastMapping.rawTo + rawScoreIncrement}–${section.rawMaxScore}`
      : `khoảng cuối nằm ngoài giới hạn (${lastMapping.rawTo} > ${section.rawMaxScore})`;
  }

  for (let index = 1; index < mappings.length; index += 1) {
    const previous = mappings[index - 1];
    const current = mappings[index];
    if (current.rawFrom <= previous.rawTo + SCORE_RANGE_EPSILON) {
      return isSameScore(current.rawFrom, previous.rawTo)
        ? `dùng chung mốc ${current.rawFrom}`
        : `chồng lấn quanh điểm ${current.rawFrom}–${previous.rawTo}`;
    }
    const expectedStart = previous.rawTo + rawScoreIncrement;
    if (!isSameScore(current.rawFrom, expectedStart)) {
      const missingEnd = current.rawFrom - rawScoreIncrement;
      return `hở khoảng ${expectedStart}–${missingEnd}`;
    }
  }
  return null;
}

export function hasFullRawScoreCoverageForEverySection(
  template: Pick<ScoreConversionTemplate, "sections">,
): boolean {
  return getRawScoreCoverageIssues(template).length === 0;
}

export function getRawScoreCoverageIssues(
  template: Pick<ScoreConversionTemplate, "sections">,
): Array<{ sectionName: string; issue: string }> {
  if (template.sections.length === 0) {
    return [{ sectionName: "Bảng điểm", issue: "không có phần thi" }];
  }
  return template.sections
    .map((section) => ({
      sectionName: section.name,
      issue: getRawScoreCoverageIssue(section),
    }))
    .filter((result): result is { sectionName: string; issue: string } => result.issue !== null);
}

export function parseScoreConversionTemplatesJson(value: string): ScoreConversionTemplate[] {
  const records = z.array(z.unknown()).parse(JSON.parse(value));
  return records.map((record) => {
    const current = scoreConversionTemplateSchema.safeParse(record);
    if (current.success) return current.data;

    const legacy = legacyScoreConversionTemplateSchema.parse(record);
    return scoreConversionTemplateSchema.parse({
      id: legacy.id,
      createdAt: legacy.createdAt,
      updatedAt: legacy.updatedAt,
      typeKey: legacy.typeKey,
      typeName: legacy.typeName,
      sections: legacy.sections.map((section) => {
        const isIeltsRawSection = legacy.typeKey === "ielts"
          && ["Listening", "Reading"].includes(section.name);
        return {
          id: section.id,
          name: section.name,
          rawMinScore: 0,
          rawMaxScore: isIeltsRawSection ? 40 : Math.max(0, section.maxScore),
          rawStep: section.step,
          rawUnit: isIeltsRawSection ? "câu đúng" : "điểm thô",
          convertedMinScore: section.minScore,
          convertedMaxScore: section.maxScore,
          convertedStep: section.step,
          convertedUnit: section.unit,
          mappings: [],
        };
      }),
      overallRule: legacy.overallRule,
    });
  });
}