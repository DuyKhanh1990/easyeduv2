import { describe, expect, it } from "vitest";
import {
  hasMappingsForEveryConversionSection,
  type ScoreConversionTemplate,
} from "@shared/score-conversion";

type ConversionSection = ScoreConversionTemplate["sections"][number];
type ConversionMapping = ConversionSection["mappings"][number];

function section(mappings: ConversionMapping[]): ConversionSection {
  return {
    id: "00000000-0000-4000-8000-000000000001",
    name: "Writing",
    rawMinScore: 0,
    rawMaxScore: 36,
    rawStep: 1,
    rawUnit: "điểm thô",
    convertedMinScore: 0,
    convertedMaxScore: 9,
    convertedStep: 0.5,
    convertedUnit: "band",
    mappings,
  };
}

const mapping: ConversionMapping = {
  id: "00000000-0000-4000-8000-000000000002",
  rawFrom: 0,
  rawTo: 10,
  internalScore: 0,
  convertedScore: 4,
};

describe("hasMappingsForEveryConversionSection", () => {
  it("returns false when the conversion template has no sections", () => {
    expect(hasMappingsForEveryConversionSection({ sections: [] })).toBe(false);
  });

  it("returns false when a section has no conversion ranges", () => {
    expect(hasMappingsForEveryConversionSection({ sections: [section([])] })).toBe(false);
  });

  it("requires every section to have at least one conversion range", () => {
    expect(hasMappingsForEveryConversionSection({
      sections: [section([mapping]), section([])],
    })).toBe(false);
    expect(hasMappingsForEveryConversionSection({
      sections: [section([mapping]), section([mapping])],
    })).toBe(true);
  });
});
