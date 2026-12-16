type QuestionRange = { start: number; end: number };

type RawFillBlankQuestion = {
  type?: string;
  title?: unknown;
  content?: unknown;
  options?: unknown;
  [key: string]: unknown;
};

export type ReadingFillBlankRepair = {
  questions: RawFillBlankQuestion[];
  repaired: boolean;
};

export type ReadingDiagramRepair = {
  questions: RawFillBlankQuestion[];
  repaired: boolean;
  safe: boolean;
};

export type ReadingDropdownMarkerRepair = {
  questions: RawFillBlankQuestion[];
  repaired: boolean;
};

export type ReadingChoiceBankSummaryRepair = {
  questions: RawFillBlankQuestion[];
  repaired: boolean;
};

export type ReadingIndependentQuestionStem = {
  questionNumber: number;
  content: string;
};

export type ReadingIndependentTextEntryRepair = {
  questions: RawFillBlankQuestion[];
  repaired: boolean;
  safe: boolean;
};

/**
 * Rebuilds individually numbered short-answer items as text inputs when the
 * printed question stems and their complete range were extracted from the PDF.
 */
export function repairReadingIndependentTextEntryQuestions(
  rawQuestions: RawFillBlankQuestion[],
  range: QuestionRange,
  stems: ReadingIndependentQuestionStem[],
): ReadingIndependentTextEntryRepair {
  const expectedIds = Array.from(
    { length: range.end - range.start + 1 },
    (_, index) => range.start + index,
  );
  if (
    expectedIds.length < 1 ||
    stems.length !== expectedIds.length ||
    stems.some((stem, index) =>
      stem.questionNumber !== expectedIds[index] || !stem.content.trim(),
    )
  ) {
    return { questions: rawQuestions, repaired: false, safe: false };
  }

  const alreadyValid = rawQuestions.length === expectedIds.length &&
    rawQuestions.every((question, index) => {
      const expectedId = String(expectedIds[index]);
      const optionIds = Array.isArray(question.options)
        ? question.options.map((option: any) => String(option?.id ?? ""))
        : [];
      const questionNumbers = Array.isArray(question.questionNumbers)
        ? question.questionNumbers.map(String)
        : [];
      return question.type === "fill_blank" &&
        questionNumbers.join(",") === expectedId &&
        optionIds.join(",") === expectedId &&
        typeof question.content === "string" &&
        new RegExp(`\\{${expectedId}\\}`).test(question.content);
    });
  if (alreadyValid) {
    return { questions: rawQuestions, repaired: false, safe: true };
  }

  const questions = stems.map((stem, index) => {
    const expectedId = String(expectedIds[index]);
    const template = rawQuestions[index] ?? {
      type: "fill_blank",
      title: null,
      content: "",
      options: [],
      correctAnswer: null,
      score: "1",
      difficulty: null,
      explanation: null,
      reviewNotes: [],
    };
    const existingOption = template.type === "fill_blank" &&
      Array.isArray(template.options)
      ? template.options.find((option: any) => String(option?.id ?? "") === expectedId)
      : null;
    const answers = Array.isArray(existingOption?.answers)
      ? existingOption.answers.filter((answer: unknown) => typeof answer === "string")
      : [];

    return {
      ...template,
      type: "fill_blank",
      title: null,
      content: `${stem.content.trim()} {${expectedId}}`,
      questionNumbers: [expectedIds[index]],
      options: [{
        id: expectedId,
        score: Number(existingOption?.score) > 0 ? Number(existingOption.score) : 1,
        answers,
      }],
      correctAnswer: null,
      score: "1",
    };
  });
  return { questions, repaired: true, safe: true };
}

export function replaceNumberedBlankMarkersWithDropdownMarkers(content: string): string {
  return content.replace(/\{\d+\}/g, "[[select]]");
}

function hasPrintedNumberedBlank(sourceText: string, questionNumber: number): boolean {
  const pattern = new RegExp(`\\b${questionNumber}\\s*(?:\\.{3,}|_{3,}|…{2,})`);
  return pattern.test(sourceText);
}

function getQuestionNumber(
  question: RawFillBlankQuestion,
  questionIndex: number,
  questionCount: number,
  range: QuestionRange,
): number | null {
  const declared = Array.isArray(question.questionNumbers)
    ? question.questionNumbers.map(Number).filter(Number.isInteger)
    : [];
  if (declared.length === 1) return declared[0];

  const title = typeof question.title === "string" ? question.title.trim() : "";
  const titleNumber = title.match(/^(?:questions?|question|q)?\s*(\d{1,3})\.?$/i)?.[1];
  if (titleNumber) return Number(titleNumber);

  if (questionCount === range.end - range.start + 1) return range.start + questionIndex;
  return null;
}

