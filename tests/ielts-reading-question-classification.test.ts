import { describe, expect, it } from "vitest";
import {
  buildIELTSMultiSelectQuestion,
  buildIELTSSharedBankDropdownQuestions,
  buildIELTSSharedBankIndependentQuestions,
  classifyIELTSReadingQuestionRanges,
  extractIELTSReadingIndependentQuestionStems,
  extractIELTSReadingLetterBank,
  extractIELTSReadingQuestionStem,
} from "../server/lib/ielts-reading-question-classification";
import { getIELTSQuestionAnswerSlotCount } from "../shared/ielts-import";

describe("classifyIELTSReadingQuestionRanges", () => {
  it("classifies common IELTS Reading answer modes from printed instructions", () => {
    const sourceText = [
      "Questions 1 - 5 Read paragraphs A-F. Which paragraph contains the information? NB You may use any letter more than once.",
      "Questions 6 - 9 Match each result with the university. NB You may use any letter more than once. A. University One B. University Two",
      "Questions 10 - 13 Complete the summary below. Choose ONE WORD from the passage for each answer. Write your answers in boxes 10-13 on your answer sheet. The system 10........ in 11........, with 12........ and 13........",
      "Questions 14 - 16 Do the following statements agree with the information? TRUE if it agrees FALSE if it contradicts NOT GIVEN if there is no information.",
      "Questions 17 - 19 Complete the diagram below. Choose NO MORE THAN THREE WORDS from the passage for each answer.",
      "Questions 20 - 24 Use the information to match the advantages and disadvantages. Write the appropriate letters A-H in boxes 20-24 on your answer sheet. Text 20........ 21........ 22........ 23........ 24........ A. option one B. option two",
      "Questions 25 - 26 Choose two correct letters from A, B, C, D or E. Write your answers in boxes 25-26.",
      "Questions 27 - 32 Do the following statements agree? TRUE FALSE NOT GIVEN.",
      "Questions 33 - 40 Answer the questions below. Choose NO MORE THAN TWO WORDS from the passage.",
    ].join("\n");

    const result = classifyIELTSReadingQuestionRanges(sourceText);

    expect(result.map(({ start, end, family, responseMode, layout }) => ({
      range: `${start}-${end}`, family, responseMode, layout,
    }))).toEqual([
      { range: "1-5", family: "shared_bank_selection", responseMode: "shared_bank_dropdown", layout: "independent_items" },
      { range: "6-9", family: "shared_bank_selection", responseMode: "shared_bank_dropdown", layout: "independent_items" },
      { range: "10-13", family: "text_completion", responseMode: "text_entry", layout: "continuous_text" },
      { range: "14-16", family: "true_false_not_given", responseMode: "radio", layout: "independent_items" },
      { range: "17-19", family: "text_completion", responseMode: "text_entry", layout: "diagram" },
      { range: "20-24", family: "shared_bank_selection", responseMode: "shared_bank_dropdown", layout: "continuous_text" },
      { range: "25-26", family: "multiple_selection", responseMode: "shared_bank_dropdown", layout: "independent_items" },
      { range: "27-32", family: "true_false_not_given", responseMode: "radio", layout: "independent_items" },
      { range: "33-40", family: "text_completion", responseMode: "text_entry", layout: "independent_items" },
    ]);
    expect(result.find(({ start }) => start === 14)?.answerFormat).toMatchObject({
      responseType: "single_select",
      choiceSource: "per_question",
      control: "radio",
    });
    expect(extractIELTSReadingLetterBank(sourceText, 20, 24)).toEqual([
      { id: "A", text: "option one" },
      { id: "B", text: "option two" },
    ]);
    expect(extractIELTSReadingQuestionStem(
      "Questions 25-26 Choose two correct letters from A-E. Write your answers in boxes 25-26 on your answer sheet. What are the TWO advantages of the natural water system? A. first option B. second option",
      25,
      26,
    )).toBe("What are the TWO advantages of the natural water system?");
  });

  it("does not guess the type when the printed instructions are unclear", () => {
    const result = classifyIELTSReadingQuestionRanges("Questions 1-3 Please answer below.");

    expect(result[0]).toMatchObject({
      family: "unknown",
      responseMode: "unknown",
      layout: "unknown",
      confidence: "low",
      answerFormat: {
        responseType: "unknown",
        choiceSource: "unknown",
        control: "unknown",
        layout: "unknown",
        reusePolicy: "unknown",
      },
    });
  });

  it("keeps a single printed question as its own range", () => {
    const result = classifyIELTSReadingQuestionRanges([
      "Reading Passage 2 is based on Questions 20-26.",
      "Questions 20-22 Choose the correct letter A-D.",
      "20 Which option? A. First B. Second C. Third D. Fourth",
      "Questions 23-25 Do the following statements agree? TRUE FALSE NOT GIVEN.",
      "Question 26 What is the writer's purpose? Choose the correct letter A-D.",
      "A. Explain the topic B. Compare ideas C. Give an example D. Summarize results",
      "Questions 27-32 Do the following statements agree? YES NO NOT GIVEN.",
    ].join("\n"));

    expect(result.map(({ start, end }) => `${start}-${end}`)).toEqual([
      "20-22",
      "23-25",
      "26-26",
      "27-32",
    ]);
    expect(result[2].answerFormat).toMatchObject({
      responseType: "single_select",
      choiceSource: "per_question",
      control: "radio",
    });
  });

  it("uses paragraph labels A-F as the shared dropdown bank", () => {
    const sourceText = [
      "Reading Passage: the passage has paragraphs A-F.",
      "Questions 1-5 Read paragraphs A-F. Which paragraph contains the following information? NB You may use any letter more than once.",
      "1 Humans' imaginations can cause yawning.",
      "2 Research shows yawning is closely related to occupations.",
      "3 An overview of the latest research in yawning.",
      "4 Yawning is used to regulate brain temperature.",
      "5 Scientists discovered evidence disproving the early understanding of yawning.",
      "Questions 6-9 Match each result with the university.",
    ].join("\n");

    expect(classifyIELTSReadingQuestionRanges(sourceText)[0]).toMatchObject({
      start: 1,
      end: 5,
      family: "shared_bank_selection",
      responseMode: "shared_bank_dropdown",
      layout: "independent_items",
    });
    expect(extractIELTSReadingLetterBank(sourceText, 1, 5)).toEqual(
      ["A", "B", "C", "D", "E", "F"].map((id) => ({
        id,
        text: `Paragraph ${id}`,
      })),
    );
    expect(classifyIELTSReadingQuestionRanges(sourceText)[0].answerFormat).toEqual({
      responseType: "single_select",
      choiceSource: "shared_bank",
      control: "dropdown",
      layout: "separate_items",
      reusePolicy: "allow",
    });
  });

  it("uses radio controls for per-question answer choices", () => {
    const sourceText = [
      "Questions 1-2 Choose the correct answer for each question.",
      "1. Which statement is correct? A. First answer B. Second answer C. Third answer",
      "2. Which statement is correct? A. First answer B. Second answer C. Third answer",
    ].join("\n");

    expect(classifyIELTSReadingQuestionRanges(sourceText)[0].answerFormat).toEqual({
      responseType: "single_select",
      choiceSource: "per_question",
      control: "radio",
      layout: "separate_items",
      reusePolicy: "not_applicable",
    });
  });

  it("extracts source-numbered prompts separately from shared letter banks", () => {
    const sourceText = [
      "Questions 1-5 Read paragraphs A-F. Which paragraph contains the information? NB You may use any letter more than once.",
      "1 Humans' imaginations can cause yawning.",
      "2 Research shows that yawning is closely related to occupations.",
      "3 An overview of the latest research in yawning.",
      "4 Yawning is used to regulate brain temperature.",
      "5 Scientists discovered evidence disproving the early understanding of yawning.",
      "Questions 6-9 Match each research result with the university.",
      "A. University of Albany B. University of Leeds C. University of London",
      "6 There is no gender difference in the cause of yawning.",
      "7 People with certain disorders are less likely to be affected by other people yawning.",
      "8 Yawning is associated with the way people breathe.",
      "9 People trained to feel empathy are more likely to yawn.",
      "Questions 10-13 Complete the summary.",
    ].join(" ");

    expect(extractIELTSReadingIndependentQuestionStems(sourceText, 1, 5)).toEqual([
      { questionNumber: 1, content: "Humans' imaginations can cause yawning." },
      { questionNumber: 2, content: "Research shows that yawning is closely related to occupations." },
      { questionNumber: 3, content: "An overview of the latest research in yawning." },
      { questionNumber: 4, content: "Yawning is used to regulate brain temperature." },
      { questionNumber: 5, content: "Scientists discovered evidence disproving the early understanding of yawning." },
    ]);
    expect(extractIELTSReadingIndependentQuestionStems(sourceText, 6, 9)).toEqual([
      { questionNumber: 6, content: "There is no gender difference in the cause of yawning." },
      { questionNumber: 7, content: "People with certain disorders are less likely to be affected by other people yawning." },
      { questionNumber: 8, content: "Yawning is associated with the way people breathe." },
      { questionNumber: 9, content: "People trained to feel empathy are more likely to yawn." },
    ]);
  });

  it("keeps a true multi-select as checkboxes when there is only one answer slot", () => {
    const result = classifyIELTSReadingQuestionRanges(
      "Questions 25-25. Choose two correct letters from A, B, C, D or E.",
    );

    expect(result[0]).toMatchObject({
      family: "multiple_selection",
      responseMode: "checkboxes",
      layout: "independent_items",
    });
    expect(result[0].answerFormat).toMatchObject({
      responseType: "multi_select",
      control: "checkboxes",
    });
  });

  it("adds multi-select recognition for one prompt with a numbered set of answer slots", () => {
    const cases = [
      {
        sourceText: [
          "Questions 23-24",
          "Choose the TWO correct letter following.",
          "Write your answers in boxes 23-24 on your answer sheet.",
          "Please choose TWO CORRECT descriptions about the database:",
          "A. First description B. Second description C. Third description D. Fourth description E. Fifth description",
        ].join("\n"),
        start: 23,
        end: 24,
        selectionCount: 2,
      },
      {
        sourceText: [
          "Questions 12-13",
          "Choose TWO correct letter, write your answers in boxes 12-13 on your answer sheet.",
          "What TWO benefits will the new approach bring?",
          "A. First benefit B. Second benefit C. Third benefit D. Fourth benefit E. Fifth benefit",
        ].join("\n"),
        start: 12,
        end: 13,
        selectionCount: 2,
      },
      {
        sourceText: [
          "Questions 14-17",
          "Choose FOUR letters, A-H.",
          "Write the correct letters in boxes 14-17 on your answer sheet.",
          "Which FOUR of the following situations were witnessed?",
          "A    First situation",
          "B    Second situation",
          "C    Third situation",
          "D    Fourth situation",
          "E    Fifth situation",
          "F    Sixth situation",
          "G    Seventh situation",
          "H    Eighth situation",
        ].join("\n"),
        start: 14,
        end: 17,
        selectionCount: 4,
        expectedStem: "Which FOUR of the following situations were witnessed?",
      },
    ];

    for (const testCase of cases) {
      const classification = classifyIELTSReadingQuestionRanges(testCase.sourceText)[0];
      expect(classification).toMatchObject({
        start: testCase.start,
        end: testCase.end,
        family: "multiple_selection",
        responseMode: "checkboxes",
        selectionCount: testCase.selectionCount,
        answerFormat: {
          responseType: "multi_select",
          choiceSource: "per_question",
          control: "checkboxes",
        },
      });

      const options = extractIELTSReadingLetterBank(
        testCase.sourceText,
        testCase.start,
        testCase.end,
      );
      expect(options).toHaveLength(testCase.start === 14 ? 8 : 5);
      const question = buildIELTSMultiSelectQuestion(
        { content: "Choose several options" },
        testCase.start,
        testCase.end,
        options,
        testCase.selectionCount,
      );
      expect(question.type).toBe("multiple_choice");
      expect(question.questionNumbers).toEqual(
        Array.from(
          { length: testCase.end - testCase.start + 1 },
          (_, index) => testCase.start + index,
        ),
      );
      expect(question.options[0]).toMatchObject({
        requiredSelectionCount: testCase.selectionCount,
        answerSlotNumbers: question.questionNumbers,
      });
      if ("expectedStem" in testCase) {
        expect(
          extractIELTSReadingQuestionStem(
            testCase.sourceText,
            testCase.start,
            testCase.end,
          ).replace(/\s+/g, " ").trim(),
        ).toBe(testCase.expectedStem);
      }
      expect(getIELTSQuestionAnswerSlotCount({
        ...question,
        answerFormat: classification.answerFormat,
      })).toBe(testCase.end - testCase.start + 1);
    }
  });

  it("classifies inline and separate shared-bank layouts without changing response type", () => {
    const result = classifyIELTSReadingQuestionRanges([
      "Questions 1-2 Match each result with a university. You may use any letter more than once. A. University A B. University B",
      "Questions 3-4 Match the statements using letters A-B. Write answers in boxes 3-4. The first is 3........ and 4........ A. First B. Second",
    ].join("\n"));

    expect(result.map((item) => item.answerFormat)).toEqual([
      {
        responseType: "single_select",
        choiceSource: "shared_bank",
        control: "dropdown",
        layout: "separate_items",
        reusePolicy: "allow",
      },
      {
        responseType: "single_select",
        choiceSource: "shared_bank",
        control: "dropdown",
        layout: "inline",
        reusePolicy: "unknown",
      },
    ]);
  });

  it("extracts the A–E bank without treating the instruction's E as an option", () => {
    const sourceText = [
      "Questions 25-26 Choose two correct letters, from the following A, B, C, D or E.",
      "Write your answers in boxes 25-26 on your answer sheet.",
      "What are the TWO advantages of the natural water purification system mentioned in the passage:",
      "A. It uses micro-organisms B. It involves a low operating cost C. It prevents flooding.",
      "D. It is visually good-looking E. It can function in all climates",
      "READING PASSAGE 3 History of telegraph. B. Morse completed a working version.",
    ].join(" ");

    expect(extractIELTSReadingLetterBank(sourceText, 25, 26)).toEqual([
      { id: "A", text: "It uses micro-organisms" },
      { id: "B", text: "It involves a low operating cost" },
      { id: "C", text: "It prevents flooding." },
      { id: "D", text: "It is visually good-looking" },
      { id: "E", text: "It can function in all climates" },
    ]);
  });

  it("honors a declared A-C bank and keeps the following D label out of choice C", () => {
    const sourceText = [
      "Questions 20-22 Use the information to match people (listed A-C) with opinions.",
      "A. Jonathan Adrain",
      "B. John Alroy",
      "C. David Jablonsky",
      "D. Edward O. Wilson",
      "20 Creating the database would help identify connections.",
      "21 Detailed statistics should cover known species.",
      "22 Reached a contradictory finding.",
    ].join("\n");

    expect(extractIELTSReadingLetterBank(sourceText, 20, 22)).toEqual([
      { id: "A", text: "Jonathan Adrain" },
      { id: "B", text: "John Alroy" },
      { id: "C", text: "David Jablonsky" },
    ]);
  });

  it("records when a declared answer bank is incomplete instead of guessing missing choices", () => {
    const sourceText = [
      "Questions 36-40 Use the information to match each category (listed A-E) with the correct description.",
      "Write the appropriate letters A-E in boxes 32-37 on the answer sheet.",
      "A. Reciprocity of scarcity",
      "B. Authority",
      "C. Previous comment",
      "D. Liking",
      "36 Some expert may reveal qualification in front of clients.",
    ].join("\n");
    const classification = classifyIELTSReadingQuestionRanges(sourceText)[0];

    expect(classification.expectedChoiceCount).toBe(5);
    expect(extractIELTSReadingLetterBank(sourceText, 36, 40)).toHaveLength(4);
  });

  it("stops the final letter-bank option before the numbered questions", () => {
    const sourceText = [
      "Questions 6-9 Match each of the following research results with the university which it comes from. NB You may use any letter more than once.",
      "A. University of Albany",
      "B. University of Leeds",
      "C. University of London",
      "6 There is no gender difference in the cause of yawning.",
      "7 People with certain disorders are less likely to be affected by other people yawning.",
      "8 Yawning is associated with the way people breathe.",
      "9 People who are trained to feel empathy for others are more likely to yawn than those who are untrained.",
    ].join(" ");

    expect(extractIELTSReadingLetterBank(sourceText, 6, 9)).toEqual([
      { id: "A", text: "University of Albany" },
      { id: "B", text: "University of Leeds" },
      { id: "C", text: "University of London" },
    ]);
  });

  it("ignores repeated range mentions and keeps later question text out of the bank", () => {
    const sourceText = [
      "Questions 6-9 Match each result with the university which it comes from.",
      "A. University of Albany",
      "B. University of Leeds",
      "C. University of London",
      "Questions 6-9: use the university list above for each statement.",
      "6 There is no gender difference in the cause of yawning.",
      "7 People with certain disorders are less likely to be affected by other people yawning.",
      "8 Yawning is associated with the way people breathe.",
      "9 People trained to feel empathy are more likely to yawn.",
      "Questions 10-12 Complete the notes.",
    ].join(" ");

    expect(classifyIELTSReadingQuestionRanges(sourceText)).toHaveLength(2);
    expect(extractIELTSReadingLetterBank(sourceText, 6, 9)).toEqual([
      { id: "A", text: "University of Albany" },
      { id: "B", text: "University of Leeds" },
      { id: "C", text: "University of London" },
    ]);
    expect(extractIELTSReadingIndependentQuestionStems(sourceText, 6, 9)).toHaveLength(4);
  });

  it("recognizes a Roman-numeral heading bank and an A–K summary bank", () => {
    const romanSource = [
      "You should spend 20 minutes on Questions 1-40.",
      "Questions 14-18 Choose the correct heading for each paragraph from the list of headings below.",
      "i A new beginning ii An unusual example iii A later development iv A risk to avoid",
      "v A useful discovery vi The final stage vii A common belief viii A different view ix A new method",
      "Questions 14-18: select one heading for each paragraph.",
    ].join(" ");
    const letterSource = [
      "Questions 5-10 Complete the summary below. Choose the correct letter, A-K, for each answer.",
      "The process 5........ begins with 6........ and then uses 7........, 8........, 9........ and 10.........",
      "A. First B. Second C. Third D. Fourth E. Fifth F. Sixth G. Seventh H. Eighth I. Ninth J. Tenth K. Eleventh",
      "Questions 11-13 Do the following statements agree? YES NO NOT GIVEN.",
    ].join(" ");

    const roman = classifyIELTSReadingQuestionRanges(romanSource)[0];
    const summary = classifyIELTSReadingQuestionRanges(letterSource)[0];

    expect(roman.answerFormat).toMatchObject({
      responseType: "single_select",
      choiceSource: "shared_bank",
      control: "dropdown",
      layout: "separate_items",
    });
    expect(extractIELTSReadingLetterBank(romanSource, 14, 18)).toHaveLength(9);
    expect(extractIELTSReadingLetterBank(romanSource, 14, 18).at(-1)?.text).toBe("A new method");
    const romanWithFollowingPassage = `${romanSource} Follow your nose A. paragraph text follows.`;
    expect(extractIELTSReadingLetterBank(romanWithFollowingPassage, 14, 18).at(-1)?.text).toBe("A new method");
    expect(summary.answerFormat).toMatchObject({
      responseType: "single_select",
      choiceSource: "shared_bank",
      control: "dropdown",
      layout: "inline",
    });
    expect(extractIELTSReadingLetterBank(letterSource, 5, 10)).toHaveLength(11);

    const romanXiSource = [
      "Questions 27-30 Choose the correct heading for each paragraph from the list of headings below. Write the correct number, i-xi, in boxes 27-31.",
      "i First heading ii Second heading iii Third heading iv Fourth heading v Fifth heading",
      "vi Sixth heading vii Seventh heading viii Eighth heading ix Ninth heading x Tenth heading xi Eleventh heading",
      "27 Paragraph B 28 Paragraph C 29 Paragraph D 30 Paragraph E",
    ].join("\n");
    expect(classifyIELTSReadingQuestionRanges(romanXiSource)[0].expectedChoiceCount).toBe(11);
    expect(extractIELTSReadingLetterBank(romanXiSource, 27, 30)).toHaveLength(11);
    expect(extractIELTSReadingLetterBank(romanXiSource, 27, 30).at(-1)).toEqual({
      id: "xi",
      text: "Eleventh heading",
    });
  });

  it("classifies all question groups in the supplied Reading Test 02 and 03 PDFs", () => {
    const test02 = [
      "Questions 1-5 Do the following statements agree with the information? TRUE FALSE NOT GIVEN.",
      "Questions 6-9 Complete the sentences below. Choose NO MORE THAN TWO WORDS from the passage.",
      "6 A short answer prompt. 7 Another short answer prompt. 8 A third prompt. 9 A fourth prompt.",
      "Questions 10-13 Complete the summary below. Choose ONE WORD from the passage.",
      "The first result 10........ then 11........, followed by 12........ and 13........",
      "Questions 14-18 Choose the correct heading for each paragraph from the list of headings below.",
      "i First heading ii Second heading iii Third heading iv Fourth heading v Fifth heading vi Sixth heading vii Seventh heading viii Eighth heading ix Ninth heading.",
      "Questions 19-24 Match each researcher with the correct finding. A. Researcher one B. Researcher two C. Researcher three D. Researcher four.",
      "Questions 25-26 Choose the correct letter, A, B, C or D, for each question.",
      "25 First question? A. One B. Two C. Three D. Four. 26 Second question? A. One B. Two C. Three D. Four.",
      "Questions 27-31 Choose the correct letter, A, B, C or D, for each question.",
      "27 Question? A. One B. Two C. Three D. Four. 28 Question? A. One B. Two C. Three D. Four.",
      "Questions 32-40 Answer the questions below. Choose NO MORE THAN THREE WORDS from the passage.",
      "32 First prompt. 33 Second prompt. 34 Third prompt. 35 Fourth prompt. 36 Fifth prompt. 37 Sixth prompt. 38 Seventh prompt. 39 Eighth prompt. 40 Ninth prompt.",
    ].join("\n");
    const test03 = [
      "Questions 1-3 Choose the correct letter, A, B, C or D, for each question.",
      "Questions 4-8 Match each statement with the correct visitor category. Please choose A, B or C for each statement. A. Festival visitors B. Picnic visitors C. Both groups.",
      "4 First statement. 5 Second statement. 6 Third statement. 7 Fourth statement. 8 Fifth statement.",
      "Questions 9-13 Complete the sentences below. Choose NO MORE THAN TWO WORDS from the passage.",
      "9 First prompt. 10 Second prompt. 11 Third prompt. 12 Fourth prompt. 13 Fifth prompt.",
      "Questions 14-19 Do the following statements agree with the information? YES NO NOT GIVEN.",
      "Questions 20-23 Answer the questions below. Choose NO MORE THAN TWO WORDS from the passage.",
      "Questions 24-26 Choose the correct letter, A, B, C or D, for each question.",
      "Questions 27-30 Choose the correct heading for each paragraph from the list of headings below. i First heading ii Second heading iii Third heading iv Fourth heading v Fifth heading vi Sixth heading vii Seventh heading.",
      "Questions 31-35 Match each statement with the correct visitor category. Please choose A, B or C for each answer. A. Category one B. Category two C. Both categories.",
      "Questions 36-40 Complete the summary below. Choose the correct letter, A-K, for each answer.",
      "The process 36........ begins with 37........ and continues through 38........, 39........ and 40......... A. First B. Second C. Third D. Fourth E. Fifth F. Sixth G. Seventh H. Eighth I. Ninth J. Tenth K. Eleventh.",
    ].join("\n");

    const classifications02 = classifyIELTSReadingQuestionRanges(test02);
    const classifications03 = classifyIELTSReadingQuestionRanges(test03);

    expect(classifications02.map(({ start, end }) => `${start}-${end}`)).toEqual([
      "1-5", "6-9", "10-13", "14-18", "19-24", "25-26", "27-31", "32-40",
    ]);
    expect(classifications02.map(({ answerFormat }) => answerFormat.responseType)).toEqual([
      "single_select", "text_entry", "text_entry", "single_select",
      "single_select", "single_select", "single_select", "text_entry",
    ]);
    expect(classifications02[3].expectedChoiceCount).toBe(9);
    expect(classifications02[4].expectedChoiceCount).toBe(4);

    expect(classifications03.map(({ start, end }) => `${start}-${end}`)).toEqual([
      "1-3", "4-8", "9-13", "14-19", "20-23", "24-26", "27-30", "31-35", "36-40",
    ]);
    expect(classifications03.map(({ answerFormat }) => answerFormat.responseType)).toEqual([
      "single_select", "single_select", "text_entry", "single_select",
      "text_entry", "single_select", "single_select", "single_select", "single_select",
    ]);
    expect(classifications03.find(({ start }) => start === 31)?.expectedChoiceCount).toBe(3);
  });

  it("keeps each printed answer slot single-select when two letters are requested", () => {
    const sourceText = [
      "Questions 25-26 Choose TWO letters, A-E, for the two answers.",
      "What are the two advantages? Write your answers in boxes 25 and 26.",
      "A. First B. Second C. Third D. Fourth E. Fifth",
      "Questions 27-27 Choose TWO answers, A-E.",
    ].join(" ");

    expect(classifyIELTSReadingQuestionRanges(sourceText).map((item) => item.answerFormat.responseType))
      .toEqual(["single_select", "multi_select"]);
  });

  it("removes overall passage ranges and keeps lowercase question stems out of the bank", () => {
    const sourceText = [
      "You should spend about 20 minutes on Questions 1-13, based on Reading Passage 1.",
      "Questions 1-5 Do the following statements agree? TRUE FALSE NOT GIVEN.",
      "Questions 6-9 Which of the following statements belongs to visitor categories in the box? Please choose A, B or C for each statement.",
      "A. Festival visitors B. Picnic visitors C. Both groups",
      "6 have a focused destination.",
      "7 prepare well in advance.",
      "8 visit local farms.",
      "9 recommend activities.",
      "Questions 10-13 Complete the summary.",
    ].join(" ");

    expect(classifyIELTSReadingQuestionRanges(sourceText).map(({ start, end }) => `${start}-${end}`))
      .toEqual(["1-5", "6-9", "10-13"]);
    expect(extractIELTSReadingLetterBank(sourceText, 6, 9)).toEqual([
      { id: "A", text: "Festival visitors" },
      { id: "B", text: "Picnic visitors" },
      { id: "C", text: "Both groups" },
    ]);
  });

  it("creates one distinct dropdown question per printed answer slot", () => {
    const questions = buildIELTSSharedBankDropdownQuestions(
      { reviewNotes: [] },
      25,
      26,
      [{ id: "A", text: "First" }, { id: "B", text: "Second" }],
    );

    expect(questions).toHaveLength(2);
    expect(questions.map(({ type, content, score, correctAnswer, exclusiveChoiceSetId }) => ({
      type, content, score, correctAnswer, exclusiveChoiceSetId,
    }))).toEqual([
      {
        type: "single_choice",
        content: "[[select]]",
        score: "1",
        correctAnswer: null,
        exclusiveChoiceSetId: "answers-25-26",
      },
      {
        type: "single_choice",
        content: "[[select]]",
        score: "1",
        correctAnswer: null,
        exclusiveChoiceSetId: "answers-25-26",
      },
    ]);
    expect(questions.every((question) => question.displayMode === "dropdown")).toBe(true);
  });

  it("builds independent bank questions without linking choices as exclusive", () => {
    const questions = buildIELTSSharedBankIndependentQuestions(
      { reviewNotes: [] },
      [
        { questionNumber: 6, content: "First prompt." },
        { questionNumber: 7, content: "Second prompt." },
      ],
      [{ id: "A", text: "University A" }, { id: "B", text: "University B" }],
    );

    expect(questions).toHaveLength(2);
    expect(questions.map((question) => ({
      type: question.type,
      content: question.content,
      questionNumbers: question.questionNumbers,
      correctAnswer: question.correctAnswer,
    }))).toEqual([
      {
        type: "single_choice",
        content: "First prompt. [[select]]",
        questionNumbers: [6],
        correctAnswer: null,
      },
      {
        type: "single_choice",
        content: "Second prompt. [[select]]",
        questionNumbers: [7],
        correctAnswer: null,
      },
    ]);
    expect(questions.every((question) => !("exclusiveChoiceSetId" in question))).toBe(true);
  });

  it("only enforces distinct bank choices when the source policy requires it", () => {
    const reusable = buildIELTSSharedBankDropdownQuestions(
      {},
      6,
      7,
      [{ id: "A", text: "First" }, { id: "B", text: "Second" }],
      "allow",
    );
    const unique = buildIELTSSharedBankDropdownQuestions(
      {},
      8,
      9,
      [{ id: "A", text: "First" }, { id: "B", text: "Second" }],
      "unique",
    );

    expect(reusable.every((question) => !question.exclusiveChoiceSetId)).toBe(true);
    expect(unique.map((question) => question.exclusiveChoiceSetId))
      .toEqual(["answers-8-9", "answers-8-9"]);
  });
});
