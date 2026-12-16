import { describe, expect, it } from "vitest";
import {
  repairReadingChoiceBankSummary,
  repairReadingDropdownQuestionMarkers,
  repairReadingDiagramTextEntries,
  repairReadingFillBlankQuestions,
  repairReadingIndependentTextEntryQuestions,
} from "../server/lib/ielts-reading-repair";

describe("repairReadingFillBlankQuestions", () => {
  it("restores summary blanks from the printed PDF text and exact range", () => {
    const sourceText = [
      "Questions 10 - 13 Complete the summary below.",
      "Choose ONE WORD from the passage for each answer.",
      "Write your answers in boxes 10-13 on your answer sheet.",
      "Another theory shows that yawning is used for 10................... individuals into a tighter social unit.",
      "Alternatively, yawning can help increase alertness of group members in case 11 ................... is close.",
      "The group needs some 12 ................... and a simple 13................... system.",
      "Questions 14 - 16 True False Not Given",
    ].join(" ");
    const result = repairReadingFillBlankQuestions([{
      type: "fill_blank",
      content: "wrong {10}{11} numbers {11}{13} {12}{15} {13}{17}",
      options: [{ id: "10" }, { id: "11" }, { id: "12" }, { id: "13" }],
    }], { start: 10, end: 13 }, sourceText);

    expect(result.repaired).toBe(true);
    expect(result.questions[0].content).toContain("used for {10} individuals");
    expect(result.questions[0].content).toContain("case {11} is close");
    expect(result.questions[0].content).toContain("some {12}");
    expect(result.questions[0].content).toContain("simple {13} system");
    expect(result.questions[0].options).toHaveLength(4);
    expect((result.questions[0].options as Array<{ id: string }>).map((option) => option.id))
      .toEqual(["10", "11", "12", "13"]);
  });

  it("keeps only one numbered blank per clearly numbered diagram item", () => {
    const result = repairReadingFillBlankQuestions([
      { type: "fill_blank", content: "Downflow Reed Bed System\n17. {17} {18} as a substrate", options: [{ id: "17" }, { id: "18" }] },
      { type: "fill_blank", content: "18. {18} {20}", options: [{ id: "18" }, { id: "20" }] },
      { type: "fill_blank", content: "19. {19} {22} for drainage", options: [{ id: "19" }, { id: "22" }] },
    ], { start: 17, end: 19 }, "");

    expect(result.repaired).toBe(true);
    expect(result.questions.map((question) => question.content)).toEqual([
      "Downflow Reed Bed System\n17. {17} as a substrate",
      "18. {18}",
      "19. {19} for drainage",
    ]);
    expect(result.questions.map((question) => (question.options as Array<{ id: string }>)[0].id))
      .toEqual(["17", "18", "19"]);
  });

  it("does not rewrite groups whose source range is not clear", () => {
    const questions = [{
      type: "fill_blank",
      content: "Ambiguous {17} {19}",
      options: [{ id: "17" }, { id: "19" }],
    }];
    const result = repairReadingFillBlankQuestions(questions, { start: 17, end: 19 }, "");

    expect(result.repaired).toBe(false);
    expect(result.questions).toBe(questions);
  });

  it("preserves a correctly mapped fill-in group without rewriting it", () => {
    const questions = [{
      type: "fill_blank",
      content: "Summary {10} followed by {11}.",
      options: [
        { id: "10", score: 1, answers: ["first"] },
        { id: "11", score: 1, answers: ["second"] },
      ],
    }];

    const result = repairReadingFillBlankQuestions(
      questions,
      { start: 10, end: 11 },
      "Questions 10-11 Complete the summary.",
    );

    expect(result.repaired).toBe(false);
    expect(result.questions).toBe(questions);
  });

  it("rebuilds an omitted text-summary group only from all printed blanks", () => {
    const sourceText = [
      "Questions 10 - 13 Complete the summary below.",
      "Choose ONE WORD from the passage for each answer.",
      "Write your answers in boxes 10-13 on your answer sheet.",
      "Yawning is used for 10................... individuals into a tighter social unit.",
      "Members stay alert in case 11 ................... is close.",
      "A member needs some 12 ................... and the theory comes from a simple 13................... system.",
      "Questions 14 - 16",
    ].join(" ");

    const result = repairReadingFillBlankQuestions(
      [],
      { start: 10, end: 13 },
      sourceText,
      true,
    );

    expect(result.repaired).toBe(true);
    expect(result.questions).toHaveLength(1);
    expect(result.questions[0].type).toBe("fill_blank");
    expect(result.questions[0].content.match(/\{(?:10|11|12|13)\}/g)).toHaveLength(4);
    expect((result.questions[0].options as Array<{ id: string }>).map((option) => option.id))
      .toEqual(["10", "11", "12", "13"]);
  });
});