/**
 * Replaces a printed question number that AI copied into a dropdown prompt
 * with the dropdown marker, but only when the PDF confirms a dotted blank.
 */
export function repairReadingDropdownQuestionMarkers(
  rawQuestions: RawFillBlankQuestion[],
  range: QuestionRange,
  sourceText: string,
  hasSharedChoiceBank: boolean,
): ReadingDropdownMarkerRepair {
  if (!hasSharedChoiceBank || !rawQuestions.length) {
    return { questions: rawQuestions, repaired: false };
  }

  let repaired = false;
  const questions = rawQuestions.map((question, index) => {
    if (
      question?.type !== "single_choice" ||
      typeof question.content !== "string" ||
      /\[\[\s*select(?:\s*:\s*\d+)?\s*\]\]/i.test(question.content)
    ) {
      return question;
    }

    const questionNumber = getQuestionNumber(question, index, rawQuestions.length, range);
    if (
      questionNumber === null ||
      questionNumber < range.start ||
      questionNumber > range.end ||
      !hasPrintedNumberedBlank(sourceText, questionNumber)
    ) {
      return question;
    }

    const trailingNumberPattern = new RegExp(
      `(^|\\s)${questionNumber}\\s*(?:\\.{3,}|_{3,}|…{2,})?\\s*$`,
    );
    const match = question.content.match(trailingNumberPattern);
    if (!match) return question;

    repaired = true;
    return {
      ...question,
      content: `${question.content.slice(0, match.index ?? 0)}${match[1]}[[select]]`.trim(),
    };
  });

  return { questions: repaired ? questions : rawQuestions, repaired };
}

function extractSourceFillBlankContent(
  sourceText: string,
  range: QuestionRange,
): string | null {
  const rangePattern = new RegExp(
    `\\bquestions?\\s*${range.start}\\s*[-–—]\\s*${range.end}\\b`,
    "i",
  );
  const heading = rangePattern.exec(sourceText);
  if (!heading) return null;

  const rangeStart = heading.index + heading[0].length;
  const remainingText = sourceText.slice(rangeStart);
  const nextRange = /\bquestions?\s*\d{1,3}\s*[-–—]\s*\d{1,3}\b/i.exec(remainingText);
  const nextPassage = /\breading\s+passage\s+\d+\b/i.exec(remainingText);
  const nextBoundary = [nextRange?.index, nextPassage?.index]
    .filter((index): index is number => typeof index === "number")
    .sort((a, b) => a - b)[0];
  let sectionText = nextBoundary === undefined
    ? remainingText
    : remainingText.slice(0, nextBoundary);

  const answerInstruction = new RegExp(
    `write\\b[\\s\\S]{0,120}?\\bin boxes\\s*${range.start}\\s*[-–—]\\s*${range.end}\\s*on your answer sheet\\.?`,
    "i",
  ).exec(sectionText);
  if (!answerInstruction) return null;
  sectionText = sectionText.slice(answerInstruction.index + answerInstruction[0].length);

  sectionText = sectionText
    .replace(/---\s*PAGE\s+\d+\s*---/gi, " ")
    .replace(/IELTS Fighter\s*[–-][\s\S]{0,500}?\bGroup:\s*\S+/gi, " ")
    .replace(/\s+/g, " ")
    .trim();

  const blankPattern = /\b(\d{1,3})\s*(\.{3,}|_{3,}|…{2,})/g;
  const blankIds = [...sectionText.matchAll(blankPattern)].map((match) => Number(match[1]));
  const expectedIds = Array.from(
    { length: range.end - range.start + 1 },
    (_, index) => range.start + index,
  );
  if (expectedIds.some((id) => !blankIds.includes(id))) return null;

  return sectionText
    .replace(blankPattern, (_match, id: string) => `{${id}}`)
    .replace(/\{(\d+)\}(?=[A-Za-z])/g, "{$1} ")
    .trim() || null;
}

/**
 * Rebuilds a continuous answer-bank summary as one dropdown question when
 * the PDF text contains every numbered answer slot.
 */
