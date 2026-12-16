import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { IELTSReadingFullPreview } from "../client/src/pages/courses/dialogs/IELTSReadingFullPreview";

describe("IELTS Reading full preview", () => {
  it("renders passage paragraphs and tables with question groups and edit action", () => {
    const html = renderToStaticMarkup(
      React.createElement(IELTSReadingFullPreview, {
        fileName: "reading-sample.pdf",
        groupPreviewImages: { "1-0": "data:image/png;base64,aGVsbG8=" },
        onEditGroup: vi.fn(),
        parts: [{
          partNumber: 1,
          sectionType: "reading",
          passageTitle: "The water cycle",
          passageText: [
            "Water is essential for life.",
            "",
            "| Stage | Description |",
            "| --- | --- |",
            "| 1 | Evaporation |",
          ].join("\n"),
          groups: [{
            title: "Questions 1–2",
            instructions: "Complete the table.",
            requiresVisualSupport: true,
            questions: [{
              type: "fill_blank",
              title: null,
              content: ["| Name | Answer |", "| --- | --- |", "| River | {1} |"].join("\n"),
              options: [{ id: "1" }],
              questionNumbers: [1],
            }],
          }],
        }],
      }),
    );

    expect(html).toContain("Xem toàn đề Reading");
    expect(html).toContain("Water is essential for life.");
    expect(html).toContain("<table");
    expect(html).toContain("Complete the table.");
    expect(html).toContain('src="data:image/png;base64,aGVsbG8="');
    expect(html).toContain("Sửa nhóm");
  });
});
