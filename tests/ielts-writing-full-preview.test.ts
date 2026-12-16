import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { IELTSWritingFullPreview } from "../client/src/pages/courses/dialogs/IELTSWritingFullPreview";

describe("IELTS Writing full preview", () => {
  it("renders source tables as tables instead of omitting them", () => {
    const html = renderToStaticMarkup(
      React.createElement(IELTSWritingFullPreview, {
        fileName: "writing-source.pdf",
        parts: [{
          partNumber: 1,
          sectionType: "writing",
          passageTitle: "Task 1",
          passageText: [
            "Research data",
            "| Year | Value |",
            "| — | — |",
            "| 2020 | 10 |",
          ].join("\n"),
          groups: [{
            title: "Task 1",
            questions: [{ type: "essay", content: "Summarize the information." }],
          }],
        }],
        groupPreviewImages: {},
        onEditGroup: () => {},
      }),
    );

    expect(html).toContain("Tư liệu đề bài");
    expect(html).toContain("<table");
    expect(html).toContain("2020");
    expect(html).toContain("Summarize the information.");
  });
});
