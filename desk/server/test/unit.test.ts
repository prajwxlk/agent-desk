import { describe, expect, it } from "vitest";
import { titleFromTask } from "../src/actions.ts";
import { goalBody, parseGoalBody } from "../src/native/repo.ts";
import { describeTool } from "../src/hooks.ts";
import { sessionToken, verifyToken } from "../src/config.ts";
import { columnFor, deriveState } from "../src/state.ts";
import { summarizePermission } from "../src/permissions.ts";
import { unwrapToolResult, EngineError } from "../src/engine.ts";
import { normalizeAgent, parseBgOutput } from "../src/claude.ts";
import {
  EXCERPT_MAX,
  decisionMatch,
  excerpt,
  fileHistory,
  goalMatch,
  itemMatch,
  noteMatch,
  rankHits,
  relativePath,
  searchTerms,
  workingNow,
} from "../src/recall.ts";
import type { ItemRow, SessionRow } from "../src/native/repo.ts";
import { claimPath, findRepo, findWaitCycle, freeNow, handedAway, longestWait, realPath, refusalReason, type WaitEdge } from "../src/claims.ts";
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

describe("recall", () => {
  const at = "2026-11-29T10:12:33.123Z";
  const session = (over: Partial<SessionRow>): SessionRow =>
    ({ id: "s", ref: "s", projectId: "p", title: "Session", lifecycle: "in_progress", place: "here", task: "Do it", createdAt: at, updatedAt: at, ...over }) as SessionRow;
  const item = (over: Partial<ItemRow>): ItemRow =>
    ({ id: "i", ref: "i", sessionId: "s", projectId: "p", title: "Task", origin: "asked", lifecycle: "open", position: 1, files: [], createdAt: at, updatedAt: at, ...over }) as ItemRow;

  it("searches the words that matter, since Native ANDs every word", () => {
    expect(searchTerms("What did we decide about the billing toggle?")).toEqual(["decide", "billing", "toggle"]);
    expect(searchTerms("README tone, README")).toEqual(["readme", "tone"]);
    // Only small words: keep them rather than search for nothing.
    expect(searchTerms("what is it")).toEqual(["what", "is", "it"]);
    expect(searchTerms("one two three four five six seven eight")).toHaveLength(6);
  });

  it("cuts excerpts at a word, within the limit", () => {
    const e = excerpt("word ".repeat(100));
    expect(e.length).toBeLessThanOrEqual(EXCERPT_MAX);
    expect(e.endsWith("word…")).toBe(true);
    expect(excerpt("  two\n lines ")).toBe("two lines");
  });

  it("ranks records that match more words first, full-text hits before near misses", () => {
    const ranked = rankHits([
      { terms: ["billing", "toggle"], hits: [{ id: "both", score: -2 }] },
      { terms: ["billing"], hits: [{ id: "both", score: -30, snippet: "[billing]" }, { id: "one", score: -40 }, { id: "near", score: -50, weak: true }] },
      { terms: ["toggle"], hits: [{ id: "near", score: -50, weak: true }, { id: "one-better", score: -45 }] },
    ]);
    expect(ranked.map((h) => h.id)).toEqual(["both", "near", "one-better", "one"]);
    expect(ranked[0]).toMatchObject({ terms: 2, score: -30, weak: false, snippet: "[billing]" });
    expect(ranked[1]).toMatchObject({ terms: 2, weak: true });
  });

  it("shapes decisions, notes, items and goals compactly", () => {
    const d = decisionMatch(
      { id: "d", projectId: "p", title: "Tone?: Friendly", question: "Formal or friendly tone?", answer: "Friendly", createdAt: at },
      { session: "Write the README", context: "x".repeat(400) },
    );
    expect(d).toMatchObject({ kind: "decision", title: "Formal or friendly tone?", session: "Write the README", when: "2026-11-29T10:12Z", status: "decided" });
    expect(d.excerpt.startsWith("Answer: Friendly. Context: x")).toBe(true);
    expect(d.excerpt.length).toBeLessThanOrEqual(EXCERPT_MAX);
    expect(d).not.toHaveProperty("project");

    const n = noteMatch({ id: "n", title: "Pricing", body: "Prices are in USD. ".repeat(20), scope: "project", updatedAt: at }, { snippet: " … in [USD]. Never show cents …" });
    expect(n).toMatchObject({ kind: "note", excerpt: "… in USD. Never show cents …", status: "note for the project" });

    expect(itemMatch(item({ lifecycle: "in_progress", doing: "Adding a switch", approach: "Stores it", files: ["a.ts"] }), { session: "S" })).toMatchObject({
      kind: "change",
      excerpt: "Adding a switch. Stores it.",
      status: "in progress",
      files: ["a.ts"],
    });
    expect(itemMatch(item({ origin: "found", fixed: false, goal: "Fix the typo", description: "In LICENSE" }), {})).toMatchObject({ kind: "parked", status: "parked", excerpt: "Fix the typo. In LICENSE." });
    expect(itemMatch(item({ origin: "found", fixed: true, lifecycle: "completed", found: "A typo", did: "Fixed it" }), {})).toMatchObject({ kind: "found", status: "fixed" });
    expect(itemMatch(item({ origin: "suggested", goal: "Help others" }), {})).toMatchObject({ kind: "suggested", status: "suggested" });

    const g = goalMatch(
      session({ title: "Pricing", finishedAt: at, summary: "Done it." }),
      { id: "g", sessionId: "s", sentence: "Plans compare", checks: [{ text: "a", met: true }, { text: "b", met: false }], updatedAt: at },
      {},
    );
    expect(g).toMatchObject({ kind: "goal", title: "Plans compare", session: "Pricing", excerpt: "Summary: Done it. Checks met: 1 of 2.", status: "finished" });
  });

  it("lists only other sessions of the project that are still at work", () => {
    const me = session({ id: "me" });
    const all = [
      me,
      session({ id: "busy", title: "Busy", updatedAt: "2026-11-29T11:00:00Z" }),
      session({ id: "asking", title: "Asking", lifecycle: "blocked" }),
      session({ id: "done", finishedAt: at, lifecycle: "completed" }),
      session({ id: "closed", lifecycle: "closed" }),
      session({ id: "stopped", deskState: "stopped" }),
      session({ id: "elsewhere", projectId: "other" }),
    ];
    const items: Record<string, ItemRow[]> = {
      busy: [
        item({ id: "1", title: "Old", lifecycle: "completed", files: ["a.ts"], updatedAt: "2026-11-29T10:00:00Z" }),
        item({ id: "2", title: "Billing toggle", lifecycle: "in_progress", doing: "Adding a switch", files: ["b.ts", "a.ts"], updatedAt: "2026-11-29T11:00:00Z" }),
      ],
    };
    const out = workingNow(me, all, (s) => ({ goal: null, items: items[s.id] ?? [] }));
    expect(out.map((w) => w.session)).toEqual(["Busy", "Asking"]);
    expect(out[0]).toEqual({ session: "Busy", task: "Billing toggle", doing: "Adding a switch", files: ["b.ts", "a.ts"] });
    // `holding` appears only for a session that holds files.
    expect(out[0]).not.toHaveProperty("holding");
    const held = workingNow(me, all, (s) => ({ goal: null, items: items[s.id] ?? [], holding: s.id === "busy" ? ["b.ts"] : [] }));
    expect(held[0].holding).toEqual(["b.ts"]);
    expect(held[1]).not.toHaveProperty("holding");
  });

  it("finds who touched a file, whether the path is relative or absolute", () => {
    expect(relativePath("/work/site/src/a.ts", ["/work/site"])).toBe("src/a.ts");
    expect(relativePath("./src/a.ts", [])).toBe("src/a.ts");
    const touches = [
      { files: ["src/a.ts"], session: "One", task: "First", updatedAt: "2026-11-28T09:00:00Z", status: "done" },
      { files: ["/tmp/wt/src/a.ts", "src/b.ts"], session: "Two", task: "Second", updatedAt: "2026-11-29T09:00:00Z", status: "in progress" },
      { files: ["lib/src/a.tsx"], session: "Three", task: "Other file", updatedAt: "2026-11-29T10:00:00Z", status: "done" },
    ];
    const out = fileHistory([{ key: "/work/site/src/a.ts", path: "src/a.ts" }, { key: "c.ts", path: "c.ts" }], touches);
    expect(out["/work/site/src/a.ts"]).toEqual([
      { session: "Two", task: "Second", when: "2026-11-29T09:00Z", status: "in progress" },
      { session: "One", task: "First", when: "2026-11-28T09:00Z", status: "done" },
    ]);
    expect(out["c.ts"]).toEqual([]);
  });

  it("labels the lookup on the activity line", () => {
    const a = describeTool("mcp__desk__desk_recall", { query: "billing toggle" });
    expect(a.text).toBe("Looked up earlier work");
    expect(a.line).toBe("desk_recall billing toggle");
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
    expect(r).toMatch(/report it done with desk_task: a task reported done gives back the files it used/);
    expect(freeNow("index.html")).toBe("index.html is free now and is yours: you can edit it.");
    expect(handedAway("index.html", "Fix the footer")).toBe(
      `index.html was handed to "Fix the footer" so the two of you don't wait on each other. You'll be told when it is free again.`,
    );
  });
});

