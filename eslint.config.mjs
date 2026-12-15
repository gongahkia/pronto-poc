import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "board/.next/**",
    "board/next-env.d.ts",
    "coverage/**",
    "out/**",
    // Private, generated evaluation artifacts include a transient ledger lock.
    "output/**",
    "build/**",
    "next-env.d.ts",
  ]),
]);

export default eslintConfig;
