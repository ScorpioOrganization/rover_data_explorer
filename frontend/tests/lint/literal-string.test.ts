// @vitest-environment node
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ESLint } from "eslint";
import { getFileInfo } from "prettier";
import { describe, expect, it } from "vitest";

const root = join(import.meta.dirname, "..", "..");

// Lints a fixture as if it lived under src/, where the literal string rule applies.
async function lintFixture(name: string) {
  const eslint = new ESLint({ cwd: root, overrideConfigFile: join(root, "eslint.config.js") });
  const code = readFileSync(join(import.meta.dirname, "fixtures", name), "utf8");
  const [result] = await eslint.lintText(code, { filePath: `src/lint-fixture/${name}` });
  return result?.messages ?? [];
}

// The first lint loads the TypeScript project (type aware rule), which takes a few seconds.
describe("lint rules", { timeout: 60_000 }, () => {
  it("rejects a literal string in JSX", async () => {
    const messages = await lintFixture("Literal.tsx");
    expect(messages).toHaveLength(1);
    expect(messages[0]?.ruleId).toBe("i18next/no-literal-string");
  });

  it("accepts t() calls in JSX", async () => {
    expect(await lintFixture("Translated.tsx")).toHaveLength(0);
  });

  it("rejects text given to a string prop of a component", async () => {
    const messages = await lintFixture("PropText.tsx");
    expect(messages).toHaveLength(1);
    expect(messages[0]?.ruleId).toBe("i18next/no-literal-string");
  });

  it("rejects a bare i18n key", async () => {
    const messages = await lintFixture("KeyShaped.tsx");
    expect(messages).toHaveLength(1);
    expect(messages[0]?.ruleId).toBe("i18next/no-literal-string");
  });

  it("accepts literal union props", async () => {
    expect(await lintFixture("Identifiers.tsx")).toHaveLength(0);
  });

  // ts-rs output is committed as generated; neither ESLint nor Prettier may rewrite or flag it
  // (tsc still checks it).
  it("ignores generated bindings in ESLint", async () => {
    const eslint = new ESLint({ cwd: root, overrideConfigFile: join(root, "eslint.config.js") });
    expect(await eslint.isPathIgnored(join(root, "src/model/generated/Health.ts"))).toBe(true);
  });

  it("ignores generated bindings in Prettier", async () => {
    const info = await getFileInfo(join(root, "src/model/generated/Health.ts"), {
      ignorePath: join(root, ".prettierignore"),
    });
    expect(info.ignored).toBe(true);
  });
});