describe("wait cycles", () => {
  const w = (waiter: string, holder: string, since: string, fileId = `${holder}-file`): WaitEdge => ({ waiter, holder, fileId, since: `2026-11-29T10:00:${since}Z` });

  it("finds none when the waits end at a session that waits for nothing", () => {
    expect(findWaitCycle("A", [])).toBeNull();
    expect(findWaitCycle("A", [w("A", "B", "01"), w("B", "C", "02")])).toBeNull();
    expect(findWaitCycle("A", [w("B", "A", "01")])).toBeNull();
  });
  it("finds two sessions waiting on each other", () => {
    const ab = w("A", "B", "01", "README.md");
    const ba = w("B", "A", "02", "pricing.js");
    expect(findWaitCycle("A", [ab, ba])).toEqual([ab, ba]);
    expect(findWaitCycle("B", [ab, ba])).toEqual([ba, ab]);
  });
  it("follows a longer chain back to the start", () => {
    const edges = [w("A", "B", "03"), w("B", "C", "01"), w("C", "A", "02")];
    expect(findWaitCycle("A", edges)).toEqual(edges);
  });
  it("tries every file a session waits for", () => {
    const dead = w("A", "C", "01");
    const ab = w("A", "B", "02");
    const ba = w("B", "A", "03");
    expect(findWaitCycle("A", [dead, ab, ba])).toEqual([ab, ba]);
  });
  it("ignores a cycle the start is not part of, and a session waiting on itself", () => {
    expect(findWaitCycle("A", [w("A", "B", "01"), w("B", "C", "02"), w("C", "B", "03")])).toBeNull();
    expect(findWaitCycle("A", [w("A", "A", "01")])).toBeNull();
  });
  it("ends the wait whose waiter has waited longest", () => {
    const edges = [w("A", "B", "03"), w("B", "C", "01"), w("C", "A", "02")];
    expect(longestWait(edges)).toBe(edges[1]);
    expect(longestWait([w("A", "B", "05"), w("B", "A", "05")]).waiter).toBe("A");
  });
});
