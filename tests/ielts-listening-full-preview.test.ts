import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { IELTSListeningFullPreview } from "../client/src/pages/courses/dialogs/IELTSListeningFullPreview";

describe("IELTS Listening full preview", () => {
  it("shows the complete part, table answer cells, choices, and group edit action", () => {
    const html = renderToStaticMarkup(
      React.createElement(IELTSListeningFullPreview, {
        fileName: "listening-sample.pdf",
        partAudioFiles: {},
        groupPreviewImages: {},
        onEditGroup: vi.fn(),
        parts: [{
          partNumber: 1,
          sectionType: "listening",
          groups: [{
            title: "Questions 1–2",
            instructions: "Complete the table below.",
            questions: [{
              type: "fill_blank",
              title: null,
              content: [
                "| Date | Event | Venue |",
                "| --- | --- | --- |",
                "| Monday | Concert | {1} |",
                "| Tuesday | {2} | Hall 2 |",
              ].join("\n"),
              options: [{ id: "1" }, { id: "2" }],
              questionNumbers: [1, 2],
            }],
          }, {
            title: "Questions 3–3",
            instructions: "Choose one answer.",
            questions: [{
              type: "single_choice",
              title: null,
              content: "Where is the meeting?",
              options: [{ id: "A", text: "At the library" }, { id: "B", text: "At the station" }],
              questionNumbers: [3],
            }],
          }],
        }],
      }),
    );

    expect(html).toContain("Part 1");
    expect(html).toContain("Complete the table below.");
    expect(html).toContain("<table");
    expect(html).toContain("Concert");
    expect(html).toContain("Where is the meeting?");
    expect(html).toContain("At the library");
    expect(html).toContain("Sửa nhóm");
    expect(html).not.toContain("Đáp án đúng");
  });
});
