import { describe, expect, it } from "vitest";
import {
  classifyIELTSListeningQuestionRanges,
  getIELTSListeningQuestionInventory,
} from "../server/lib/ielts-listening-question-classification";

const listeningPaper = `
SECTION 1
Questions 1-4
Choose the correct letter, A, B or C.
Questions 5-10
Complete the notes below. Write NO MORE THAN THREE WORDS AND/OR A NUMBER.
SECTION 2
Questions 11-18
Complete the table below. Write NO MORE THAN TWO WORDS AND/OR A NUMBER.
Questions 19 and 20
Choose TWO letters, A-E. Which TWO groups of patients receive free medication?
SECTION 3
Questions 21-30
Complete the table below. Write NO MORE THAN THREE WORDS AND/OR A NUMBER.
SECTION 4
Question 31
Choose the correct letter, A, B or C.
Questions 32-34
Choose your answer from the box and write the letters A-E next to questions 32-34.
Questions 35 and 36
Complete the notes below. Write NO MORE THAN THREE WORDS AND/OR A NUMBER.
Questions 37-40
Complete the notes below. Write NO MORE THAN THREE WORDS AND/OR A NUMBER.
Answer keys:
Section 1
1. A
2. B
`;

describe("IELTS Listening question classification", () => {
  it("classifies the three answer mechanics from Listening instructions", () => {
    const classifications = classifyIELTSListeningQuestionRanges(listeningPaper);

    expect(classifications.map(({ start, end, answerFormat }) => ({
      range: `${start}-${end}`,
      responseType: answerFormat.responseType,
      control: answerFormat.control,
      choiceSource: answerFormat.choiceSource,
    }))).toEqual([
      { range: "1-4", responseType: "single_select", control: "radio", choiceSource: "per_question" },
      { range: "5-10", responseType: "text_entry", control: "text", choiceSource: "none" },
      { range: "11-18", responseType: "text_entry", control: "text", choiceSource: "none" },
      { range: "19-20", responseType: "multi_select", control: "checkboxes", choiceSource: "shared_bank" },
      { range: "21-30", responseType: "text_entry", control: "text", choiceSource: "none" },
      { range: "31-31", responseType: "single_select", control: "radio", choiceSource: "per_question" },
      { range: "32-34", responseType: "single_select", control: "dropdown", choiceSource: "shared_bank" },
      { range: "35-36", responseType: "text_entry", control: "text", choiceSource: "none" },
      { range: "37-40", responseType: "text_entry", control: "text", choiceSource: "none" },
    ]);
    expect(classifications.find(({ start }) => start === 19)).toMatchObject({
      selectionCount: 2,
      expectedChoiceCount: 5,
    });
  });

  it("builds one 1–40 inventory and ignores answer-key references", () => {
    expect(getIELTSListeningQuestionInventory(listeningPaper)).toEqual(
      Array.from({ length: 40 }, (_, index) => index + 1),
    );
  });
});
