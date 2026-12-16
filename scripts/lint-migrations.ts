import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";

const migrationDir = resolve(process.cwd(), "migrations/deploy");
const legacyBaseline = 10;

const rules = [
  {
    label: "CREATE TABLE",
    pattern: /\bCREATE\s+TABLE\s+(IF\s+NOT\s+EXISTS\s+)?/gi,
    isDirectlyIdempotent: (match: RegExpMatchArray) => Boolean(match[1]),
  },
  {
    label: "CREATE INDEX",
    pattern: /\bCREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:CONCURRENTLY\s+)?(IF\s+NOT\s+EXISTS\s+)?/gi,
    isDirectlyIdempotent: (match: RegExpMatchArray) => Boolean(match[1]),
  },
  {
    label: "ADD COLUMN",
    pattern: /\bADD\s+COLUMN\s+(IF\s+NOT\s+EXISTS\s+)?/gi,
    isDirectlyIdempotent: (match: RegExpMatchArray) => Boolean(match[1]),
  },
  {
    label: "ADD CONSTRAINT",
    pattern: /\bADD\s+CONSTRAINT\b/gi,
    isDirectlyIdempotent: () => false,
  },
];

function removeComments(sql: string): string {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, " "))
    .replace(/--[^\n]*/g, (comment) => " ".repeat(comment.length));
}

function lineAt(sql: string, index: number): number {
  return sql.slice(0, index).split(/\r?\n/).length;
}

function doBlockChecksExistence(body: string): boolean {
  return /\bIF\s+NOT\s+EXISTS\s*\(/i.test(body)
    && /\b(?:pg_constraint|pg_class|pg_attribute|pg_indexes|information_schema\.[a-z_]+)\b/i.test(body);
}

async function main() {
  const files = (await readdir(migrationDir))
    .filter((file) => file.endsWith(".sql"))
    .sort();
  const warnings: string[] = [];
  const errors: string[] = [];

  for (const file of files) {
    const versionMatch = file.match(/^(\d{4})_[a-z0-9_]+\.sql$/);
    if (!versionMatch) {
      errors.push(`${file}: tên migration không hợp lệ`);
      continue;
    }

    const version = Number(versionMatch[1]);
    const original = await readFile(resolve(migrationDir, file), "utf8");
    const sql = removeComments(original);
    const doBlocks = [...sql.matchAll(/\bDO\s+(\$\$|\$[A-Za-z_][A-Za-z0-9_]*\$)([\s\S]*?)\1/gi)]
      .map((match) => ({
        start: match.index!,
        end: match.index! + match[0].length,
        body: match[2],
      }));

    for (const rule of rules) {
      rule.pattern.lastIndex = 0;
      for (const match of sql.matchAll(rule.pattern)) {
        const insideGuardedDo = doBlocks.some((block) =>
          match.index! >= block.start
          && match.index! < block.end
          && doBlockChecksExistence(block.body),
        );

        if (rule.isDirectlyIdempotent(match) || insideGuardedDo) continue;

        const finding = `${file}:${lineAt(sql, match.index!)}: ${rule.label} chưa có kiểm tra tồn tại`;
        if (version < legacyBaseline) warnings.push(finding);
        else errors.push(finding);
      }
    }
  }

  if (warnings.length) {
    for (const warning of warnings) console.warn(`[lint:migrations] Cảnh báo legacy: ${warning}`);
  } else {
    console.log("[lint:migrations] Migration 0001–0009: không có cảnh báo legacy.");
  }

  if (errors.length) {
    for (const error of errors) console.error(`[lint:migrations] Lỗi: ${error}`);
    process.exitCode = 1;
    return;
  }

  console.log("[lint:migrations] Các migration từ 0010 trở đi đạt kiểm tra.");
}

main().catch((error: unknown) => {
  console.error("[lint:migrations] Không thể kiểm tra migration:", error);
  process.exitCode = 1;
});
