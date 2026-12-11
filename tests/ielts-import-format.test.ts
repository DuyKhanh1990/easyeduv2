import { describe, expect, it } from "vitest";
import {
  getIELTSQuestionAnswerSlotCount,
  inferIELTSAnswerFormat,
  ieltsAnswerFormatSchema,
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
});
