import React, { type ReactNode } from "react";
import { parseIELTSQuestionContent } from "@shared/ielts-import";

export type IELTSContentMarker = {
  index: number;
  token: string;
  questionNumber?: number;
  kind: "text" | "select";
};

type IELTSQuestionContentProps = {
  content: string;
  renderMarker?: (marker: IELTSContentMarker) => ReactNode;
  className?: string;
};

const CONTENT_TOKEN_PATTERN = /(\{\d+\}|\[\[\s*select(?:\s*:\s*\d+)?\s*\]\]|<br\s*\/?>)/gi;

function defaultMarker(marker: IELTSContentMarker) {
  if (marker.kind === "select") {
    return (
      <span className="mx-1 inline-flex items-center rounded border border-primary/30 bg-primary/5 px-2 py-0.5 text-xs text-primary">
        {marker.questionNumber ? `Câu ${marker.questionNumber} · ` : ""}Chọn
      </span>
    );
  }

  return (
    <span className="mx-1 inline-flex min-w-20 items-center justify-center border-b-2 border-foreground/40 px-2 align-bottom text-xs text-muted-foreground">
      {marker.questionNumber ? `Câu ${marker.questionNumber}` : "\u00a0\u00a0\u00a0\u00a0"}
    </span>
  );
}

export function IELTSQuestionContent({
  content,
  renderMarker,
  className,
}: IELTSQuestionContentProps) {
  let markerIndex = 0;
  const renderInlineContent = (text: string, keyPrefix: string) => {
    const pieces = text.split(CONTENT_TOKEN_PATTERN);
    return pieces.map((piece, pieceIndex) => {
      if (/^<br\s*\/?>$/i.test(piece)) {
        return <br key={`${keyPrefix}-break-${pieceIndex}`} />;
      }
      const match = piece.match(/^\{(\d+)\}$|^\[\[\s*select(?:\s*:\s*(\d+))?\s*\]\]$/i);
      if (!match) return <span key={`${keyPrefix}-text-${pieceIndex}`}>{piece}</span>;

      const marker: IELTSContentMarker = {
        index: markerIndex++,
        token: piece,
        questionNumber: Number(match[1] ?? match[2]) || undefined,
        kind: piece.startsWith("{") ? "text" : "select",
      };
      return (
        <span key={`${keyPrefix}-marker-${pieceIndex}`}>
          {renderMarker ? renderMarker(marker) : defaultMarker(marker)}
        </span>
      );
    });
  };

  const blocks = parseIELTSQuestionContent(content);
  return (
    <div className={className}>
      {blocks.map((block, blockIndex) => {
        if (block.type === "text") {
          return (
            <p
              key={`text-block-${blockIndex}`}
              className="whitespace-pre-wrap leading-relaxed"
            >
              {renderInlineContent(block.content, `text-${blockIndex}`)}
            </p>
          );
        }

        const columnCount = Math.max(
          block.headers.length,
          ...block.rows.map((row) => row.length),
          1,
        );
        return (
          <div
            key={`table-block-${blockIndex}`}
            className="my-3 max-w-full overflow-x-auto rounded-md border"
            role="region"
            aria-label="Bảng nội dung câu hỏi"
            tabIndex={0}
          >
            <table
              className="w-full min-w-[420px] border-collapse text-left text-sm"
              style={{ minWidth: `${Math.max(columnCount * 112, 420)}px` }}
            >
              <thead>
                <tr>
                  {Array.from({ length: columnCount }, (_, columnIndex) => (
                    <th
                      key={`header-${columnIndex}`}
                      scope="col"
                      className="border-b bg-muted/40 px-3 py-2.5 align-top font-semibold"
                      style={{ textAlign: block.alignments[columnIndex] ?? "left" }}
                    >
                      {renderInlineContent(
                        block.headers[columnIndex] ?? "",
                        `table-${blockIndex}-head-${columnIndex}`,
                      )}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {block.rows.map((row, rowIndex) => (
                  <tr key={`row-${rowIndex}`} className="last:[&_td]:border-b-0">
                    {Array.from({ length: columnCount }, (_, columnIndex) => (
                      <td
                        key={`cell-${columnIndex}`}
                        className="border-b px-3 py-2.5 align-top"
                        style={{ textAlign: block.alignments[columnIndex] ?? "left" }}
                      >
                        {renderInlineContent(
                          row[columnIndex] ?? "",
                          `table-${blockIndex}-row-${rowIndex}-cell-${columnIndex}`,
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      })}
    </div>
  );
}
