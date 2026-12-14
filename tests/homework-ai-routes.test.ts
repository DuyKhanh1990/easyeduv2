import express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { processReview, registerHomeworkAIRoutes, safeProviderError } from "../server/routes/homework-ai.routes";

const { dbMock, permissionMock, notificationMock, getModeMock, getProvidersMock, gradeTextMock, proposeRubricMock } = vi.hoisted(() => ({
  dbMock: {
    select: vi.fn(),
    insert: vi.fn(),
    update: vi.fn(),
    transaction: vi.fn(),
  },
  permissionMock: vi.fn(),
  notificationMock: vi.fn(),
  getModeMock: vi.fn(),
  getProvidersMock: vi.fn(),
  gradeTextMock: vi.fn(),
  proposeRubricMock: vi.fn(),
}));

vi.mock("../server/db", () => ({ db: dbMock }));
vi.mock("../server/lib/my-space-assignments-permissions", () => ({
  hasMySpaceAssignmentsWritePermission: permissionMock,
}));
vi.mock("../server/lib/attendance-notification", () => ({
  sendHomeworkScoreNotification: notificationMock,
}));
vi.mock("../server/routes/ai-settings.routes", () => ({
  getGradingMode: getModeMock,
}));
vi.mock("../server/routes/ai.routes", () => ({
  getAvailableProviders: getProvidersMock,
}));
vi.mock("../server/services/homework-ai-grading.service", () => ({
  buildOfficialHomeworkComment: vi.fn(() => "Teacher-approved comment"),
  getHomeworkAIModel: vi.fn(() => "test-model"),
  gradeHomeworkText: gradeTextMock,
  HOMEWORK_AI_PROMPT_VERSION: "text-homework-v4-sectioned-feedback",
  HOMEWORK_RUBRIC_PROMPT_VERSION: "rubric-proposal-v1",
  homeworkHtmlToPlainText: (value: string) => value.replace(/<[^>]*>/g, " ").trim(),
  MAX_HOMEWORK_TEXT_CHARS: 25_000,
  proposeHomeworkRubric: proposeRubricMock,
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
    gradeTextMock.mockReset();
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
