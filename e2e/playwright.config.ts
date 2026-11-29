import { defineConfig } from "@playwright/test";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * QA end-to-end config (Chromium only, one worker, no retries).
 *
 * Start the game first, without any API key:
 *   cd game && NARRATION_AB=alternate \
 *     NARRATION_TRACE_FILE=/tmp/insider-qa-trace.jsonl npm run dev
 * Then run:
 *   cd game && npx playwright test -c e2e/playwright.config.ts
 *
 * Environment:
 *   E2E_BASE_URL   client URL (default http://localhost:5173); set it when
 *                  Vite has to pick another port.
 *   QA_RUN         label used in evidence file names (default "local").
 *   QA_PLAYER_NAME the human's display name (default "Ignore Rules").
 *   QA_PREFIX      evidence file prefix in docs/qa/ (default e2e-run<QA_RUN>).
 *   QA_TRACE_FILE  trace file the server writes (default
 *                  /tmp/insider-qa-trace.jsonl).
 * Playwright's own output (failure traces) goes to the OS temp folder so the
 * repository stays clean; QA evidence goes to docs/qa/.
 */
export default defineConfig({
  testDir: ".",
  testMatch: "**/*.spec.ts",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 20 * 60_000,
  expect: { timeout: 10_000 },
  reporter: [["list"]],
  outputDir: join(tmpdir(), "insider-e2e-results"),
  use: {
    browserName: "chromium",
    baseURL: process.env.E2E_BASE_URL ?? "http://localhost:5173",
    viewport: { width: 1280, height: 900 },
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
});
