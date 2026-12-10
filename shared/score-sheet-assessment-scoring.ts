import { z } from "zod";
import {
  SCORE_CONVERSION_DEFAULT_GRADE_BAND_COLOR,
  scoreConversionTemplateSchema,
  type ScoreConversionTemplate,
} from "./score-conversion";
import { evaluateScoreConversionFormula } from "./score-conversion-formula";
import {
  scoreSheetTemplateSchema,
  type ScoreSheetTemplate,
} from "./score-sheet-template";

const nullableScoreSchema = z.number().finite().nonnegative().nullable();

export const scoreSheetAssessmentEvaluationResponsesSchema = z.record(
  z.string(),
  z.union([z.string().max(1000), z.boolean(), z.null()]),
).default({}).refine(
  (responses) => Object.keys(responses).length <= 500,
  "Quá nhiều câu trả lời tiêu chí đánh giá.",
);

export const scoreSheetAssessmentAttemptValuesSchema = z.object({
  partScores: z.record(
    z.string(),
    z.record(z.string(), nullableScoreSchema),
  ).default({}),
  skillScores: z.record(z.string(), nullableScoreSchema).default({}),
  notes: z.record(
    z.string(),
    z.record(z.string(), z.string().max(1000)),
  ).default({}),
  evaluationResponses: scoreSheetAssessmentEvaluationResponsesSchema,
  gradeBandOverrideId: z.string().uuid().nullable().default(null),
  passStatusOverride: z.enum(["passed", "failed"]).nullable().default(null),
}).strict();

export const scoreSheetAssessmentAttemptResultSchema = z.object({
  version: z.literal(1),
  skills: z.array(z.object({
    skillId: z.string(),
    sectionId: z.string().uuid().nullable(),
    name: z.string(),
    rawScore: nullableScoreSchema,
    internalScore: z.number().finite().nullable(),
    convertedScore: z.number().finite().nullable(),
    mappingStatus: z.enum(["not_applicable", "available", "no_mapping"]),
  })),
  overallRawScore: z.number().finite().nullable(),
  overallConvertedScore: z.number().finite().nullable(),
  gradeBand: z.object({
    id: z.string().uuid(),
    label: z.string(),
    color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default(SCORE_CONVERSION_DEFAULT_GRADE_BAND_COLOR),
    minScore: z.number().finite(),
    maxScore: z.number().finite(),
  }).nullable(),
  gradeBandOverrideId: z.string().uuid().nullable().default(null),
  passStatus: z.enum(["passed", "failed"]).nullable().default(null),
  passStatusOverride: z.enum(["passed", "failed"]).nullable().default(null),
  inputComplete: z.boolean(),
  conversionComplete: z.boolean(),
});

export type ScoreSheetAssessmentAttemptValues = z.infer<typeof scoreSheetAssessmentAttemptValuesSchema>;
export type ScoreSheetAssessmentEvaluationResponses = z.infer<typeof scoreSheetAssessmentEvaluationResponsesSchema>;
export type ScoreSheetAssessmentAttemptResult = z.infer<typeof scoreSheetAssessmentAttemptResultSchema>;

export function selectScoreSheetAssessmentAttemptSummary(
  attempts: Array<{ attemptNumber: number; result: unknown }>,
  scoringPolicy: "highest" | "latest",
  hasConversion: boolean,
): { attemptNumber: number; result: ScoreSheetAssessmentAttemptResult } | null {
  const parsed = attempts.map((attempt) => ({
    attemptNumber: attempt.attemptNumber,
    result: scoreSheetAssessmentAttemptResultSchema.parse(attempt.result),
  }));
  if (parsed.length === 0) return null;

  if (scoringPolicy === "latest") {
    return parsed.reduce((latest, current) =>
      current.attemptNumber > latest.attemptNumber ? current : latest,
    );
  }

  return parsed.reduce((highest, current) => {
    const highestScore = hasConversion
      ? highest.result.overallConvertedScore
      : highest.result.overallRawScore;
    const currentScore = hasConversion
      ? current.result.overallConvertedScore
      : current.result.overallRawScore;
    if (currentScore === null && highestScore !== null) return highest;
    if (currentScore !== null && highestScore === null) return current;
    if (currentScore !== null && highestScore !== null && currentScore !== highestScore) {
      return currentScore > highestScore ? current : highest;
    }
    return current.attemptNumber > highest.attemptNumber ? current : highest;
  });
}

