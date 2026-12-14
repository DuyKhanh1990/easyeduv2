import express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { processCombinedReview, processReview, registerHomeworkAIRoutes, safeProviderError } from "../server/routes/homework-ai.routes";

const {
  dbMock,
  poolMock,
  permissionMock,
  notificationMock,
  getModeMock,
  getProvidersMock,
  getOpenAiKeyMock,
  gradeTextMock,
  gradeVideoMock,
  aggregateSourcesMock,
  transcribeVideoMock,
  proposeRubricMock,
} = vi.hoisted(() => ({
  dbMock: {
    select: vi.fn(),
    insert: vi.fn(),
    update: vi.fn(),
    transaction: vi.fn(),
  },
  poolMock: { query: vi.fn() },
  permissionMock: vi.fn(),
  notificationMock: vi.fn(),
  getModeMock: vi.fn(),
  getProvidersMock: vi.fn(),
  getOpenAiKeyMock: vi.fn(),
  gradeTextMock: vi.fn(),
  gradeVideoMock: vi.fn(),
  aggregateSourcesMock: vi.fn(),
  transcribeVideoMock: vi.fn(),
  proposeRubricMock: vi.fn(),
}));

vi.mock("../server/db", () => ({ db: dbMock, pool: poolMock }));
vi.mock("../server/lib/my-space-assignments-permissions", () => ({
  hasMySpaceAssignmentsWritePermission: permissionMock,
}));
vi.mock("../server/lib/attendance-notification", () => ({
  sendHomeworkScoreNotification: notificationMock,
}));
vi.mock("../server/routes/ai-settings.routes", () => ({
  getGradingMode: getModeMock,
  getDecryptedApiKey: getOpenAiKeyMock,
}));
vi.mock("../server/routes/ai.routes", () => ({
  getAvailableProviders: getProvidersMock,
}));
vi.mock("../server/services/homework-ai-grading.service", () => ({
  buildOfficialHomeworkComment: vi.fn(() => "Teacher-approved comment"),
  getHomeworkAIModel: vi.fn(() => "test-model"),
  gradeHomeworkText: gradeTextMock,
  gradeHomeworkVideoTranscript: gradeVideoMock,
  aggregateHomeworkAISources: aggregateSourcesMock,
  HOMEWORK_AI_PROMPT_VERSION: "text-homework-v4-sectioned-feedback",
  HOMEWORK_VIDEO_AI_PROMPT_VERSION: "video-homework-v2-off-topic-scoring",
  HOMEWORK_RUBRIC_PROMPT_VERSION: "rubric-proposal-v1",
  homeworkHtmlToPlainText: (value: string) => value.replace(/<[^>]*>/g, " ").trim(),
  MAX_HOMEWORK_TEXT_CHARS: 25_000,
  proposeHomeworkRubric: proposeRubricMock,
}));
vi.mock("../server/services/homework-video-transcription.service", () => ({
  HOMEWORK_VIDEO_STT_PROVIDER_ORDER: ["openai", "gemini", "groq"],
  transcribeHomeworkVideo: transcribeVideoMock,
  cleanupStaleHomeworkVideoTempDirs: vi.fn(),
}));
vi.mock("../server/services/homework-ai-video.worker", () => ({
  startHomeworkAIVideoWorker: vi.fn(),
}));

const rubric = {
  title: "Writing",
  description: "",
  maxScore: 10,
  criteria: [{
    id: "clarity",
    name: "Clarity",
    description: "Clear and complete response.",
    maxScore: 10,
  }],
};

function selectBuilder(rows: any[]) {
  const builder: any = {
    from: () => builder,
    innerJoin: () => builder,
    leftJoin: () => builder,
    where: () => builder,
    orderBy: () => builder,
    limit: async () => rows,
    for: () => builder,
    then: (resolve: any, reject: any) => Promise.resolve(rows).then(resolve, reject),
  };
  return builder;
}

function writeBuilder(rows: any[] = [], captures: any[] = []) {
  const builder: any = {
    set: (value: any) => {
      captures.push(value);
      return builder;
    },
    values: () => builder,
    where: () => builder,
    returning: async () => rows,
    then: (resolve: any, reject: any) => Promise.resolve([]).then(resolve, reject),
  };
  return builder;
}

function makeApp(user: { id: string } | null = { id: "teacher-user" }) {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => {
    if (user) {
      req.user = user;
      req.roleIds = ["teacher-role"];
      req.isSuperAdmin = false;
    }
    next();
  });
  registerHomeworkAIRoutes(app);
  return app;
}

const submissionContext = {
  studentSessionContentId: "submission-1",
  submissionStatus: "submitted",
  submissionContent: "<p>My answer.</p>",
  submissionAttachments: [],
  score: null,
  gradingComment: null,
  customTitle: null,
  customDescription: null,
  contentType: "homework",
  sessionContentId: "assignment-1",
  sessionTitle: "Homework",
  sessionDescription: "Write a short paragraph.",
  resourceUrl: null,
  dueDate: null,
  rubricId: "rubric-1",
  rubricSnapshot: rubric,
  programTitle: null,
  programContent: null,
  gradingMaxScore: null,
};
const submissionWithoutRubric = { ...submissionContext, rubricId: null, rubricSnapshot: null };

const expectedFingerprint = createHash("sha256").update(JSON.stringify({
  promptVersion: "text-homework-v4-sectioned-feedback",
  assignment: {
    sessionContentId: "assignment-1",
    title: "Homework",
    description: "Write a short paragraph.",
    dueDate: null,
  },
  rubric,
  answer: "<p>My answer.</p>",
})).digest("hex");

const review = {
  id: "review-1",
  studentSessionContentId: "submission-1",
  sessionContentId: "assignment-1",
  sourceType: "text",
  inputFingerprint: expectedFingerprint,
  status: "completed",
  decisionStatus: "draft",
  provider: "gemini",
  model: "test-model",
  promptVersion: "text-homework-v4-sectioned-feedback",
  assignmentSnapshot: { sessionContentId: "assignment-1", title: "Homework", description: "Write.", dueDate: null },
  rubricSnapshot: rubric,
  aiResult: {
    suggestedTotalScore: 3,
    maxScore: 10,
    criteria: [{
      criterionId: "clarity",
      criterionName: "Clarity",
      score: 3,
      maxScore: 10,
      feedback: "AI original",
      evidence: [],
      issues: [],
    }],
    overallFeedback: "AI original comment",
    strengths: [],
    weaknesses: [],
    improvementSuggestions: [],
  },
  teacherRevision: {
    totalScore: 6,
    maxScore: 10,
    criteria: [{
      criterionId: "clarity",
      criterionName: "Clarity",
      score: 6,
      maxScore: 10,
      feedback: "Teacher revision",
      evidence: [],
      issues: [],
    }],
    overallFeedback: "Edited by teacher",
    strengths: [],
    weaknesses: [],
    improvementSuggestions: [],
  },
  previousOfficialSnapshot: { score: null, gradingComment: null },
};

