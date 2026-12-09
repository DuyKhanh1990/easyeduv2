const SEPAY_REFERENCE_PREFIX = "EDU";

export function createSePayPaymentReference(id: string): string {
  const compactId = String(id || "").replace(/-/g, "").toUpperCase();
  if (!/^[0-9A-F]{32}$/.test(compactId)) return "";
  return `${SEPAY_REFERENCE_PREFIX}${compactId}`;
}

export function readSePayPaymentReference(content: string | null | undefined): string | null {
  if (!content) return null;
  const matches = [...content.matchAll(/EDU[0-9A-F]{32}/gi)]
    .map((match) => match[0].toUpperCase());
  const uniqueMatches = [...new Set(matches)];
  return uniqueMatches.length === 1 ? uniqueMatches[0] : null;
}
