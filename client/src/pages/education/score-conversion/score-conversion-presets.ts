import type {
  ScoreConversionTemplate,
  ScoreConversionTemplateInput,
  ScoreConversionTypeKey,
} from "@shared/score-conversion";
import { SCORE_CONVERSION_DEFAULT_GRADE_BAND_COLOR } from "@shared/score-conversion";

export const SCORE_CONVERSION_TYPES: Array<{ value: ScoreConversionTypeKey; label: string }> = [
  { value: "starters", label: "Starters" },
  { value: "movers", label: "Movers" },
  { value: "flyers", label: "Flyers" },
  { value: "ket", label: "KET" },
  { value: "pet", label: "PET" },
  { value: "toeic", label: "TOEIC" },
  { value: "ielts", label: "IELTS" },
  { value: "custom", label: "+ Tạo bài kiểm tra tùy chỉnh" },
];

type PresetSection = Omit<ScoreConversionTemplateInput["sections"][number], "id" | "mappings">;
type Preset = {
  typeKey: Exclude<ScoreConversionTypeKey, "custom">;
  typeName: string;
  sectionDefaults: PresetSection[];
  overallRule: Pick<ScoreConversionTemplateInput["overallRule"], "method">;
};

const part = (
  name: string,
  rawMinScore: number,
  rawMaxScore: number,
  rawStep: number,
  rawUnit: string,
  convertedMinScore: number,
  convertedMaxScore: number,
  convertedStep: number,
  convertedUnit: string,
): PresetSection => ({
  name,
  rawMinScore,
  rawMaxScore,
  rawStep,
  rawUnit,
  convertedMinScore,
  convertedMaxScore,
  convertedStep,
  convertedUnit,
});

const presetDefinitions: Record<Exclude<ScoreConversionTypeKey, "custom">, Preset> = {
  starters: {
    typeKey: "starters",
    typeName: "Starters",
    sectionDefaults: [
      part("Listening", 0, 100, 1, "điểm thô", 0, 5, 1, "khiên"),
      part("Reading & Writing", 0, 100, 1, "điểm thô", 0, 5, 1, "khiên"),
      part("Speaking", 0, 100, 1, "điểm thô", 0, 5, 1, "khiên"),
    ],
    overallRule: {
      method: "sum",
    },
  },
  movers: {
    typeKey: "movers",
    typeName: "Movers",
    sectionDefaults: [
      part("Listening", 0, 100, 1, "điểm thô", 0, 5, 1, "khiên"),
      part("Reading & Writing", 0, 100, 1, "điểm thô", 0, 5, 1, "khiên"),
      part("Speaking", 0, 100, 1, "điểm thô", 0, 5, 1, "khiên"),
    ],
    overallRule: {
      method: "sum",
    },
  },
  flyers: {
    typeKey: "flyers",
    typeName: "Flyers",
    sectionDefaults: [
      part("Listening", 0, 100, 1, "điểm thô", 0, 5, 1, "khiên"),
      part("Reading & Writing", 0, 100, 1, "điểm thô", 0, 5, 1, "khiên"),
      part("Speaking", 0, 100, 1, "điểm thô", 0, 5, 1, "khiên"),
    ],
    overallRule: {
      method: "sum",
    },
  },
  ket: {
    typeKey: "ket",
    typeName: "KET",
    sectionDefaults: [
      part("Reading", 0, 100, 1, "điểm thô", 100, 150, 1, "điểm Cambridge English Scale"),
      part("Writing", 0, 100, 1, "điểm thô", 100, 150, 1, "điểm Cambridge English Scale"),
      part("Listening", 0, 100, 1, "điểm thô", 100, 150, 1, "điểm Cambridge English Scale"),
      part("Speaking", 0, 100, 1, "điểm thô", 100, 150, 1, "điểm Cambridge English Scale"),
    ],
    overallRule: {
      method: "average",
    },
  },
  pet: {
    typeKey: "pet",
    typeName: "PET",
    sectionDefaults: [
      part("Reading", 0, 100, 1, "điểm thô", 120, 170, 1, "điểm Cambridge English Scale"),
      part("Writing", 0, 100, 1, "điểm thô", 120, 170, 1, "điểm Cambridge English Scale"),
      part("Listening", 0, 100, 1, "điểm thô", 120, 170, 1, "điểm Cambridge English Scale"),
      part("Speaking", 0, 100, 1, "điểm thô", 120, 170, 1, "điểm Cambridge English Scale"),
    ],
    overallRule: {
      method: "average",
    },
  },
  toeic: {
    typeKey: "toeic",
    typeName: "TOEIC",
    sectionDefaults: [
      part("Listening", 0, 100, 1, "điểm thô", 5, 495, 5, "điểm"),
      part("Reading", 0, 100, 1, "điểm thô", 5, 495, 5, "điểm"),
    ],
    overallRule: {
      method: "sum",
    },
  },
  ielts: {
    typeKey: "ielts",
    typeName: "IELTS",
    sectionDefaults: [
      part("Listening", 0, 40, 1, "câu đúng", 0, 9, 0.5, "band"),
      part("Reading", 0, 40, 1, "câu đúng", 0, 9, 0.5, "band"),
      part("Writing", 0, 9, 0.5, "band", 0, 9, 0.5, "band"),
      part("Speaking", 0, 9, 0.5, "band", 0, 9, 0.5, "band"),
    ],
    overallRule: {
      method: "average",
    },
  },
};

