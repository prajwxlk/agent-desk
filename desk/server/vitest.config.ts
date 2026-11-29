import { defineConfig } from "vitest/config";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// Every test run gets its own data folder, projects folder and fake Claude Code state.
const tmp = mkdtempSync(join(tmpdir(), "desk-test-"));

export default defineConfig({
  test: {
    testTimeout: 120_000,
    hookTimeout: 120_000,
    fileParallelism: false,
    include: ["test/**/*.test.ts"],
    env: {
      DESK_TEST_TMP: tmp,
      DESK_DATA_DIR: join(tmp, "data"),
      DESK_PROJECTS_DIR: join(tmp, "projects"),
      DESK_SERVER_PORT: process.env.DESK_SERVER_PORT ?? "4391",
      DESK_WEB_PORT: process.env.DESK_WEB_PORT ?? "4390",
      DESK_POLL_MS: "250",
      DESK_CLAUDE_BIN: resolve(import.meta.dirname, "test/fake-claude.mjs"),
      FAKE_CLAUDE_DIR: join(tmp, "fake-claude"),
      CLAUDE_CONFIG_DIR: join(tmp, "claude-config"),
      FAKE_CLAUDE_STEP_MS: "60",
      DESK_NO_AUTOSTART: "1",
    },
  },
});
