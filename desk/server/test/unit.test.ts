import { describe, expect, it } from "vitest";
import { titleFromTask } from "../src/actions.ts";
import { goalBody, parseGoalBody } from "../src/native/repo.ts";
import { describeTool } from "../src/hooks.ts";
import { sessionToken, verifyToken } from "../src/config.ts";
import { columnFor, deriveState } from "../src/state.ts";
import { summarizePermission } from "../src/permissions.ts";
import { unwrapToolResult, EngineError } from "../src/engine.ts";
import { normalizeAgent, parseBgOutput } from "../src/claude.ts";
import { claimPath, findRepo, freeNow, realPath, refusalReason } from "../src/claims.ts";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

describe("titles", () => {
  it("takes the first sentence of the task", () => {
    expect(titleFromTask("rebuild the pricing page. Keep prices.")).toBe("Rebuild the pricing page");
    expect(titleFromTask("Fix it")).toBe("Fix it");
  });
  it("shortens long tasks at a word", () => {
    const t = titleFromTask("Make the import page stream large keyword files in chunks so that nothing freezes while it runs for minutes");
    expect(t.length).toBeLessThanOrEqual(65);
    expect(t.endsWith("…")).toBe(true);
  });
});

describe("goal body", () => {
  it("round-trips the sentence and checks", () => {
    const body = goalBody("Make plans comparable.", [
      { text: "Side by side", met: true },
      { text: "Phone width", met: false },
    ]);
    expect(parseGoalBody(body)).toEqual({
      sentence: "Make plans comparable.",
      checks: [
        { text: "Side by side", met: true },
        { text: "Phone width", met: false },
      ],
    });
  });
});

describe("activity lines", () => {
  it("names the tool and its target, relative to the project", () => {
    const a = describeTool("Edit", { file_path: "/p/src/pricing/BillingToggle.tsx" }, "/p");
    expect(a.line).toBe("Edit src/pricing/BillingToggle.tsx");
    expect(a.text).toBe("Edited BillingToggle.tsx");
    expect(describeTool("Bash", { command: "npm test -- pricing" }).line).toBe("Bash npm test -- pricing");
    expect(describeTool("mcp__desk__desk_ask", {}).text).toBe("Asked you a question");
  });
});

describe("session tokens", () => {
  it("accepts only tokens the desk made", () => {
    const t = sessionToken("abc");
    expect(verifyToken(t)).toBe("abc");
    expect(verifyToken(t.replace(/.$/, (c) => (c === "0" ? "1" : "0")))).toBeNull();
    expect(verifyToken("abc.deadbeef")).toBeNull();
  });
});

describe("columns", () => {
  const s = { id: "s", place: "worktree", lifecycle: "in_progress" } as any;
  it("follows the plan's rules", () => {
    expect(columnFor(deriveState(s, undefined, [{ open: true } as any]))).toBe("needs");
    expect(columnFor(deriveState(s, { cli: { state: "blocked" } } as any, []))).toBe("needs");
    expect(columnFor(deriveState(s, { cli: { state: "failed" } } as any, []))).toBe("needs");
    expect(columnFor(deriveState(s, { cli: { state: "working" }, activity: [] } as any, []))).toBe("running");
    expect(columnFor(deriveState({ ...s, finishedAt: "x" }, undefined, []))).toBe("review");
    // An open question beats a finish.
    expect(columnFor(deriveState({ ...s, finishedAt: "x" }, undefined, [{ open: true } as any]))).toBe("needs");
  });
});

describe("permission summaries", () => {
  it("say what the session wants to do", () => {
    expect(summarizePermission("Bash", { command: "rm -rf build" })).toBe("wants to run a shell command: rm -rf build");
    expect(summarizePermission("Write", { file_path: "a.txt" })).toBe("wants to change a.txt");
  });
});

describe("engine results", () => {
  it("returns structured content and raises tool errors", () => {
    expect(unwrapToolResult("x", { structuredContent: { a: 1 } })).toEqual({ a: 1 });
    expect(() => unwrapToolResult("x", { isError: true, content: [{ type: "text", text: "nope" }] })).toThrow(EngineError);
  });
});

