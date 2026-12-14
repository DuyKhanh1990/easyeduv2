import type { Express, Request } from "express";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { createHash } from "node:crypto";
import { z } from "zod";
import { db, pool } from "../db";
import {
  departments,
  homeworkAiReviews,
  homeworkRubricProposals,
  homeworkRubrics,
  sessionContents,
  staff,
  staffAssignments,
  studentSessionContents,
  courseProgramContents,
} from "@shared/schema";
import {
  homeworkAIResultSchema,
  homeworkRubricSchema,
  homeworkTeacherRevisionSchema,
  type HomeworkAIResult,
  type HomeworkRubricInput,
  type HomeworkTeacherRevision,
  type HomeworkVideoAnalysis,
} from "@shared/homework-ai-grading";
import { getDecryptedApiKey, getGradingMode } from "./ai-settings.routes";
import { getAvailableProviders } from "./ai.routes";
import { hasMySpaceAssignmentsWritePermission } from "../lib/my-space-assignments-permissions";
import { sendHomeworkScoreNotification } from "../lib/attendance-notification";
import {
  buildOfficialHomeworkComment,
  getHomeworkAIModel,
  gradeHomeworkText,
  gradeHomeworkVideoTranscript,
  HOMEWORK_AI_PROMPT_VERSION,
  HOMEWORK_VIDEO_AI_PROMPT_VERSION,
  HOMEWORK_RUBRIC_PROMPT_VERSION,
  homeworkHtmlToPlainText,
  MAX_HOMEWORK_TEXT_CHARS,
  proposeHomeworkRubric,
  type HomeworkAssignmentContext,
  type HomeworkAnswerContext,
} from "../services/homework-ai-grading.service";
import {
  HOMEWORK_VIDEO_STT_PROVIDER_ORDER,
  transcribeHomeworkVideo,
  type HomeworkVideoAudioSegment,
  type HomeworkVideoSTTProviderConfig,
} from "../services/homework-video-transcription.service";
import { startHomeworkAIVideoWorker } from "../services/homework-ai-video.worker";

type Surface = "my-space" | "education";
type WriteAction = "create" | "edit";

interface StaffContext {
  userId: string;
  staffId: string;
}

interface SubmissionContext {
  answer: HomeworkAnswerContext;
  assignment: HomeworkAssignmentContext;
  rubricId: string | null;
  rubricSnapshot: unknown;
  gradingMaxScore: number | null;
  submissionAttachments: string[];
}

async function getConfiguredHomeworkVideoSTTProviders(): Promise<HomeworkVideoSTTProviderConfig[]> {
  const configuredKeys = await Promise.all(
    HOMEWORK_VIDEO_STT_PROVIDER_ORDER.map(async (provider) => ({
      provider,
      apiKey: await getDecryptedApiKey(provider),
    })),
  );
  return configuredKeys.flatMap(({ provider, apiKey }) => (
    apiKey?.trim() ? [{ provider, apiKey }] : []
  ));
}

const rubricIdSchema = z.object({ rubricId: z.string().uuid() });
const reviewStartSchema = z.object({
  regrade: z.boolean().optional().default(false),
  sourceType: z.enum(["text", "video"]).optional().default("text"),
  videoUrl: z.string().url().max(2048).optional(),
});
const proposalApprovalSchema = z.object({ saveAsTemplate: z.boolean().optional().default(false) });
const aiSuggestionConfirmationSchema = z.object({
  score: z.string().trim().min(1).max(20).optional(),
  gradingComment: z.string().max(30_000).optional(),
}).default({});

const rubricFromModelSchema = homeworkRubricSchema;

function isUniqueViolation(error: any): boolean {
  return error?.code === "23505";
}

function scoreText(score: number): string {
  return Number(score.toFixed(2)).toString();
}

function calculateInputFingerprint(
  assignment: HomeworkAssignmentContext,
  rubric: HomeworkRubricInput,
  answer: string,
): string {
  return createHash("sha256").update(JSON.stringify({
    promptVersion: HOMEWORK_AI_PROMPT_VERSION,
    assignment,
    rubric,
    answer,
  })).digest("hex");
}

function calculateVideoInputFingerprint(
  assignment: HomeworkAssignmentContext,
  rubric: HomeworkRubricInput,
  videoUrl: string,
): string {
  return createHash("sha256").update(JSON.stringify({
    promptVersion: HOMEWORK_VIDEO_AI_PROMPT_VERSION,
    sourceType: "video",
    assignment,
    rubric,
    videoUrl,
  })).digest("hex");
}

function calculateVideoSourceFingerprint(studentSessionContentId: string, videoUrl: string): string {
  return createHash("sha256").update(`${studentSessionContentId}:${videoUrl}`).digest("hex");
}

function calculateLegacyInputFingerprint(
  provider: string,
  assignment: HomeworkAssignmentContext,
  rubric: HomeworkRubricInput,
  answer: string,
): string {
  return createHash("sha256").update(JSON.stringify({
    promptVersion: HOMEWORK_AI_PROMPT_VERSION,
    provider,
    assignment,
    rubric,
    answer,
  })).digest("hex");
}

function reviewFingerprintMatches(
  review: { inputFingerprint: string; provider: string },
  assignment: HomeworkAssignmentContext,
  rubric: HomeworkRubricInput,
  answer: string,
): boolean {
  return review.inputFingerprint === calculateInputFingerprint(assignment, rubric, answer) ||
    review.inputFingerprint === calculateLegacyInputFingerprint(review.provider, assignment, rubric, answer);
}

export function safeProviderError(error: unknown): { code: string; message: string } {
  const source = error as any;
  if (source?.code === "AI_INVALID_RESULT") {
    return {
      code: "AI_INVALID_RESULT",
      message: "AI chưa trả về được gợi ý điểm và nhận xét. Hãy thử lại hoặc dùng nhà cung cấp AI khác.",
    };
  }
  if (Array.isArray(source?.homeworkProviderFailures) && source.homeworkProviderFailures.length > 0) {
    return {
      code: "AI_ALL_PROVIDERS_FAILED",
      message: "AI chưa tạo được gợi ý điểm và nhận xét. Hãy thử lại hoặc kiểm tra cấu hình nhà cung cấp AI.",
    };
  }
  const message = String(source?.message ?? error ?? "").toLowerCase();
  const status = Number(source?.status ?? source?.statusCode ?? source?.response?.status);
  const providerCode = String(source?.code ?? "").toLowerCase();
  if (status === 401 || status === 403 || /invalid_api_key|authentication_error|unauthorized/.test(providerCode)) {
    return {
      code: "AI_PROVIDER_AUTH",
      message: "Nhà cung cấp AI từ chối xác thực. Hãy kiểm tra API key trong Cài đặt AI.",
    };
  }
  if (status === 404 || /model_not_found|model_decommissioned/.test(providerCode) || message.includes("model not found")) {
    return {
      code: "AI_PROVIDER_MODEL",
      message: "Nhà cung cấp AI không tìm thấy model đang cấu hình. Hãy kiểm tra model/provider trong Cài đặt AI.",
    };
  }
  if (message.includes("timed out")) {
    return { code: "AI_TIMEOUT", message: "AI xử lý quá thời gian. Giáo viên có thể thử chấm lại." };
  }
  if (status === 429 || message.includes("429") || message.includes("quota") || message.includes("rate limit")) {
    return { code: "AI_RATE_LIMIT", message: "Nhà cung cấp AI đang quá tải hoặc hết hạn mức. Vui lòng thử lại sau." };
  }
  if (
    ["econnreset", "etimedout", "enotfound", "econnrefused", "fetch_error"].includes(providerCode) ||
    [408, 502, 503, 504].includes(status)
  ) {
    return { code: "AI_PROVIDER_CONNECTION", message: "Không kết nối được với nhà cung cấp AI. Hãy kiểm tra kết nối hoặc thử lại sau." };
  }
  if (message.includes("json") || message.includes("criteria") || message.includes("rubric")) {
    return { code: "AI_INVALID_RESULT", message: "AI trả về kết quả không đúng cấu trúc. Vui lòng chấm lại." };
  }
  return { code: "AI_PROVIDER_ERROR", message: "Không thể kết nối hoặc xử lý với nhà cung cấp AI. Vui lòng thử lại." };
}