export function repairReadingChoiceBankSummary(
  rawQuestions: RawFillBlankQuestion[],
  range: QuestionRange,
  sourceText: string,
  choiceBank: Array<{ id: string; text: string }>,
): ReadingChoiceBankSummaryRepair {
  const expectedCount = range.end - range.start + 1;
  if (!choiceBank.length || expectedCount < 2) {
    return { questions: rawQuestions, repaired: false };
  }

  const questionNumbers = Array.from(
    { length: expectedCount },
    (_, index) => range.start + index,
  );
  const expectedIds = questionNumbers.map(String);
  const existingSummary = rawQuestions.length === 1 ? rawQuestions[0] : null;
  const existingOptions = Array.isArray(existingSummary?.options)
    ? existingSummary.options as any[]
    : [];
  const existingMarkers = typeof existingSummary?.content === "string"
    ? [...existingSummary.content.matchAll(/\[\[\s*select(?:\s*:\s*\d+)?\s*\]\]/gi)]
    : [];
  const markersHaveExpectedNumbers = existingMarkers.every((marker, index) =>
    !marker[1] || marker[1] === expectedIds[index],
  );
  const existingNumbers = Array.isArray(existingSummary?.questionNumbers)
    ? existingSummary.questionNumbers.map(Number)
    : [];
  const isAlreadyValid = existingSummary?.type === "dropdown" &&
    typeof existingSummary.content === "string" &&
    !/\{\d+\}/.test(existingSummary.content) &&
    existingMarkers.length === expectedCount &&
    markersHaveExpectedNumbers &&
    existingNumbers.join(",") === questionNumbers.join(",") &&
    existingOptions.length === expectedCount &&
    existingOptions.every((option, index) =>
      String(option?.id ?? "") === expectedIds[index] &&
      option?.answerMode === "shared_bank_dropdown" &&
      Array.isArray(option?.choices) &&
      option.choices.length === choiceBank.length &&
      option.choices.every((choice: any, choiceIndex: number) =>
        String(choice?.id ?? "") === choiceBank[choiceIndex].id &&
        String(choice?.text ?? "").trim() === choiceBank[choiceIndex].text.trim(),
      ),
    );
  if (isAlreadyValid) {
    return { questions: rawQuestions, repaired: false };
  }

  const extractedContent = extractSourceFillBlankContent(sourceText, range);
  if (!extractedContent) return { questions: rawQuestions, repaired: false };

  const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const bankOptionStarts = choiceBank.flatMap((choice) => {
    const id = escapeRegExp(choice.id.trim());
    const text = escapeRegExp(choice.text.trim()).replace(/\s+/g, "\\s+");
    if (!id || !text) return [];
    const match = new RegExp(`(?:^|\\s)${id}[.)]\\s*${text}`, "i").exec(extractedContent);
    return match ? [match.index] : [];
  });
  const optionBankStart = bankOptionStarts.length >= 2
    ? Math.min(...bankOptionStarts)
    : -1;
  const content = (optionBankStart >= 0
    ? extractedContent.slice(0, optionBankStart)
    : extractedContent).trim();

  const firstQuestion = rawQuestions[0] ?? {
    type: "dropdown",
    title: null,
    content: "",
    options: [],
    correctAnswer: null,
    score: String(expectedCount),
    difficulty: null,
    explanation: null,
    reviewNotes: [],
  };
  return {
    questions: [{
      ...firstQuestion,
      type: "dropdown",
      title: null,
      content: replaceNumberedBlankMarkersWithDropdownMarkers(content),
      questionNumbers,
      options: questionNumbers.map((id) => ({
        id: String(id),
        score: 1,
        answers: [],
        answerMode: "shared_bank_dropdown",
        choices: choiceBank,
      })),
      correctAnswer: null,
      score: expectedCount,
      reviewNotes: [
        ...(Array.isArray(firstQuestion.reviewNotes)
          ? firstQuestion.reviewNotes.filter((note): note is string => typeof note === "string")
          : []),
        "Đã khôi phục đoạn tóm tắt theo văn bản PDF; cần rà soát đáp án cho từng ô.",
      ],
    }],
    repaired: true,
  };
}

function normalizeQuestionOptions(
  rawOptions: unknown,
  expectedId: string,
): Array<{ id: string; score: number; answers: string[] }> {
  const options = Array.isArray(rawOptions) ? rawOptions : [];
  const matchingOption = options.find((option: any) => String(option?.id ?? "") === expectedId);
  const answers = Array.isArray(matchingOption?.answers)
    ? matchingOption.answers.filter((answer: unknown) => typeof answer === "string")
    : [];
  return [{
    id: expectedId,
    score: Number(matchingOption?.score) > 0 ? Number(matchingOption.score) : 1,
    answers,
  }];
}