describe("claude agents states", () => {
  it("treats a background session that is blocked and idle, with nothing waiting, as done", () => {
    expect(normalizeAgent({ id: "6e6e42d5", state: "blocked", status: "idle" }).state).toBe("done");
    expect(normalizeAgent({ id: "6e6e42d5", state: "blocked", status: "waiting", waitingFor: "permission prompt" }).state).toBe("blocked");
    expect(normalizeAgent({ id: "6e6e42d5", state: "blocked", status: "idle", waitingFor: "input needed" }).state).toBe("blocked");
    expect(normalizeAgent({ id: "6e6e42d5", state: "working", status: "busy" }).state).toBe("working");
  });
});

describe("claude --bg output", () => {
  it("reads the copy's short id when a resume starts a copy (2.1.283)", () => {
    const out = [
      "note: session 9e75ed13 is already running in the background, so this started a copy as a41ad84e. `claude attach 9e75ed13` opens the original.",
      "backgrounded · a41ad84e",
      "  claude attach a41ad84e    open in this terminal",
    ].join("\n");
    expect(parseBgOutput(out)).toEqual({ shortId: "a41ad84e", copy: true, newSessionId: undefined });
  });
  it("reads the short id of a plain start or resume", () => {
    expect(parseBgOutput("backgrounded · 9e75ed13\n  claude attach 9e75ed13    open in this terminal")).toMatchObject({ shortId: "9e75ed13", copy: false });
    expect(parseBgOutput("Started background session 1a2b3c4d\n  claude attach 1a2b3c4d")).toMatchObject({ shortId: "1a2b3c4d", copy: false });
  });
});

// --- claims ---
describe("claim paths", () => {
  // A project repository with one worktree inside it (as Claude Code makes them),
  // a second repository, and a folder that is no repository at all.
  const root = realPath(mkdtempSync(join(tmpdir(), "desk-claims-")));
  const proj = join(root, "proj");
  const wt = join(proj, ".claude", "worktrees", "tidy-otter");
  const other = join(root, "other");
  const plain = join(root, "plain");
  mkdirSync(join(proj, ".git", "worktrees", "tidy-otter"), { recursive: true });
  writeFileSync(join(proj, ".git", "worktrees", "tidy-otter", "commondir"), "../..\n");
  mkdirSync(wt, { recursive: true });
  writeFileSync(join(wt, ".git"), `gitdir: ${join(proj, ".git", "worktrees", "tidy-otter")}\n`);
  mkdirSync(join(other, ".git"), { recursive: true });
  mkdirSync(join(plain, "src"), { recursive: true });

  it("is the path from the top of the project's repository", () => {
    expect(claimPath(join(proj, "src", "app.ts"), { projectPath: proj })).toBe("src/app.ts");
    expect(claimPath("index.html", { cwd: proj, projectPath: proj })).toBe("index.html");
    expect(claimPath("../lib/a.ts", { cwd: join(proj, "src"), projectPath: proj })).toBe("lib/a.ts");
  });
  it("is the same for the same file in a worktree, so two worktrees share one claim", () => {
    expect(claimPath(join(wt, "src", "app.ts"), { projectPath: proj })).toBe("src/app.ts");
    expect(claimPath("index.html", { cwd: wt, projectPath: proj })).toBe("index.html");
    expect(findRepo(join(wt, "src"))).toEqual({ top: wt, common: join(proj, ".git") });
  });
  it("works for a file that does not exist yet", () => {
    expect(claimPath(join(proj, "new", "deep", "file.md"), { projectPath: proj })).toBe("new/deep/file.md");
  });
  it("is null outside the project's repository", () => {
    expect(claimPath(join(other, "a.ts"), { projectPath: proj })).toBeNull();
    expect(claimPath(join(root, "loose.txt"), { projectPath: proj })).toBeNull();
    expect(claimPath(join(proj, ".git", "config"), { projectPath: proj })).toBeNull();
    expect(claimPath("", { projectPath: proj })).toBeNull();
  });
  it("is the path from the project folder when the project is not a git repository", () => {
    expect(claimPath(join(plain, "src", "a.ts"), { projectPath: plain })).toBe("src/a.ts");
    expect(claimPath(join(root, "elsewhere.ts"), { projectPath: plain })).toBeNull();
  });
  it("tells the session who holds the file and what to do", () => {
    const r = refusalReason("index.html", 'another session on this desk, "Restyle the header", working on "Change index.html"');
    expect(r).toMatch(/^index\.html is being edited by another session on this desk, "Restyle the header"/);
    expect(r).toMatch(/shell commands/);
    expect(r).toMatch(/desk_ask/);
    expect(freeNow("index.html")).toBe("index.html is free now. You can edit it.");
  });
});