async function getConfiguredProviders(preferredProvider?: string | null): Promise<string[]> {
  const [{ gradingProvider }, availableProviders] = await Promise.all([
    getGradingMode(),
    getAvailableProviders(),
  ]);
  const preferred = preferredProvider || gradingProvider;
  const ordered = preferred && availableProviders.includes(preferred)
    ? [preferred, ...availableProviders.filter((provider) => provider !== preferred)]
    : availableProviders;
  return [...new Set(ordered)];
}

async function runWithProviderFallback<T>(
  providers: string[],
  run: (provider: string) => Promise<T>,
): Promise<{ provider: string; result: T }> {
  const failures: Array<{ provider: string; code: string; message: string }> = [];
  for (const provider of providers) {
    try {
      return { provider, result: await run(provider) };
    } catch (error) {
      if (["AI_TRANSCRIPT_UNCLEAR", "AI_TRANSCRIPT_TOO_LONG"].includes(String((error as any)?.code ?? ""))) {
        throw error;
      }
      failures.push({ provider, ...safeProviderError(error) });
    }
  }
  const failure = new Error("Không có nhà cung cấp AI nào xử lý được yêu cầu.");
  (failure as any).homeworkProviderFailures = failures;
  throw failure;
}

async function authorizeStaff(
  req: Request,
  res: any,
  surface: Surface,
  action?: WriteAction,
): Promise<StaffContext | null> {
  const user = (req as any).user;
  if (!user?.id) {
    res.status(401).json({ message: "Unauthorized" });
    return null;
  }
  const [staffRecord] = await db
    .select({ id: staff.id })
    .from(staff)
    .where(eq(staff.userId, user.id))
    .limit(1);
  if (!staffRecord) {
    res.status(403).json({ message: "Tài khoản không phải nhân viên." });
    return null;
  }
  const [departmentAssignment] = await db
    .select({ id: staffAssignments.id })
    .from(staffAssignments)
    .innerJoin(departments, eq(staffAssignments.departmentId, departments.id))
    .where(and(
      eq(staffAssignments.staffId, staffRecord.id),
      eq(departments.name, "Phòng Đào tạo"),
      eq(departments.isSystem, true),
    ))
    .limit(1);
  if (!departmentAssignment) {
    res.status(403).json({ message: "Tài khoản không thuộc Phòng Đào tạo." });
    return null;
  }
  if (
    surface === "my-space" &&
    action &&
    !await hasMySpaceAssignmentsWritePermission(req, action)
  ) {
    res.status(403).json({ message: "Bạn không có quyền thực hiện thao tác này." });
    return null;
  }
  return { userId: user.id, staffId: staffRecord.id };
}

async function getSubmissionContext(studentSessionContentId: string): Promise<SubmissionContext | null> {
  const [row] = await db
    .select({
      studentSessionContentId: studentSessionContents.id,
      submissionStatus: studentSessionContents.status,
      submissionContent: studentSessionContents.submissionContent,
      submissionAttachments: studentSessionContents.submissionAttachments,
      score: studentSessionContents.score,
      gradingComment: studentSessionContents.gradingComment,
      customTitle: studentSessionContents.customTitle,
      customDescription: studentSessionContents.customDescription,
      contentType: sessionContents.contentType,
      sessionContentId: sessionContents.id,
      sessionTitle: sessionContents.title,
      sessionDescription: sessionContents.description,
      resourceUrl: sessionContents.resourceUrl,
      dueDate: sessionContents.dueDate,
      rubricId: sessionContents.gradingRubricId,
      rubricSnapshot: sessionContents.gradingRubricSnapshot,
      gradingMaxScore: sessionContents.gradingMaxScore,
      programTitle: courseProgramContents.title,
      programContent: courseProgramContents.content,
    })
    .from(studentSessionContents)
    .innerJoin(sessionContents, eq(studentSessionContents.sessionContentId, sessionContents.id))
    .leftJoin(courseProgramContents, sql`${sessionContents.resourceUrl} = ${courseProgramContents.id}::text`)
    .where(eq(studentSessionContents.id, studentSessionContentId))
    .limit(1);
  if (!row) return null;
  return {
    answer: {
      studentSessionContentId: row.studentSessionContentId,
      status: row.submissionStatus,
      submissionContent: row.submissionContent ?? "",
      score: row.score,
      gradingComment: row.gradingComment,
    },
    assignment: {
      sessionContentId: row.sessionContentId,
      title: row.customTitle || row.programTitle || row.sessionTitle,
      description: homeworkHtmlToPlainText(row.customDescription || row.programContent || row.sessionDescription || ""),
      dueDate: row.dueDate?.toISOString() ?? null,
    },
    rubricId: row.rubricId,
    rubricSnapshot: row.rubricSnapshot,
    gradingMaxScore: row.gradingMaxScore == null ? null : Number(row.gradingMaxScore),
    submissionAttachments: Array.isArray(row.submissionAttachments)
      ? row.submissionAttachments.flatMap((attachment: any) => {
        const url = typeof attachment === "string" ? attachment : attachment?.url;
        return typeof url === "string" ? [url] : [];
      })
      : [],
  };
}

function getHomeworkVideoName(videoUrl: string): string {
  try {
    return decodeURIComponent(new URL(videoUrl).pathname.split("/").pop() || "video");
  } catch {
    return videoUrl.split("/").pop() || "video";
  }
}

