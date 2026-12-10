import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const headersFilePath = path.resolve(currentDir, "..", "public", "_headers");

function parseHeadersFile(content: string): Map<string, string[]> {
  const rules = new Map<string, string[]>();
  let currentPath: string | null = null;

  for (const rawLine of content.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }

    if (/^\s+/.test(rawLine)) {
      if (currentPath) {
        const headers = rules.get(currentPath) ?? [];
        headers.push(trimmed);
        rules.set(currentPath, headers);
      }
      continue;
    }

    currentPath = trimmed;
    if (!rules.has(currentPath)) {
      rules.set(currentPath, []);
    }
  }

  return rules;
}

describe("public/_headers", () => {
  const content = readFileSync(headersFilePath, "utf8");
  const rules = parseHeadersFile(content);

  it("/_next/static/* に immutable の長期キャッシュヘッダーが設定されている", () => {
    expect(rules.get("/_next/static/*")).toEqual([
      "Cache-Control: public, max-age=31536000, immutable",
    ]);
  });

  it("/japan.topojson に 7 日間のキャッシュヘッダーが設定されている", () => {
    expect(rules.get("/japan.topojson")).toEqual([
      "Cache-Control: public, max-age=604800, stale-while-revalidate=86400",
    ]);
  });

  it("ワイルドカードのキャッチオール /* ルールが含まれていない", () => {
    expect(rules.has("/*")).toBe(false);
  });
});
