type WritingTaskNumber = 1 | 2;

export type IELTSWritingSourceTask = {
  taskNumber: WritingTaskNumber;
  dateLabel: string | null;
  sourcePage: number;
  prompt: string;
};

export function joinIELTSWritingPdfTextItems(
  items: Array<{
    str?: string;
    transform?: number[];
    height?: number;
  }>,
): string {
  const lines: Array<{ y: number | null; height: number; fragments: string[] }> = [];
  for (const item of items) {
    const text = typeof item.str === "string" ? item.str.trim() : "";
    if (!text) continue;
    const yValue = Number(item.transform?.[5]);
    const y = Number.isFinite(yValue) ? yValue : null;
    const height = Number.isFinite(Number(item.height)) && Number(item.height) > 0
      ? Number(item.height)
      : 12;
    const currentLine = lines[lines.length - 1];
    if (
      currentLine &&
      (y === null || currentLine.y === null || Math.abs(currentLine.y - y) <= 2.5)
    ) {
      currentLine.fragments.push(text);
      currentLine.height = Math.max(currentLine.height, height);
    } else {
      lines.push({ y, height, fragments: [text] });
    }
  }

  let output = "";
  let previousLine: (typeof lines)[number] | null = null;
  for (const line of lines) {
    if (previousLine) {
      const lineGap = previousLine.y !== null && line.y !== null
        ? Math.abs(previousLine.y - line.y)
        : 0;
      const paragraphGap = lineGap > Math.max(previousLine.height, line.height) * 1.5;
      output += paragraphGap ? "\n\n" : "\n";
    }
    output += line.fragments.join(" ");
    previousLine = line;
  }
  return output.trim();
}

export function countIELTSWritingPrompts(
  questions: Array<{ type?: unknown }>,
): number {
  return questions.filter((question) => question.type === "essay").length;
}

type WritingCandidateGroup = {
  key: string;
  taskNumber: WritingTaskNumber | null;
  dateLabel: string | null;
  sourcePart: any;
  sourceGroup: any;
  searchableText: string;
  score: number;
};

const VISUAL_REFERENCE = /\b(?:graph|chart|diagram|map|table|figure|plan|process|picture|image|photograph)\b|biểu đồ|sơ đồ|bản đồ|hình minh họa|hình ảnh|bảng biểu/i;
const COMMON_WORDS = new Set([
  "a", "an", "and", "are", "as", "at", "below", "by", "do", "does", "for",
  "from", "give", "has", "have", "in", "information", "is", "it", "of", "on",
  "or", "people", "should", "some", "that", "the", "their", "this", "to", "was",
  "were", "what", "which", "with", "would", "you", "your", "task", "today",
  "write", "writing", "summarize", "summarise", "selecting", "reporting",
  "main", "features", "relevant", "extent", "agree", "disagree",
]);

function getPageBlocks(sourceText: string): Array<{ pageNumber: number; text: string }> {
  const blocks = [...sourceText.matchAll(
    /---\s*PAGE\s+(\d+)\s*---\s*([\s\S]*?)(?=---\s*PAGE\s+\d+\s*---|$)/gi,
  )].flatMap((match) => {
    const pageNumber = Number(match[1]);
    const text = match[2]?.trim() ?? "";
    return Number.isInteger(pageNumber) && pageNumber > 0 && text
      ? [{ pageNumber, text }]
      : [];
  });
  return blocks.length ? blocks : sourceText.trim() ? [{ pageNumber: 1, text: sourceText }] : [];
}

function extractDateLabel(text: string): string | null {
  const match = text.match(/(?:ngày|date)\s*[:\-]?\s*(\d{1,2}[./-]\d{1,2}(?:[./-]\d{2,4})?)/i);
  return match?.[1] ?? null;
}

function detectTaskNumber(text: string): WritingTaskNumber | null {
  const match = text.match(/\btask\s*([12])\b/i);
  return match ? Number(match[1]) as WritingTaskNumber : null;
}

export function extractIELTSWritingSourceTasks(sourceText: string): IELTSWritingSourceTask[] {
  const tasks: IELTSWritingSourceTask[] = [];
  let activeDate: string | null = null;

  for (const page of getPageBlocks(sourceText)) {
    const events: Array<{ index: number; kind: "date" | "task"; value: string | number; length: number }> = [];
    for (const match of page.text.matchAll(/(?:ngày|date)\s*[:\-]?\s*(\d{1,2}[./-]\d{1,2}(?:[./-]\d{2,4})?)/gi)) {
      if (match.index !== undefined) {
        events.push({ index: match.index, kind: "date", value: match[1], length: match[0].length });
      }
    }
    for (const match of page.text.matchAll(/\btask\s*([12])\b\s*[:.]?/gi)) {
      if (match.index !== undefined) {
        events.push({ index: match.index, kind: "task", value: Number(match[1]), length: match[0].length });
      }
    }
    events.sort((left, right) => left.index - right.index);

    for (let index = 0; index < events.length; index += 1) {
      const event = events[index];
      if (event.kind === "date") {
        activeDate = String(event.value);
        continue;
      }
      const taskNumber = Number(event.value) as WritingTaskNumber;
      const end = events.slice(index + 1).find((next) => next.kind === "task" || next.kind === "date")?.index
        ?? page.text.length;
      const prompt = page.text
        .slice(event.index + event.length, end)
        .replace(/^\s*[:.\-–—]?\s*/, "")
        .trim();
      tasks.push({
        taskNumber,
        dateLabel: activeDate,
        sourcePage: page.pageNumber,
        prompt,
      });
    }
  }

  return tasks;
}