function hasExactNumberedFillBlankMapping(
  questions: RawFillBlankQuestion[],
  range: QuestionRange,
): boolean {
  const expectedIds = Array.from(
    { length: range.end - range.start + 1 },
    (_, index) => String(range.start + index),
  );
  if (
    !questions.length ||
    questions.some((question) => question.type !== "fill_blank")
  ) {
    return false;
  }

  const getMarkerIds = (question: RawFillBlankQuestion) =>
    typeof question.content === "string"
      ? [...question.content.matchAll(/\{(\d+)\}/g)].map((match) => match[1])
      : [];
  const getOptionIds = (question: RawFillBlankQuestion) =>
    Array.isArray(question.options)
      ? question.options.map((option: any) => String(option?.id ?? ""))
      : [];

  if (questions.length === 1) {
    return getMarkerIds(questions[0]).join(",") === expectedIds.join(",") &&
      getOptionIds(questions[0]).join(",") === expectedIds.join(",");
  }
  if (questions.length !== expectedIds.length) return false;
  return questions.every((question, index) =>
    getMarkerIds(question).join(",") === expectedIds[index] &&
    getOptionIds(question).join(",") === expectedIds[index],
  );
}

function repairIndividuallyNumberedQuestions(
  questions: RawFillBlankQuestion[],
  range: QuestionRange,
): RawFillBlankQuestion[] | null {
  const expectedIds = Array.from(
    { length: range.end - range.start + 1 },
    (_, index) => String(range.start + index),
  );
  if (questions.length !== expectedIds.length) return null;

  const numberedQuestions = questions.map((question) => {
    const content = typeof question.content === "string" ? question.content : "";
    const prefixMatch = content.match(/(^|\n)([ \t]*\d{1,3}[.)][ \t]*)/);
    if (!prefixMatch) return null;
    const numberMatch = prefixMatch[0].match(/\d{1,3}/);
    if (!numberMatch) return null;
    const id = numberMatch[0];
    const prefixIndex = prefixMatch.index ?? 0;
    const before = content.slice(0, prefixIndex);
    const prefix = prefixMatch[0];
    const after = content
      .slice(prefixIndex + prefix.length)
      .replace(/\{\d+\}/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    return {
      question,
      id,
      content: `${before}${prefix}{${id}}${after ? ` ${after}` : ""}`.trim(),
    };
  });

  if (
    numberedQuestions.some((entry) => !entry) ||
    numberedQuestions.map((entry) => entry!.id).join(",") !== expectedIds.join(",")
  ) {
    return null;
  }

  return numberedQuestions.map((entry) => ({
    ...entry!.question,
    content: entry!.content,
    options: normalizeQuestionOptions(entry!.question.options, entry!.id),
  }));
}

export function repairReadingFillBlankQuestions(
  rawQuestions: RawFillBlankQuestion[],
  range: QuestionRange,
  sourceText: string,
  allowSourceReconstruction = false,
): ReadingFillBlankRepair {
  if (
    (!rawQuestions.length && !allowSourceReconstruction) ||
    (!allowSourceReconstruction && rawQuestions.some((question) =>
      !["fill_blank", "single_choice", "multiple_choice"].includes(String(question?.type)),
    ))
  ) {
    return { questions: rawQuestions, repaired: false };
  }

  if (hasExactNumberedFillBlankMapping(rawQuestions, range)) {
    return { questions: rawQuestions, repaired: false };
  }

  if (rawQuestions.length === range.end - range.start + 1) {
    const repairedQuestions = repairIndividuallyNumberedQuestions(rawQuestions, range);
    if (repairedQuestions) return { questions: repairedQuestions, repaired: true };
  }

  if (rawQuestions.length <= 1 || allowSourceReconstruction) {
    const sourceContent = extractSourceFillBlankContent(sourceText, range);
    if (sourceContent) {
      const expectedIds = Array.from(
        { length: range.end - range.start + 1 },
        (_, index) => String(range.start + index),
      );
      const template = rawQuestions[0] ?? {
        type: "fill_blank",
        title: null,
        content: "",
        options: [],
        correctAnswer: null,
        score: String(expectedIds.length),
        difficulty: null,
        explanation: null,
        reviewNotes: [],
      };
      return {
        questions: [{
          ...template,
          type: "fill_blank",
          title: null,
          content: sourceContent,
          options: expectedIds.flatMap((id) => normalizeQuestionOptions(template.options, id)),
          score: String(expectedIds.length),
        }],
        repaired: true,
      };
    }
  }

  return { questions: rawQuestions, repaired: false };
}