const newId = () => crypto.randomUUID();

function makeSection(section: PresetSection): ScoreConversionTemplateInput["sections"][number] {
  return { id: newId(), ...section, mappings: [] };
}

export function createDefaultDraft(typeKey: ScoreConversionTypeKey = "starters"): ScoreConversionTemplateInput {
  if (typeKey === "custom") {
    return {
      typeKey,
      typeName: "",
      sections: [makeSection(part("Phần thi 1", 0, 100, 1, "điểm thô", 0, 100, 1, "điểm"))],
      overallRule: {
        method: "average",
        formula: "",
        roundingRule: { mode: "none" },
        gradeBands: [],
        passThreshold: {
          enabled: false,
          minScore: 0,
          maxScore: 0,
          scoreSource: "overallConvertedScore",
        },
      },
    };
  }

  const preset = presetDefinitions[typeKey];
  return {
    typeKey,
    typeName: preset.typeName,
    sections: preset.sectionDefaults.map(makeSection),
    overallRule: {
      ...preset.overallRule,
      formula: "",
      roundingRule: { mode: "none" },
      gradeBands: [],
      passThreshold: {
        enabled: false,
        minScore: 0,
        maxScore: 0,
        scoreSource: "overallConvertedScore",
      },
    },
  };
}

export function draftFromTemplate(template: ScoreConversionTemplate): ScoreConversionTemplateInput {
  return {
    typeKey: template.typeKey,
    typeName: template.typeName,
    sections: template.sections.map((section) => ({
      ...section,
      mappings: section.mappings.map((mapping) => ({ ...mapping })),
    })),
    overallRule: { ...template.overallRule },
  };
}

export function prepareScoreConversionTemplateForSave(
  draft: ScoreConversionTemplateInput,
): ScoreConversionTemplateInput {
  return {
    ...draft,
    scaleConfigVersion: 1,
    typeName: draft.typeName.trim(),
    sections: draft.sections.map((section) => ({
      ...section,
      name: section.name.trim(),
      rawUnit: section.rawUnit.trim(),
      convertedUnit: section.convertedUnit.trim(),
    })),
    overallRule: { ...draft.overallRule },
  };
}

export function createScoreConversionTemplateCopy(
  template: ScoreConversionTemplate,
  existingTemplates: ScoreConversionTemplate[],
): ScoreConversionTemplate {
  const usedCustomNames = new Set(existingTemplates
    .filter((item) => item.typeKey === "custom")
    .map((item) => item.typeName.trim().toLocaleLowerCase("vi")));
  let copyNumber = 1;
  let typeName = "";
  while (true) {
    const suffix = copyNumber === 1 ? " (Bản sao)" : ` (Bản sao ${copyNumber})`;
    typeName = `${template.typeName.trim().slice(0, 100 - suffix.length)}${suffix}`;
    if (!usedCustomNames.has(typeName.toLocaleLowerCase("vi"))) break;
    copyNumber += 1;
  }

  const now = new Date().toISOString();
  return {
    ...template,
    id: newId(),
    typeKey: "custom",
    typeName,
    sections: template.sections.map((section) => ({
      ...section,
      id: newId(),
      mappings: section.mappings.map((mapping) => ({ ...mapping, id: newId() })),
    })),
    overallRule: {
      ...template.overallRule,
      gradeBands: template.overallRule.gradeBands.map((band) => ({ ...band, id: newId() })),
      passThreshold: { ...template.overallRule.passThreshold },
    },
    createdAt: now,
    updatedAt: now,
    createdByUserId: null,
  };
}

export function createEmptyMapping(): ScoreConversionTemplateInput["sections"][number]["mappings"][number] {
  return { id: newId(), rawFrom: 0, rawTo: 0, internalScore: 0, convertedScore: 0 };
}

export function createEmptyGradeBand(): ScoreConversionTemplateInput["overallRule"]["gradeBands"][number] {
  return {
    id: newId(),
    label: "",
    color: SCORE_CONVERSION_DEFAULT_GRADE_BAND_COLOR,
    minScore: 0,
    maxScore: 15,
  };
}