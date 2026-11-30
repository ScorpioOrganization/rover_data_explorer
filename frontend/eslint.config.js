import js from "@eslint/js";
import i18next from "eslint-plugin-i18next";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    // Generated ts-rs bindings are committed as generated; tsc still checks them.
    ignores: ["dist", "node_modules", "tests/lint/fixtures", "src/model/generated"],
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
    files: ["src/**/*.tsx"],
    ignores: ["src/**/*.test.tsx", "src/model/generated/**"],
    plugins: { i18next },
    rules: {
      "i18next/no-literal-string": ["error", { mode: "jsx-only" }],
    },
  },
);