function getDiagramQuestionNumber(
  question: RawFillBlankQuestion,
): number | null {
  const asNumber = (value: unknown) => {
    const number = Number(value);
    return Number.isInteger(number) && number > 0 ? number : null;
  };
  const title = typeof question.title === "string" ? question.title.trim() : "";
  const titleNumber = title.match(/^(?:questions?|question|q)?\s*(\d{1,3})\.?$/i)?.[1];
  if (titleNumber) return asNumber(titleNumber);

  const content = typeof question.content === "string" ? question.content : "";
  const contentNumber = content.match(/^\s*(?:questions?|question|q)?\s*(\d{1,3})[.)](?:\s|$)/im)?.[1];
  if (contentNumber) return asNumber(contentNumber);

  const declaredNumbers = Array.isArray(question.questionNumbers)
    ? question.questionNumbers.map(asNumber).filter((number): number is number => number !== null)
    : [];
  if (declaredNumbers.length === 1) return declaredNumbers[0];

  const optionNumbers = Array.isArray(question.options)
    ? question.options.map((option: any) => asNumber(option?.id)).filter((number): number is number => number !== null)
    : [];
  return optionNumbers.length === 1 ? optionNumbers[0] : null;
}

function normalizeDiagramQuestionContent(content: string, number: number): string {
  const withoutQuestionPrefix = content.replace(
    new RegExp(`^\\s*(?:questions?|question|q)?\\s*${number}[.)]?\\s*`, "i"),
    "",
  );
  let hasMarker = false;
  const normalized = withoutQuestionPrefix
    .replace(/\{\d+\}|\[\[\s*select(?:\s*:\s*\d+)?\s*\]\]/gi, () => {
      if (hasMarker) return "";
      hasMarker = true;
      return `{${number}}`;
    })
    .replace(/\s+/g, " ")
    .trim();
  return hasMarker ? normalized : `${normalized} {${number}}`.trim();
}

/**
 * Diagram labels are often split into multiple AI rows even though the PDF
 * prints one numbered answer slot per label. Reconcile only when every row can
 * be mapped to an explicit printed number and every number has source content.
 */
export function repairReadingDiagramTextEntries(
  rawQuestions: RawFillBlankQuestion[],
  range: QuestionRange,
): ReadingDiagramRepair {
  const expectedNumbers = Array.from(
    { length: range.end - range.start + 1 },
    (_, index) => range.start + index,
  );
  if (
    expectedNumbers.length < 1 ||
    rawQuestions.length < expectedNumbers.length ||
    rawQuestions.some((question) => question.type === "essay")
  ) {
    return {
      questions: rawQuestions,
      repaired: false,
      safe: rawQuestions.length === expectedNumbers.length,
    };
  }
  if (hasExactNumberedFillBlankMapping(rawQuestions, range)) {
    return { questions: rawQuestions, repaired: false, safe: true };
  }

  const grouped = new Map<number, RawFillBlankQuestion[]>(
    expectedNumbers.map((number) => [number, []]),
  );
  const unexpectedNumbers: number[] = [];
  for (const question of rawQuestions) {
    const number = getDiagramQuestionNumber(question);
    if (number === null) return { questions: rawQuestions, repaired: false, safe: false };
    if (grouped.has(number)) grouped.get(number)!.push(question);
    else unexpectedNumbers.push(number);
  }
  if (
    expectedNumbers.some((number) => !grouped.get(number)?.length) ||
    unexpectedNumbers.some((number) => number >= range.start && number <= range.end)
  ) {
    return { questions: rawQuestions, repaired: false, safe: false };
  }

  const questions = expectedNumbers.map((number) => {
    const candidates = grouped.get(number)!;
    const template = candidates[0];
    const content = candidates
      .map((question) => typeof question.content === "string" ? question.content.trim() : "")
      .filter(Boolean)
      .map((value) => normalizeDiagramQuestionContent(value, number))
      .sort((left, right) => right.length - left.length)[0] ?? `{${number}}`;
    const optionCandidates = candidates.flatMap((question) =>
      Array.isArray(question.options) ? question.options as any[] : [],
    );
    const matchingOption = optionCandidates.find((option) => String(option?.id ?? "") === String(number)) ??
      optionCandidates[0];
    return {
      ...template,
      type: "fill_blank",
      title: null,
      content,
      questionNumbers: [number],
      options: [{
        id: String(number),
        score: Number(matchingOption?.score) > 0 ? Number(matchingOption.score) : 1,
        answers: Array.isArray(matchingOption?.answers)
          ? matchingOption.answers.filter((answer: unknown) => typeof answer === "string")
          : [],
      }],
    };
  });

  return { questions, repaired: true, safe: true };
}
