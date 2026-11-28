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
      // DESK_TEST_PORT moves the test desk off 4391 (another checkout's tests may be running).
      DESK_SERVER_PORT: process.env.DESK_TEST_PORT ?? "4391",
      DESK_WEB_PORT: "4390",
      DESK_POLL_MS: "250",
      DESK_CLAUDE_BIN: resolve(import.meta.dirname, "test/fake-claude.mjs"),
      // Desk-driven sessions run the fake through the real Agent SDK (stream-json mode).
      DESK_SESSION_CLAUDE_BIN: resolve(import.meta.dirname, "test/fake-claude.mjs"),
      DESK_HOST_IDLE_MINUTES: "0",
      // The older suite tests `claude --bg` sessions; host.e2e.test.ts asks for the host runtime.
      DESK_RUNTIME: "bg",
      FAKE_CLAUDE_DIR: join(tmp, "fake-claude"),
      CLAUDE_CONFIG_DIR: join(tmp, "claude-config"),
      FAKE_CLAUDE_STEP_MS: "60",
      DESK_NO_AUTOSTART: "1",
    },
  },
});
