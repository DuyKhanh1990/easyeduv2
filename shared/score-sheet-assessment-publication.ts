const SCORE_SHEET_ASSESSMENT_PUBLICATION_META_KEY = "__scoreSheetPublication";

export function isScoreSheetAssessmentStudentPublished(result: unknown): boolean {
  if (!result || typeof result !== "object" || Array.isArray(result)) return false;

  const metadata = (result as Record<string, unknown>)[SCORE_SHEET_ASSESSMENT_PUBLICATION_META_KEY];
  return !!metadata
    && typeof metadata === "object"
    && !Array.isArray(metadata)
    && (metadata as Record<string, unknown>).publishedToStudent === true;
}

export function getPublishedScoreSheetAssessmentIds(
  sessionAssignments: Array<{ assessmentId: string | null; published: boolean }>,
  attempts: Array<{ assessmentId: string; result: unknown }>,
): Set<string> {
  const publishedAssessmentIds = new Set<string>(
    sessionAssignments
      .filter((assignment) => assignment.published && assignment.assessmentId)
      .map((assignment) => assignment.assessmentId as string),
  );
  for (const attempt of attempts) {
    if (isScoreSheetAssessmentStudentPublished(attempt.result)) {
      publishedAssessmentIds.add(attempt.assessmentId);
    }
  }
  return publishedAssessmentIds;
}

export function getPublishedScoreTemplateIds(
  assessments: Array<{
    id: string;
    scoreSheetTemplateId: string;
    templateSnapshot: { scoreConversionTemplateId: string | null };
  }>,
  publishedAssessmentIds: ReadonlySet<string>,
): {
  scoreSheetTemplateIds: string[];
  scoreConversionTemplateIds: string[];
} {
  const publishedAssessments = assessments.filter((assessment) =>
    publishedAssessmentIds.has(assessment.id));
  return {
    scoreSheetTemplateIds: Array.from(new Set(
      publishedAssessments.map((assessment) => assessment.scoreSheetTemplateId),
    )),
    scoreConversionTemplateIds: Array.from(new Set(
      publishedAssessments
        .map((assessment) => assessment.templateSnapshot.scoreConversionTemplateId)
        .filter((templateId): templateId is string => Boolean(templateId)),
    )),
  };
}

export function withScoreSheetAssessmentStudentPublication(
  result: unknown,
  publishedToStudent: boolean,
): Record<string, unknown> {
  const resultObject = result && typeof result === "object" && !Array.isArray(result)
    ? result as Record<string, unknown>
    : {};
  const existingMetadata = resultObject[SCORE_SHEET_ASSESSMENT_PUBLICATION_META_KEY];
  const metadata = existingMetadata && typeof existingMetadata === "object" && !Array.isArray(existingMetadata)
    ? existingMetadata as Record<string, unknown>
    : {};

  return {
    ...resultObject,
    [SCORE_SHEET_ASSESSMENT_PUBLICATION_META_KEY]: {
      ...metadata,
      publishedToStudent,
    },
  };
}

export function hasScoreSheetAssessmentFeedback(
  notes: Record<string, Record<string, string>>,
  evaluationResponses: Record<string, string | boolean | null>,
): boolean {
  return Object.values(notes).some((sectionNotes) =>
    Object.values(sectionNotes).some((note) => note.trim().length > 0),
  ) || Object.values(evaluationResponses).some((response) =>
    response === true || (typeof response === "string" && response.trim().length > 0),
  );
}

export { SCORE_SHEET_ASSESSMENT_PUBLICATION_META_KEY };
