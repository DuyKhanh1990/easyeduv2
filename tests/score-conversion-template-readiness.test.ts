import { describe, expect, it } from "vitest";
import {
  hasFullRawScoreCoverageForEverySection,
  getRawScoreCoverageIssues,
  scoreConversionTemplateInputSchema,
  scoreConversionTemplateSchema,
  type ScoreConversionTemplate,
} from "@shared/score-conversion";

type ConversionSection = ScoreConversionTemplate["sections"][number];
type ConversionMapping = ConversionSection["mappings"][number];

function section(
  mappings: ConversionMapping[],
  overrides: Partial<ConversionSection> = {},
): ConversionSection {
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
    ...overrides,
  };
}

function mapping(rawFrom: number, rawTo: number, id: string): ConversionMapping {
  return { id, rawFrom, rawTo, internalScore: 0, convertedScore: 4 };
}

describe("hasFullRawScoreCoverageForEverySection", () => {
  it("rejects a conversion template with no sections", () => {
    expect(hasFullRawScoreCoverageForEverySection({ sections: [] })).toBe(false);
  });

  it("accepts inclusive integer ranges that cover the complete scale", () => {
    expect(hasFullRawScoreCoverageForEverySection({
      sections: [section([
        mapping(0, 10, "00000000-0000-4000-8000-000000000002"),
        mapping(11, 20, "00000000-0000-4000-8000-000000000003"),
        mapping(21, 30, "00000000-0000-4000-8000-000000000004"),
        mapping(31, 36, "00000000-0000-4000-8000-000000000005"),
      ])],
    })).toBe(true);
  });

  it("accepts every integer point when rawStep is zero", () => {
    const mappings = Array.from({ length: 31 }, (_, index) => {
      const score = 30 - index;
      return mapping(
        score,
        score,
        `00000000-0000-4000-8000-${String(index + 2).padStart(12, "0")}`,
      );
    });
    expect(hasFullRawScoreCoverageForEverySection({
      sections: [section(mappings, { rawMaxScore: 30, rawStep: 0 })],
    })).toBe(true);
  });

  it("accepts an integer scale starting at 1 when zero is optional", () => {
    const mappings = Array.from({ length: 30 }, (_, index) => {
      const score = 30 - index;
      return mapping(
        score,
        score,
        `00000000-0000-4000-8000-${String(index + 40).padStart(12, "0")}`,
      );
    });
    expect(hasFullRawScoreCoverageForEverySection({
      sections: [section(mappings, { rawMaxScore: 30, rawStep: 0 })],
    })).toBe(true);
  });

  it("rejects shared endpoints, gaps, and missing scale boundaries", () => {
    expect(hasFullRawScoreCoverageForEverySection({
      sections: [section([
        mapping(0, 10, "00000000-0000-4000-8000-000000000002"),
        mapping(10, 36, "00000000-0000-4000-8000-000000000003"),
      ])],
    })).toBe(false);
    expect(hasFullRawScoreCoverageForEverySection({
      sections: [section([
        mapping(0, 10, "00000000-0000-4000-8000-000000000002"),
        mapping(12, 36, "00000000-0000-4000-8000-000000000003"),
      ])],
    })).toBe(false);
    expect(hasFullRawScoreCoverageForEverySection({
      sections: [section([
        mapping(2, 10, "00000000-0000-4000-8000-000000000002"),
        mapping(11, 36, "00000000-0000-4000-8000-000000000003"),
      ])],
    })).toBe(false);
    expect(hasFullRawScoreCoverageForEverySection({
      sections: [section([
        mapping(0, 10, "00000000-0000-4000-8000-000000000002"),
        mapping(11, 35, "00000000-0000-4000-8000-000000000003"),
      ])],
    })).toBe(false);
  });

  it("reports the specific missing point interval for a section", () => {
    const issues = getRawScoreCoverageIssues({
      sections: [section([
        mapping(0, 10, "00000000-0000-4000-8000-000000000002"),
        mapping(12, 36, "00000000-0000-4000-8000-000000000003"),
      ])],
    });
    expect(issues).toEqual([{ sectionName: "Writing", issue: "hở khoảng 11–11" }]);
  });

  it("requires complete coverage for every section", () => {
    expect(hasFullRawScoreCoverageForEverySection({
      sections: [
        section([mapping(0, 36, "00000000-0000-4000-8000-000000000002")]),
        section([
          mapping(0, 10, "00000000-0000-4000-8000-000000000003"),
          mapping(12, 36, "00000000-0000-4000-8000-000000000004"),
        ]),
      ],
    })).toBe(false);
  });

  it("infers half-point coverage from entered ranges, not rawStep", () => {
    expect(hasFullRawScoreCoverageForEverySection({
      sections: [section(
        [
          mapping(0, 1, "00000000-0000-4000-8000-000000000002"),
          mapping(1.5, 2.5, "00000000-0000-4000-8000-000000000003"),
        ],
        { rawMaxScore: 2.5, rawStep: 0.5 },
      )],
    })).toBe(true);
    expect(hasFullRawScoreCoverageForEverySection({
      sections: [section(
        [
          mapping(0, 1, "00000000-0000-4000-8000-000000000002"),
          mapping(1.5, 2.5, "00000000-0000-4000-8000-000000000003"),
        ],
        { rawMaxScore: 2.5, rawStep: 0 },
      )],
    })).toBe(true);
  });

  it("rejects shared endpoints on new saves but still parses saved legacy templates", () => {
    const sharedEndpointTemplate = {
      typeKey: "custom" as const,
      typeName: "Writing",
      sections: [section([
        mapping(0, 10, "00000000-0000-4000-8000-000000000002"),
        mapping(10, 36, "00000000-0000-4000-8000-000000000003"),
      ])],
      overallRule: {
        method: "average" as const,
        formula: "",
        gradeBands: [],
        passThreshold: {
          enabled: false,
          minScore: 0,
          maxScore: 0,
          scoreSource: "overallConvertedScore" as const,
        },
      },
    };

    expect(scoreConversionTemplateInputSchema.safeParse(sharedEndpointTemplate).success).toBe(false);
    expect(scoreConversionTemplateSchema.safeParse({
      ...sharedEndpointTemplate,
      id: "00000000-0000-4000-8000-000000000010",
      createdAt: "2026-12-02T00:00:00.000Z",
      updatedAt: "2026-12-02T00:00:00.000Z",
    }).success).toBe(true);
  });
});
