import js from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["dist", "public", ".wrangler", "playwright-report", "test-results"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  reactHooks.configs.flat.recommended,
  { files: ["src/**/*.{ts,tsx}"], languageOptions: { globals: globals.browser } },
  // Cloudflare's runtime: web standards, but no page.
  {
    files: ["functions/**/*.ts", "src/query/aiAnswer.ts"],
    languageOptions: { globals: globals.worker },
    rules: { "no-restricted-globals": ["error", "window", "document", "localStorage", "location", "navigator", "process"] },
  },
  { files: ["scripts/**", "*.config.*"], languageOptions: { globals: globals.node } },
);
