import type { Express } from "express";
import { z } from "zod";
import {
  getExamSections,
  getExamSection,
  createExamSection,
  updateExamSection,
  deleteExamSection,
  getExamIdBySectionId,
  importIELTSParts,
} from "../storage/exam-section.storage";
import { getExam } from "../storage/exam.storage";
import { insertExamSectionSchema } from "@shared/schema";
import { examPreviewCache } from "../cache/exam-preview.cache";
import {
  getIELTSQuestionAnswerSlotCount,
  ieltsAnswerFormatSchema,
} from "@shared/ielts-import";
import { validateIELTSReadingQuestionInventory } from "../lib/ielts-reading-slot-integrity";

const ieltsImportedQuestionSchema = z.object({
  type: z.enum(["single_choice", "multiple_choice", "fill_blank", "dropdown", "essay", "matching"]),
  title: z.string().max(500).nullable().optional(),
  content: z.string().trim().min(1).max(30_000),
  mediaImageUrl: z.string().max(5_000).nullable().optional(),
  mediaAudioUrl: z.string().max(5_000).nullable().optional(),
  options: z.unknown().nullable().optional(),
  correctAnswer: z.string().max(10_000).nullable().optional(),
  score: z.union([z.string(), z.number()]).transform((value) => String(value)),
  difficulty: z.enum(["easy", "medium", "hard"]).nullable().optional(),
  explanation: z.string().max(10_000).nullable().optional(),
  reviewNotes: z.array(z.string().max(1_000)).max(8).optional(),
  questionNumbers: z.array(z.number().int().positive()).max(100).optional(),
  answerFormat: ieltsAnswerFormatSchema.optional(),
});

const ieltsImportSchema = z.object({
  selectedSkill: z.enum(["reading", "listening", "writing", "speaking"]).optional(),
  sourceQuestionNumbers: z.array(z.number().int().positive()).max(200).nullable().optional(),
  parts: z.array(z.object({
    partNumber: z.number().int().min(1).max(4),
    sectionType: z.enum(["reading", "listening", "writing", "speaking"]).default("reading"),
    passageTitle: z.string().max(500).nullable().optional(),
    passageText: z.string().max(100_000).optional().default(""),
    readingPassageUrl: z.string().max(5_000).nullable().optional(),
    readingPassageName: z.string().max(255).nullable().optional(),
    sessionAudioUrl: z.string().max(5_000).nullable().optional(),
    sessionAudioName: z.string().max(255).nullable().optional(),
    groups: z.array(z.object({
      title: z.string().trim().min(1).max(255),
      instructions: z.string().max(10_000).nullable().optional(),
      sourcePage: z.number().int().positive().nullable().optional(),
      requiresVisualSupport: z.boolean().optional(),
      questions: z.array(ieltsImportedQuestionSchema).min(1).max(100),
    })).min(1).max(30),
  })).min(1).max(4).superRefine((parts, ctx) => {
    const sorted = [...parts].sort((a, b) => a.partNumber - b.partNumber);
    if (sorted.some((part, index) => part.partNumber !== index + 1)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Số thứ tự các phần phải liên tục từ 1." });
    }
    const writingTaskKeys = new Set<string>();
    parts.forEach((part, index) => {
      if (part.sectionType === "reading" && part.passageText.trim().length < 100) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [index, "passageText"],
          message: `Bài đọc phần ${part.partNumber} cần có ít nhất 100 ký tự.`,
        });
      }
      if (part.sectionType === "writing") {
        part.groups.forEach((group, groupIndex) => {
          const taskMatch = group.title.match(/^task\s*([12])$/i);
          if (!taskMatch || group.questions.length !== 1 || group.questions[0]?.type !== "essay") {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: [index, "groups", groupIndex],
              message: "Mỗi nhóm Writing phải là đúng một Task 1/2 với một câu essay.",
            });
            return;
          }
          const dateKey = part.passageTitle?.trim().toLocaleLowerCase() || "undated";
          const taskKey = `${dateKey}:task-${taskMatch[1]}`;
          if (writingTaskKeys.has(taskKey)) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: [index, "groups", groupIndex],
              message: `Task ${taskMatch[1]} bị lặp trong cùng bộ Writing.`,
            });
          }
          writingTaskKeys.add(taskKey);
        });
      }
      part.groups.forEach((group, groupIndex) => {
        if (part.sectionType !== "reading" && part.sectionType !== "listening") return;
        const range = group.title.match(/questions?\s*(\d{1,3})\s*[–—-]\s*(\d{1,3})/i);
        if (!range) return;
        const start = Number(range[1]);
        const end = Number(range[2]);
        const expectedCount = end - start + 1;
        if (expectedCount < 1) return;

        const actualCount = group.questions.reduce(
          (total, question) => total + getIELTSQuestionAnswerSlotCount(question),
          0,
        );
        if (actualCount !== expectedCount) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [index, "groups", groupIndex, "questions"],
            message: `${group.title} cần ${expectedCount} ô trả lời nhưng nhận được ${actualCount}.`,
          });
        }

        const expectedIds = Array.from({ length: expectedCount }, (_, offset) => String(start + offset));
        const idsMatch = (ids: string[]) =>
          ids.length === expectedIds.length &&
          new Set(ids).size === expectedIds.length &&
          expectedIds.every((id) => ids.includes(id));
        if (group.questions.every((question) =>
          question.type === "fill_blank" || question.type === "dropdown",
        )) {
          const slotIds = group.questions.flatMap((question) =>
            Array.isArray(question.options)
              ? question.options.map((option: any) => String(option?.id ?? "").trim())
              : [],
          );
          const contentIds = group.questions.flatMap((question) =>
            [...question.content.matchAll(/\{(\d+)\}/g)].map((match) => match[1]),
          );
          if ((slotIds.every((id) => /^\d+$/.test(id)) && !idsMatch(slotIds)) ||
            (contentIds.length > 0 && !idsMatch(contentIds))) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: [index, "groups", groupIndex, "questions"],
              message: `${group.title} có số ô không khớp phạm vi câu hỏi.`,
            });
          }
        }
        const multipleChoiceSlotNumbers = group.questions.flatMap((question) =>
          question.type === "multiple_choice" && Array.isArray(question.options)
            ? question.options.find((option: any) => Array.isArray(option?.answerSlotNumbers))?.answerSlotNumbers ?? []
            : [],
        ).map(Number);
        if (
          multipleChoiceSlotNumbers.length > 0 &&
          !idsMatch(multipleChoiceSlotNumbers.map(String))
        ) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [index, "groups", groupIndex, "questions"],
            message: `${group.title} có số ô trả lời nhiều lựa chọn không khớp phạm vi câu hỏi.`,
          });
        }
      });
    });
    const count = parts.reduce(
      (total, part) => total + part.groups.reduce((groupTotal, group) => groupTotal + group.questions.length, 0),
      0,
    );
    if (count > 100) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Mỗi lần nhập tối đa 100 câu hỏi." });
    }
  }),
});