describe("repairReadingIndependentTextEntryQuestions", () => {
  it("rebuilds one text-input question per printed short-answer number", () => {
    const stems = [
      { questionNumber: 6, content: "The first question from the passage." },
      { questionNumber: 7, content: "The second question from the passage." },
      { questionNumber: 8, content: "The third question from the passage." },
      { questionNumber: 9, content: "The fourth question from the passage." },
    ];
    const result = repairReadingIndependentTextEntryQuestions(
      [
        { type: "single_choice", content: "AI incorrectly treated these as options." },
      ],
      { start: 6, end: 9 },
      stems,
    );

    expect(result).toMatchObject({ repaired: true, safe: true });
    expect(result.questions).toHaveLength(4);
    expect(result.questions.map((question) => question.type)).toEqual([
      "fill_blank", "fill_blank", "fill_blank", "fill_blank",
    ]);
    expect(result.questions.map((question) => question.questionNumbers)).toEqual([
      [6], [7], [8], [9],
    ]);
    expect(result.questions.map((question) => question.content)).toEqual([
      "The first question from the passage. {6}",
      "The second question from the passage. {7}",
      "The third question from the passage. {8}",
      "The fourth question from the passage. {9}",
    ]);
    expect(result.questions.map((question) =>
      (question.options as Array<{ id: string }>)[0].id,
    )).toEqual(["6", "7", "8", "9"]);
  });

  it("does not invent missing printed stems", () => {
    const questions = [{ type: "essay", content: "keep the AI result" }];
    const result = repairReadingIndependentTextEntryQuestions(
      questions,
      { start: 6, end: 9 },
      [{ questionNumber: 6, content: "Only one source stem." }],
    );

    expect(result).toEqual({ questions, repaired: false, safe: false });
  });
});

describe("repairReadingDiagramTextEntries", () => {
  it("reduces extra blanks inside each explicitly numbered diagram row", () => {
    const result = repairReadingDiagramTextEntries([
      { type: "fill_blank", content: "17. {17} {18} as a substrate", options: [{ id: "17" }, { id: "18" }] },
      { type: "fill_blank", content: "18. {18} {20}", options: [{ id: "18" }, { id: "20" }] },
      { type: "fill_blank", content: "19. {19} {22} for drainage", options: [{ id: "19" }, { id: "22" }] },
    ], { start: 17, end: 19 });

    expect(result.safe).toBe(true);
    expect(result.repaired).toBe(true);
    expect(result.questions).toHaveLength(3);
    expect(result.questions.map((question) => question.options?.[0]?.id)).toEqual(["17", "18", "19"]);
    expect(result.questions[0].content).toBe("{17} as a substrate");
  });

  it("keeps only source-numbered diagram slots and drops AI rows outside the printed range", () => {
    const result = repairReadingDiagramTextEntries([
      { type: "fill_blank", title: "17", content: "17. {17} as a substrate", options: [{ id: "17", answers: ["sand"] }] },
      { type: "fill_blank", title: "18", content: "18. {18}", options: [{ id: "18", answers: ["gravel"] }] },
      { type: "fill_blank", title: "19", content: "19. {19} for drainage", options: [{ id: "19", answers: ["gravel"] }] },
      { type: "fill_blank", title: "20", content: "20. {20} invented by AI", options: [{ id: "20" }] },
      { type: "fill_blank", title: "21", content: "21. {21} invented by AI", options: [{ id: "21" }] },
      { type: "fill_blank", title: "22", content: "22. {22} invented by AI", options: [{ id: "22" }] },
    ], { start: 17, end: 19 });

    expect(result.safe).toBe(true);
    expect(result.repaired).toBe(true);
    expect(result.questions).toHaveLength(3);
    expect(result.questions.map((question) => question.questionNumbers)).toEqual([[17], [18], [19]]);
    expect(result.questions.map((question) => question.options?.[0]?.id)).toEqual(["17", "18", "19"]);
    expect(result.questions[0].content).toContain("as a substrate");
    expect(result.questions[2].content).toContain("for drainage");
  });

  it("preserves an over-counted diagram when its AI rows cannot be mapped to printed numbers", () => {
    const questions = [
      { type: "fill_blank", content: "first label {17}", options: [{ id: "17" }] },
      { type: "fill_blank", content: "unclear label {18}", options: [{ id: "18" }] },
      { type: "fill_blank", content: "another label", options: [{ id: "19" }] },
      { type: "fill_blank", content: "extra unclear label", options: [] },
    ];
    const result = repairReadingDiagramTextEntries(questions, { start: 17, end: 19 });

    expect(result.safe).toBe(false);
    expect(result.repaired).toBe(false);
    expect(result.questions).toBe(questions);
  });
});