function isHomeworkVideoAttachment(videoUrl: string): boolean {
  return /\.(mp4|m4v|mov|mkv|webm|avi)$/i.test(videoUrl.split(/[?#]/, 1)[0]);
}

function getEffectiveRubric(context: SubmissionContext): HomeworkRubricInput {
  const saved = homeworkRubricSchema.safeParse(context.rubricSnapshot);
  if (saved.success) return saved.data;

  const maxScore = context.gradingMaxScore && context.gradingMaxScore > 0
    ? context.gradingMaxScore
    : 10;
  return homeworkRubricSchema.parse({
    title: "Đánh giá tổng thể",
    description: "Đánh giá mức độ đáp ứng đề bài, nội dung, tính chính xác và cách trình bày.",
    maxScore,
    criteria: [{
      id: "overall",
      name: "Mức độ hoàn thành bài",
      description: "Đánh giá tổng thể dựa trên đề bài và chất lượng bài làm.",
      maxScore,
    }],
  });
}

async function requireHomeworkAssignment(
  studentSessionContentId: string,
  res: any,
): Promise<SubmissionContext | null> {
  const context = await getSubmissionContext(studentSessionContentId);
  if (!context) {
    res.status(404).json({ message: "Không tìm thấy bài nộp." });
    return null;
  }
  if (context.answer.status !== "submitted") {
    res.status(409).json({ message: "Học viên chưa nộp bài này." });
    return null;
  }
  const [contentType] = await db
    .select({ contentType: sessionContents.contentType })
    .from(sessionContents)
    .where(eq(sessionContents.id, context.assignment.sessionContentId))
    .limit(1);
  if (!contentType || !["homework", "Bài tập về nhà"].includes(contentType.contentType)) {
    res.status(400).json({ message: "Chỉ hỗ trợ bài tập về nhà." });
    return null;
  }
  return context;
}

async function requireHomeworkSubmission(
  studentSessionContentId: string,
  res: any,
): Promise<SubmissionContext | null> {
  const context = await requireHomeworkAssignment(studentSessionContentId, res);
  if (!context) return null;
  const submissionText = homeworkHtmlToPlainText(context.answer.submissionContent ?? "");
  if (!submissionText.trim()) {
    res.status(400).json({
      message: "Giai đoạn này chỉ chấm nội dung Text. Bài nộp chỉ có file/video chưa thể chấm AI.",
    });
    return null;
  }
  if (submissionText.length > MAX_HOMEWORK_TEXT_CHARS) {
    res.status(413).json({
      message: `Nội dung bài nộp vượt giới hạn ${MAX_HOMEWORK_TEXT_CHARS.toLocaleString("vi-VN")} ký tự; AI không chấm một phần nội dung.`,
    });
    return null;
  }
  return context;
}

async function getActiveReview(studentSessionContentId: string) {
  const [row] = await db
    .select()
    .from(homeworkAiReviews)
    .where(and(
      eq(homeworkAiReviews.studentSessionContentId, studentSessionContentId),
      inArray(homeworkAiReviews.status, ["queued", "processing"]),
    ))
    .orderBy(desc(homeworkAiReviews.createdAt))
    .limit(1);
  if (row?.sourceType === "text" && Date.now() - new Date(row.startedAt).getTime() > 10 * 60 * 1000) {
    await db.update(homeworkAiReviews).set({
      status: "failed",
      errorCode: "WORKER_TIMEOUT",
      errorMessage: "Yêu cầu chấm AI bị gián đoạn. Giáo viên có thể thử lại.",
      completedAt: new Date(),
      updatedAt: new Date(),
    }).where(and(
      eq(homeworkAiReviews.id, row.id),
      inArray(homeworkAiReviews.status, ["queued", "processing"]),
    ));
    return null;
  }
  return row ?? null;
}

export async function processReview(reviewId: string): Promise<void> {
  try {
    const [review] = await db
      .select()
      .from(homeworkAiReviews)
      .where(eq(homeworkAiReviews.id, reviewId))
      .limit(1);
    if (!review || !["queued", "processing"].includes(review.status)) return;
    await db.update(homeworkAiReviews)
      .set({ status: "processing", updatedAt: new Date() })
      .where(eq(homeworkAiReviews.id, reviewId));

    const context = await getSubmissionContext(review.studentSessionContentId);
    if (!context || !context.answer.submissionContent.trim()) {
      throw new Error("Bài nộp Text không còn khả dụng.");
    }
    const assignment = review.assignmentSnapshot as HomeworkAssignmentContext;
    const rubric = rubricFromModelSchema.parse(review.rubricSnapshot);
    const providers = await getConfiguredProviders(review.provider);
    if (!providers.length) throw new Error("Chưa có nhà cung cấp AI nào được cấu hình.");
    const { provider, result } = await runWithProviderFallback(providers, (candidate) =>
      gradeHomeworkText(candidate, assignment, rubric, context.answer.submissionContent),
    );
    await db.update(homeworkAiReviews)
      .set({
        status: "completed",
        provider,
        model: getHomeworkAIModel(provider),
        aiResult: result,
        teacherRevision: {
          totalScore: result.suggestedTotalScore,
          maxScore: result.maxScore,
          criteria: result.criteria,
          overallFeedback: result.overallFeedback,
          strengths: result.strengths,
          weaknesses: result.weaknesses,
          improvementSuggestions: result.improvementSuggestions,
        },
        completedAt: new Date(),
        updatedAt: new Date(),
        errorCode: null,
        errorMessage: null,
      })
      .where(eq(homeworkAiReviews.id, reviewId));
  } catch (error) {
    const safeError = safeProviderError(error);
    console.error(`[Homework AI] Review ${reviewId} failed:`, safeError.code);
    await db.update(homeworkAiReviews)
      .set({
        status: "failed",
        errorCode: safeError.code,
        errorMessage: safeError.message,
        completedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(homeworkAiReviews.id, reviewId));
  }
}

class HomeworkVideoLeaseLostError extends Error {
  code = "HOMEWORK_VIDEO_LEASE_LOST";
  constructor() {
    super("Quyền xử lý video đã được chuyển sang worker khác.");
  }
}

async function updateOwnedVideoStage(
  reviewId: string,
  leaseToken: string,
  stage: string,
): Promise<void> {
  const result = await pool.query(
    `UPDATE homework_ai_reviews
     SET speech_analysis = jsonb_set(
           COALESCE(speech_analysis, '{}'::jsonb),
           '{processing,stage}',
           to_jsonb($3::text),
           true
         ),
         updated_at = NOW()
     WHERE id = $1
       AND status = 'processing'
       AND speech_analysis #>> '{processing,leaseToken}' = $2`,
    [reviewId, leaseToken, stage],
  );
  if (result.rowCount !== 1) throw new HomeworkVideoLeaseLostError();
}

async function saveOwnedVideoTranscription(
  reviewId: string,
  leaseToken: string,
  transcript: string,
  transcription: Record<string, unknown>,
): Promise<void> {
  const result = await pool.query(
    `UPDATE homework_ai_reviews
     SET transcript = $3,
         speech_analysis = jsonb_set(
           COALESCE(speech_analysis, '{}'::jsonb),
           '{transcription}',
           $4::jsonb,
           true
         ),
         updated_at = NOW()
     WHERE id = $1
       AND status = 'processing'
       AND speech_analysis #>> '{processing,leaseToken}' = $2`,
    [reviewId, leaseToken, transcript, JSON.stringify(transcription)],
  );
  if (result.rowCount !== 1) throw new HomeworkVideoLeaseLostError();
}

function getVideoAnalysisWarnings(
  analysis: HomeworkVideoAnalysis,
  transcriptionWarnings: string[],
): HomeworkVideoAnalysis {
  return {
    ...analysis,
    transcriptionConfidence: "unavailable",
    warnings: [...new Set([...transcriptionWarnings, ...analysis.warnings])].slice(0, 20),
  };
}

function getTranscriptionProviderSummary(segments: HomeworkVideoAudioSegment[]) {
  const providers = [...new Set(segments
    .map((segment) => segment.provider)
    .filter((provider): provider is "openai" | "gemini" | "groq" => !!provider))];
  const models = [...new Set(segments.map((segment) => segment.model).filter(Boolean))];
  return {
    provider: providers.length === 1 ? providers[0] : providers.length ? "mixed" : "unknown",
    model: models.length === 1 ? models[0] : models.length ? "mixed" : "unknown",
    providersUsed: providers,
  };
}

async function processVideoReview(reviewId: string, leaseToken: string): Promise<void> {
  const [review] = await db.select().from(homeworkAiReviews)
    .where(eq(homeworkAiReviews.id, reviewId))
    .limit(1);
  if (!review || review.sourceType !== "video" || review.status !== "processing") return;
  const speechAnalysis = (review.speechAnalysis && typeof review.speechAnalysis === "object")
    ? review.speechAnalysis as Record<string, any>
    : {};
  const videoUrl = typeof speechAnalysis.sourceVideoUrl === "string" ? speechAnalysis.sourceVideoUrl : "";
  if (!videoUrl) {
    const error = new Error("Không tìm thấy video đã chọn trong yêu cầu chấm.");
    (error as any).code = "HOMEWORK_VIDEO_NOT_FOUND";
    throw error;
  }

  const context = await getSubmissionContext(review.studentSessionContentId);
  if (!context || !context.submissionAttachments.includes(videoUrl)) {
    const error = new Error("Video đã chọn không còn trong bài nộp.");
    (error as any).code = "HOMEWORK_VIDEO_NOT_FOUND";
    throw error;
  }
  if (
    context.answer.status !== "submitted" ||
    review.inputFingerprint !== calculateVideoInputFingerprint(
      context.assignment,
      getEffectiveRubric(context),
      videoUrl,
    )
  ) {
    const error = new Error("Bài nộp, đề bài hoặc rubric đã thay đổi. Hãy tạo yêu cầu chấm AI mới.");
    (error as any).code = "HOMEWORK_VIDEO_INPUT_CHANGED";
    throw error;
  }
  const assignment = review.assignmentSnapshot as HomeworkAssignmentContext;
  const rubric = rubricFromModelSchema.parse(review.rubricSnapshot);
  const sourceFingerprint = calculateVideoSourceFingerprint(review.studentSessionContentId, videoUrl);
  const priorTranscription = speechAnalysis.transcription as Record<string, any> | undefined;

  let transcript = review.transcript?.trim() ?? "";
  let transcriptSegments = Array.isArray(priorTranscription?.segments)
    ? priorTranscription.segments as HomeworkVideoAudioSegment[]
    : [];
  let transcriptionWarnings = Array.isArray(priorTranscription?.warnings)
    ? priorTranscription.warnings.filter((warning: unknown): warning is string => typeof warning === "string")
    : [];

  const hasReusableTranscript =
    !!transcript &&
    priorTranscription?.status === "completed" &&
    priorTranscription?.sourceFingerprint === sourceFingerprint &&
    transcriptSegments.length > 0;
  if (!hasReusableTranscript) {
    await updateOwnedVideoStage(reviewId, leaseToken, "transcribing");
    const speechProviders = await getConfiguredHomeworkVideoSTTProviders();
    if (!speechProviders.length) {
      const error = new Error("Chưa có API Key OpenAI, Gemini hoặc Groq đang hoạt động cho Speech-to-Text.");
      (error as any).code = "AI_STT_NOT_CONFIGURED";
      throw error;
    }
    const transcription = await transcribeHomeworkVideo({
      videoUrl,
      providers: speechProviders,
      existingSegments: priorTranscription?.sourceFingerprint === sourceFingerprint
        ? transcriptSegments
        : [],
      existingProvider: priorTranscription?.provider,
      onSegment: async (segments) => {
        const partialTranscript = segments.map((segment) => segment.text).filter(Boolean).join("\n\n");
        const providerSummary = getTranscriptionProviderSummary(segments);
        await saveOwnedVideoTranscription(reviewId, leaseToken, partialTranscript, {
          sourceFingerprint,
          ...providerSummary,
          status: "processing",
          durationSeconds: segments.at(-1)?.endSeconds ?? null,
          segments,
          warnings: [],
        });
      },
    });
    transcript = transcription.transcript;
    transcriptSegments = transcription.segments;
    transcriptionWarnings = transcription.warnings;
    const providerSummary = getTranscriptionProviderSummary(transcriptSegments);
    await saveOwnedVideoTranscription(reviewId, leaseToken, transcript, {
      sourceFingerprint,
      ...providerSummary,
      model: transcription.model,
      status: "completed",
      fallbackUsed: transcription.fallbackUsed,
      durationSeconds: transcription.durationSeconds,
      segments: transcriptSegments,
      warnings: transcriptionWarnings,
    });
  }

  const transcriptParagraphs = transcriptSegments
    .filter((segment) => segment.text.trim())
    .map((segment) => ({ paragraphIndex: segment.index + 1, text: segment.text }));
  if (!transcriptParagraphs.length) {
    const error = new Error("Transcript không có đủ nội dung để làm căn cứ chấm.");
    (error as any).code = "AI_TRANSCRIPT_UNCLEAR";
    throw error;
  }
  await updateOwnedVideoStage(reviewId, leaseToken, "grading");

  const providers = await getConfiguredProviders(review.provider);
  if (!providers.length) {
    const error = new Error("Chưa có nhà cung cấp AI chấm bài nào được cấu hình.");
    (error as any).code = "AI_PROVIDER_NOT_CONFIGURED";
    throw error;
  }
  const { provider, result: unverifiedResult } = await runWithProviderFallback(providers, (candidate) =>
    gradeHomeworkVideoTranscript(candidate, assignment, rubric, transcriptParagraphs),
  );
  if (!unverifiedResult.videoAnalysis) {
    const error = new Error("AI chưa trả về đủ các điểm thành phần cho bài nói.");
    (error as any).code = "AI_INVALID_RESULT";
    throw error;
  }
  const result: HomeworkAIResult = homeworkAIResultSchema.parse({
    ...unverifiedResult,
    videoAnalysis: getVideoAnalysisWarnings(unverifiedResult.videoAnalysis, transcriptionWarnings),
  });
  const teacherRevision = {
    totalScore: result.suggestedTotalScore,
    maxScore: result.maxScore,
    criteria: result.criteria,
    overallFeedback: result.overallFeedback,
    strengths: result.strengths,
    weaknesses: result.weaknesses,
    improvementSuggestions: result.improvementSuggestions,
  };
  const completion = await pool.query(
    `UPDATE homework_ai_reviews
     SET status = 'completed',
         provider = $3,
         model = $4,
         ai_result = $5::jsonb,
         teacher_revision = $6::jsonb,
         speech_analysis = jsonb_set(
           jsonb_set(
             COALESCE(speech_analysis, '{}'::jsonb),
             '{videoAnalysis}',
             $7::jsonb,
             true
           ),
           '{processing}',
           COALESCE(speech_analysis->'processing', '{}'::jsonb) ||
             jsonb_build_object(
               'stage', 'completed',
               'leaseToken', NULL,
               'leaseExpiresAt', NULL,
               'nextAttemptAt', NULL
             ),
           true
         ),
         completed_at = NOW(),
         updated_at = NOW(),
         error_code = NULL,
         error_message = NULL
     WHERE id = $1
       AND status = 'processing'
       AND speech_analysis #>> '{processing,leaseToken}' = $2`,
    [
      reviewId,
      leaseToken,
      provider,
      getHomeworkAIModel(provider),
      JSON.stringify(result),
      JSON.stringify(teacherRevision),
      JSON.stringify(result.videoAnalysis),
    ],
  );
  if (completion.rowCount !== 1) throw new HomeworkVideoLeaseLostError();
}

function formatHomeworkVideoWorkerError(error: unknown): { code: string; message: string; retryable: boolean } {
  const source = error as any;
  const code = String(source?.code || "");
  if (code === "WORKER_RESTART_EXHAUSTED") {
    return {
      code: "WORKER_RESTART_EXHAUSTED",
      message: "Video bị gián đoạn nhiều lần khi xử lý. Giáo viên có thể kiểm tra video rồi yêu cầu chấm lại.",
      retryable: false,
    };
  }
  if (code === "HOMEWORK_VIDEO_LEASE_LOST") {
    return { code, message: "Quyền xử lý video đã được chuyển sang worker khác.", retryable: false };
  }
  if (code === "AI_TRANSCRIPT_UNCLEAR") {
    return { code, message: source?.message || "Transcript chưa đủ rõ để chấm. Giáo viên cần kiểm tra video.", retryable: false };
  }
  if (code === "AI_TRANSCRIPT_TOO_LONG") {
    return { code, message: source?.message || "Transcript quá dài để chấm an toàn.", retryable: false };
  }
  if (code === "AI_STT_NOT_CONFIGURED") {
    return {
      code,
      message: "Hãy cấu hình API Key OpenAI, Gemini hoặc Groq trong Cài đặt AI để nhận diện giọng nói.",
      retryable: false,
    };
  }
  if (code === "AI_STT_PROVIDERS_FAILED") {
    const providerLabels: Record<string, string> = {
      openai: "OpenAI",
      gemini: "Gemini",
      groq: "Groq",
    };
    const attemptedProviders = Array.isArray(source?.homeworkTranscriptionFailures)
      ? [...new Set(source.homeworkTranscriptionFailures
        .map((failure: any) => providerLabels[String(failure?.provider)] ?? null)
        .filter((provider: string | null): provider is string => !!provider))]
      : [];
    return {
      code,
      message: `${attemptedProviders.length ? attemptedProviders.join(", ") : "Các nhà cung cấp Speech-to-Text"} chưa nhận diện được video. Hãy kiểm tra API Key/hạn mức hoặc thử lại sau.`,
      retryable: source?.retryable === true,
    };
  }
  if (code.startsWith("HOMEWORK_VIDEO_") || code === "AI_PROVIDER_NOT_CONFIGURED") {
    return { code, message: source?.message || "Không thể xử lý video.", retryable: false };
  }
  const status = Number(source?.status ?? source?.statusCode ?? source?.response?.status ?? 0);
  const transientCode = /^(ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ENETUNREACH)$/.test(code);
  const providerTransient = status === 408 || status === 409 || status === 429 || status >= 500;
  if (transientCode || providerTransient || source?.homeworkProviderFailures?.length) {
    return {
      code: status === 429 ? "AI_RATE_LIMITED" : "AI_PROVIDER_TEMPORARY",
      message: "Nhà cung cấp AI đang tạm thời không xử lý được yêu cầu. Hệ thống sẽ thử lại.",
      retryable: true,
    };
  }
  const safe = safeProviderError(error);
  return { code: safe.code, message: safe.message, retryable: safe.code === "AI_INVALID_RESULT" };
}

function validateTeacherRevision(
  revision: HomeworkTeacherRevision,
  rubric: HomeworkRubricInput,
): HomeworkTeacherRevision {
  const parsed = homeworkTeacherRevisionSchema.parse(revision);
  const expected = rubric.criteria;
  if (parsed.criteria.length !== expected.length) {
    throw new Error("Số tiêu chí chỉnh sửa không khớp rubric đã duyệt.");
  }
  for (const criterion of expected) {
    const actual = parsed.criteria.find((item) => item.criterionId === criterion.id);
    if (!actual || actual.criterionName !== criterion.name || Math.abs(actual.maxScore - criterion.maxScore) > 0.01) {
      throw new Error("Tên, mã hoặc thang điểm tiêu chí không khớp rubric đã duyệt.");
    }
  }
  if (Math.abs(parsed.maxScore - rubric.maxScore) > 0.01) {
    throw new Error("Thang điểm chỉnh sửa không khớp rubric đã duyệt.");
  }
  return parsed;
}

async function createRubricTemplate(
  rubric: HomeworkRubricInput,
  userId: string,
) {
  const [created] = await db.insert(homeworkRubrics).values({
    title: rubric.title,
    description: rubric.description || null,
    criteria: rubric.criteria,
    maxScore: String(rubric.maxScore),
    createdByUserId: userId,
    updatedByUserId: userId,
  }).returning();
  return created;
}

function registerForSurface(app: Express, prefix: string, surface: Surface) {
  app.get(`${prefix}/rubrics`, async (req, res) => {
    try {
      if (!await authorizeStaff(req, res, surface)) return;
      const rows = await db.select().from(homeworkRubrics)
        .where(eq(homeworkRubrics.status, "active"))
        .orderBy(homeworkRubrics.title);
      res.json(rows);
    } catch (error) {
      console.error("[Homework AI] List rubric templates failed:", error);
      res.status(500).json({ message: "Không thể tải thư viện rubric." });
    }
  });

  app.post(`${prefix}/rubrics`, async (req, res) => {
    try {
      const auth = await authorizeStaff(req, res, surface, "create");
      if (!auth) return;
      const rubric = homeworkRubricSchema.parse(req.body);
      res.status(201).json(await createRubricTemplate(rubric, auth.userId));
    } catch (error: any) {
      if (error instanceof z.ZodError) return res.status(400).json({ message: error.issues[0]?.message || "Rubric không hợp lệ." });
      console.error("[Homework AI] Create rubric template failed:", error);
      res.status(500).json({ message: "Không thể lưu rubric." });
    }
  });

  app.patch(`${prefix}/rubrics/:rubricId`, async (req, res) => {
    try {
      const auth = await authorizeStaff(req, res, surface, "edit");
      if (!auth) return;
      const [existing] = await db.select().from(homeworkRubrics)
        .where(and(eq(homeworkRubrics.id, req.params.rubricId), eq(homeworkRubrics.status, "active")))
        .limit(1);
      if (!existing) return res.status(404).json({ message: "Không tìm thấy rubric." });
      const rubric = homeworkRubricSchema.parse(req.body);
      const [updated] = await db.update(homeworkRubrics).set({
        title: rubric.title,
        description: rubric.description || null,
        criteria: rubric.criteria,
        maxScore: String(rubric.maxScore),
        version: existing.version + 1,
        updatedByUserId: auth.userId,
        updatedAt: new Date(),
      }).where(eq(homeworkRubrics.id, existing.id)).returning();
      res.json(updated);
    } catch (error: any) {
      if (error instanceof z.ZodError) return res.status(400).json({ message: error.issues[0]?.message || "Rubric không hợp lệ." });
      console.error("[Homework AI] Update rubric template failed:", error);
      res.status(500).json({ message: "Không thể cập nhật rubric." });
    }
  });

  app.delete(`${prefix}/rubrics/:rubricId`, async (req, res) => {
    try {
      const auth = await authorizeStaff(req, res, surface, "edit");
      if (!auth) return;
      const [archived] = await db.update(homeworkRubrics).set({
        status: "archived",
        archivedAt: new Date(),
        updatedByUserId: auth.userId,
        updatedAt: new Date(),
      }).where(and(eq(homeworkRubrics.id, req.params.rubricId), eq(homeworkRubrics.status, "active"))).returning({ id: homeworkRubrics.id });
      if (!archived) return res.status(404).json({ message: "Không tìm thấy rubric." });
      res.json({ success: true });
    } catch (error) {
      console.error("[Homework AI] Archive rubric template failed:", error);
      res.status(500).json({ message: "Không thể lưu trữ rubric." });
    }
  });

  app.get(`${prefix}/submissions/:studentSessionContentId/rubric`, async (req, res) => {
    try {
      if (!await authorizeStaff(req, res, surface)) return;
      const context = await getSubmissionContext(req.params.studentSessionContentId);
      if (!context) return res.status(404).json({ message: "Không tìm thấy bài nộp." });
      const [proposal] = await db.select().from(homeworkRubricProposals)
        .where(eq(homeworkRubricProposals.sessionContentId, context.assignment.sessionContentId))
        .orderBy(desc(homeworkRubricProposals.createdAt))
        .limit(1);
      res.json({
        sessionContentId: context.assignment.sessionContentId,
        rubricId: context.rubricId,
        rubric: context.rubricSnapshot,
        latestProposal: proposal ?? null,
      });
    } catch (error) {
      console.error("[Homework AI] Get assignment rubric failed:", error);
      res.status(500).json({ message: "Không thể tải rubric của bài tập." });
    }
  });

  app.put(`${prefix}/submissions/:studentSessionContentId/rubric`, async (req, res) => {
    try {
      const auth = await authorizeStaff(req, res, surface, "create");
      if (!auth) return;
      const context = await requireHomeworkAssignment(req.params.studentSessionContentId, res);
      if (!context) return;
      const { rubricId } = rubricIdSchema.parse(req.body);
      const [template] = await db.select().from(homeworkRubrics)
        .where(and(eq(homeworkRubrics.id, rubricId), eq(homeworkRubrics.status, "active")))
        .limit(1);
      if (!template) return res.status(404).json({ message: "Không tìm thấy rubric mẫu." });
      const rubric = homeworkRubricSchema.parse({
        title: template.title,
        description: template.description ?? "",
        criteria: template.criteria,
        maxScore: Number(template.maxScore),
      });
      const [updated] = await db.update(sessionContents).set({
        gradingRubricId: template.id,
        gradingRubricSnapshot: rubric,
        gradingMaxScore: String(rubric.maxScore),
      }).where(eq(sessionContents.id, context.assignment.sessionContentId)).returning();
      res.json({ rubricId: template.id, rubric: updated.gradingRubricSnapshot });
    } catch (error: any) {
      if (error instanceof z.ZodError) return res.status(400).json({ message: error.issues[0]?.message || "Rubric không hợp lệ." });
      console.error("[Homework AI] Apply rubric template failed:", error);
      res.status(500).json({ message: "Không thể gắn rubric vào bài tập." });
    }
  });

  app.post(`${prefix}/submissions/:studentSessionContentId/rubric-proposals`, async (req, res) => {
    try {
      const auth = await authorizeStaff(req, res, surface, "create");
      if (!auth) return;
      const context = await requireHomeworkAssignment(req.params.studentSessionContentId, res);
      if (!context) return;
      if (context.rubricSnapshot) {
        return res.status(409).json({ message: "Bài tập đã có rubric. Hãy dùng rubric hiện tại hoặc chọn mẫu khác." });
      }
      const staleBefore = new Date(Date.now() - 10 * 60 * 1000);
      await db.update(homeworkRubricProposals).set({
        status: "failed",
        errorCode: "WORKER_TIMEOUT",
        errorMessage: "Yêu cầu tạo rubric bị gián đoạn. Giáo viên có thể thử lại.",
        updatedAt: new Date(),
      }).where(and(
        eq(homeworkRubricProposals.sessionContentId, context.assignment.sessionContentId),
        eq(homeworkRubricProposals.status, "generating"),
        sql`${homeworkRubricProposals.createdAt} < ${staleBefore}`,
      ));
      const existingProposal = await db.select().from(homeworkRubricProposals)
        .where(and(
          eq(homeworkRubricProposals.sessionContentId, context.assignment.sessionContentId),
          inArray(homeworkRubricProposals.status, ["generating", "proposed"]),
        ))
        .orderBy(desc(homeworkRubricProposals.createdAt))
        .limit(1);
      if (existingProposal[0]) return res.json(existingProposal[0]);

      const providers = await getConfiguredProviders();
      if (!providers.length) {
        return res.status(503).json({ message: "Chưa cấu hình nhà cung cấp AI trong Cài đặt AI." });
      }
      const provider = providers[0];
      let proposalId: string;
      try {
        const [created] = await db.insert(homeworkRubricProposals).values({
          sessionContentId: context.assignment.sessionContentId,
          proposedRubric: { title: context.assignment.title, description: "", maxScore: 10, criteria: [] },
          status: "generating",
          provider,
          model: getHomeworkAIModel(provider),
          promptVersion: HOMEWORK_RUBRIC_PROMPT_VERSION,
          createdByUserId: auth.userId,
        }).returning({ id: homeworkRubricProposals.id });
        proposalId = created.id;
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        const [existing] = await db.select().from(homeworkRubricProposals)
          .where(and(
            eq(homeworkRubricProposals.sessionContentId, context.assignment.sessionContentId),
            inArray(homeworkRubricProposals.status, ["generating", "proposed"]),
          ))
          .orderBy(desc(homeworkRubricProposals.createdAt))
          .limit(1);
        if (existing) return res.json(existing);
        throw error;
      }

      try {
        const { provider: providerUsed, result: proposedRubric } = await runWithProviderFallback(
          providers,
          (candidate) => proposeHomeworkRubric(candidate, context.assignment),
        );
        const [updated] = await db.update(homeworkRubricProposals).set({
          proposedRubric,
          status: "proposed",
          provider: providerUsed,
          model: getHomeworkAIModel(providerUsed),
          updatedAt: new Date(),
        }).where(eq(homeworkRubricProposals.id, proposalId)).returning();
        return res.json(updated);
      } catch (error) {
        const safeError = safeProviderError(error);
        await db.update(homeworkRubricProposals).set({
          status: "failed",
          errorCode: safeError.code,
          errorMessage: safeError.message,
          updatedAt: new Date(),
        }).where(eq(homeworkRubricProposals.id, proposalId));
        return res.status(502).json({ message: safeError.message, errorCode: safeError.code });
      }
    } catch (error) {
      console.error("[Homework AI] Propose rubric failed:", error);
      res.status(500).json({ message: "Không thể đề xuất rubric." });
    }
  });

  app.patch(`${prefix}/rubric-proposals/:proposalId`, async (req, res) => {
    try {
      const auth = await authorizeStaff(req, res, surface, "edit");
      if (!auth) return;
      const teacherRevision = homeworkRubricSchema.parse(req.body);
      const [updated] = await db.update(homeworkRubricProposals).set({
        teacherRevision,
        updatedAt: new Date(),
      }).where(and(
        eq(homeworkRubricProposals.id, req.params.proposalId),
        eq(homeworkRubricProposals.status, "proposed"),
      )).returning();
      if (!updated) return res.status(404).json({ message: "Không tìm thấy đề xuất rubric đang chờ xác nhận." });
      res.json(updated);
    } catch (error: any) {
      if (error instanceof z.ZodError) return res.status(400).json({ message: error.issues[0]?.message || "Rubric không hợp lệ." });
      console.error("[Homework AI] Save rubric proposal edit failed:", error);
      res.status(500).json({ message: "Không thể lưu chỉnh sửa rubric." });
    }
  });

  app.post(`${prefix}/rubric-proposals/:proposalId/approve`, async (req, res) => {
    try {
      const auth = await authorizeStaff(req, res, surface, "create");
      if (!auth) return;
      const { saveAsTemplate } = proposalApprovalSchema.parse(req.body ?? {});
      const [proposal] = await db.select().from(homeworkRubricProposals)
        .where(and(
          eq(homeworkRubricProposals.id, req.params.proposalId),
          eq(homeworkRubricProposals.status, "proposed"),
        ))
        .limit(1);
      if (!proposal) return res.status(404).json({ message: "Không tìm thấy đề xuất rubric cần xác nhận." });
      const rubric = homeworkRubricSchema.parse(proposal.teacherRevision ?? proposal.proposedRubric);
      const [assignment] = await db.select({ contentType: sessionContents.contentType })
        .from(sessionContents)
        .where(eq(sessionContents.id, proposal.sessionContentId))
        .limit(1);
      if (!assignment || !["homework", "Bài tập về nhà"].includes(assignment.contentType)) {
        return res.status(400).json({ message: "Đề xuất không thuộc bài tập về nhà." });
      }
      const approved = await db.transaction(async (tx) => {
        let savedRubricId: string | null = null;
        if (saveAsTemplate) {
          const [saved] = await tx.insert(homeworkRubrics).values({
            title: rubric.title,
            description: rubric.description || null,
            criteria: rubric.criteria,
            maxScore: String(rubric.maxScore),
            createdByUserId: auth.userId,
            updatedByUserId: auth.userId,
          }).returning({ id: homeworkRubrics.id });
          savedRubricId = saved.id;
        }
        const [updatedProposal] = await tx.update(homeworkRubricProposals).set({
          status: "approved",
          teacherRevision: rubric,
          approvedRubricSnapshot: rubric,
          approvedByUserId: auth.userId,
          savedRubricId,
          approvedAt: new Date(),
          updatedAt: new Date(),
        }).where(and(
          eq(homeworkRubricProposals.id, proposal.id),
          eq(homeworkRubricProposals.status, "proposed"),
        )).returning();
        if (!updatedProposal) throw new Error("Đề xuất rubric đã được xử lý bởi một yêu cầu khác.");
        await tx.update(sessionContents).set({
          gradingRubricId: savedRubricId,
          gradingRubricSnapshot: rubric,
          gradingMaxScore: String(rubric.maxScore),
        }).where(eq(sessionContents.id, proposal.sessionContentId));
        return updatedProposal;
      });
      res.json(approved);
    } catch (error: any) {
      if (error instanceof z.ZodError) return res.status(400).json({ message: error.issues[0]?.message || "Rubric không hợp lệ." });
      console.error("[Homework AI] Approve rubric failed:", error);
      res.status(500).json({ message: error.message || "Không thể xác nhận rubric." });
    }
  });

  app.get(`${prefix}/submissions/:studentSessionContentId/reviews/latest`, async (req, res) => {
    try {
      if (!await authorizeStaff(req, res, surface)) return;
      const context = await getSubmissionContext(req.params.studentSessionContentId);
      if (!context) return res.status(404).json({ message: "Không tìm thấy bài nộp." });
      const [review] = await db.select().from(homeworkAiReviews)
        .where(eq(homeworkAiReviews.studentSessionContentId, req.params.studentSessionContentId))
        .orderBy(desc(homeworkAiReviews.createdAt))
        .limit(1);
      if (
        review &&
        review.sourceType === "text" &&
        ["queued", "processing"].includes(review.status) &&
        Date.now() - new Date(review.startedAt).getTime() > 10 * 60 * 1000
      ) {
        const staleMessage = "Yêu cầu chấm AI bị gián đoạn. Giáo viên có thể chấm lại.";
        await db.update(homeworkAiReviews).set({
          status: "failed",
          errorCode: "WORKER_TIMEOUT",
          errorMessage: staleMessage,
          completedAt: new Date(),
          updatedAt: new Date(),
        }).where(and(
          eq(homeworkAiReviews.id, review.id),
          inArray(homeworkAiReviews.status, ["queued", "processing"]),
        ));
        return res.json({
          ...review,
          status: "failed",
          errorCode: "WORKER_TIMEOUT",
          errorMessage: staleMessage,
        });
      }
      if (review?.status === "completed" && review.decisionStatus === "draft") {
        const currentRubric = getEffectiveRubric(context);
        let isStale: boolean;
        if (review.sourceType === "video") {
          const sourceVideoUrl = (review.speechAnalysis as any)?.sourceVideoUrl;
          isStale = typeof sourceVideoUrl !== "string" ||
            !context.submissionAttachments.includes(sourceVideoUrl) ||
            review.inputFingerprint !== calculateVideoInputFingerprint(
              context.assignment,
              currentRubric,
              sourceVideoUrl,
            );
        } else {
          const currentText = homeworkHtmlToPlainText(context.answer.submissionContent ?? "");
          if (!currentText) return res.json(null);
          isStale = !reviewFingerprintMatches(
            review,
            context.assignment,
            currentRubric,
            context.answer.submissionContent,
          );
        }
        return res.json({ ...review, isStale });
      }
      res.json(review ?? null);
    } catch (error) {
      console.error("[Homework AI] Get latest review failed:", error);
      res.status(500).json({ message: "Không thể tải kết quả AI." });
    }
  });

  app.post(`${prefix}/submissions/:studentSessionContentId/reviews`, async (req, res) => {
    try {
      const request = reviewStartSchema.parse(req.body ?? {});
      const context = request.sourceType === "video"
        ? await requireHomeworkAssignment(req.params.studentSessionContentId, res)
        : await requireHomeworkSubmission(req.params.studentSessionContentId, res);
      if (!context) return;
      const selectedVideoUrl = request.sourceType === "video" ? request.videoUrl : undefined;
      if (request.sourceType === "video") {
        if (!selectedVideoUrl || !isHomeworkVideoAttachment(selectedVideoUrl)) {
          return res.status(400).json({ message: "Hãy chọn một video hợp lệ trong bài nộp." });
        }
        if (!context.submissionAttachments.includes(selectedVideoUrl)) {
          return res.status(400).json({ message: "Video được chọn không thuộc bài nộp này." });
        }
      }
      const action: WriteAction = context.answer.score != null || !!context.answer.gradingComment?.trim()
        ? "edit"
        : "create";
      const auth = await authorizeStaff(req, res, surface, action);
      if (!auth) return;
      const { regrade, sourceType } = request;
      const rubric = getEffectiveRubric(context);
      const providers = await getConfiguredProviders();
      if (!providers.length) return res.status(503).json({ message: "Chưa cấu hình nhà cung cấp AI trong Cài đặt AI." });
      const provider = providers[0];

      const inputFingerprint = sourceType === "video"
        ? calculateVideoInputFingerprint(context.assignment, rubric, selectedVideoUrl!)
        : calculateInputFingerprint(context.assignment, rubric, context.answer.submissionContent);
      const [latest] = await db.select().from(homeworkAiReviews)
        .where(eq(homeworkAiReviews.studentSessionContentId, context.answer.studentSessionContentId))
        .orderBy(desc(homeworkAiReviews.createdAt))
        .limit(1);
      if (
        !regrade &&
        latest?.status === "completed" &&
        latest.decisionStatus === "draft" &&
        latest.sourceType === sourceType &&
        (latest.inputFingerprint === inputFingerprint ||
          (sourceType === "text" &&
          latest.inputFingerprint === calculateLegacyInputFingerprint(
            latest.provider,
            context.assignment,
            rubric,
            context.answer.submissionContent,
          )))
      ) {
        return res.json({ ...latest, reused: true });
      }

      const activeReview = await getActiveReview(context.answer.studentSessionContentId);
      if (activeReview) {
        if (activeReview.sourceType !== sourceType || activeReview.inputFingerprint !== inputFingerprint) {
          if (sourceType === "video" || activeReview.sourceType === "video") {
            return res.status(409).json({ message: "Một yêu cầu AI khác đang chạy cho bài nộp này. Hãy chờ hoàn tất rồi chọn lại nguồn chấm." });
          }
        }
        return res.status(202).json({ ...activeReview, reused: true });
      }

      const videoSourceFingerprint = sourceType === "video"
        ? calculateVideoSourceFingerprint(context.answer.studentSessionContentId, selectedVideoUrl!)
        : null;
      const [reusableTranscription] = sourceType === "video"
        ? await db.select({
          transcript: homeworkAiReviews.transcript,
          speechAnalysis: homeworkAiReviews.speechAnalysis,
        }).from(homeworkAiReviews).where(and(
          eq(homeworkAiReviews.studentSessionContentId, context.answer.studentSessionContentId),
          eq(homeworkAiReviews.sourceType, "video"),
          inArray(homeworkAiReviews.status, ["completed", "failed"]),
          sql`${homeworkAiReviews.speechAnalysis} #>> '{transcription,sourceFingerprint}' = ${videoSourceFingerprint}`,
        )).orderBy(desc(homeworkAiReviews.createdAt)).limit(1)
        : [];
      const reusableAnalysis = reusableTranscription?.speechAnalysis as Record<string, any> | null;
      const reusableSpeech = reusableAnalysis?.transcription as Record<string, any> | undefined;
      const reusableTranscript = Array.isArray(reusableSpeech?.segments) && reusableSpeech.segments.length
        ? reusableTranscription
        : null;
      if (sourceType === "video" && !reusableTranscript && !(await getConfiguredHomeworkVideoSTTProviders()).length) {
        return res.status(503).json({
          message: "Hãy cấu hình API Key OpenAI, Gemini hoặc Groq trong Cài đặt AI để nhận diện giọng nói.",
        });
      }
      const initialSpeechAnalysis = sourceType === "video"
        ? {
          sourceVideoUrl: selectedVideoUrl,
          sourceVideoName: getHomeworkVideoName(selectedVideoUrl!),
          processing: { stage: "queued", attempts: 0 },
          transcription: reusableSpeech
            ? { ...reusableSpeech, sourceFingerprint: videoSourceFingerprint }
            : {
              sourceFingerprint: videoSourceFingerprint,
              provider: "auto",
              model: "provider-fallback",
              providersUsed: [],
              fallbackUsed: false,
              status: "queued",
              segments: [],
              warnings: [],
            },
        }
        : undefined;

      let reviewId: string;
      try {
        const [created] = await db.insert(homeworkAiReviews).values({
          studentSessionContentId: context.answer.studentSessionContentId,
          sessionContentId: context.assignment.sessionContentId,
          sourceType,
          ...(sourceType === "video" ? {
            transcript: reusableTranscript?.transcript,
            speechAnalysis: initialSpeechAnalysis,
          } : {}),
          inputFingerprint,
          status: "queued",
          decisionStatus: "draft",
          provider,
          model: getHomeworkAIModel(provider),
          promptVersion: sourceType === "video" ? HOMEWORK_VIDEO_AI_PROMPT_VERSION : HOMEWORK_AI_PROMPT_VERSION,
          assignmentSnapshot: context.assignment,
          rubricSnapshot: rubric,
          previousOfficialSnapshot: {
            score: context.answer.score,
            gradingComment: context.answer.gradingComment,
          },
          createdByUserId: auth.userId,
        }).returning({ id: homeworkAiReviews.id });
        reviewId = created.id;
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        const currentActiveReview = await getActiveReview(context.answer.studentSessionContentId);
        if (currentActiveReview && currentActiveReview.sourceType === sourceType &&
          currentActiveReview.inputFingerprint === inputFingerprint) {
          return res.status(202).json({ ...currentActiveReview, reused: true });
        }
        if (currentActiveReview) {
          return res.status(409).json({ message: "Một yêu cầu AI khác đang chạy cho bài nộp này." });
        }
        throw error;
      }
      if (sourceType === "text") void processReview(reviewId);
      return res.status(202).json({ id: reviewId, status: "queued", decisionStatus: "draft", sourceType });
    } catch (error: any) {
      if (error instanceof z.ZodError) return res.status(400).json({ message: error.issues[0]?.message || "Dữ liệu chấm AI không hợp lệ." });
      console.error("[Homework AI] Start review failed:", error);
      res.status(500).json({ message: error.message || "Không thể bắt đầu chấm AI." });
    }
  });

  app.patch(`${prefix}/reviews/:reviewId`, async (req, res) => {
    try {
      const [existing] = await db.select().from(homeworkAiReviews)
        .where(eq(homeworkAiReviews.id, req.params.reviewId))
        .limit(1);
      if (!existing) return res.status(404).json({ message: "Không tìm thấy kết quả AI." });
      const action: WriteAction = existing.previousOfficialSnapshot &&
        typeof existing.previousOfficialSnapshot === "object" &&
        ((existing.previousOfficialSnapshot as any).score != null || (existing.previousOfficialSnapshot as any).gradingComment)
        ? "edit"
        : "create";
      const auth = await authorizeStaff(req, res, surface, action);
      if (!auth) return;
      if (existing.status !== "completed" || existing.decisionStatus === "applied") {
        return res.status(409).json({ message: "Chỉ có thể sửa bản AI đã chấm xong và chưa xác nhận." });
      }
      const rubric = homeworkRubricSchema.parse(existing.rubricSnapshot);
      const revision = validateTeacherRevision(homeworkTeacherRevisionSchema.parse(req.body), rubric);
      const [updated] = await db.update(homeworkAiReviews).set({
        teacherRevision: revision,
        updatedAt: new Date(),
      }).where(and(
        eq(homeworkAiReviews.id, existing.id),
        eq(homeworkAiReviews.status, "completed"),
        eq(homeworkAiReviews.decisionStatus, "draft"),
      )).returning();
      if (!updated) return res.status(409).json({ message: "Kết quả AI đã được xác nhận hoặc thay đổi." });
      res.json(updated);
    } catch (error: any) {
      if (error instanceof z.ZodError) return res.status(400).json({ message: error.issues[0]?.message || "Điểm chỉnh sửa không hợp lệ." });
      console.error("[Homework AI] Save teacher revision failed:", error);
      res.status(400).json({ message: error.message || "Không thể lưu chỉnh sửa." });
    }
  });

  app.post(`${prefix}/reviews/:reviewId/confirm`, async (req, res) => {
    try {
      const [review] = await db.select().from(homeworkAiReviews)
        .where(eq(homeworkAiReviews.id, req.params.reviewId))
        .limit(1);
      if (!review) return res.status(404).json({ message: "Không tìm thấy kết quả AI." });
      const context = await getSubmissionContext(review.studentSessionContentId);
      if (!context) return res.status(404).json({ message: "Không tìm thấy bài nộp." });
      const action: WriteAction = context.answer.score != null || !!context.answer.gradingComment?.trim()
        ? "edit"
        : "create";
      const auth = await authorizeStaff(req, res, surface, action);
      if (!auth) return;
      if (review.status !== "completed" || review.decisionStatus !== "draft") {
        return res.status(409).json({ message: "Kết quả AI chưa sẵn sàng hoặc đã được xác nhận." });
      }

      const currentRubric = getEffectiveRubric(context);
      const reviewVideoUrl = review.sourceType === "video"
        ? (review.speechAnalysis as any)?.sourceVideoUrl
        : null;
      const sourceIsCurrent = review.sourceType === "video"
        ? typeof reviewVideoUrl === "string" &&
          context.submissionAttachments.includes(reviewVideoUrl) &&
          review.inputFingerprint === calculateVideoInputFingerprint(
            context.assignment,
            currentRubric,
            reviewVideoUrl,
          )
        : homeworkHtmlToPlainText(context.answer.submissionContent).length > 0 &&
          reviewFingerprintMatches(
            review,
            context.assignment,
            currentRubric,
            context.answer.submissionContent,
          );
      if (!sourceIsCurrent) {
        return res.status(409).json({ message: "Bài nộp, đề bài hoặc rubric đã thay đổi. Hãy chấm lại trước khi xác nhận." });
      }
      const confirmation = aiSuggestionConfirmationSchema.parse(req.body ?? {});
      const chosen = review.teacherRevision ?? review.aiResult;
      if (!chosen) return res.status(409).json({ message: "Kết quả AI chưa có điểm để xác nhận." });
      const revision = homeworkTeacherRevisionSchema.parse(chosen);
      const finalResult: HomeworkAIResult = homeworkAIResultSchema.parse({
        suggestedTotalScore: revision.totalScore,
        maxScore: revision.maxScore,
        criteria: revision.criteria,
        overallFeedback: revision.overallFeedback,
        strengths: revision.strengths,
        weaknesses: revision.weaknesses,
        improvementSuggestions: revision.improvementSuggestions,
        ...(review.sourceType === "video" && (review.aiResult as any)?.videoAnalysis
          ? { videoAnalysis: (review.aiResult as any).videoAnalysis }
          : {}),
      });
      const officialScore = confirmation.score ?? `${scoreText(revision.totalScore)} / ${scoreText(revision.maxScore)}`;
      const officialComment = confirmation.gradingComment ?? buildOfficialHomeworkComment(finalResult);
      const teacherRevisionSnapshot = {
        ...revision,
        scoreText: officialScore,
        gradingComment: officialComment,
      };
      const appliedSnapshot = {
        ...finalResult,
        scoreText: officialScore,
        gradingComment: officialComment,
      };
      const previousOfficialSnapshot: Record<string, unknown> = {};

      await db.transaction(async (tx) => {
        const [lockedReview] = await tx.select().from(homeworkAiReviews)
          .where(eq(homeworkAiReviews.id, review.id))
          .for("update");
        if (!lockedReview || lockedReview.status !== "completed" || lockedReview.decisionStatus !== "draft") {
          throw new Error("Kết quả AI đã được xác nhận bởi một yêu cầu khác.");
        }
        const [submission] = await tx.select().from(studentSessionContents)
          .where(eq(studentSessionContents.id, review.studentSessionContentId))
          .for("update");
        if (!submission) throw new Error("Không tìm thấy bài nộp.");
        if (submission.submissionContent !== context.answer.submissionContent) {
          throw new Error("Bài nộp vừa thay đổi. Hãy chấm lại trước khi xác nhận.");
        }
        previousOfficialSnapshot.score = submission.score;
        previousOfficialSnapshot.gradingComment = submission.gradingComment;
        previousOfficialSnapshot.gradedByUserId = submission.gradedByUserId;
        await tx.update(studentSessionContents).set({
          score: officialScore,
          gradingComment: officialComment,
          gradedByUserId: auth.userId,
        }).where(eq(studentSessionContents.id, review.studentSessionContentId));
        await tx.update(homeworkAiReviews).set({
          decisionStatus: "applied",
          teacherRevision: teacherRevisionSnapshot,
          appliedSnapshot,
          previousOfficialSnapshot,
          appliedByUserId: auth.userId,
          appliedAt: new Date(),
          updatedAt: new Date(),
        }).where(eq(homeworkAiReviews.id, review.id));
      });

      sendHomeworkScoreNotification(
        review.studentSessionContentId,
        officialScore,
        officialComment,
        auth.userId,
      ).catch(() => {});
      res.json({ success: true, score: officialScore, gradingComment: officialComment });
    } catch (error: any) {
      console.error("[Homework AI] Confirm review failed:", error);
      res.status(409).json({ message: error.message || "Không thể xác nhận kết quả AI." });
    }
  });
}

export function registerHomeworkAIRoutes(app: Express): void {
  registerForSurface(app, "/api/my-space/homework-ai", "my-space");
  registerForSurface(app, "/api/learning-overview/homework-ai", "education");
}

export function startHomeworkAIVideoReviewWorker(): void {
  startHomeworkAIVideoWorker({
    processReview: processVideoReview,
    formatError: formatHomeworkVideoWorkerError,
  });
}
