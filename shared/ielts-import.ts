export const IELTS_IMPORT_SKILLS = ["reading", "listening", "writing", "speaking"] as const;

export type IELTSImportSkill = typeof IELTS_IMPORT_SKILLS[number];

export function isIELTSImportSkill(value: unknown): value is IELTSImportSkill {
  return typeof value === "string" &&
    IELTS_IMPORT_SKILLS.some((skill) => skill === value);
}