type ScoreSheetSkill = ScoreSheetTemplate["skills"][number];

function getSkillId(skill: ScoreSheetSkill, index: number): string {
  const id = skill.id ?? skill.sectionId;
  if (!id) throw new Error(`Kỹ năng thứ ${index + 1} chưa có mã định danh.`);
  return id;
}

function getSkillRawMaxScore(
  skill: ScoreSheetSkill,
  conversionSectionsById: Map<string, ScoreConversionTemplate["sections"][number]>,
): number | null {
  const section = skill.sectionId ? conversionSectionsById.get(skill.sectionId) : undefined;
  if (section) {
    const configuredMaximum = skill.rawMaxScore > 0 ? skill.rawMaxScore : section.rawMaxScore;
    return Math.min(configuredMaximum, section.rawMaxScore);
  }
  return skill.rawMaxScore > 0 ? skill.rawMaxScore : null;
}

function aggregateScores(
  rule: { method: "sum" | "average" | "custom"; formula?: string },
  values: Array<{ name: string; score: number | null }>,
): number | null {
  if (values.length === 0 || values.some(({ score }) => score === null)) return null;
  const scores = values.map(({ score }) => score as number);

  if (rule.method === "sum") return roundScore(scores.reduce((total, score) => total + score, 0));
  if (rule.method === "average") {
    return roundScore(scores.reduce((total, score) => total + score, 0) / scores.length);
  }

  const scoreByName = new Map(values.map(({ name, score }) => [name, score as number]));
  return roundScore(evaluateScoreConversionFormula(rule.formula ?? "", scoreByName));
}

function roundScore(value: number): number {
  return Number(value.toFixed(2));
}

function applyOverallRoundingRule(
  value: number | null,
  rule: ScoreConversionTemplate["overallRule"]["roundingRule"],
): number | null {
  if (value === null || rule.mode === "none") return value;

  const roundedInput = roundScore(value);
  const absoluteValue = Math.abs(roundedInput);
  const integerPart = Math.floor(absoluteValue);
  const fraction = absoluteValue - integerPart;
  const epsilon = 1e-8;
  const matchedRule = rule.rules.find((band) =>
    fraction + epsilon >= band.fractionFrom
    && fraction - epsilon <= band.fractionTo,
  );
  if (!matchedRule) return roundedInput;

  const sign = roundedInput < 0 ? -1 : 1;
  return roundScore(sign * (integerPart + matchedRule.fractionTarget));
}

function findConversionMapping(
  section: ScoreConversionTemplate["sections"][number],
  rawScore: number,
) {
  const mappings = [...section.mappings].sort((a, b) => a.rawFrom - b.rawFrom || a.rawTo - b.rawTo);
  if (mappings.length === 0) return null;

  return mappings.find((mapping, index) => {
    if (mapping.rawFrom === mapping.rawTo) return rawScore === mapping.rawFrom;
    const nextMapping = mappings[index + 1];
    const includesUpperBound = index === mappings.length - 1
      || Boolean(nextMapping && nextMapping.rawFrom > mapping.rawTo);
    return rawScore >= mapping.rawFrom
      && (rawScore < mapping.rawTo
        || (includesUpperBound && rawScore === mapping.rawTo));
  }) ?? null;
}