export function registerExamSectionRoutes(app: Express): void {
  app.get("/api/exams/:examId/sections", async (req, res) => {
    try {
      const rows = await getExamSections(req.params.examId);
      res.json(rows);
    } catch (err) {
      console.error("GET /api/exams/:examId/sections error:", err);
      res.status(500).json({ message: "Internal server error" });
    }
  });

  app.post("/api/exams/:examId/sections", async (req, res) => {
    try {
      const input = insertExamSectionSchema.parse({
        ...req.body,
        examId: req.params.examId,
      });
      const row = await createExamSection(input);
      examPreviewCache.invalidate(req.params.examId);
      res.status(201).json(row);
    } catch (err) {
      if (err instanceof z.ZodError) return res.status(400).json(err.errors);
      console.error("POST /api/exams/:examId/sections error:", err);
      res.status(500).json({ message: "Internal server error" });
    }
  });

  app.put("/api/exams/:examId/sections/:id", async (req, res) => {
    try {
      const input = insertExamSectionSchema.partial().parse(req.body);
      const row = await updateExamSection(req.params.id, input);
      if (!row) return res.status(404).json({ message: "Not found" });
      examPreviewCache.invalidate(req.params.examId);
      res.json(row);
    } catch (err) {
      if (err instanceof z.ZodError) return res.status(400).json(err.errors);
      console.error("PUT /api/exams/:examId/sections/:id error:", err);
      res.status(500).json({ message: "Internal server error" });
    }
  });

  app.post("/api/exams/:examId/import-ielts-reading", async (req, res) => {
    try {
      const exam = await getExam(req.params.examId);
      if (!exam) return res.status(404).json({ message: "Không tìm thấy bài kiểm tra." });
      if (exam.status !== "draft") {
        return res.status(409).json({ message: "Chỉ có thể nhập đề khi bài kiểm tra đang ở trạng thái Nháp." });
      }

      const input = ieltsImportSchema.parse(req.body);
      if (
        input.selectedSkill &&
        input.parts.some((part) => part.sectionType !== input.selectedSkill)
      ) {
        return res.status(422).json({
          message: "Loại phần thi phải khớp kỹ năng đã chọn khi nhập IELTS.",
        });
      }
      const hasReadingParts = input.parts.some((part) => part.sectionType === "reading");
      const hasListeningParts = input.parts.some((part) => part.sectionType === "listening");
      if (hasReadingParts && hasListeningParts) {
        return res.status(422).json({
          message: "Nhập Reading và Listening theo từng kỹ năng riêng để xác minh inventory chính xác.",
        });
      }
      const inventorySkill = input.selectedSkill ??
        (hasReadingParts ? "reading" : hasListeningParts ? "listening" : null);
      if (
        inventorySkill === "reading" ||
        inventorySkill === "listening"
      ) {
        const sourceNumbers = input.sourceQuestionNumbers ?? [];
        if (!sourceNumbers.length || new Set(sourceNumbers).size !== sourceNumbers.length) {
          return res.status(422).json({
            message: `Không thể xác minh danh sách câu hỏi ${inventorySkill === "reading" ? "Reading" : "Listening"} từ PDF; hãy phân tích lại trước khi lưu.`,
          });
        }
        const readingQuestions = input.parts
          .filter((part) => part.sectionType === inventorySkill)
          .flatMap((part) => part.groups.flatMap((group) => group.questions));
        const hasUnnumberedSlots = readingQuestions.some((question) =>
          getIELTSQuestionAnswerSlotCount(question) !== (question.questionNumbers?.length ?? 0),
        );
        if (hasUnnumberedSlots) {
          return res.status(422).json({
            message: `Số ô trả lời ${inventorySkill === "reading" ? "Reading" : "Listening"} chưa được gắn đủ số câu từ PDF; không lưu đề.`,
          });
        }
        const assignedNumbers = readingQuestions.flatMap((question) => question.questionNumbers ?? []);
        const inventory = validateIELTSReadingQuestionInventory(sourceNumbers, assignedNumbers);
        if (!inventory.valid) {
          const details = [
            inventory.duplicated.length ? `trùng ${inventory.duplicated.join(", ")}` : "",
            inventory.unexpected.length ? `ngoài dải ${inventory.unexpected.join(", ")}` : "",
            inventory.missing.length ? `thiếu ${inventory.missing.join(", ")}` : "",
          ].filter(Boolean).join("; ");
          return res.status(422).json({
            message: `Số câu ${inventorySkill === "reading" ? "Reading" : "Listening"} không khớp danh sách trong PDF${details ? ` (${details})` : ""}; không lưu đề.`,
          });
        }
      }
      const result = await importIELTSParts(
        req.params.examId,
        input.parts.map((part) => ({
          partNumber: part.partNumber,
          sectionType: part.sectionType,
          passageText: part.passageText,
          readingPassageUrl: part.readingPassageUrl ?? null,
          readingPassageName: part.readingPassageName ?? null,
          sessionAudioUrl: part.sessionAudioUrl ?? null,
          sessionAudioName: part.sessionAudioName ?? null,
          groups: part.groups.map((group) => ({
            title: group.title,
            instructions: group.instructions ?? null,
            questions: group.questions.map((question) => ({
              type: question.type,
              title: question.title ?? null,
              content: question.content,
              mediaImageUrl: question.mediaImageUrl ?? null,
              mediaAudioUrl: question.mediaAudioUrl ?? null,
              options: question.options ?? null,
              correctAnswer: question.correctAnswer ?? null,
              score: question.score,
              difficulty: question.difficulty ?? null,
              explanation: question.explanation ?? null,
              questionNumbers: question.questionNumbers,
              answerFormat: question.answerFormat,
            })),
          })),
        })),
        (req.user as any)?.id ?? null,
      );

      examPreviewCache.invalidate(req.params.examId);
      res.status(201).json(result);
    } catch (err) {
      if (err instanceof z.ZodError) return res.status(400).json({ message: err.errors[0]?.message || "Dữ liệu đề IELTS không hợp lệ." });
      console.error("POST /api/exams/:examId/import-ielts-reading error:", err);
      res.status(500).json({ message: "Không thể lưu đề IELTS." });
    }
  });

  app.delete("/api/exams/:examId/sections/:id", async (req, res) => {
    try {
      await deleteExamSection(req.params.id);
      examPreviewCache.invalidate(req.params.examId);
      res.status(204).end();
    } catch (err) {
      console.error("DELETE /api/exams/:examId/sections/:id error:", err);
      res.status(500).json({ message: "Internal server error" });
    }
  });
}
