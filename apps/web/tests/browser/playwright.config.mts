// This file and the specs next to it use the .mts extension on purpose: tsconfig.json includes **/*.ts, so the production build
// does not type-check the browser tests, which import dev-only packages.
import { defineConfig } from "@playwright/test";

// Browser tests run against an already running Mocklet stack: web, API and database behind one origin (see the PR description).
// @playwright/test is a dev dependency of this app (npm ci --prefix apps/web). Point MOCKLET_PG_CONTAINER at the Postgres container of the stack under test: some specs stop and start it.
export default defineConfig({
  testDir: ".",
  fullyParallel: false,
  workers: 1,
  timeout: 90000,
  expect: { timeout: 10000 },
  outputDir: process.env.MOCKLET_TEST_OUTPUT ?? "/tmp/mocklet-pw",
  use: { baseURL: process.env.MOCKLET_BASE_URL ?? "http://127.0.0.1:3000", trace: "retain-on-failure" },
  reporter: [["list"]],
  projects: [
    {
      name: "chromium",
      // Set MOCKLET_CHROMIUM_PATH to reuse an already installed Chromium instead of the pinned one.
      use: { browserName: "chromium", launchOptions: { executablePath: process.env.MOCKLET_CHROMIUM_PATH || undefined } },
    },
  ],
});
