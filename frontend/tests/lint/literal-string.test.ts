// @vitest-environment node
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

const root = join(import.meta.dirname, "..", "..");

// Lints a fixture as if it lived under src/, where the literal string rule applies.
async function lintFixture(name: string) {
  const eslint = new ESLint({ cwd: root, overrideConfigFile: join(root, "eslint.config.js") });
  const code = readFileSync(join(import.meta.dirname, "fixtures", name), "utf8");
  const [result] = await eslint.lintText(code, { filePath: `src/lint-fixture/${name}` });
  return result?.messages ?? [];
}

describe("lint rules", () => {
  it("rejects a literal string in JSX", async () => {
    const messages = await lintFixture("Literal.tsx");
    expect(messages).toHaveLength(1);
    expect(messages[0]?.ruleId).toBe("i18next/no-literal-string");
  });

  it("accepts t() calls in JSX", async () => {
    expect(await lintFixture("Translated.tsx")).toHaveLength(0);
  });
});
