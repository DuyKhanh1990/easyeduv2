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

  it("keeps paragraphs around a table and renders a dropdown in its source cell", () => {
    const html = renderToStaticMarkup(
      React.createElement(IELTSQuestionContent, {
        content: [
          "Read the schedule below.",
          "",
          "| Day | Activity |",
          "| --- | --- |",
          "| Monday | [[select]] |",
          "",
          "Choose the best answer for each blank.",
        ].join("\n"),
        renderMarker: ({ kind, token }) => kind === "select"
          ? React.createElement("select", { "aria-label": "Answer" })
          : token,
      }),
    );

    const introIndex = html.indexOf("Read the schedule below.");
    const tableIndex = html.indexOf("<table");
    const selectIndex = html.indexOf("<select");
    const closingIndex = html.indexOf("Choose the best answer for each blank.");
    expect(html).toContain("<table");
    expect(introIndex).toBeLessThan(tableIndex);
    expect(tableIndex).toBeLessThan(selectIndex);
    expect(selectIndex).toBeLessThan(closingIndex);
    expect(html.slice(tableIndex, closingIndex)).toContain("<td");
  });

  it("renders a PDF table caption and em-dash separator as a real two-column table", () => {
    const html = renderToStaticMarkup(
      React.createElement(IELTSQuestionContent, {
        content: [
          "| Research programs launched by universities and organizations |",
          "| — | — |",
          "| Universities / People | Activity |",
          "| Test at {23} | Limited ability to have 7-8 footsteps |",
          "| Walking on the spot at Southampton | Not enough data on {24} |",
          "| Crowd test conducted by {25} | Aim to verify {26} |",
        ].join("\n"),
      }),
    );

    expect(html).toContain("Research programs launched by universities and organizations");
    expect(html).toContain("<table");
    expect(html).toContain("<th");
    expect(html).toContain("Universities / People");
    expect(html).toContain("Not enough data on");
    expect(html).toContain("Câu 23");
    expect(html).toContain("Câu 24");
    expect(html).toContain("Câu 25");
    expect(html).toContain("Câu 26");
    expect(html.match(/<tr/g)).toHaveLength(4);
  });
});