describe("repairReadingDropdownQuestionMarkers", () => {
  it("replaces a printed slot number with a dropdown marker when the PDF confirms the blank", () => {
    const questions = [{
      type: "single_choice",
      displayMode: "dropdown",
      questionNumbers: [20],
      content: "The advantage of the downflow system is 20",
    }];
    const result = repairReadingDropdownQuestionMarkers(
      questions,
      { start: 20, end: 24 },
      "Questions 20 - 24. The advantage of the downflow system is 20..................; however,",
      true,
    );

    expect(result.repaired).toBe(true);
    expect(result.questions[0].content).toBe("The advantage of the downflow system is [[select]]");
    expect(result.questions[0].questionNumbers).toEqual([20]);
  });

  it("uses the source slot order when AI omitted questionNumbers", () => {
    const questions = Array.from({ length: 5 }, (_, index) => ({
      type: "single_choice",
      displayMode: "dropdown",
      content: `Answer ${20 + index}`,
    }));
    const sourceText = Array.from({ length: 5 }, (_, index) => `${20 + index}........`).join(" ");
    const result = repairReadingDropdownQuestionMarkers(
      questions,
      { start: 20, end: 24 },
      sourceText,
      true,
    );

    expect(result.repaired).toBe(true);
    expect(result.questions.map((question) => question.content))
      .toEqual(Array.from({ length: 5 }, () => "Answer [[select]]"));
  });

  it("does not rewrite an ordinary number without a numbered blank in the PDF", () => {
    const questions = [{
      type: "single_choice",
      displayMode: "dropdown",
      questionNumbers: [20],
      content: "The answer is 20",
    }];
    const result = repairReadingDropdownQuestionMarkers(
      questions,
      { start: 20, end: 24 },
      "The answer is 20 points.",
      true,
    );

    expect(result.repaired).toBe(false);
    expect(result.questions).toBe(questions);
  });
});

