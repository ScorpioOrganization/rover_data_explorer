import js from "@eslint/js";
import i18next from "eslint-plugin-i18next";
import htmlEntities from "eslint-plugin-i18next/lib/options/htmlEntities.js";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    // Generated ts-rs bindings are committed as generated; tsc still checks them.
    ignores: [
      "dist",
      "node_modules",
      "test-results",
      "playwright-report",
      "tests/lint/fixtures",
      "src/model/generated",
      // Built by tools/build_r3v_renderer.sh.
      "public/r3v",
    ],
  },
  js.configs.recommended,
  tseslint.configs.recommended,
  reactHooks.configs.flat.recommended,
  {
    languageOptions: { globals: { ...globals.browser, ...globals.node } },
  },
  {
    // Every UI string goes through t() and the catalog in src/i18n/en.json. A literal string in
    // JSX (text and attributes) is an error. Tests and generated code are exempt.
    // Not UI text, so allowed: a literal of a prop typed as a union of string literals (an icon
    // name, a help topic id, a role; the rule reads the type, hence the type information through
    // projectService). An i18n key for a prop goes through i18nKey.t("area.key").
    files: ["src/**/*.tsx"],
    ignores: ["src/**/*.test.tsx", "src/model/generated/**"],
    languageOptions: {
      parserOptions: {
        projectService: {
          // tests/lint lints its fixtures as virtual files at src/lint-fixture/<name>.tsx.
          allowDefaultProject: ["src/lint-fixture/*.tsx"],
        },
        tsconfigRootDir: import.meta.dirname,
      },
    },
    plugins: { i18next },
    rules: {
      "i18next/no-literal-string": [
        "error",
        {
          mode: "jsx-only",
          words: {
            // The plugin's defaults (punctuation and numbers, all caps words, HTML entities,
            // emoji).
            exclude: ["[0-9!-/:-@[-`{-~]+", "[A-Z_-]+", htmlEntities, /^\p{Emoji}+$/u],
          },
        },
      ],
    },
  },
);
