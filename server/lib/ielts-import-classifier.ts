export type IELTSImportPromptKind = "reading" | "general";

export function detectIELTSImportPromptKind(text: string): IELTSImportPromptKind {
  const hasReadingPassage = /\breading\s+passage\s*[1-3]\b/i.test(text);
  const hasWritingTask = /\bwriting\s+task\s*[12]\b/i.test(text) || /\bielts\s+writing\b/i.test(text);
  const hasListeningTest = /\bielts\s+listening\b|\blistening\s+(?:practice|test)\b/i.test(text);

  return hasReadingPassage && !hasWritingTask && !hasListeningTest ? "reading" : "general";
}