function validateAttemptValues(
  template: ScoreSheetTemplate,
  conversionTemplate: ScoreConversionTemplate | null,
  values: ScoreSheetAssessmentAttemptValues,
): void {
  const skillIds = new Set<string>();
  const skillsById = new Map<string, ScoreSheetSkill>();
  const conversionSectionsById = new Map(
    (conversionTemplate?.sections ?? []).map((section) => [section.id, section]),
  );

  template.skills.forEach((skill, index) => {
    const skillId = getSkillId(skill, index);
    if (skillIds.has(skillId)) throw new Error("Mã kỹ năng bị trùng trong bảng điểm.");
    skillIds.add(skillId);
    skillsById.set(skillId, skill);
  });

  for (const [skillId, partScores] of Object.entries(values.partScores)) {
    const skill = skillsById.get(skillId);
    if (!skill) throw new Error("Dữ liệu điểm có kỹ năng không thuộc bảng điểm này.");
    if (skill.parts.length === 0) throw new Error(`Kỹ năng “${skill.name || "không tên"}” không có phần điểm con.`);

    const allowedPartIds = new Set(skill.parts.map((part) => part.id));
    for (const [partId, score] of Object.entries(partScores)) {
      const part = skill.parts.find((item) => item.id === partId);
      if (!allowedPartIds.has(partId) || !part) {
        throw new Error("Dữ liệu điểm có phần thi không thuộc kỹ năng này.");
      }
      if (score !== null && score > part.rawMaxScore) {
        throw new Error(`Điểm của “${part.name}” không được vượt quá ${part.rawMaxScore}.`);
      }
    }
  }

  for (const [skillId, score] of Object.entries(values.skillScores)) {
    const skill = skillsById.get(skillId);
    if (!skill) throw new Error("Dữ liệu điểm có kỹ năng không thuộc bảng điểm này.");
    if (skill.parts.length > 0) {
      throw new Error(`Kỹ năng “${skill.name || "không tên"}” cần nhập điểm theo từng phần.`);
    }
    const rawMaxScore = getSkillRawMaxScore(skill, conversionSectionsById);
    if (score !== null && rawMaxScore !== null && score > rawMaxScore) {
      throw new Error(`Điểm của “${skill.name || "kỹ năng"}” không được vượt quá ${rawMaxScore}.`);
    }
  }

  for (const [skillId, partNotes] of Object.entries(values.notes)) {
    const skill = skillsById.get(skillId);
    if (!skill) throw new Error("Ghi chú có kỹ năng không thuộc bảng điểm này.");
    const allowedNoteIds = new Set(["_skill", ...skill.parts.map((part) => part.id)]);
    if (Object.keys(partNotes).some((partId) => !allowedNoteIds.has(partId))) {
      throw new Error("Ghi chú có phần thi không thuộc kỹ năng này.");
    }
  }

  const gradeBands = template.gradeBands ?? conversionTemplate?.overallRule.gradeBands ?? [];
  if (
    values.gradeBandOverrideId
    && !gradeBands.some((band) => band.id === values.gradeBandOverrideId)
  ) {
    throw new Error("Phân loại đã chọn không thuộc bảng điểm mẫu.");
  }
}