function getCandidateGroups(raw: any): WritingCandidateGroup[] {
  const parts = Array.isArray(raw?.parts) ? raw.parts : [];
  const candidates: WritingCandidateGroup[] = [];
  let keyIndex = 0;
  for (const sourcePart of parts) {
    const groups = Array.isArray(sourcePart?.groups) ? sourcePart.groups : [];
    for (const sourceGroup of groups) {
      const questions = Array.isArray(sourceGroup?.questions) ? sourceGroup.questions : [];
      const searchableText = [
        sourcePart?.passageTitle,
        sourceGroup?.title,
        sourceGroup?.instructions,
        ...questions.flatMap((question: any) => [question?.title, question?.content]),
      ].filter((value) => typeof value === "string").join(" ");
      candidates.push({
        key: `writing-group-${keyIndex++}`,
        taskNumber: detectTaskNumber(searchableText),
        dateLabel: extractDateLabel(searchableText),
        sourcePart,
        sourceGroup,
        searchableText,
        score: 0,
      });
    }
  }
  return candidates;
}

function getPromptMatchScore(prompt: string, candidate: string): { score: number; matches: number } {
  const tokens = (value: string) =>
    new Set((value.toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
      .filter((token) => token.length > 2 && !COMMON_WORDS.has(token)));
  const promptTokens = tokens(prompt);
  if (!promptTokens.size) return { score: 0, matches: 0 };
  const candidateTokens = tokens(candidate);
  const matches = [...promptTokens].filter((token) => candidateTokens.has(token)).length;
  return { score: matches / promptTokens.size, matches };
}

function selectCandidateGroup(
  task: IELTSWritingSourceTask,
  candidates: WritingCandidateGroup[],
  usedKeys: Set<string>,
): WritingCandidateGroup | null {
  const sameTask = candidates.filter((candidate) =>
    !usedKeys.has(candidate.key) &&
    (candidate.taskNumber === task.taskNumber || candidate.taskNumber === null) &&
    (!candidate.dateLabel || !task.dateLabel || candidate.dateLabel === task.dateLabel),
  );
  const ranked = sameTask.map((candidate) => ({
    candidate,
    ...getPromptMatchScore(task.prompt, candidate.searchableText),
  })).sort((left, right) => right.score - left.score || right.matches - left.matches);
  const best = ranked[0];
  return best && best.matches >= 3 && best.score >= 0.24 ? best.candidate : null;
}

function getEssayQuestion(sourceGroup: any, prompt: string): Record<string, unknown> {
  const sourceQuestions = Array.isArray(sourceGroup?.questions) ? sourceGroup.questions : [];
  const template = sourceQuestions.find((question: any) => question && typeof question === "object") ?? {};
  const {
    answerFormat: _answerFormat,
    displayMode: _displayMode,
    dropdownLabelMode: _dropdownLabelMode,
    exclusiveChoiceSetId: _exclusiveChoiceSetId,
    ...templateWithoutAnswerControls
  } = template;
  const score = Number(template.score);
  return {
    ...templateWithoutAnswerControls,
    type: "essay",
    title: null,
    content: prompt || (typeof template.content === "string" ? template.content.trim() : ""),
    questionNumbers: [],
    options: [],
    correctAnswer: null,
    score: Number.isFinite(score) && score > 0 ? score : 1,
    explanation: null,
    reviewNotes: [],
  };
}

function addVisualSupport(sourceTask: IELTSWritingSourceTask, candidate: WritingCandidateGroup | null): boolean {
  const promptNeedsImage = VISUAL_REFERENCE.test(sourceTask.prompt);
  return promptNeedsImage || candidate?.sourceGroup?.requiresVisualSupport === true;
}

function normalizeWritingGroup(
  sourceGroup: any,
  title: string,
  prompt: string,
  sourcePage: number | null,
  requiresVisualSupport: boolean,
  preserveInstructions = true,
) {
  const groupText = [
    sourceGroup?.title,
    sourceGroup?.instructions,
    ...(Array.isArray(sourceGroup?.questions)
      ? sourceGroup.questions.map((question: any) => question?.content)
      : []),
  ].filter((value) => typeof value === "string").join(" ");
  const sourceQuestions = Array.isArray(sourceGroup?.questions) ? sourceGroup.questions : [];
  return {
    title,
    instructions: preserveInstructions && typeof sourceGroup?.instructions === "string"
      ? sourceGroup.instructions
      : null,
    choiceBank: [],
    sourcePage: requiresVisualSupport ? sourcePage : null,
    requiresVisualSupport: requiresVisualSupport || VISUAL_REFERENCE.test(groupText),
    questions: [getEssayQuestion({ questions: sourceQuestions }, prompt)],
  };
}

export function normalizeIELTSWritingImport(raw: any, sourceText: string): any {
  const sourceTasks = extractIELTSWritingSourceTasks(sourceText);
  const candidates = getCandidateGroups(raw);

  if (!sourceTasks.length) {
    const taskCandidates = candidates.filter((candidate) => candidate.taskNumber !== null);
    if (taskCandidates.length) {
      const warnings = Array.isArray(raw?.warnings) ? raw.warnings.slice(0, 20) : [];
      const uniqueTaskCandidates: WritingCandidateGroup[] = [];
      const seenTaskKeys = new Set<string>();
      let duplicateTaskCount = 0;
      for (const candidate of taskCandidates) {
        const dateKey = candidate.dateLabel ?? "undated";
        const taskKey = `${dateKey}:task-${candidate.taskNumber}`;
        if (seenTaskKeys.has(taskKey)) {
          duplicateTaskCount += 1;
          continue;
        }
        seenTaskKeys.add(taskKey);
        uniqueTaskCandidates.push(candidate);
      }
      if (duplicateTaskCount > 0) {
        throw new Error(
          `Cấu trúc Writing có ${duplicateTaskCount} nhóm AI trùng Task trong cùng bộ đề; không thể xác định Task nguồn một cách chắc chắn.`,
        );
      }
      warnings.push(
        "Không trích được nhãn Task từ lớp văn bản PDF; Task 1/2 được nhận diện từ nội dung AI và cần rà soát.",
      );
      return {
        ...raw,
        parts: uniqueTaskCandidates.map((candidate, index) => {
          const requiresVisualSupport = candidate.sourceGroup?.requiresVisualSupport === true ||
            VISUAL_REFERENCE.test(candidate.searchableText);
          const sourcePageValue = Number(candidate.sourceGroup?.sourcePage);
          const sourcePage = Number.isInteger(sourcePageValue) && sourcePageValue > 0
            ? sourcePageValue
            : null;
          return {
            partNumber: index + 1,
            sectionType: "writing",
            passageTitle: candidate.dateLabel
              ? `Ngày ${candidate.dateLabel}`
              : candidate.sourcePart?.passageTitle ?? null,
            passageText: "",
            groups: [normalizeWritingGroup(
              candidate.sourceGroup,
              `Task ${candidate.taskNumber}`,
              "",
              sourcePage,
              requiresVisualSupport,
            )],
          };
        }),
        warnings,
      };
    }

    const parts = Array.isArray(raw?.parts) ? raw.parts : [];
    throw new Error(
      parts.length
        ? "AI chưa xác định được nhãn Task 1/Task 2 từ PDF; không dùng nhóm AI tự tạo làm cấu trúc Writing."
        : "AI chưa nhận diện được Task Writing từ PDF.",
    );
  }

  const usedCandidateKeys = new Set<string>();
  const parts: any[] = [];
  const warnings = Array.isArray(raw?.warnings) ? raw.warnings.slice(0, 20) : [];

  for (const [taskIndex, task] of sourceTasks.entries()) {
    const candidate = selectCandidateGroup(task, candidates, usedCandidateKeys);
    if (candidate) usedCandidateKeys.add(candidate.key);
    else {
      warnings.push(
        `Task ${task.taskNumber}${task.dateLabel ? ` ngày ${task.dateLabel}` : ""} được dựng từ chữ trong PDF; hãy rà soát đề và chọn đúng hình nếu có.`,
      );
    }
    const requiresVisualSupport = addVisualSupport(task, candidate);
    const sourcePageValue = Number(candidate?.sourceGroup?.sourcePage);
    const sourcePage = requiresVisualSupport &&
      Number.isInteger(sourcePageValue) &&
      sourcePageValue > 0
      ? sourcePageValue
      : null;
    parts.push({
      partNumber: taskIndex + 1,
      sectionType: "writing",
      passageTitle: task.dateLabel
        ? `Ngày ${task.dateLabel}`
        : candidate?.sourcePart?.passageTitle ?? null,
      passageText: "",
      groups: [normalizeWritingGroup(
        candidate?.sourceGroup,
        `Task ${task.taskNumber}`,
        task.prompt,
        sourcePage,
        requiresVisualSupport,
        false,
      )],
    });
  }

  const matchedCount = usedCandidateKeys.size;
  const unmatchedCount = candidates.length - matchedCount;
  if (unmatchedCount > 0) {
    warnings.push(
      `Đã bỏ qua ${unmatchedCount} nhóm AI không khớp các Task trong phần PDF đang hiển thị.`,
    );
  }

  return { ...raw, parts, warnings: [...new Set(warnings)].slice(0, 40) };
}