describe("repairReadingChoiceBankSummary", () => {
  it("restores a continuous letter-matching summary as one multi-slot question", () => {
    const sourceText = [
      "--- PAGE 9 --- Questions 20 - 24",
      "Use the information in the passage to match the advantages and disadvantages.",
      "Write the appropriate letters A-H in boxes 20-24 on your answer sheet.",
      "--- PAGE 10 --- IELTS Fighter – Tiên phong phổ cập IELTS cho người Việt",
      "Website: ielts-fighter.com | Hotline: 0903 411 666",
      "Fanpage: www.facebook.com/ielts.fighter/",
      "Group: www.facebook.com/groups/ieltsfighter.support/",
      "The advantage of the downflow system is 20...................; however, 21 ..................",
      "and 22.....................The two advantages of the horizontal system are 23....................",
      "and 24......................In comparison with the downflow system, the horizontal system is less effective.",
      "A. it requires several beds B. it is easier to construct Questions 25 - 26",
    ].join(" ");
    const choiceBank = [
      { id: "A", text: "it requires several beds" },
      { id: "B", text: "it is easier to construct" },
      { id: "C", text: "it builds on a gradient" },
      { id: "D", text: "it doesn’t need much attention" },
      { id: "E", text: "it produces less sludges" },
      { id: "F", text: "it isn’t always working" },
      { id: "G", text: "it needs deeper bed" },
      { id: "H", text: "it can deal with more heavily polluted water" },
    ];
    const result = repairReadingChoiceBankSummary([{
      type: "single_choice",
      questionNumbers: [20],
      content: "The advantage of the downflow system is {20}",
      options: [{ id: "A", text: "it requires several beds" }],
      correctAnswer: null,
    }], { start: 20, end: 24 }, sourceText, choiceBank);

    expect(result.repaired).toBe(true);
    expect(result.questions).toHaveLength(1);
    expect(result.questions[0].type).toBe("dropdown");
    expect(result.questions[0].questionNumbers).toEqual([20, 21, 22, 23, 24]);
    expect(result.questions[0].content).toContain("system is [[select]]");
    expect(result.questions[0].content).toContain("however, [[select]]");
    expect(result.questions[0].content).toContain("and [[select]] The");
    expect(result.questions[0].content).toContain("are [[select]] and [[select]] In comparison");
    expect(result.questions[0].content).not.toContain("{20}");
    expect(result.questions[0].content).not.toContain("A. it requires several beds");
    expect(result.questions[0].options).toEqual([
      { id: "20", score: 1, answers: [], answerMode: "shared_bank_dropdown", choices: choiceBank },
      { id: "21", score: 1, answers: [], answerMode: "shared_bank_dropdown", choices: choiceBank },
      { id: "22", score: 1, answers: [], answerMode: "shared_bank_dropdown", choices: choiceBank },
      { id: "23", score: 1, answers: [], answerMode: "shared_bank_dropdown", choices: choiceBank },
      { id: "24", score: 1, answers: [], answerMode: "shared_bank_dropdown", choices: choiceBank },
    ]);
    expect(result.questions[0].score).toBe(5);
  });

  it("does not merge independent choices without a complete numbered summary in the PDF", () => {
    const questions = [{
      type: "single_choice",
      questionNumbers: [20],
      content: "The advantage of the downflow system is {20}",
    }];
    const result = repairReadingChoiceBankSummary(
      questions,
      { start: 20, end: 24 },
      "Questions 20-24. Match each advantage. 20. It requires several beds. 21. It is easier to construct.",
      [{ id: "A", text: "it requires several beds" }, { id: "B", text: "it is easier to construct" }],
    );

    expect(result.repaired).toBe(false);
    expect(result.questions).toBe(questions);
  });

  it("reconstructs a continuous shared-bank summary when AI returned no question slots", () => {
    const sourceText = [
      "Questions 20 - 24",
      "Complete the summary. Write the appropriate letters A-H in boxes 20-24 on your answer sheet.",
      "The downflow system is 20...................; however, 21 ..................",
      "It also 22.....................The horizontal system 23....................",
      "and 24......................",
      "A. first option B. second option C. third option D. fourth option",
      "E. fifth option F. sixth option G. seventh option H. eighth option",
      "Questions 25 - 26 Choose two letters.",
    ].join(" ");
    const optionTexts = [
      "first option", "second option", "third option", "fourth option",
      "fifth option", "sixth option", "seventh option", "eighth option",
    ];
    const choiceBank = ["A", "B", "C", "D", "E", "F", "G", "H"].map((id, index) => ({
      id,
      text: optionTexts[index],
    }));

    const result = repairReadingChoiceBankSummary(
      [],
      { start: 20, end: 24 },
      sourceText,
      choiceBank,
    );

    expect(result.repaired).toBe(true);
    expect(result.questions).toHaveLength(1);
    expect(result.questions[0]).toMatchObject({
      type: "dropdown",
      questionNumbers: [20, 21, 22, 23, 24],
    });
    expect(result.questions[0].options).toHaveLength(5);
    expect(result.questions[0].content).toBe(
      "The downflow system is [[select]]; however, [[select]] It also [[select]] The horizontal system [[select]] and [[select]]",
    );
  });

  it("uses the printed shared-bank rule when AI calls the group matching", () => {
    const sourceText = [
      "Questions 20 - 24",
      "Complete the summary. Write the appropriate letters A-H in boxes 20-24 on your answer sheet.",
      "The downflow system is 20...................; however, 21 ..................",
      "It also 22.....................The horizontal system 23....................",
      "and 24......................",
      "A. first option B. second option C. third option D. fourth option",
      "E. fifth option F. sixth option G. seventh option H. eighth option",
    ].join(" ");
    const optionTexts = [
      "first option", "second option", "third option", "fourth option",
      "fifth option", "sixth option", "seventh option", "eighth option",
    ];
    const choiceBank = ["A", "B", "C", "D", "E", "F", "G", "H"].map((id, index) => ({
      id,
      text: optionTexts[index],
    }));

    const result = repairReadingChoiceBankSummary(
      [{ type: "matching", content: "", options: [] }],
      { start: 20, end: 24 },
      sourceText,
      choiceBank,
    );

    expect(result.repaired).toBe(true);
    expect(result.questions[0].type).toBe("dropdown");
    expect(result.questions[0].options).toHaveLength(5);
  });

  it("preserves an already valid shared-bank summary unchanged", () => {
    const choiceBank = [{ id: "A", text: "first" }, { id: "B", text: "second" }];
    const questions = [{
      type: "dropdown",
      questionNumbers: [20, 21],
      content: "This is [[select]] and this is [[select]].",
      options: [20, 21].map((id) => ({
        id: String(id),
        score: 1,
        answers: [],
        answerMode: "shared_bank_dropdown",
        choices: choiceBank,
      })),
    }];

    const result = repairReadingChoiceBankSummary(
      questions,
      { start: 20, end: 21 },
      "",
      choiceBank,
    );

    expect(result.repaired).toBe(false);
    expect(result.questions).toBe(questions);
  });
});
