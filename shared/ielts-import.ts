import { z } from "zod";

export const IELTS_IMPORT_SKILLS = ["reading", "listening", "writing", "speaking"] as const;

export type IELTSImportSkill = typeof IELTS_IMPORT_SKILLS[number];

export const IELTS_ANSWER_FORMAT_VALUES = {
  responseType: ["single_select", "multi_select", "text_entry", "matching", "unknown"],
  choiceSource: ["per_question", "shared_bank", "none", "unknown"],
  control: ["radio", "dropdown", "checkboxes", "text", "matching_pairs", "unknown"],
  layout: ["inline", "separate_items", "diagram", "unknown"],
  reusePolicy: ["allow", "unique", "not_applicable", "unknown"],
} as const;

export const ieltsAnswerFormatSchema = z.object({
  responseType: z.enum(IELTS_ANSWER_FORMAT_VALUES.responseType),
  choiceSource: z.enum(IELTS_ANSWER_FORMAT_VALUES.choiceSource),
  control: z.enum(IELTS_ANSWER_FORMAT_VALUES.control),
  layout: z.enum(IELTS_ANSWER_FORMAT_VALUES.layout),
  reusePolicy: z.enum(IELTS_ANSWER_FORMAT_VALUES.reusePolicy),
});

export type IELTSAnswerFormat = z.infer<typeof ieltsAnswerFormatSchema>;

export type IELTSQuestionSlotShape = {
  type?: unknown;
  content?: unknown;
  options?: unknown;
  questionNumbers?: unknown;
  answerFormat?: IELTSAnswerFormat | null;
};

export function getIELTSQuestionAnswerSlotCount(question: IELTSQuestionSlotShape): number {
  const options = Array.isArray(question.options) ? question.options : [];
  const questionNumbers = Array.isArray(question.questionNumbers)
    ? question.questionNumbers.filter((number) =>
        Number.isInteger(Number(number)) && Number(number) > 0,
      )
    : [];
  const content = typeof question.content === "string" ? question.content : "";
  const textBlankCount = [...content.matchAll(/\{\d+\}|\.{3,}|_{3,}|…{2,}/g)].length;
  const selectMarkerCount = [...content.matchAll(/\[\[\s*select(?:\s*:\s*\d+)?\s*\]\]/gi)].length;
  const answerSlotNumbers = options.find((option: any) =>
    Array.isArray(option?.answerSlotNumbers),
  )?.answerSlotNumbers;

  if (question.answerFormat) {
    switch (question.answerFormat.responseType) {
      case "single_select":
        if (question.answerFormat.layout === "inline" || question.type === "dropdown") {
          const inlineAnswerSlots = question.type === "dropdown" ? options.length : 0;
          return Math.max(inlineAnswerSlots, selectMarkerCount, questionNumbers.length, 0);
        }
        return 1;
      case "multi_select":
        return Array.isArray(answerSlotNumbers) && answerSlotNumbers.length > 0
          ? answerSlotNumbers.length
          : Math.max(questionNumbers.length, 1);
      case "text_entry":
        return Math.max(options.length, textBlankCount, questionNumbers.length, 0);
      case "matching":
        return options.length;
      default:
        break;
    }
  }

  if (question.type === "fill_blank") {
    return Math.max(options.length, textBlankCount, 0);
  }
  if (question.type === "dropdown") {
    return Math.max(options.length, selectMarkerCount, 0);
  }
  if (question.type === "matching") {
    return options.length;
  }
  if (question.type === "multiple_choice" && Array.isArray(answerSlotNumbers)) {
    return answerSlotNumbers.length || 1;
  }
  return 1;
}

export function inferIELTSAnswerFormat(
  question: IELTSQuestionSlotShape & {
    displayMode?: unknown;
    exclusiveChoiceSetId?: unknown;
  },
  hasSharedBank = false,
): IELTSAnswerFormat {
  if (question.answerFormat) return question.answerFormat;
  const type = String(question.type ?? "");
  if (type === "single_choice") {
    return {
      responseType: "single_select",
      choiceSource: hasSharedBank ? "shared_bank" : "per_question",
      control: question.displayMode === "dropdown" || hasSharedBank ? "dropdown" : "radio",
      layout: /\[\[\s*select/i.test(String(question.content ?? "")) ? "inline" : "separate_items",
      reusePolicy: question.exclusiveChoiceSetId ? "unique" : hasSharedBank ? "unknown" : "not_applicable",
    };
  }
  if (type === "multiple_choice") {
    return {
      responseType: "multi_select",
      choiceSource: hasSharedBank ? "shared_bank" : "per_question",
      control: "checkboxes",
      layout: "separate_items",
      reusePolicy: "not_applicable",
    };
  }
  if (type === "dropdown") {
    return {
      responseType: "single_select",
      choiceSource: hasSharedBank ? "shared_bank" : "per_question",
      control: "dropdown",
      layout: "inline",
      reusePolicy: "unknown",
    };
  }
  if (type === "fill_blank") {
    return {
      responseType: "text_entry",
      choiceSource: "none",
      control: "text",
      layout: "inline",
      reusePolicy: "not_applicable",
    };
  }
  if (type === "matching") {
    if (!hasSharedBank) {
      return {
        responseType: "matching",
        choiceSource: "per_question",
        control: "matching_pairs",
        layout: "separate_items",
        reusePolicy: "not_applicable",
      };
    }
    return {
      responseType: "single_select",
      choiceSource: "shared_bank",
      control: "dropdown",
      layout: "separate_items",
      reusePolicy: "unknown",
    };
  }
  if (type === "essay") {
    return {
      responseType: "text_entry",
      choiceSource: "none",
      control: "text",
      layout: "separate_items",
      reusePolicy: "not_applicable",
    };
  }
  return {
    responseType: "unknown",
    choiceSource: "unknown",
    control: "unknown",
    layout: "unknown",
    reusePolicy: "unknown",
  };
}

export function isIELTSAnswerFormatCompatible(
  format: IELTSAnswerFormat,
  question: IELTSQuestionSlotShape,
  hasSharedBank: boolean,
): boolean {
  const type = String(question.type ?? "");
  if (format.choiceSource === "shared_bank" && !hasSharedBank) return false;
  if (format.reusePolicy === "allow" || format.reusePolicy === "unique") {
    if (format.choiceSource !== "shared_bank") return false;
  }
  if (format.responseType === "single_select") {
    if (!["single_choice", "dropdown"].includes(type) &&
      !(type === "matching" && format.choiceSource === "shared_bank")) return false;
    if (!["radio", "dropdown"].includes(format.control)) return false;
    if (
      format.layout === "inline" &&
      type !== "dropdown" &&
      !/\[\[\s*select/i.test(String(question.content ?? ""))
    ) return false;
    return true;
  }
  if (format.responseType === "multi_select") {
    return type === "multiple_choice" && format.control === "checkboxes";
  }
  if (format.responseType === "text_entry") {
    return ["fill_blank", "essay"].includes(type) &&
      format.choiceSource === "none" &&
      format.control === "text";
  }
  if (format.responseType === "matching") {
    return type === "matching" && format.control === "matching_pairs";
  }
  return false;
}

export function isIELTSImportSkill(value: unknown): value is IELTSImportSkill {
  return typeof value === "string" &&
    IELTS_IMPORT_SKILLS.some((skill) => skill === value);
}
