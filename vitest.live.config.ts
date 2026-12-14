import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { defineConfig } from "vitest/config";

// Live checks against the real Groq API. Opt-in only (`pnpm test:live`): they
// use the Groq key from the ignored .env.local and spend real quota. No
// database: the harness's metering queries are mocked inside each test file.
// Only the Groq key is taken from .env.local; nothing else in it is loaded.
const GROQ_API_KEY = process.env.GROQ_API_KEY ||
  (existsSync(".env.local") ? parseEnv(readFileSync(".env.local", "utf8")).GROQ_API_KEY : undefined);

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/live/**/*.test.ts"],
    fileParallelism: false,
    testTimeout: 150_000,
    hookTimeout: 30_000,
    env: { GROQ_API_KEY: GROQ_API_KEY ?? "" },
  },
  resolve: {
    alias: {
      "@": new URL("./src", import.meta.url).pathname,
      "server-only": new URL("./node_modules/server-only/empty.js", import.meta.url).pathname,
    },
  },
});