describe("homework AI grading routes", () => {
  let selectQueue: any[];
  let updateCaptures: any[];

  beforeEach(() => {
    selectQueue = [];
    updateCaptures = [];
    dbMock.select.mockReset().mockImplementation(() => selectBuilder(selectQueue.shift() ?? []));
    dbMock.insert.mockReset();
    dbMock.update.mockReset().mockImplementation(() => writeBuilder([], updateCaptures));
    dbMock.transaction.mockReset();
    permissionMock.mockReset().mockResolvedValue(true);
    notificationMock.mockReset().mockResolvedValue(undefined);
    getModeMock.mockReset().mockResolvedValue({ gradingProvider: null });
    getProvidersMock.mockReset().mockResolvedValue([]);
    getOpenAiKeyMock.mockReset().mockResolvedValue("test-center-openai-key");
    gradeTextMock.mockReset();
    gradeVideoMock.mockReset();
    aggregateSourcesMock.mockReset();
    transcribeVideoMock.mockReset();
    poolMock.query.mockReset().mockResolvedValue({ rowCount: 1, rows: [] });
    proposeRubricMock.mockReset();
  });

  it("reports safe, actionable provider failure categories without exposing raw errors", () => {
    expect(safeProviderError({ status: 401, message: "Authorization failed: secret-value" })).toMatchObject({
      code: "AI_PROVIDER_AUTH",
      message: "Nhà cung cấp AI từ chối xác thực. Hãy kiểm tra API key trong Cài đặt AI.",
    });
    expect(safeProviderError({ status: 404, message: "model id unavailable" }).code).toBe("AI_PROVIDER_MODEL");
    expect(safeProviderError({ status: 503, message: "upstream unavailable" }).code).toBe("AI_PROVIDER_CONNECTION");
    expect(safeProviderError({ code: "AI_INVALID_RESULT" })).toMatchObject({
      code: "AI_INVALID_RESULT",
      message: "AI chưa trả về được gợi ý điểm và nhận xét. Hãy thử lại hoặc dùng nhà cung cấp AI khác.",
    });
    expect(safeProviderError({
      homeworkProviderFailures: [
        { provider: "groq", code: "AI_PROVIDER_AUTH", message: "Groq: kiểm tra API key." },
        { provider: "gemini", code: "AI_PROVIDER_CONNECTION", message: "Gemini: kết nối thất bại." },
      ],
    })).toMatchObject({ code: "AI_ALL_PROVIDERS_FAILED" });
  });

  it("requires staff authentication and rejects student accounts", async () => {
    const anonymous = await request(makeApp(null)).get("/api/learning-overview/homework-ai/rubrics");
    expect(anonymous.status).toBe(401);

    selectQueue.push([]);
    const student = await request(makeApp({ id: "student-user" }))
      .get("/api/learning-overview/homework-ai/rubrics");
    expect(student.status).toBe(403);
  });

  it("enforces the existing My Space assignment-write permission", async () => {
    selectQueue.push([{ id: "staff-1" }], []);
    permissionMock.mockResolvedValue(false);
    const response = await request(makeApp())
      .post("/api/my-space/homework-ai/rubrics")
      .send(rubric);

    expect(response.status).toBe(403);
    expect(dbMock.insert).not.toHaveBeenCalled();
  });

  it("returns a clear provider error without changing the official grade", async () => {
    selectQueue.push(
      [submissionContext],
      [{ contentType: "homework" }],
      [{ id: "staff-1" }],
      [{ id: "department-assignment-1" }],
    );
    getModeMock.mockResolvedValue({ gradingProvider: null });
    getProvidersMock.mockResolvedValue([]);

    const response = await request(makeApp())
      .post("/api/learning-overview/homework-ai/submissions/submission-1/reviews")
      .send({});

    expect(response.status).toBe(503);
    expect(response.body.message).toContain("Chưa cấu hình");
    expect(dbMock.insert).not.toHaveBeenCalled();
    expect(dbMock.update).not.toHaveBeenCalled();
  });

  it("grades Text directly with a default ten-point scale when no rubric exists", async () => {
    let insertedReview: any;
    selectQueue.push(
      [submissionWithoutRubric],
      [{ contentType: "homework" }],
      [{ id: "staff-1" }],
      [{ id: "department-assignment-1" }],
      [],
      [],
    );
    getModeMock.mockResolvedValue({ gradingProvider: "gemini" });
    getProvidersMock.mockResolvedValue(["gemini"]);
    dbMock.insert.mockImplementation(() => ({
      values: (value: any) => {
        insertedReview = value;
        return { returning: async () => [{ id: "new-review" }] };
      },
    }));

    const response = await request(makeApp())
      .post("/api/learning-overview/homework-ai/submissions/submission-1/reviews")
      .send({});

    expect(response.status).toBe(202);
    expect(insertedReview.rubricSnapshot).toMatchObject({
      title: "Đánh giá tổng thể",
      maxScore: 10,
      criteria: [{ id: "overall", maxScore: 10 }],
    });
    expect(dbMock.update).not.toHaveBeenCalled();
  });

  it("queues the selected video when Gemini and Groq can replace an unavailable OpenAI key", async () => {
    const selectedVideo = "https://storage.example.com/uploads/center-a/speaking-1.mp4";
    let insertedReview: any;
    selectQueue.push(
      [{ ...submissionContext, submissionAttachments: [
        selectedVideo,
        "https://storage.example.com/uploads/center-a/speaking-2.mov",
      ] }],
      [{ contentType: "homework" }],
      [{ id: "staff-1" }],
      [{ id: "department-assignment-1" }],
      [],
      [],
      [],
    );
    getModeMock.mockResolvedValue({ gradingProvider: "gemini" });
    getProvidersMock.mockResolvedValue(["gemini"]);
    getOpenAiKeyMock.mockImplementation(async (provider: string) =>
      provider === "openai" ? null : `test-center-${provider}-key`
    );
    dbMock.insert.mockImplementation(() => ({
      values: (value: any) => {
        insertedReview = value;
        return { returning: async () => [{ id: "video-review-1" }] };
      },
    }));

    const response = await request(makeApp())
      .post("/api/learning-overview/homework-ai/submissions/submission-1/reviews")
      .send({ sourceType: "video", videoUrl: selectedVideo });

    expect(response.status).toBe(202);
    expect(insertedReview).toMatchObject({
      sourceType: "video",
      status: "queued",
      promptVersion: "video-homework-v2-off-topic-scoring",
      speechAnalysis: {
        sourceVideoUrl: selectedVideo,
        processing: { stage: "queued", attempts: 0 },
      },
    });
    expect(getOpenAiKeyMock).toHaveBeenCalledWith("openai");
    expect(getOpenAiKeyMock).toHaveBeenCalledWith("gemini");
    expect(getOpenAiKeyMock).toHaveBeenCalledWith("groq");
    expect(dbMock.update).not.toHaveBeenCalled();
  });

  it("queues one combined review for submitted text and every attached video", async () => {
    const videoOne = "https://storage.example.com/uploads/center-a/speaking-1.mp4";
    const videoTwo = "https://storage.example.com/uploads/center-a/speaking-2.mov";
    let insertedReview: any;
    selectQueue.push(
      [{ ...submissionContext, submissionAttachments: [videoOne, "https://storage.example.com/uploads/image.png", videoTwo] }],
      [{ contentType: "homework" }],
      [{ id: "staff-1" }],
      [{ id: "department-assignment-1" }],
      [],
      [],
    );
    getModeMock.mockResolvedValue({ gradingProvider: "gemini" });
    getProvidersMock.mockResolvedValue(["gemini"]);
    dbMock.insert.mockImplementation(() => ({
      values: (value: any) => {
        insertedReview = value;
        return { returning: async () => [{ id: "combined-review-1" }] };
      },
    }));

    const response = await request(makeApp())
      .post("/api/learning-overview/homework-ai/submissions/submission-1/reviews")
      .send({ sourceType: "combined" });

    expect(response.status).toBe(202);
    expect(response.body).toMatchObject({ id: "combined-review-1", status: "queued", sourceType: "combined" });
    expect(insertedReview).toMatchObject({
      sourceType: "combined",
      promptVersion: "homework-batch-v1",
      speechAnalysis: {
        processing: { stage: "queued", attempts: 0 },
        batchSources: [
          { sourceKey: "text", label: "A — BÀI VIẾT", sourceType: "text", status: "queued" },
          { label: "B — VIDEO 1", sourceType: "video", videoUrl: videoOne, status: "queued" },
          { label: "C — VIDEO 2", sourceType: "video", videoUrl: videoTwo, status: "queued" },
        ],
      },
    });
  });

  it("queues a video-only combined review without requiring text input", async () => {
    const videoUrl = "https://storage.example.com/uploads/center-a/response.mov";
    let insertedReview: any;
    selectQueue.push(
      [{ ...submissionContext, submissionContent: "", submissionAttachments: [videoUrl] }],
      [{ contentType: "homework" }],
      [{ id: "staff-1" }],
      [{ id: "department-assignment-1" }],
      [],
      [],
    );
    getModeMock.mockResolvedValue({ gradingProvider: "gemini" });
    getProvidersMock.mockResolvedValue(["gemini"]);
    dbMock.insert.mockImplementation(() => ({
      values: (value: any) => {
        insertedReview = value;
        return { returning: async () => [{ id: "video-only-batch" }] };
      },
    }));

    const response = await request(makeApp())
      .post("/api/learning-overview/homework-ai/submissions/submission-1/reviews")
      .send({ sourceType: "combined" });

    expect(response.status).toBe(202);
    expect(insertedReview.speechAnalysis.batchSources).toMatchObject([
      { sourceType: "video", label: "A — VIDEO 1", videoUrl, status: "queued" },
    ]);
  });

  it("resumes a failed combined review without dropping completed source results", async () => {
    const videoUrl = "https://storage.example.com/uploads/center-a/speaking-1.mp4";
    const assignment = {
      sessionContentId: "assignment-1",
      title: "Homework",
      description: "Write a short paragraph.",
      dueDate: null,
    };
    const inputFingerprint = createHash("sha256").update(JSON.stringify({
      promptVersion: "text-homework-v4-sectioned-feedback+video-homework-v2-off-topic-scoring",
      sourceType: "combined",
      assignment,
      rubric,
      answer: "<p>My answer.</p>",
      videoUrls: [videoUrl],
    })).digest("hex");
    const failedReview = {
      ...review,
      sourceType: "combined",
      status: "failed",
      inputFingerprint,
      aiResult: { sourceResults: [{ sourceKey: "text", scoreOutOfTen: 8 }] },
      speechAnalysis: {
        processing: { stage: "failed", attempts: 3 },
        batchSources: [
          { sourceKey: "text", sourceType: "text", status: "completed" },
          { sourceKey: "video-1", sourceType: "video", status: "failed", errorMessage: "temporary error" },
        ],
      },
    };
    const resumedReview = { ...failedReview, status: "queued" };
    selectQueue.push(
      [{ ...submissionContext, submissionAttachments: [videoUrl] }],
      [{ contentType: "homework" }],
      [{ id: "staff-1" }],
      [{ id: "department-assignment-1" }],
      [failedReview],
    );
    getModeMock.mockResolvedValue({ gradingProvider: "gemini" });
    getProvidersMock.mockResolvedValue(["gemini"]);
    dbMock.update.mockImplementationOnce(() => writeBuilder([resumedReview], updateCaptures));

    const response = await request(makeApp())
      .post("/api/learning-overview/homework-ai/submissions/submission-1/reviews")
      .send({ sourceType: "combined" });

    expect(response.status).toBe(202);
    expect(response.body).toMatchObject({ id: "review-1", status: "queued", resumed: true });
    expect(updateCaptures[0]).toMatchObject({
      status: "queued",
      speechAnalysis: {
        batchSources: [
          { sourceKey: "text", status: "completed" },
          { sourceKey: "video-1", status: "queued" },
        ],
        processing: { attempts: 0, stage: "queued", leaseToken: null },
      },
    });
  });

  it("processes text and videos in one batch and stores per-source draft results", async () => {
    const videoUrl = "https://storage.example.com/uploads/center-a/speaking-1.mp4";
    const assignment = {
      sessionContentId: "assignment-1",
      title: "Homework",
      description: "Write a short paragraph.",
      dueDate: null,
    };
    const videoSourceFingerprint = createHash("sha256")
      .update(`submission-1:${videoUrl}`)
      .digest("hex");
    const batchSources = [
      {
        sourceKey: "text",
        sourceType: "text",
        label: "A — BÀI VIẾT",
        sourceFingerprint: "a".repeat(64),
        status: "queued",
      },
      {
        sourceKey: "video-1",
        sourceType: "video",
        label: "B — VIDEO 1",
        sourceFingerprint: videoSourceFingerprint,
        inputFingerprint: "b".repeat(64),
        videoUrl,
        videoName: "speaking-1.mp4",
        status: "queued",
        transcript: "",
        transcription: null,
      },
    ];
    selectQueue.push([{ ...submissionContext, submissionAttachments: [videoUrl] }], []);
    getModeMock.mockResolvedValue({ gradingProvider: "gemini" });
    getProvidersMock.mockResolvedValue(["gemini"]);
    getOpenAiKeyMock.mockResolvedValue("center-configured-key");
    const textResult = {
      suggestedTotalScore: 8,
      maxScore: 10,
      criteria: [{ criterionId: "clarity", criterionName: "Clarity", score: 8, maxScore: 10, feedback: "Clear.", evidence: [], issues: [] }],
      overallFeedback: "Nhận xét chung: Bài viết rõ ràng.",
      strengths: [],
      weaknesses: [],
      improvementSuggestions: [],
    };
    const videoResult = {
      suggestedTotalScore: 6,
      maxScore: 10,
      criteria: [{ criterionId: "clarity", criterionName: "Clarity", score: 6, maxScore: 10, feedback: "Some details need work.", evidence: [], issues: [] }],
      overallFeedback: "Nhận xét chung: Bài nói cần bổ sung nội dung.",
      strengths: [],
      weaknesses: [],
      improvementSuggestions: [],
      videoAnalysis: {
        transcriptAdequate: true,
        adequacyReason: "",
        warnings: [],
        dimensions: [
          { id: "content", label: "Nội dung bài nói", score: 6, maxScore: 10, feedback: "Đủ rõ.", evidence: [], issues: [] },
          { id: "grammar", label: "Ngữ pháp", score: 6, maxScore: 10, feedback: "Có lỗi nhỏ.", evidence: [], issues: [] },
          { id: "vocabulary", label: "Từ vựng", score: 6, maxScore: 10, feedback: "Từ vựng phù hợp.", evidence: [], issues: [] },
          { id: "task_completion", label: "Hoàn thành yêu cầu", score: 6, maxScore: 10, feedback: "Đủ ý chính.", evidence: [], issues: [] },
        ],
      },
    };
    gradeTextMock.mockResolvedValue(textResult);
    gradeVideoMock.mockResolvedValue(videoResult);
    const segments = [{
      index: 0,
      startSeconds: 0,
      endSeconds: 3,
      text: "A clear spoken answer.",
      provider: "openai",
      model: "whisper",
    }];
    transcribeVideoMock.mockImplementation(async ({ onSegment }: any) => {
      await onSegment(segments);
      return {
        transcript: "A clear spoken answer.",
        segments,
        warnings: [],
        fallbackUsed: false,
        durationSeconds: 3,
        model: "whisper",
      };
    });
    aggregateSourcesMock.mockImplementation((sources: any[], effectiveRubric: any) => ({
      suggestedTotalScore: 7,
      maxScore: effectiveRubric.maxScore,
      criteria: [{
        criterionId: effectiveRubric.criteria[0].id,
        criterionName: effectiveRubric.criteria[0].name,
        score: 7,
        maxScore: effectiveRubric.criteria[0].maxScore,
        feedback: "Combined.",
        evidence: [],
        issues: [],
      }],
      overallFeedback: "Combined source average.",
      strengths: [],
      weaknesses: [],
      improvementSuggestions: [],
      sourceResults: sources,
    }));

    await processCombinedReview({
      id: "combined-review-1",
      studentSessionContentId: "submission-1",
      status: "processing",
      provider: "gemini",
      inputFingerprint: createHash("sha256").update(JSON.stringify({
        promptVersion: "text-homework-v4-sectioned-feedback+video-homework-v2-off-topic-scoring",
        sourceType: "combined",
        assignment,
        rubric,
        answer: "<p>My answer.</p>",
        videoUrls: [videoUrl],
      })).digest("hex"),
      assignmentSnapshot: assignment,
      rubricSnapshot: rubric,
      aiResult: null,
      speechAnalysis: {
        processing: { stage: "claimed", leaseToken: "lease-1" },
        batchSources,
      },
    }, "lease-1");

    expect(gradeTextMock).toHaveBeenCalledOnce();
    expect(transcribeVideoMock).toHaveBeenCalledOnce();
    expect(gradeVideoMock).toHaveBeenCalledOnce();
    const completionCall = poolMock.query.mock.calls.at(-1);
    expect(completionCall?.[0]).toContain("status = 'completed'");
    const savedResult = JSON.parse(completionCall?.[1]?.[2] as string);
    expect(savedResult.sourceResults).toHaveLength(2);
    expect(savedResult.sourceResults.map((source: any) => source.scoreOutOfTen)).toEqual([8, 6]);
  });

  it("processes a text-only combined review without requesting speech-to-text", async () => {
    selectQueue.push([{ ...submissionContext, submissionAttachments: [] }]);
    getModeMock.mockResolvedValue({ gradingProvider: "gemini" });
    getProvidersMock.mockResolvedValue(["gemini"]);
    gradeTextMock.mockResolvedValue({
      suggestedTotalScore: 8,
      maxScore: 10,
      criteria: [{ criterionId: "clarity", criterionName: "Clarity", score: 8, maxScore: 10, feedback: "Clear.", evidence: [], issues: [] }],
      overallFeedback: "Nhận xét chung: Rõ ràng.",
      strengths: [],
      weaknesses: [],
      improvementSuggestions: [],
    });
    aggregateSourcesMock.mockImplementation((sources: any[], effectiveRubric: any) => ({
      suggestedTotalScore: 8,
      maxScore: effectiveRubric.maxScore,
      criteria: [{
        criterionId: effectiveRubric.criteria[0].id,
        criterionName: effectiveRubric.criteria[0].name,
        score: 8,
        maxScore: effectiveRubric.criteria[0].maxScore,
        feedback: "Combined.",
        evidence: [],
        issues: [],
      }],
      overallFeedback: "Text only.",
      strengths: [],
      weaknesses: [],
      improvementSuggestions: [],
      sourceResults: sources,
    }));
    const assignment = {
      sessionContentId: "assignment-1",
      title: "Homework",
      description: "Write a short paragraph.",
      dueDate: null,
    };
    const fingerprint = createHash("sha256").update(JSON.stringify({
      promptVersion: "text-homework-v4-sectioned-feedback+video-homework-v2-off-topic-scoring",
      sourceType: "combined",
      assignment,
      rubric,
      answer: "<p>My answer.</p>",
      videoUrls: [],
    })).digest("hex");

    await processCombinedReview({
      id: "text-only-batch",
      studentSessionContentId: "submission-1",
      status: "processing",
      provider: "gemini",
      inputFingerprint: fingerprint,
      assignmentSnapshot: assignment,
      rubricSnapshot: rubric,
      aiResult: null,
      speechAnalysis: {
        processing: { stage: "claimed", leaseToken: "lease-text" },
        batchSources: [{
          sourceKey: "text",
          sourceType: "text",
          label: "A — BÀI VIẾT",
          sourceFingerprint: "a".repeat(64),
          status: "queued",
        }],
      },
    }, "lease-text");

    expect(gradeTextMock).toHaveBeenCalledOnce();
    expect(transcribeVideoMock).not.toHaveBeenCalled();
  });

  it("resumes a worker retry from saved source grades and transcript without repeating paid calls", async () => {
    const videoUrl = "https://storage.example.com/uploads/center-a/speaking-1.mp4";
    const assignment = {
      sessionContentId: "assignment-1",
      title: "Homework",
      description: "Write a short paragraph.",
      dueDate: null,
    };
    const videoSourceFingerprint = createHash("sha256")
      .update(`submission-1:${videoUrl}`)
      .digest("hex");
    const savedTextResult = {
      suggestedTotalScore: 8,
      maxScore: 10,
      criteria: [{ criterionId: "clarity", criterionName: "Clarity", score: 8, maxScore: 10, feedback: "Clear.", evidence: [], issues: [] }],
      overallFeedback: "Nhận xét chung: Bài viết rõ ràng.",
      strengths: [],
      weaknesses: [],
      improvementSuggestions: [],
    };
    const savedSegments = [{
      index: 0,
      startSeconds: 0,
      endSeconds: 3,
      text: "A clear spoken answer.",
      provider: "openai",
      model: "whisper",
    }];
    selectQueue.push([{ ...submissionContext, submissionAttachments: [videoUrl] }]);
    getModeMock.mockResolvedValue({ gradingProvider: "gemini" });
    getProvidersMock.mockResolvedValue(["gemini"]);
    gradeTextMock.mockResolvedValue(savedTextResult);
    gradeVideoMock.mockResolvedValue({
      ...savedTextResult,
      suggestedTotalScore: 6,
      videoAnalysis: {
        transcriptAdequate: true,
        adequacyReason: "",
        warnings: [],
        dimensions: [
          { id: "content", label: "Nội dung bài nói", score: 6, maxScore: 10, feedback: "", evidence: [], issues: [] },
          { id: "grammar", label: "Ngữ pháp", score: 6, maxScore: 10, feedback: "", evidence: [], issues: [] },
          { id: "vocabulary", label: "Từ vựng", score: 6, maxScore: 10, feedback: "", evidence: [], issues: [] },
          { id: "task_completion", label: "Hoàn thành yêu cầu", score: 6, maxScore: 10, feedback: "", evidence: [], issues: [] },
        ],
      },
    });
    aggregateSourcesMock.mockImplementation((sources: any[], effectiveRubric: any) => ({
      suggestedTotalScore: 7,
      maxScore: effectiveRubric.maxScore,
      criteria: [{
        criterionId: effectiveRubric.criteria[0].id,
        criterionName: effectiveRubric.criteria[0].name,
        score: 7,
        maxScore: effectiveRubric.criteria[0].maxScore,
        feedback: "Combined.",
        evidence: [],
        issues: [],
      }],
      overallFeedback: "Combined source average.",
      strengths: [],
      weaknesses: [],
      improvementSuggestions: [],
      sourceResults: sources,
    }));

    await processCombinedReview({
      id: "combined-review-2",
      studentSessionContentId: "submission-1",
      status: "processing",
      provider: "gemini",
      inputFingerprint: createHash("sha256").update(JSON.stringify({
        promptVersion: "text-homework-v4-sectioned-feedback+video-homework-v2-off-topic-scoring",
        sourceType: "combined",
        assignment,
        rubric,
        answer: "<p>My answer.</p>",
        videoUrls: [videoUrl],
      })).digest("hex"),
      assignmentSnapshot: assignment,
      rubricSnapshot: rubric,
      aiResult: {
        sourceResults: [{
          sourceKey: "text",
          sourceType: "text",
          label: "A — BÀI VIẾT",
          sourceFingerprint: "a".repeat(64),
          scoreOutOfTen: 8,
          aiResult: savedTextResult,
        }],
      },
      speechAnalysis: {
        processing: { stage: "claimed", leaseToken: "lease-2" },
        batchSources: [
          {
            sourceKey: "text",
            sourceType: "text",
            label: "A — BÀI VIẾT",
            sourceFingerprint: "a".repeat(64),
            status: "completed",
          },
          {
            sourceKey: "video-1",
            sourceType: "video",
            label: "B — VIDEO 1",
            sourceFingerprint: videoSourceFingerprint,
            videoUrl,
            videoName: "speaking-1.mp4",
            status: "failed",
            transcript: "A clear spoken answer.",
            transcription: {
              sourceFingerprint: videoSourceFingerprint,
              status: "completed",
              providersUsed: ["openai"],
              segments: savedSegments,
              warnings: [],
            },
          },
        ],
      },
    }, "lease-2");

    expect(gradeTextMock).not.toHaveBeenCalled();
    expect(transcribeVideoMock).not.toHaveBeenCalled();
    expect(gradeVideoMock).toHaveBeenCalledOnce();
  });

  it("rejects video grading only when no Speech-to-Text provider is configured", async () => {
    selectQueue.push(
      [{ ...submissionContext, submissionAttachments: ["https://storage.example.com/uploads/center-a/speaking.mp4"] }],
      [{ contentType: "homework" }],
      [{ id: "staff-1" }],
      [{ id: "department-assignment-1" }],
      [],
      [],
      [],
    );
    getOpenAiKeyMock.mockResolvedValue(null);
    getProvidersMock.mockResolvedValue(["gemini"]);

    const response = await request(makeApp())
      .post("/api/learning-overview/homework-ai/submissions/submission-1/reviews")
      .send({ sourceType: "video", videoUrl: "https://storage.example.com/uploads/center-a/speaking.mp4" });

    expect(response.status).toBe(503);
    expect(response.body.message).toContain("OpenAI, Gemini hoặc Groq");
    expect(dbMock.insert).not.toHaveBeenCalled();
  });

  it("reuses a saved transcript when the teacher requests another video grading pass", async () => {
    const selectedVideo = "https://storage.example.com/uploads/center-a/speaking-1.mp4";
    const sourceFingerprint = createHash("sha256")
      .update(`submission-1:${selectedVideo}`)
      .digest("hex");
    const savedTranscript = {
      sourceFingerprint,
      provider: "openai",
      model: "gpt-transcribe",
      status: "completed",
      durationSeconds: 12,
      segments: [{ index: 0, startSeconds: 0, endSeconds: 12, text: "I visited my grandmother." }],
      warnings: ["Review transcript against the original video."],
    };
    let insertedReview: any;
    selectQueue.push(
      [{ ...submissionContext, submissionAttachments: [selectedVideo] }],
      [{ contentType: "homework" }],
      [{ id: "staff-1" }],
      [{ id: "department-assignment-1" }],
      [{ ...review, sourceType: "video", status: "completed", inputFingerprint: "previous-video-review" }],
      [],
      [{ transcript: "I visited my grandmother.", speechAnalysis: { transcription: savedTranscript } }],
    );
    getModeMock.mockResolvedValue({ gradingProvider: "gemini" });
    getProvidersMock.mockResolvedValue(["gemini"]);
    dbMock.insert.mockImplementation(() => ({
      values: (value: any) => {
        insertedReview = value;
        return { returning: async () => [{ id: "video-review-2" }] };
      },
    }));

    const response = await request(makeApp())
      .post("/api/learning-overview/homework-ai/submissions/submission-1/reviews")
      .send({ sourceType: "video", videoUrl: selectedVideo, regrade: true });

    expect(response.status).toBe(202);
    expect(insertedReview.transcript).toBe("I visited my grandmother.");
    expect(insertedReview.speechAnalysis.transcription).toMatchObject({
      sourceFingerprint,
      model: "gpt-transcribe",
      status: "completed",
    });
    expect(insertedReview.speechAnalysis.sourceVideoUrl).toBe(selectedVideo);
  });

  it("rejects a video URL that is not one of this submission's attachments", async () => {
    selectQueue.push(
      [submissionContext],
      [{ contentType: "homework" }],
    );

    const response = await request(makeApp())
      .post("/api/learning-overview/homework-ai/submissions/submission-1/reviews")
      .send({ sourceType: "video", videoUrl: "https://attacker.example/video.mp4" });

    expect(response.status).toBe(400);
    expect(dbMock.insert).not.toHaveBeenCalled();
    expect(getOpenAiKeyMock).not.toHaveBeenCalled();
  });

  it("requires the existing My Space grading permission before using OpenAI", async () => {
    const selectedVideo = "https://storage.example.com/uploads/center-a/speaking-1.mp4";
    permissionMock.mockResolvedValue(false);
    selectQueue.push(
      [{ ...submissionContext, submissionAttachments: [selectedVideo] }],
      [{ contentType: "homework" }],
      [{ id: "staff-1" }],
      [{ id: "department-assignment-1" }],
    );

    const response = await request(makeApp())
      .post("/api/my-space/homework-ai/submissions/submission-1/reviews")
      .send({ sourceType: "video", videoUrl: selectedVideo });

    expect(response.status).toBe(403);
    expect(getOpenAiKeyMock).not.toHaveBeenCalled();
    expect(dbMock.insert).not.toHaveBeenCalled();
  });

  it("returns a matching completed review without creating duplicate AI work", async () => {
    selectQueue.push(
      [submissionContext],
      [{ contentType: "homework" }],
      [{ id: "staff-1" }],
      [{ id: "department-assignment-1" }],
      [review],
    );
    getModeMock.mockResolvedValue({ gradingProvider: "gemini" });
    getProvidersMock.mockResolvedValue(["gemini"]);

    const response = await request(makeApp())
      .post("/api/learning-overview/homework-ai/submissions/submission-1/reviews")
      .send({ regrade: false });

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ id: "review-1", reused: true });
    expect(dbMock.insert).not.toHaveBeenCalled();
    expect(dbMock.update).not.toHaveBeenCalled();
  });

  it("starts a separate review when the teacher explicitly requests regrading", async () => {
    selectQueue.push(
      [submissionContext],
      [{ contentType: "homework" }],
      [{ id: "staff-1" }],
      [{ id: "department-assignment-1" }],
      [review],
      [],
    );
    getModeMock.mockResolvedValue({ gradingProvider: "gemini" });
    getProvidersMock.mockResolvedValue(["gemini"]);
    dbMock.insert.mockImplementation(() => ({
      values: () => ({
        returning: async () => [{ id: "review-2" }],
      }),
    }));

    const response = await request(makeApp())
      .post("/api/learning-overview/homework-ai/submissions/submission-1/reviews")
      .send({ regrade: true });

    expect(response.status).toBe(202);
    expect(response.body).toMatchObject({ id: "review-2", status: "queued" });
    expect(dbMock.insert).toHaveBeenCalledOnce();
    expect(dbMock.update).not.toHaveBeenCalled();
  });

  it("falls back to another configured provider and records the provider that succeeds", async () => {
    const queuedReview = { ...review, status: "queued", provider: "groq", aiResult: null };
    selectQueue.push([queuedReview], [submissionContext]);
    getModeMock.mockResolvedValue({ gradingProvider: "groq" });
    getProvidersMock.mockResolvedValue(["openai", "gemini", "groq"]);
    gradeTextMock
      .mockRejectedValueOnce({ status: 401, message: "Unauthorized" })
      .mockResolvedValueOnce(review.aiResult);

    await processReview("review-1");

    expect(gradeTextMock.mock.calls.map(([provider]) => provider)).toEqual(["groq", "openai"]);
    expect(updateCaptures[1]).toMatchObject({
      status: "completed",
      provider: "openai",
      model: "test-model",
    });
  });

  it("falls back for AI rubric proposals and records the successful provider", async () => {
    selectQueue.push(
      [{ id: "staff-1" }],
      [{ id: "department-assignment-1" }],
      [submissionWithoutRubric],
      [{ contentType: "homework" }],
      [],
    );
    getModeMock.mockResolvedValue({ gradingProvider: "groq" });
    getProvidersMock.mockResolvedValue(["gemini", "groq"]);
    proposeRubricMock
      .mockRejectedValueOnce({ status: 401, message: "Unauthorized" })
      .mockResolvedValueOnce(rubric);
    dbMock.insert.mockImplementation(() => ({
      values: () => ({ returning: async () => [{ id: "proposal-1" }] }),
    }));
    dbMock.update.mockImplementation(() => writeBuilder([{
      id: "proposal-1",
      status: "proposed",
      provider: "gemini",
      model: "test-model",
      proposedRubric: rubric,
    }], updateCaptures));

    const response = await request(makeApp())
      .post("/api/learning-overview/homework-ai/submissions/submission-1/rubric-proposals")
      .send({});

    expect(response.status).toBe(200);
    expect(proposeRubricMock.mock.calls.map(([provider]) => provider)).toEqual(["groq", "gemini"]);
    expect(updateCaptures.at(-1)).toMatchObject({ provider: "gemini", model: "test-model" });
  });

  it("saves a teacher revision separately without updating the official submission", async () => {
    selectQueue.push(
      [review],
      [{ id: "staff-1" }],
      [{ id: "department-assignment-1" }],
    );
    const updatedReview = { ...review, teacherRevision: { ...review.teacherRevision, totalScore: 7 } };
    dbMock.update.mockImplementation(() => writeBuilder([updatedReview], updateCaptures));

    const response = await request(makeApp())
      .patch("/api/learning-overview/homework-ai/reviews/review-1")
      .send({
        ...review.teacherRevision,
        totalScore: 7,
        criteria: [{ ...review.teacherRevision.criteria[0], score: 7 }],
      });

    expect(response.status).toBe(200);
    expect(updateCaptures).toHaveLength(1);
    expect(updateCaptures[0]).toHaveProperty("teacherRevision");
    expect(updateCaptures[0]).not.toHaveProperty("aiResult");
    expect(dbMock.transaction).not.toHaveBeenCalled();
  });

  it("applies the teacher-confirmed revision and keeps the original AI result", async () => {
    const directReview = {
      ...review,
      aiResult: {
        suggestedTotalScore: 6,
        maxScore: 10,
        criteria: [{
          criterionId: "overall",
          criterionName: "Đánh giá tổng thể",
          score: 6,
          maxScore: 10,
          feedback: "",
          evidence: [],
          issues: [],
        }],
        overallFeedback: "AI suggestion",
        strengths: [],
        weaknesses: [],
        improvementSuggestions: [],
      },
      teacherRevision: {
        totalScore: 6,
        maxScore: 10,
        criteria: [{
          criterionId: "overall",
          criterionName: "Đánh giá tổng thể",
          score: 6,
          maxScore: 10,
          feedback: "",
          evidence: [],
          issues: [],
        }],
        overallFeedback: "AI suggestion",
        strengths: [],
        weaknesses: [],
        improvementSuggestions: [],
      },
    };
    selectQueue.push(
      [directReview],
      [submissionContext],
      [{ id: "staff-1" }],
      [{ id: "department-assignment-1" }],
      [directReview],
      [{
        id: "submission-1",
        submissionContent: "<p>My answer.</p>",
        score: "5 / 10",
        gradingComment: "Manual comment",
        gradedByUserId: "previous-teacher",
      }],
    );
    const transaction = {
      select: vi.fn().mockImplementation(() => selectBuilder(selectQueue.shift() ?? [])),
      update: vi.fn().mockImplementation(() => writeBuilder([], updateCaptures)),
    };
    dbMock.transaction.mockImplementation(async (callback: (tx: any) => Promise<unknown>) => callback(transaction));

    const response = await request(makeApp())
      .post("/api/learning-overview/homework-ai/reviews/review-1/confirm")
      .send({ score: "7 / 10", gradingComment: "Teacher edited comment" });

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ success: true, score: "7 / 10", gradingComment: "Teacher edited comment" });
    expect(updateCaptures).toHaveLength(2);
    expect(updateCaptures[0]).toMatchObject({
      score: "7 / 10",
      gradingComment: "Teacher edited comment",
      gradedByUserId: "teacher-user",
    });
    expect(updateCaptures[1]).toMatchObject({
      decisionStatus: "applied",
      appliedByUserId: "teacher-user",
    });
    expect(updateCaptures[1]).not.toHaveProperty("aiResult");
    expect(updateCaptures[1].teacherRevision).toMatchObject({
      totalScore: 6,
      scoreText: "7 / 10",
      gradingComment: "Teacher edited comment",
    });
    expect(updateCaptures[1].appliedSnapshot).toMatchObject({
      suggestedTotalScore: 6,
      scoreText: "7 / 10",
      gradingComment: "Teacher edited comment",
    });
    expect(updateCaptures[1].previousOfficialSnapshot).toMatchObject({
      score: "5 / 10",
      gradingComment: "Manual comment",
      gradedByUserId: "previous-teacher",
    });
    expect(notificationMock).toHaveBeenCalledWith(
      "submission-1",
      "7 / 10",
      "Teacher edited comment",
      "teacher-user",
    );
  });

  it("confirms a video suggestion only into the official grade and retains its video analysis", async () => {
    const selectedVideo = "https://storage.example.com/uploads/center-a/speaking-1.mp4";
    const assignmentSnapshot = {
      sessionContentId: "assignment-1",
      title: "Homework",
      description: "Write a short paragraph.",
      dueDate: null,
    };
    const videoFingerprint = createHash("sha256").update(JSON.stringify({
      promptVersion: "video-homework-v2-off-topic-scoring",
      sourceType: "video",
      assignment: assignmentSnapshot,
      rubric,
      videoUrl: selectedVideo,
    })).digest("hex");
    const videoAnalysis = {
      transcriptAdequate: true,
      adequacyReason: "Transcript đủ rõ.",
      transcriptionConfidence: "unavailable",
      warnings: ["Đối chiếu transcript với video gốc."],
      dimensions: [
        { id: "content", label: "Nội dung bài nói", score: 7, maxScore: 10, feedback: "Đủ ý.", evidence: [], issues: [] },
        { id: "grammar", label: "Ngữ pháp", score: 6, maxScore: 10, feedback: "Có lỗi.", evidence: [], issues: [] },
        { id: "vocabulary", label: "Từ vựng", score: 7, maxScore: 10, feedback: "Phù hợp.", evidence: [], issues: [] },
        { id: "task_completion", label: "Hoàn thành yêu cầu", score: 5, maxScore: 10, feedback: "Thiếu phần kết.", evidence: [], issues: [] },
      ],
    };
    const videoReview = {
      ...review,
      sourceType: "video",
      inputFingerprint: videoFingerprint,
      assignmentSnapshot,
      speechAnalysis: { sourceVideoUrl: selectedVideo },
      aiResult: { ...review.aiResult, videoAnalysis },
      teacherRevision: review.teacherRevision,
    };
    const contextWithVideo = { ...submissionContext, submissionAttachments: [selectedVideo] };
    selectQueue.push(
      [videoReview],
      [contextWithVideo],
      [{ id: "staff-1" }],
      [{ id: "department-assignment-1" }],
      [videoReview],
      [{
        id: "submission-1",
        submissionContent: submissionContext.submissionContent,
        score: null,
        gradingComment: null,
        gradedByUserId: null,
      }],
    );
    const transaction = {
      select: vi.fn().mockImplementation(() => selectBuilder(selectQueue.shift() ?? [])),
      update: vi.fn().mockImplementation(() => writeBuilder([], updateCaptures)),
    };
    dbMock.transaction.mockImplementation(async (callback: (tx: any) => Promise<unknown>) => callback(transaction));

    const response = await request(makeApp())
      .post("/api/learning-overview/homework-ai/reviews/review-1/confirm")
      .send({ score: "6 / 10", gradingComment: "Teacher checked video transcript." });

    expect(response.status).toBe(200);
    expect(updateCaptures[0]).toMatchObject({
      score: "6 / 10",
      gradingComment: "Teacher checked video transcript.",
    });
    expect(updateCaptures[1].aiResult).toBeUndefined();
    expect(updateCaptures[1].appliedSnapshot.videoAnalysis).toMatchObject({
      transcriptAdequate: true,
      dimensions: expect.arrayContaining([
        expect.objectContaining({ id: "task_completion", score: 5 }),
      ]),
    });
    expect(notificationMock).toHaveBeenCalledWith(
      "submission-1",
      "6 / 10",
      "Teacher checked video transcript.",
      "teacher-user",
    );
  });

  it("confirms the combined score and keeps source-level AI results in the audit snapshot", async () => {
    const videoUrl = "https://storage.example.com/uploads/center-a/speaking-1.mp4";
    const assignment = {
      sessionContentId: "assignment-1",
      title: "Homework",
      description: "Write a short paragraph.",
      dueDate: null,
    };
    const combinedFingerprint = createHash("sha256").update(JSON.stringify({
      promptVersion: "text-homework-v4-sectioned-feedback+video-homework-v2-off-topic-scoring",
      sourceType: "combined",
      assignment,
      rubric,
      answer: "<p>My answer.</p>",
      videoUrls: [videoUrl],
    })).digest("hex");
    const combinedReview = {
      ...review,
      sourceType: "combined",
      inputFingerprint: combinedFingerprint,
      assignmentSnapshot: assignment,
      aiResult: {
        ...review.aiResult,
        sourceResults: [
          {
            sourceKey: "text",
            sourceType: "text",
            label: "A — BÀI VIẾT",
            sourceFingerprint: "a".repeat(64),
            scoreOutOfTen: 8,
            aiResult: review.aiResult,
          },
          {
            sourceKey: "video-1",
            sourceType: "video",
            label: "B — VIDEO 1",
            sourceFingerprint: "b".repeat(64),
            scoreOutOfTen: 6,
            aiResult: review.aiResult,
          },
        ],
      },
    };
    const contextWithVideo = { ...submissionContext, submissionAttachments: [videoUrl] };
    selectQueue.push(
      [combinedReview],
      [contextWithVideo],
      [{ id: "staff-1" }],
      [{ id: "department-assignment-1" }],
      [combinedReview],
      [{
        id: "submission-1",
        submissionContent: "<p>My answer.</p>",
        score: null,
        gradingComment: null,
        gradedByUserId: null,
      }],
    );
    const transaction = {
      select: vi.fn().mockImplementation(() => selectBuilder(selectQueue.shift() ?? [])),
      update: vi.fn().mockImplementation(() => writeBuilder([], updateCaptures)),
    };
    dbMock.transaction.mockImplementation(async (callback: (tx: any) => Promise<unknown>) => callback(transaction));

    const response = await request(makeApp())
      .post("/api/learning-overview/homework-ai/reviews/review-1/confirm")
      .send({ score: "7 / 10", gradingComment: "A — BÀI VIẾT... B — VIDEO 1..." });

    expect(response.status).toBe(200);
    expect(updateCaptures[0]).toMatchObject({
      score: "7 / 10",
      gradingComment: "A — BÀI VIẾT... B — VIDEO 1...",
    });
    expect(updateCaptures[1].appliedSnapshot.sourceResults).toHaveLength(2);
    expect(updateCaptures[1].aiResult).toBeUndefined();
  });

  it("rejects confirmation when the student has changed the submitted text", async () => {
    selectQueue.push(
      [review],
      [{ ...submissionContext, submissionContent: "<p>Updated answer.</p>" }],
      [{ id: "staff-1" }],
      [{ id: "department-assignment-1" }],
    );

    const response = await request(makeApp())
      .post("/api/learning-overview/homework-ai/reviews/review-1/confirm")
      .send({});

    expect(response.status).toBe(409);
    expect(response.body.message).toContain("đã thay đổi");
    expect(dbMock.transaction).not.toHaveBeenCalled();
    expect(dbMock.update).not.toHaveBeenCalled();
    expect(notificationMock).not.toHaveBeenCalled();
  });
});