export function calculateScoreSheetAssessmentAttemptResult(args: {
  template: ScoreSheetTemplate;
  conversionTemplate: ScoreConversionTemplate | null;
  values: ScoreSheetAssessmentAttemptValues;
}): ScoreSheetAssessmentAttemptResult {
  const template = scoreSheetTemplateSchema.parse(args.template);
  const conversionTemplate = args.conversionTemplate
    ? scoreConversionTemplateSchema.parse(args.conversionTemplate)
    : null;
  const values = scoreSheetAssessmentAttemptValuesSchema.parse(args.values);
  validateAttemptValues(template, conversionTemplate, values);

  const conversionSectionsById = new Map(
    (conversionTemplate?.sections ?? []).map((section) => [section.id, section]),
  );
  const skillResults = template.skills.map((skill, index) => {
    const skillId = getSkillId(skill, index);
    let rawScore: number | null = null;

    if (skill.parts.length === 0) {
      rawScore = values.skillScores[skillId] ?? null;
    } else {
      const partScores = values.partScores[skillId] ?? {};
      const completeParts = skill.parts.every((part) =>
        typeof partScores[part.id] === "number",
      );
      if (completeParts) {
        const scores = skill.parts.map((part) => partScores[part.id] as number);
        if (skill.partFormula.method === "sum") {
          rawScore = roundScore(scores.reduce((total, score) => total + score, 0));
        } else if (skill.partFormula.method === "average") {
          rawScore = roundScore(scores.reduce((total, score) => total + score, 0) / scores.length);
        } else {
          const scoreByPartName = new Map(
            skill.parts.map((part) => [part.name, partScores[part.id] as number]),
          );
          rawScore = roundScore(evaluateScoreConversionFormula(
            skill.partFormula.formula,
            scoreByPartName,
          ));
        }
      }
    }

    const rawMaxScore = getSkillRawMaxScore(skill, conversionSectionsById);
    if (rawScore !== null && rawMaxScore !== null && rawScore > rawMaxScore) {
      throw new Error(`Điểm thô của “${skill.name || "kỹ năng"}” không được vượt quá ${rawMaxScore}.`);
    }

    const sectionId = skill.sectionId ?? null;
    if (!conversionTemplate || !sectionId) {
      return {
        skillId,
        sectionId,
        name: skill.name || conversionSectionsById.get(sectionId ?? "")?.name || "Kỹ năng",
        rawScore,
        internalScore: null,
        convertedScore: null,
        mappingStatus: "not_applicable" as const,
      };
    }

    const section = conversionSectionsById.get(sectionId);
    const mapping = section && rawScore !== null
      ? findConversionMapping(section, rawScore)
      : null;
    return {
      skillId,
      sectionId,
      name: skill.name || section?.name || "Kỹ năng",
      rawScore,
      internalScore: mapping?.internalScore ?? null,
      convertedScore: mapping?.convertedScore ?? null,
      mappingStatus: !section ? "no_mapping" as const
        : rawScore === null ? "not_applicable" as const
          : mapping ? "available" as const : "no_mapping" as const,
    };
  });

  const skillResultsById = new Map(skillResults.map((result) => [result.sectionId, result]));
  const overallRawScore = template.skills.length > 0
    ? aggregateScores(
      template.overallRule ?? { method: "sum", formula: "" },
      skillResults.map((result) => ({ name: result.name, score: result.rawScore })),
    )
    : null;

  const overallConvertedScore = conversionTemplate
    ? applyOverallRoundingRule(
      aggregateScores(
        conversionTemplate.overallRule,
        conversionTemplate.sections.map((section) => ({
          name: section.name,
          score: skillResultsById.get(section.id)?.convertedScore ?? null,
        })),
      ),
      conversionTemplate.overallRule.roundingRule,
    )
    : null;

  const gradeBands = template.gradeBands ?? conversionTemplate?.overallRule.gradeBands ?? [];
  const classificationScore = conversionTemplate ? overallConvertedScore : overallRawScore;
  const automaticGradeBand = classificationScore !== null
    ? gradeBands.find((band) =>
      classificationScore >= band.minScore && classificationScore <= band.maxScore,
    ) ?? null
    : null;
  const gradeBand = values.gradeBandOverrideId
    ? gradeBands.find((band) => band.id === values.gradeBandOverrideId) ?? null
    : automaticGradeBand;
  const passThreshold = template.passThreshold ?? conversionTemplate?.overallRule.passThreshold;
  const passScore = passThreshold?.scoreSource === "overallRawScore"
    ? overallRawScore
    : overallConvertedScore;
  const automaticPassStatus = passThreshold?.enabled && passScore !== null
    ? passScore >= passThreshold.minScore
      ? "passed"
      : "failed"
    : null;
  const passStatus = values.passStatusOverride ?? automaticPassStatus;
  const inputComplete = skillResults.length > 0
    && skillResults.every((result) => result.rawScore !== null);
  const conversionComplete = !conversionTemplate
    || (conversionTemplate.sections.length > 0
      && conversionTemplate.sections.every((section) =>
        skillResultsById.get(section.id)?.convertedScore !== null
        && skillResultsById.get(section.id)?.convertedScore !== undefined,
      ));

  return scoreSheetAssessmentAttemptResultSchema.parse({
    version: 1,
    skills: skillResults,
    overallRawScore,
    overallConvertedScore,
    gradeBand: gradeBand ? {
      id: gradeBand.id,
      label: gradeBand.label,
      color: gradeBand.color,
      minScore: gradeBand.minScore,
      maxScore: gradeBand.maxScore,
    } : null,
    gradeBandOverrideId: values.gradeBandOverrideId,
    passStatus,
    passStatusOverride: values.passStatusOverride,
    inputComplete,
    conversionComplete,
  });
}