import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { IELTSQuestionContent } from "../client/src/pages/courses/IELTSQuestionContent";

describe("IELTS question table rendering", () => {
  it("renders Markdown rows and keeps answer controls inside their source cells", () => {
    const html = renderToStaticMarkup(
      React.createElement(IELTSQuestionContent, {
        content: [
          "| Date | Event | Venue |",
          "| --- | --- | --- |",
          "| Monday | The Magic Flute | {17}<br>Near shops |",
          "| Wednesday | {18} | Cinema 2 |",
        ].join("\n"),
        renderMarker: ({ questionNumber }) =>
          React.createElement("input", {
            "aria-label": `Question ${questionNumber}`,
            "data-question-number": questionNumber,
          }),
      }),
    );

    expect(html).toContain("<table");
    expect(html).toContain("<th");
    expect(html).toContain("<td");
    expect(html).toContain("The Magic Flute");
    expect(html).toContain("<br/>");
    expect(html).toContain('data-question-number="17"');
    expect(html).toContain('data-question-number="18"');
    expect(html.indexOf("The Magic Flute")).toBeLessThan(html.indexOf('data-question-number="17"'));
  });
});
