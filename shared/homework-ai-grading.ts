import { z } from "zod";

export const homeworkRubricCriterionSchema = z.object({
  id: z.string().min(1).max(100),
  name: z.string().min(1).max(160),
  description: z.string().max(1200).default(""),
  maxScore: z.number().finite().positive().max(1000),
});

export const homeworkRubricSchema = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2000).default(""),
  maxScore: z.number().finite().positive().max(1000),
  criteria: z.array(homeworkRubricCriterionSchema).min(1).max(20),
}).superRefine((rubric, ctx) => {
  const sum = rubric.criteria.reduce((total, criterion) => total + criterion.maxScore, 0);
  if (Math.abs(sum - rubric.maxScore) > 0.01) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["maxScore"],
      message: "Tổng điểm tối đa của các tiêu chí phải bằng thang điểm của rubric.",
    });
  }
  const ids = rubric.criteria.map((criterion) => criterion.id);
  if (new Set(ids).size !== ids.length) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["criteria"],
      message: "Mã tiêu chí không được trùng.",
    });
  }
});

export const homeworkEvidenceSchema = z.object({
  quote: z.string().max(1000).default(""),
  paragraphIndex: z.number().int().positive().nullable().default(null),
  explanation: z.string().max(1200).default(""),
  verified: z.boolean().default(false),
});

export const homeworkIssueSchema = z.object({
  quote: z.string().max(1000).default(""),
  paragraphIndex: z.number().int().positive().nullable().default(null),
  issue: z.string().min(1).max(1200),
  deductionReason: z.string().max(1200).default(""),
  suggestedCorrection: z.string().max(1200).default(""),
  verified: z.boolean().default(false),
});

export const homeworkCriterionResultSchema = z.object({
  criterionId: z.string().min(1).max(100),
  criterionName: z.string().min(1).max(160),
  score: z.number().finite().min(0).max(1000),
  maxScore: z.number().finite().positive().max(1000),
  feedback: z.string().max(2000).default(""),
  evidence: z.array(homeworkEvidenceSchema).max(20).default([]),
  issues: z.array(homeworkIssueSchema).max(30).default([]),
});

export const homeworkVideoDimensionSchema = z.object({
  id: z.enum(["content", "grammar", "vocabulary", "task_completion"]),
  label: z.string().min(1).max(120),
  score: z.number().finite().min(0).max(10),
  maxScore: z.literal(10).default(10),
  feedback: z.string().max(2000).default(""),
  evidence: z.array(homeworkEvidenceSchema).max(20).default([]),
  issues: z.array(homeworkIssueSchema).max(30).default([]),
});

export const homeworkVideoAnalysisSchema = z.object({
  transcriptAdequate: z.boolean(),
  adequacyReason: z.string().max(1200).default(""),
  transcriptionConfidence: z.literal("unavailable").default("unavailable"),
  warnings: z.array(z.string().max(500)).max(20).default([]),
  dimensions: z.array(homeworkVideoDimensionSchema).max(4).default([]),
}).superRefine((analysis, ctx) => {
  const ids = analysis.dimensions.map((dimension) => dimension.id);
  const required = ["content", "grammar", "vocabulary", "task_completion"];
  if (analysis.transcriptAdequate &&
    (new Set(ids).size !== required.length || required.some((id) => !ids.includes(id as typeof ids[number])))) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["dimensions"],
      message: "Video cần đủ bốn điểm thành phần riêng biệt.",
    });
  }
});

const homeworkAISourceResultSchema = z.object({
  sourceKey: z.string().min(1).max(300),
  sourceType: z.enum(["text", "video"]),
  label: z.string().min(1).max(300),
  sourceFingerprint: z.string().length(64),
  scoreOutOfTen: z.number().finite().min(0).max(10),
  provider: z.string().max(20).optional(),
  model: z.string().max(120).optional(),
  aiResult: z.record(z.string(), z.unknown()),
});

export const homeworkAIResultSchema = z.object({
  suggestedTotalScore: z.number().finite().min(0).max(1000),
  maxScore: z.number().finite().positive().max(1000),
  criteria: z.array(homeworkCriterionResultSchema).min(1).max(20),
  overallFeedback: z.string().max(4000).default(""),
  strengths: z.array(z.string().max(1200)).max(20).default([]),
  weaknesses: z.array(z.string().max(1200)).max(20).default([]),
  improvementSuggestions: z.array(z.string().max(1200)).max(20).default([]),
  videoAnalysis: homeworkVideoAnalysisSchema.optional(),
  sourceResults: z.array(homeworkAISourceResultSchema).min(1).max(21).optional(),
});

export const homeworkTeacherRevisionSchema = z.object({
  totalScore: z.number().finite().min(0).max(1000),
  maxScore: z.number().finite().positive().max(1000),
  criteria: z.array(homeworkCriterionResultSchema).min(1).max(20),
  overallFeedback: z.string().max(4000).default(""),
  strengths: z.array(z.string().max(1200)).max(20).default([]),
  weaknesses: z.array(z.string().max(1200)).max(20).default([]),
  improvementSuggestions: z.array(z.string().max(1200)).max(20).default([]),
}).superRefine((result, ctx) => {
  if (result.totalScore > result.maxScore) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["totalScore"],
      message: "Điểm tổng không được vượt quá điểm tối đa.",
    });
  }
  const criteriaTotal = result.criteria.reduce((total, criterion) => total + criterion.score, 0);
  const criteriaMax = result.criteria.reduce((total, criterion) => total + criterion.maxScore, 0);
  if (Math.abs(criteriaTotal - result.totalScore) > 0.02) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["totalScore"],
      message: "Điểm tổng phải bằng tổng điểm các tiêu chí.",
    });
  }
  if (Math.abs(criteriaMax - result.maxScore) > 0.02) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["maxScore"],
      message: "Tổng điểm tối đa tiêu chí không khớp thang điểm.",
    });
  }
});

export type HomeworkRubricCriterion = z.infer<typeof homeworkRubricCriterionSchema>;
export type HomeworkRubricInput = z.infer<typeof homeworkRubricSchema>;
export type HomeworkEvidence = z.infer<typeof homeworkEvidenceSchema>;
export type HomeworkIssue = z.infer<typeof homeworkIssueSchema>;
export type HomeworkCriterionResult = z.infer<typeof homeworkCriterionResultSchema>;
export type HomeworkAIResult = z.infer<typeof homeworkAIResultSchema>;
export type HomeworkAISourceResult = z.infer<typeof homeworkAISourceResultSchema>;
export type HomeworkVideoDimension = z.infer<typeof homeworkVideoDimensionSchema>;
export type HomeworkVideoAnalysis = z.infer<typeof homeworkVideoAnalysisSchema>;
export type HomeworkTeacherRevision = z.infer<typeof homeworkTeacherRevisionSchema>;
