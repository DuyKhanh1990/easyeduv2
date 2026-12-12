import { describe, expect, it } from "vitest";
import {
  applyIELTSListeningAnswerKey,
  extractIELTSListeningAnswerKey,
  getIELTSListeningQuestionPaperText,
} from "../server/lib/ielts-listening-answer-key";

const answers = [
  "1. 300",
  "2. sunshade",
  "3. balcony",
  "4. forest(s)",
  "5. 319",
  "6. 10,000",
  "7. relative",
  "8. missed",
  "9. item",
  "10. Ludlow",
  "11. C",
  "12. A",
  "13. C",
  "14. E",
  "15. H",
  "16. F",
  "17. C",
  "18. G",
  "19. 120",
  "20. 5-12",
  "21. fishing industry",
  "22. statistics",
  "23. note-taking",
  "24. confidence",
  "25. ideas",
  "26. student support",
  "27. places",
  "28. general",
  "29. 3 times",
  "30. 25",
  "31. B",
  "32. A",
  "33. glass",
  "34. insulation",
  "35. windows",
  "36. electricity",
  "37. floor(s)",
  "38. waste",
  "39. concrete",
  "40. 15 years",
];

describe("IELTS Listening answer-key extraction", () => {
  it("finds an unlabeled numbered key on pages after the final question range", () => {
    const sourceText = [
      "--- PAGE 5 --- Part 4 Questions 33-40 Complete the notes below. (40)........",
      `--- PAGE 6 --- ${answers.slice(0, 37).join(" ")}`,
      `--- PAGE 7 --- ${answers.slice(37).join(" ")}`,
    ].join(" ");

    const answerKey = extractIELTSListeningAnswerKey(sourceText);

    expect(answerKey?.detectedBy).toBe("after_question_40");
    expect(answerKey?.answers.size).toBe(40);
    expect(answerKey?.answers.get(1)).toEqual(["300"]);
    expect(answerKey?.answers.get(4)).toEqual(["forest", "forests"]);
    expect(answerKey?.answers.get(20)).toEqual(["5-12"]);
    expect(answerKey?.answers.get(21)).toEqual(["fishing industry"]);
    expect(answerKey?.answers.get(40)).toEqual(["15 years"]);
    expect(getIELTSListeningQuestionPaperText(sourceText)).not.toContain("1. 300");

    const questionRecords = Array.from({ length: 40 }, (_, index) => {
      const questionNumber = index + 1;
      const isChoice = (questionNumber >= 11 && questionNumber <= 18) ||
        questionNumber === 31 ||
        questionNumber === 32;
      return isChoice
        ? {
            type: "single_choice",
            content: `${questionNumber}. Choose an answer`,
            correctAnswer: null,
            questionNumbers: [questionNumber],
            options: ["A", "B", "C", "D", "E", "F", "G", "H"]
              .map((id) => ({ id, text: `Option ${id}` })),
          }
        : {
            type: "fill_blank",
            content: `Answer {${questionNumber}}`,
            correctAnswer: null,
            questionNumbers: [questionNumber],
            options: [{ id: String(questionNumber), answers: [] }],
          };
    });
    const appliedNumbers = new Set<number>();
    const mappedQuestions = applyIELTSListeningAnswerKey(
      questionRecords,
      answerKey!.answers,
      appliedNumbers,
    );
    expect(mappedQuestions.every((question) =>
      question.type === "single_choice"
        ? Boolean(question.correctAnswer)
        : (question.options as Array<{ answers: string[] }>)[0].answers.length > 0,
    )).toBe(true);
    expect(appliedNumbers.size).toBe(40);
  });

  it("recognizes an explicitly labeled answer key", () => {
    const answerKey = extractIELTSListeningAnswerKey(
      "Questions 1-2. Test prompt. Answer Key: 1. A 2. B",
    );

    expect(answerKey?.detectedBy).toBe("explicit_heading");
    expect(answerKey?.answers.get(1)).toEqual(["A"]);
    expect(answerKey?.answers.get(2)).toEqual(["B"]);
  });

  it("allows an explicit answer heading to continue on the next PDF page", () => {
    const answerKey = extractIELTSListeningAnswerKey(
      "Questions 1-2. Test prompt. Answer Key: --- PAGE 3 --- 1. A 2. B",
    );

    expect(answerKey?.answers.size).toBe(2);
    expect(answerKey?.answers.get(1)).toEqual(["A"]);
  });

  it("keeps entries after a missing answer and expands combined question ranges", () => {
    const answerKey = extractIELTSListeningAnswerKey(
      "Questions 1-40. Answer keys: Section 1 1. A 2. B 3. 4. D 19-20. A, D 36. C",
    );

    expect(answerKey?.answers.get(1)).toEqual(["A"]);
    expect(answerKey?.answers.has(3)).toBe(false);
    expect(answerKey?.answers.get(4)).toEqual(["D"]);
    expect(answerKey?.answers.get(19)).toEqual(["A"]);
    expect(answerKey?.answers.get(20)).toEqual(["D"]);
    expect(answerKey?.answers.get(36)).toEqual(["C"]);
  });

  it("does not treat an ordinary question page as a numbered answer key", () => {
    expect(extractIELTSListeningAnswerKey(
      "--- PAGE 1 --- Questions 33-40 Complete the notes. 33. First answer 34. Second answer 40. Final blank",
    )).toBeNull();
  });

  it("maps the key to text, single-choice, and multi-select answers by printed number", () => {
    const answerKey = new Map<number, string[]>([
      [14, ["E"]],
      [33, ["glass"]],
      [34, ["insulation"]],
      [37, ["B"]],
      [38, ["A"]],
    ]);
    const appliedNumbers = new Set<number>();
    const questions = applyIELTSListeningAnswerKey([
      {
        type: "single_choice",
        content: "14. Which job?",
        correctAnswer: null,
        questionNumbers: [14],
        options: [{ id: "A", text: "Advertising" }, { id: "E", text: "Maintenance" }],
        reviewNotes: ["Tài liệu không có đáp án đúng rõ ràng; cần kiểm tra."],
      },
      {
        type: "fill_blank",
        content: "The sides use {33} and the insulation is {34}.",
        correctAnswer: null,
        questionNumbers: [33, 34],
        options: [{ id: "33", answers: [] }, { id: "34", answers: [] }],
        reviewNotes: ["Kiểm tra vị trí chỗ trống và các đáp án được chấp nhận."],
      },
      {
        type: "multiple_choice",
        content: "Choose two.",
        correctAnswer: null,
        questionNumbers: [37, 38],
        options: [
          { id: "A", text: "First", answerSlotNumbers: [37, 38] },
          { id: "B", text: "Second" },
        ],
        reviewNotes: ["Tài liệu không có đáp án đúng rõ ràng; cần kiểm tra."],
      },
    ], answerKey, appliedNumbers);

    expect(questions[0].correctAnswer).toBe("E");
    expect(questions[0].reviewNotes).toEqual([]);
    expect(questions[1].options).toEqual([
      { id: "33", answers: ["glass"] },
      { id: "34", answers: ["insulation"] },
    ]);
    expect(questions[1].correctAnswer).toBe("{33}: glass; {34}: insulation");
    expect(questions[1].reviewNotes).toEqual([]);
    expect(questions[2].correctAnswer).toBe("B,A");
    expect(questions[2].reviewNotes).toEqual([]);
    expect([...appliedNumbers].sort((a, b) => a - b)).toEqual([14, 33, 34, 37, 38]);
  });
});
