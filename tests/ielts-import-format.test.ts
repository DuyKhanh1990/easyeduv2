import { describe, expect, it } from "vitest";
import {
  getIELTSQuestionAnswerSlotCount,
  inferIELTSAnswerFormat,
  isIELTSMarkdownTable,
  ieltsAnswerFormatSchema,
  parseIELTSQuestionContent,
  type IELTSAnswerFormat,
} from "../shared/ielts-import";

describe("IELTS canonical answer format", () => {
  it("validates the independent answer dimensions", () => {
    const format: IELTSAnswerFormat = {
      responseType: "single_select",
      choiceSource: "shared_bank",
      control: "dropdown",
      layout: "separate_items",
      reusePolicy: "allow",
    };

    expect(ieltsAnswerFormatSchema.parse(format)).toEqual(format);
    expect(ieltsAnswerFormatSchema.safeParse({
      ...format,
      responseType: "dropdown",
    }).success).toBe(false);
  });

  it("does not count a single-choice option bank as answer slots", () => {
    expect(getIELTSQuestionAnswerSlotCount({
      type: "single_choice",
      content: "Choose one answer.",
      options: Array.from({ length: 8 }, (_, index) => ({ id: String.fromCharCode(65 + index) })),
      questionNumbers: [6],
      answerFormat: {
        responseType: "single_select",
        choiceSource: "shared_bank",
        control: "dropdown",
        layout: "separate_items",
        reusePolicy: "allow",
      },
    })).toBe(1);
  });

  it("counts inline dropdown slots rather than choice-bank options", () => {
    expect(getIELTSQuestionAnswerSlotCount({
      type: "single_choice",
      content: "First [[select]], then [[select]], [[select]], [[select]], [[select]].",
      options: Array.from({ length: 8 }, (_, index) => ({ id: String.fromCharCode(65 + index) })),
      questionNumbers: [20, 21, 22, 23, 24],
      answerFormat: {
        responseType: "single_select",
        choiceSource: "shared_bank",
        control: "dropdown",
        layout: "inline",
        reusePolicy: "unknown",
      },
    })).toBe(5);
  });

  it("counts text blanks and multi-select printed slots by answer slot metadata", () => {
    const textFormat: IELTSAnswerFormat = {
      responseType: "text_entry",
      choiceSource: "none",
      control: "text",
      layout: "diagram",
      reusePolicy: "not_applicable",
    };
    expect(getIELTSQuestionAnswerSlotCount({
      type: "fill_blank",
      content: "A {17}, B {18}, C {19}.",
      options: [{ id: "17" }, { id: "18" }, { id: "19" }],
      answerFormat: textFormat,
    })).toBe(3);

    expect(getIELTSQuestionAnswerSlotCount({
      type: "multiple_choice",
      content: "Choose two.",
      options: [{ id: "A" }, { id: "B", answerSlotNumbers: [25, 26] }],
      questionNumbers: [25, 26],
      answerFormat: {
        responseType: "multi_select",
        choiceSource: "per_question",
        control: "checkboxes",
        layout: "separate_items",
        reusePolicy: "not_applicable",
      },
    })).toBe(2);
  });

  it("normalizes matching questions to the three answer semantics", () => {
    expect(inferIELTSAnswerFormat({
      type: "matching",
      content: "Select a university.",
      options: [],
    }, true)).toMatchObject({
      responseType: "single_select",
      choiceSource: "shared_bank",
      control: "dropdown",
    });
    expect(inferIELTSAnswerFormat({
      type: "matching",
      content: "Match the fixed pairs.",
      options: [],
    })).toMatchObject({
      responseType: "single_select",
      control: "dropdown",
      choiceSource: "unknown",
    });
  });

  it("maps independent single-choice options to radio and shared banks to dropdown", () => {
    expect(inferIELTSAnswerFormat({
      type: "single_choice",
      content: "Which answer is correct?",
      displayMode: "radio",
      options: [{ id: "A", text: "First" }, { id: "B", text: "Second" }],
    })).toMatchObject({
      responseType: "single_select",
      choiceSource: "per_question",
      control: "radio",
    });
    expect(inferIELTSAnswerFormat({
      type: "single_choice",
      content: "Which paragraph?",
      displayMode: "dropdown",
      options: [{ id: "A", text: "Paragraph A" }, { id: "B", text: "Paragraph B" }],
    }, true)).toMatchObject({
      responseType: "single_select",
      choiceSource: "shared_bank",
      control: "dropdown",
    });
  });

  it("keeps table rows and answer markers structured without changing answer semantics", () => {
    const content = [
      "Complete the table below.",
      "",
      "| Day | Event | Venue |",
      "| --- | :---: | ---: |",
      "| Monday | The Magic Flute | {17} |",
      "| Wednesday | {18} | Cinema 2 |",
    ].join("\n");

    expect(isIELTSMarkdownTable(content)).toBe(true);
    expect(parseIELTSQuestionContent(content)).toEqual([
      { type: "text", content: "Complete the table below." },
      {
        type: "table",
        headers: ["Day", "Event", "Venue"],
        alignments: ["left", "center", "right"],
        rows: [
          ["Monday", "The Magic Flute", "{17}"],
          ["Wednesday", "{18}", "Cinema 2"],
        ],
      },
    ]);
    expect(inferIELTSAnswerFormat({
      type: "fill_blank",
      content,
      options: [{ id: "17" }, { id: "18" }],
      questionNumbers: [17, 18],
    })).toMatchObject({
      responseType: "text_entry",
      control: "text",
      layout: "table",
    });
    expect(getIELTSQuestionAnswerSlotCount({
      type: "fill_blank",
      content,
      options: [{ id: "17" }, { id: "18" }],
      questionNumbers: [17, 18],
      answerFormat: {
        responseType: "text_entry",
        choiceSource: "none",
        control: "text",
        layout: "table",
        reusePolicy: "not_applicable",
      },
    })).toBe(2);
  });

  it("renders a captioned table using single em-dash separators", () => {
    const content = [
      "| Research programs launched by universities and organizations |",
      "| — | — |",
      "| Universities / People | Activity |",
      "| Test at {23} | Limited ability to have 7-8 footsteps |",
      "| Walking on the spot at Southampton | Not enough data on {24} |",
      "| Crowd test conducted by {25} | Aim to verify {26} |",
    ].join("\n");

    expect(isIELTSMarkdownTable(content)).toBe(true);
    expect(parseIELTSQuestionContent(content)).toEqual([
      { type: "text", content: "Research programs launched by universities and organizations" },
      {
        type: "table",
        headers: ["Universities / People", "Activity"],
        alignments: ["left", "left"],
        rows: [
          ["Test at {23}", "Limited ability to have 7-8 footsteps"],
          ["Walking on the spot at Southampton", "Not enough data on {24}"],
          ["Crowd test conducted by {25}", "Aim to verify {26}"],
        ],
      },
    ]);
  });

  it("does not treat ordinary pipe characters as a table without a separator row", () => {
    expect(isIELTSMarkdownTable("Choose A | B or C for the answer.")).toBe(false);
  });
});
