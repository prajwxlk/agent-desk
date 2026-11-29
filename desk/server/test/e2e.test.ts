/**
 * End to end: the real desk server and Native engine (on a throwaway database),
 * with a fake `claude` that acts out sessions through the desk tools and hooks.
 * These are the checks from PLAN.md's milestones M3 to M6.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import { existsSync, readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { engineBinary } from "../src/paths.ts";
import { startDeskServer } from "../src/main.ts";
import type { SessionCardDTO, SessionPageDTO } from "../src/types.ts";

const HAS_ENGINE = existsSync(engineBinary());
const BASE = `http://127.0.0.1:${process.env.DESK_SERVER_PORT}`;
const FAKE_DIR = process.env.FAKE_CLAUDE_DIR!;

let desk: Awaited<ReturnType<typeof startDeskServer>> | undefined;
let page: Server;
let pageUrl = "";

async function api<T = any>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}/api${path}`, { ...init, headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${path}: ${res.status} ${body.error ?? ""}`);
  return body as T;
}
const post = <T = any>(path: string, body: unknown = {}) => api<T>(path, { method: "POST", body: JSON.stringify(body) });

async function until<T>(what: string, fn: () => Promise<T | undefined | null | false>, ms = 45_000): Promise<T> {
  const start = Date.now();
  let last: unknown;
  while (Date.now() - start < ms) {
    try {
      const v = await fn();
      if (v) return v as T;
    } catch (e) {
      last = e;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`timed out waiting for ${what}${last ? `: ${last}` : ""}`);
}

const card = async (id: string) => (await api<{ cards: SessionCardDTO[] }>("/sessions")).cards.find((c) => c.id === id);
const sessionPage = (id: string) => api<SessionPageDTO>(`/sessions/${id}`);
const transcript = (claudeShort: string) =>
  readFileSync(join(FAKE_DIR, `${claudeShort}.transcript.jsonl`), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
const agents = (): any[] => JSON.parse(readFileSync(join(FAKE_DIR, "agents.json"), "utf8"));
/** The fake's short id for a desk session, through the Claude session id the desk recorded. */
const shortIdOf = async (deskId: string): Promise<string | undefined> => {
  const claudeId = (await sessionPage(deskId)).card.claudeId;
  return agents().find((a) => a.sessionId === claudeId)?.id;
};
const turnOver = (short: string | undefined) => {
  const a = agents().find((x) => x.id === short);
  return a?.state === "blocked" && a.status === "idle";
};

let projectId = "";

describe.skipIf(!HAS_ENGINE)("desk end to end, with a fake claude", () => {
  beforeAll(async () => {
    mkdirSync(FAKE_DIR, { recursive: true });
    desk = await startDeskServer({ watch: true });
    // A page for before and after pictures.
    let version = "before";
    page = createServer((req, res) => {
      if (req.url === "/flip") {
        version = "after";
        return res.end("ok");
      }
      res.setHeader("Content-Type", "text/html");
      res.end(`<html><body style="font:32px sans-serif;padding:40px;background:${version === "before" ? "#fff" : "#dbeafe"}"><h1>Pricing, ${version}</h1></body></html>`);
    });
    await new Promise<void>((r) => page.listen(0, "127.0.0.1", () => r()));
    pageUrl = `http://127.0.0.1:${(page.address() as any).port}/`;
    const p = await post("/projects", { mode: "new", name: "Test site" });
    projectId = p.id;
  });

  afterAll(async () => {
    await desk?.shutdown();
    await new Promise<void>((r) => page?.close(() => r()));
  });

  it("M1: a second desk server refuses to start", async () => {
    // In this process.
    await expect(startDeskServer({ watch: false, port: 4392 })).rejects.toThrow(/one writer per database/);
    // And as a separate process, which is how it happens for real.
    const { spawnSync } = await import("node:child_process");
    const env = { ...process.env, DESK_SERVER_PORT: "4393" } as Record<string, string>;
    delete env.DESK_NO_AUTOSTART;
    const tsx = join(__dirname, "..", "..", "..", "node_modules", "tsx", "dist", "cli.mjs");
    const r = spawnSync(process.execPath, [tsx, join(__dirname, "..", "src", "main.ts")], { env, encoding: "utf8", timeout: 60_000 });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/Another desk server \(pid \d+\) already owns this database/);
  });

  it("Choose… returns the folder picked in the system dialog, and nothing when it is cancelled", async () => {
    const picker = join(process.env.DESK_TEST_TMP!, "fake-folder-picker.mjs");
    writeFileSync(picker, `#!/usr/bin/env node\nconst p = process.env.FAKE_PICKED_FOLDER;\nif (!p) process.exit(1);\nconsole.log(p + "/");\n`, { mode: 0o755 });
    process.env.DESK_FOLDER_PICKER = picker;
    try {
      process.env.FAKE_PICKED_FOLDER = "/tmp/my site";
      expect(await post("/pick-folder")).toEqual({ path: "/tmp/my site" });
      delete process.env.FAKE_PICKED_FOLDER;
      expect(await post("/pick-folder")).toEqual({});
    } finally {
      delete process.env.DESK_FOLDER_PICKER;
      delete process.env.FAKE_PICKED_FOLDER;
    }
  });

  it("M3: a session runs, asks, continues after the answer, and lands in Ready to review", async () => {
    const { id } = await post("/sessions", { task: "Write a README intro. [scenario:ask]", projectId, place: "worktree" });
    // Running, with a live activity line and a plan.
    const running = await until("the session to show its plan", async () => {
      const p = await sessionPage(id);
      return p.changes.length > 0 && p.card.column === "running" ? p : null;
    });
    expect(running.goal?.sentence).toMatch(/README/);
    // Asks a question that shows under Needs you.
    const asking = await until("the question", async () => {
      const c = await card(id);
      return c?.column === "needs" && c.question ? c : null;
    });
    expect(asking.state).toBe("asking");
    expect(asking.question!.options.map((o) => o.title)).toEqual(["Friendly", "Formal"]);
    expect(asking.question!.options[0]!.recommended).toBe(true);
    const p1 = await sessionPage(id);
    expect(p1.changes.find((c) => c.title === "Write the README section")?.status).toBe("waiting");
    expect(p1.found[0]?.title).toBe("Typo in the licence file");
    expect(p1.suggested[0]?.title).toBe("Add a contributing guide");
    expect(p1.filesChanged).toBeGreaterThan(0);

    // The desk recorded the id Claude Code picked, not the one it passed.
    const short = await until("the desk to record the real session id", () => shortIdOf(id));
    const agent = agents().find((a) => a.id === short);
    expect(agent.requestedSessionId).toBeTruthy();
    expect(agent.sessionId).not.toBe(agent.requestedSessionId);

    // Answer it once the turn is over and the watcher has seen it blocked and
    // idle: the desk resumes the session with the answer.
    await until("the fake session to end its turn", async () => (await card(id))?.state === "asking" && turnOver(short));
    await new Promise((r) => setTimeout(r, 1000));
    await post(`/sessions/${id}/answer`, { answer: "Friendly" });
    const done = await until("Ready to review", async () => {
      const c = await card(id);
      return c?.column === "review" ? c : null;
    });
    expect(done.state).toBe("finished");
    const p2 = await sessionPage(id);
    expect(p2.answers[0]?.answer).toBe("Friendly");
    // The answer reaches the session either by resume (it had ended its turn) or,
    // if it was still finishing its turn, through the Stop hook.
    const t = transcript(short!);
    const viaResume = t.find((x) => x.resumedWith)?.resumedWith ?? "";
    expect(viaResume).toMatch(/answered your question "Formal or friendly tone for the README\?": Friendly/);
    expect(t.filter((x) => x.gate && /without reporting/.test(x.gate))).toHaveLength(0);
  });

  it("M3: Ask for a change reopens a finished session, and Close takes it off Home", async () => {
    const { id } = await post("/sessions", { task: "Quick one. [scenario:finish]", projectId, place: "worktree" });
    await until("Ready to review", async () => (await card(id))?.column === "review");
    const short = (await shortIdOf(id))!;
    await until("the turn to end", async () => turnOver(short));
    await post(`/sessions/${id}/change`, { text: "Make it shorter." });
    expect((await sessionPage(id)).card.state).not.toBe("finished");
    await until("the change to be done", async () => {
      const t = transcript(short);
      return t.some((x) => /asks for a change: Make it shorter/.test(x.resumedWith ?? "")) && (await card(id))?.column === "review";
    });
    expect((await sessionPage(id)).finished?.summary).toBe("Handled your message.");
    await post(`/sessions/${id}/close`);
    expect(await card(id)).toBeUndefined();
  });

  it("an answer that starts a copy of the session: the desk follows the copy instead of calling it stopped", async () => {
    const { id } = await post("/sessions", { task: "Write a README intro. [scenario:ask] [copy-on-resume]", projectId, place: "worktree" });
    await until("the question", async () => (await card(id))?.state === "asking");
    const short = (await until("the real session id", () => shortIdOf(id)))!;
    await until("the fake session to end its turn", async () => turnOver(short));
    await new Promise((r) => setTimeout(r, 1000));
    await post(`/sessions/${id}/answer`, { answer: "Friendly" });
    const states = new Set<string>();
    await until("Ready to review", async () => {
      const c = await card(id);
      if (c) states.add(c.state);
      return c?.column === "review";
    });
    const copy = agents().find((a) => a.copyOf === short);
    expect(copy).toBeTruthy();
    expect(turnOver(short)).toBe(true); // the original is still alive and idle
    expect((await sessionPage(id)).card.claudeId).toBe(copy.sessionId);
    expect([...states]).not.toContain("idle");
    await post(`/sessions/${id}/close`);
  });

  it("a session started in Auto mode keeps it when it is resumed", async () => {
    const { permissionMode: deskDefault } = await api<{ permissionMode: string }>("/sessions");
    await expect(post("/sessions", { task: "Nope. [scenario:finish]", projectId, place: "here", permissionMode: "yolo" })).rejects.toThrow(/400/);
    const { id } = await post("/sessions", { task: "Quick one. [scenario:finish]", projectId, place: "worktree", permissionMode: "auto" });
    await until("Ready to review", async () => (await card(id))?.column === "review");
    const short = (await shortIdOf(id))!;
    expect(agents().find((a) => a.id === short).wiring.permissionMode).toBe("auto");
    await until("the turn to end", async () => turnOver(short));
    await post(`/sessions/${id}/change`, { text: "Make it shorter." });
    await until("the change to be done", async () => transcript(short).some((x) => /Make it shorter/.test(x.resumedWith ?? "")));
    expect(agents().find((a) => a.id === short).wiring.permissionMode).toBe("auto");
    // Switched between turns: the next resume runs in the new mode.
    await until("the turn to end again", async () => turnOver(short) && (await card(id))?.column === "review");
    await new Promise((r) => setTimeout(r, 1000)); // the watcher sees it idle
    await post(`/sessions/${id}/mode`, { permissionMode: "manual" });
    expect((await card(id))?.permissionMode).toBe("manual");
    expect((await card(id))?.modeSwitching).toBe(false);
    await post(`/sessions/${id}/change`, { text: "And a title." });
    await until("the second change to be done", async () => transcript(short).some((x) => /And a title/.test(x.resumedWith ?? "")));
    expect(agents().find((a) => a.id === short).wiring.permissionMode).toBe("manual");
    await post(`/sessions/${id}/close`);
    // Without a choice, a session gets the desk's default.
    const plain = await post("/sessions", { task: "Quick one. [scenario:finish]", projectId, place: "worktree" });
    const plainShort = (await until("the real session id", () => shortIdOf(plain.id)))!;
    expect(agents().find((a) => a.id === plainShort).wiring.permissionMode).toBe(deskDefault);
    await until("Ready to review", async () => (await card(plain.id))?.column === "review");
    await post(`/sessions/${plain.id}/close`);
  });

  it("the mode switches while a turn runs, to Auto at a safe step and back to Manual", async () => {
    const { id } = await post("/sessions", { task: "Keep busy. [scenario:slow]", projectId, place: "here", permissionMode: "acceptEdits" });
    await until("working in Accept edits", async () => (await card(id))?.liveMode === "acceptEdits");
    await post(`/sessions/${id}/mode`, { permissionMode: "auto" });
    expect((await card(id))?.modeSwitching).toBe(true);
    const short = (await until("the real session id", () => shortIdOf(id)))!;
    await until("Auto to take", async () => {
      const c = await card(id);
      return c?.liveMode === "auto" && !c.modeSwitching;
    });
    expect(agents().find((a) => a.id === short).mode).toBe("auto");
    // To a more permissive mode it rides on a safe step (a Read or a desk tool), with no prompt.
    expect(transcript(short).find((x) => x.modeSwitched === "auto")?.during).toMatch(/^(Read|mcp__desk__)/);
    expect(await api("/permissions")).toEqual([]);

    // Back to a stricter mode: the next step waits for it, even a shell command,
    // which then needs your approval as Manual would ask.
    await post(`/sessions/${id}/mode`, { permissionMode: "manual" });
    await until("Manual to take", async () => {
      const c = await card(id);
      if (c?.blocked?.permission) await post(`/permissions/${c.blocked.permission.id}`, { decision: "allow" });
      return c?.liveMode === "manual" && !c.modeSwitching;
    });
    expect(agents().find((a) => a.id === short).mode).toBe("manual");
    await post(`/sessions/${id}/stop`);
  });

  it("M3: a message to a working session arrives in its next tool response or hook", async () => {
    const { id } = await post("/sessions", { task: "Keep busy. [scenario:slow]", projectId, place: "here" });
    await until("working", async () => (await card(id))?.state === "working" && (await sessionPage(id)).changes.length > 0);
    const r = await post(`/sessions/${id}/message`, { text: "Please also mention the licence." });
    expect(r.queued).toBe(true);
    const short = (await until("the real session id", () => shortIdOf(id)))!;
    await until("the message to reach the session", async () =>
      transcript(short).some((x) => JSON.stringify(x.out ?? "").includes("Please also mention the licence")),
    );
    await post(`/sessions/${id}/stop`);
    await until("stopped", async () => ["stopped", "idle"].includes((await card(id))?.state ?? ""));
  });

  it("M4: the stop gate sends back a session that stops without reporting, once", async () => {
    const { id } = await post("/sessions", { task: "Write it and stop. [scenario:skip-finish]", projectId, place: "worktree" });
    const done = await until("Ready to review", async () => {
      const c = await card(id);
      return c?.column === "review" ? c : null;
    });
    const t = transcript((await shortIdOf(id))!);
    const gates = t.filter((x) => x.gate);
    expect(gates.length).toBe(1);
    expect(gates[0].gate).toMatch(/without reporting/);
    expect(done.state).toBe("finished");
  });

  it("M4: a page change ends with a captured pair, and a missing after picture is sent back once", async () => {
    const { id } = await post("/sessions", { task: `Restyle the page. [scenario:shots:${pageUrl}]`, projectId, place: "worktree" });
    await until("the before picture", async () => (await sessionPage(id)).shots.some((x) => x.before));
    await fetch(`${pageUrl}flip`);
    const p = await until("a full pair and Ready to review", async () => {
      const pg = await sessionPage(id);
      return pg.card.column === "review" && pg.shots[0]?.after ? pg : null;
    });
    const pair = p.shots[0]!;
    expect(pair.before!.sha256).not.toBe(pair.after!.sha256);
    const img = await fetch(`${BASE}${pair.after!.url}`);
    expect(img.headers.get("content-type")).toBe("image/png");
    expect((await img.arrayBuffer()).byteLength).toBeGreaterThan(1000);
    const gates = transcript((await shortIdOf(p.card.id))!).filter((x) => x.gate);
    expect(gates.length).toBe(1);
    expect(gates[0].gate).toMatch(/no after picture/);
  });

  it("M5: a parked item starts a linked session in a new worktree", async () => {
    const { cards } = await api<{ cards: SessionCardDTO[] }>("/sessions");
    const withParked = cards.find((c) => c.title.startsWith("Write a README intro"))!;
    const parent = await sessionPage(withParked.id);
    const parked = parent.found.find((f) => f.status === "parked")!;
    const out = await post(`/items/${parked.id}/start`, { where: "worktree" });
    expect(out.sessionId).not.toBe(withParked.id);
    const child = await until("the new session", async () => {
      const p = await sessionPage(out.sessionId);
      return p.changes.length ? p : null;
    });
    expect(child.card.title).toBe("Typo in the licence file");
    const after = await sessionPage(withParked.id);
    expect(after.found.find((f) => f.id === parked.id)?.startedSessionId).toBe(out.sessionId);
    await expect(post(`/items/${parked.id}/start`, { where: "worktree" })).rejects.toThrow(/409/);
  });

  it("M5: a shell command is approved from the desk", async () => {
    const { id } = await post("/sessions", { task: "Build it. [scenario:permission]", projectId, place: "worktree" });
    const perm = await until("the permission request", async () => {
      const c = await card(id);
      return c?.blocked?.permission ? c.blocked.permission : null;
    });
    expect(perm.toolName).toBe("Bash");
    expect(perm.summary).toMatch(/npm run build/);
    // The dialog's "Yes, and don't ask again" choice is offered too.
    expect(perm.options).toEqual([{ id: 0, label: "Yes, and don't ask again for npm run build" }]);
    expect((await card(id))?.column).toBe("needs");
    // Allowed with that choice and an edited command, as "Tab to amend" does.
    await post(`/permissions/${perm.id}`, { decision: "allow", option: 0, input: { command: "npm run build -- --quiet", description: "Build the project" } });
    const p = await until("finished", async () => {
      const pg = await sessionPage(id);
      return pg.card.column === "review" ? pg : null;
    });
    expect(p.finished?.summary).toBe("Permission was allow.");
    const short = (await shortIdOf(id))!;
    const decision = transcript(short).find((x) => x.permission)?.permission.hookSpecificOutput.decision;
    expect(decision.updatedPermissions).toEqual([{ type: "addRules", rules: [{ toolName: "Bash", ruleContent: "npm run build" }], behavior: "allow", destination: "localSettings" }]);
    expect(decision.updatedInput.command).toBe("npm run build -- --quiet");
  });

  it("a prompt only Claude Code's own dialog holds is answered from the desk", async () => {
    const { id } = await post("/sessions", { task: "Build it. [scenario:stranded]", projectId, place: "worktree" });
    const stranded = await until("the waiting call, read from the transcript", async () => (await card(id))?.blocked?.stranded);
    expect(stranded).toMatchObject({ toolName: "Bash", input: { command: "npm run build" } });
    expect(stranded.summary).toMatch(/npm run build/);
    await post(`/sessions/${id}/stranded`, { decision: "allow" });
    const done = await until("finished", async () => {
      const pg = await sessionPage(id);
      return pg.card.column === "review" ? pg : null;
    });
    // The approved step ran again with no second card.
    expect(done.finished?.summary).toBe("The build ran: allow.");
    expect(await api("/permissions")).toEqual([]);
    await new Promise((r) => setTimeout(r, 1500)); // a few watcher polls
    expect((await card(id))?.column).toBe("review");
  });

  it("two requests held for one session both show, one after the other", async () => {
    const { id } = await post("/sessions", { task: "Build it. [scenario:permission]", projectId, place: "worktree" });
    const first = await until("the first request", async () => (await card(id))?.blocked?.permission);
    // A second request from another process of the same session (a resumed copy).
    const settings = JSON.parse(readFileSync(join(process.env.DESK_DATA_DIR!, "sessions", id, "settings.json"), "utf8"));
    const hookUrl = settings.hooks.PermissionRequest[0].hooks[0].url;
    const second = fetch(hookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ session_id: "copy", hook_event_name: "PermissionRequest", tool_name: "WebFetch", tool_input: { url: "https://example.com" } }),
    }).then((r) => r.json());
    await until("both held", async () => (await api<any[]>("/permissions")).filter((p) => p.sessionId === id).length === 2);
    expect((await card(id))?.blocked?.permission?.id).toBe(first.id);
    await post(`/permissions/${first.id}`, { decision: "allow" });
    const next = await until("the second request on the card", async () => {
      const p = (await card(id))?.blocked?.permission;
      return p && p.id !== first.id ? p : null;
    });
    expect(next.toolName).toBe("WebFetch");
    await post(`/permissions/${next.id}`, { decision: "deny", message: "Not that site." });
    expect((await second).hookSpecificOutput.decision).toEqual({ behavior: "deny", message: "The person denied this in the Agent desk and said: Not that site." });
    await until("finished", async () => (await card(id))?.column === "review");
  });

  it("M5: a note added on the desk is returned by the next desk_begin", async () => {
    await post("/context", { body: "Always use British spelling.", scope: "all" });
    await post("/context", { body: "Test site: the brand colour is blue.", scope: "project", scopeId: projectId });
    const { id } = await post("/sessions", { task: "Quick one. [scenario:finish]", projectId, place: "worktree" });
    const p = await until("finished", async () => {
      const pg = await sessionPage(id);
      return pg.card.column === "review" ? pg : null;
    });
    const notes = transcript((await shortIdOf(p.card.id))!).find((x) => x.contextNotes)?.contextNotes ?? [];
    expect(notes.map((n: any) => n.body)).toEqual(expect.arrayContaining(["Always use British spelling.", "Test site: the brand colour is blue."]));
    expect(p.notes.length).toBe(2);
  });

  it("recall: a later session finds an earlier decision through Native's search, and sees who is working now", async () => {
    const proj = await post("/projects", { mode: "new", name: "Recall site" });
    // An earlier session changed README.md, asked a question, and the person answered it.
    const earlier = await desk!.repo.createSession({ projectId: proj.id, title: "Draft the intro", task: "Draft the intro", place: "here", cwd: proj.path, claudeSessionId: crypto.randomUUID() });
    const change = await desk!.repo.createItem({ sessionId: earlier.id, origin: "asked", title: "Write the intro", lifecycle: "completed", files: ["README.md"] });
    await desk!.repo.createQuestion(earlier.id, {
      question: "Formal or friendly tone for the README?",
      context: "The project is used by companies.",
      options: [
        { title: "Friendly", consequence: "Matches the code comments." },
        { title: "Formal", consequence: "Reads better for companies." },
      ],
      changeId: change.id,
    });
    await post(`/sessions/${earlier.id}/answer`, { answer: "Friendly, with no jargon" });
    await post(`/sessions/${earlier.id}/close`); // never launched; keep it out of the restart check
    // Another session is at work in the same project.
    const slow = await post("/sessions", { task: "Tidy the docs. [scenario:slow]", projectId: proj.id, place: "here" });
    await until("the slow session to start its task", async () => (await desk!.repo.listItems(slow.id)).find((i) => i.lifecycle === "in_progress" && i.doing));

    const { id } = await post("/sessions", { task: "Write the README. [scenario:recall:README tone]", projectId: proj.id, place: "worktree" });
    await until("finished", async () => (await card(id))?.column === "review");
    const t = transcript((await shortIdOf(id))!);
    const recall = t.find((x) => x.recall)!.recall;
    expect(recall.matches[0]).toMatchObject({ kind: "decision", title: "Formal or friendly tone for the README?", session: "Draft the intro", status: "decided" });
    expect(recall.matches[0].excerpt).toMatch(/^Answer: Friendly, with no jargon\. Context: The project is used by companies\./);
    // Only the other session still at work: not the closed one, not itself.
    const working = [
      // It has edited README.md, so it holds that file's claim in Native.
      { session: "Tidy the docs", goal: "Make the README explain the project in one paragraph.", task: "Write the README section", doing: "Writing the README introduction", files: [], holding: ["README.md"] },
    ];
    expect(recall.working_now).toEqual(working);
    expect(t.find((x) => x.workingNow)?.workingNow).toEqual(working);
    expect(recall.files["README.md"]).toEqual([expect.objectContaining({ session: "Draft the intro", task: "Write the intro", status: "done" })]);
    expect(JSON.stringify(recall).length).toBeLessThan(3000);

    await post(`/sessions/${slow.id}/stop`);
    await until("stopped", async () => ["stopped", "idle"].includes((await card(slow.id))?.state ?? ""));
  });

  it("M3: an untrusted folder shows the one-time command instead of failing silently", async () => {
    const proj = await post("/projects", { mode: "new", name: "Untrusted repo" });
    writeFileSync(join(proj.path, ".untrusted"), "");
    const { id } = await post("/sessions", { task: "Anything.", projectId: proj.id, place: "worktree" });
    const c = await until("the trust prompt", async () => {
      const x = await card(id);
      return x?.blocked?.kind === "untrusted" ? x : null;
    });
    expect(c.column).toBe("needs");
    expect(c.blocked!.command).toContain("claude");
  });

  it("a message is delivered exactly once, even to two hooks at the same time", async () => {
    const { sessionToken } = await import("../src/config.ts");
    const s = await desk!.repo.createSession({ projectId, title: "Parallel hooks", task: "x", place: "here", cwd: "/tmp", claudeSessionId: crypto.randomUUID() });
    await desk!.repo.queueMessage(s.id, "Only once, please.");
    const hook = () =>
      fetch(`${BASE}/hooks/${sessionToken(s.id)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ session_id: s.claudeSessionId, hook_event_name: "PostToolUse", tool_name: "Read", tool_input: { file_path: "/tmp/a" } }),
      }).then((r) => r.json());
    const outs = await Promise.all([hook(), hook(), hook()]);
    const delivered = outs.filter((o: any) => o.hookSpecificOutput?.additionalContext?.includes("Only once, please."));
    expect(delivered).toHaveLength(1);
    await until("the message to be marked delivered", async () => (await desk!.repo.listMessages(s.id)).length === 0);
    // A hook for a session the desk did not start is refused.
    const forged = await fetch(`${BASE}/hooks/${s.id}.0000000000000000000000`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    expect(forged.status).toBe(403);
    await post(`/sessions/${s.id}/close`); // never launched; keep it out of the restart check
  });

  it("a double-submitted answer records one decision", async () => {
    const s = await desk!.repo.createSession({ projectId, title: "Double answer", task: "x", place: "here", cwd: "/tmp", claudeSessionId: crypto.randomUUID() });
    await desk!.repo.createQuestion(s.id, { question: "A or B?", context: "Pick one.", options: [{ title: "A", consequence: "a" }, { title: "B", consequence: "b" }] });
    const answer = () => fetch(`${BASE}/api/sessions/${s.id}/answer`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ answer: "A" }) });
    const statuses = (await Promise.all([answer(), answer()])).map((r) => r.status).sort();
    expect(statuses).toEqual([200, 409]);
    const decisions = (await desk!.repo.listDecisions(projectId)).filter((d) => d.sessionId === s.id);
    expect(decisions).toHaveLength(1);
    // Try again is refused when nothing failed to start.
    await expect(post(`/sessions/${s.id}/retry`)).rejects.toThrow(/409/);
    await post(`/sessions/${s.id}/close`); // never launched; keep it out of the restart check
  });

  // --- claims ---
  describe("file claims in Native", () => {
    let claimsProject = "";
    let a = "";
    let b = "";
    let aShort = "";
    let bShort = "";
    const holderOf = async (path: string) => (await desk!.repo.fileHolders()).find((h) => h.file.projectId === claimsProject && h.file.path === path)?.runKey;
    const runOf = async (id: string) => (await desk!.repo.getSession(id))?.runKey;
    const holds = async (id: string, path: string) => !!(await sessionPage(id)).files?.held.some((f) => f.path === path);

    it("a second session's edit of the same file is refused by Native, naming the session that holds it", async () => {
      claimsProject = (await post("/projects", { mode: "new", name: "Claims site" })).id;
      a = (await post("/sessions", { task: "Restyle the header. [scenario:edit:index.html]", projectId: claimsProject, place: "here" })).id;
      await until("A to hold index.html", () => holds(a, "index.html"));
      b = (await post("/sessions", { task: "Fix the footer links. [scenario:edit:index.html]", projectId: claimsProject, place: "here" })).id;
      const clash = await until("B's clash on Home", async () => (await card(b))?.clash);
      expect(clash).toMatchObject({ path: "index.html", holderId: a, holderTitle: "Restyle the header" });
      expect((await card(b))?.column).toBe("running");
      bShort = (await until("B's real session id", () => shortIdOf(b)))!;
      aShort = (await shortIdOf(a))!;
      const refused = await until("B's refused edit", async () => transcript(bShort).find((x) => x.refused));
      expect(refused.refused).toBe("Edit");
      expect(refused.reason).toMatch(/^index\.html is being edited by another session on this desk, "Restyle the header", working on "Change index\.html"/);
      expect(refused.reason).toMatch(/shell commands/);
      expect(refused.reason).toMatch(/desk_ask/);
      // B looks the file up: recall says A is editing it, from Native's claims.
      const recalled = await until("B's lookup", async () => transcript(bShort).find((x) => x.tool === "desk_recall"));
      expect(recalled.out.being_edited).toEqual({ "index.html": "Restyle the header" });
      expect(recalled.out.working_now).toEqual([expect.objectContaining({ session: "Restyle the header", holding: ["index.html"] })]);
      // Native holds the claim under A's own run, not the desk's and not B's.
      const [aRun, bRun] = [await runOf(a), await runOf(b)];
      expect(aRun).toMatch(/^[a-z]+-[a-z]+-[0-9a-z]{6}$/);
      expect(bRun).toMatch(/^[a-z]+-[a-z]+-[0-9a-z]{6}$/);
      expect(aRun).not.toBe(bRun);
      expect(await holderOf("index.html")).toBe(aRun);
      // A file outside the project's repository is never claimed.
      const settings = JSON.parse(readFileSync(join(process.env.DESK_DATA_DIR!, "sessions", b, "settings.json"), "utf8"));
      const outside = await fetch(settings.hooks.PreToolUse[0].hooks[0].url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Write", tool_input: { file_path: join(process.env.DESK_TEST_TMP!, "elsewhere.txt") } }),
      }).then((r) => r.json());
      expect(outside).toEqual({});
      expect((await desk!.repo.listFiles(claimsProject)).map((f) => f.path)).toEqual(["index.html"]);
    });

    it("when the holder reports its task done, Native releases the file, the desk hands it to the waiting session, and it edits it", async () => {
      await post(`/sessions/${a}/message`, { text: "Wrap up and finish now." });
      // A reports "Change index.html" done before it finishes: that alone gives the file back, and B gets it.
      await until("B to hold index.html", async () => (await holderOf("index.html")) === (await runOf(b)));
      await until("A in Ready to review", async () => (await card(a))?.column === "review");
      await until("B to edit index.html after it was freed", async () => transcript(bShort).some((x) => x.editedAfterFree === "index.html"));
      expect(transcript(bShort).some((x) => JSON.stringify(x.out ?? "").includes("index.html is free now and is yours: you can edit it."))).toBe(true);
      expect(await holderOf("index.html")).toBe(await runOf(b));
      expect(await holds(b, "index.html")).toBe(true);
      expect(await holds(a, "index.html")).toBe(false);
      expect((await card(b))?.clash).toBeUndefined();
      expect(transcript(aShort).some((x) => x.refused)).toBe(false);
    });

    it("Let it edit hands the file over in Native and tells the waiting session", async () => {
      const c = (await post("/sessions", { task: "Add a skip link. [scenario:edit:index.html]", projectId: claimsProject, place: "here" })).id;
      const clash = await until("C's clash", async () => (await card(c))?.clash);
      expect(clash).toMatchObject({ path: "index.html", holderId: b, holderTitle: "Fix the footer links" });
      expect((await sessionPage(c)).files?.clashes[0]?.fileId).toBe(clash.fileId);
      await post(`/sessions/${c}/let-edit`, { fileId: clash.fileId });
      expect(await holderOf("index.html")).toBe(await runOf(c));
      expect((await card(c))?.clash).toBeUndefined();
      expect(await holds(c, "index.html")).toBe(true);
      expect(await holds(b, "index.html")).toBe(false);
      const cShort = (await until("C's real session id", () => shortIdOf(c)))!;
      await until("C to edit index.html", async () => transcript(cShort).some((x) => x.editedAfterFree === "index.html"));
      await expect(post(`/sessions/${c}/let-edit`, { fileId: "no-such-file" })).rejects.toThrow(/404/);
      for (const id of [b, c]) await post(`/sessions/${id}/stop`);
      expect(await holderOf("index.html")).toBeUndefined();
      for (const id of [a, b, c]) await post(`/sessions/${id}/close`);
    });

    it("after a desk restart, claims held by sessions that are done are released", async () => {
      const d = (await post("/sessions", { task: "Swap the logo. [scenario:edit:logo.svg]", projectId: claimsProject, place: "here" })).id;
      await until("D to hold logo.svg", () => holds(d, "logo.svg"));
      const dShort = (await until("D's real session id", () => shortIdOf(d)))!;
      // The desk goes down right after D finishes, before it could give the file back.
      // (D's process keeps "working" as far as Claude Code says, so only the start-up check can release it.)
      await desk!.repo.updateSession(d, { finishedAt: new Date().toISOString(), lifecycle: "completed" }, "test: finished while the desk went down");
      expect(await holderOf("logo.svg")).toBe(await runOf(d));
      await desk!.shutdown();
      desk = await startDeskServer({ watch: true });
      await until("Native to release logo.svg", async () => (await holderOf("logo.svg")) === undefined, 15_000);
      expect(await holds(d, "logo.svg")).toBe(false);
      expect(agents().find((x) => x.id === dShort)?.state).toBe("working");
      await post(`/sessions/${d}/stop`);
      await post(`/sessions/${d}/close`);
    });

    // Two sessions over two files, as in bench/edits. Each needs both files.
    const editsOf = (short: string) => transcript(short).filter((x) => x.edited).map((x) => x.edited).sort();
    const heard = (short: string, text: string) => transcript(short).some((x) => JSON.stringify(x.out ?? "").includes(text));
    const stamps = (dir: string, file: string) => (readFileSync(join(dir, file), "utf8").match(/Edited by the fake session/g) ?? []).length;
    const heldIn = async (projectId: string) => (await desk!.repo.fileHolders()).filter((h) => h.file.projectId === projectId).map((h) => h.file.path);

    it("two sessions with one task per file both finish: a refused session does its other task, and each task done gives its file back", async () => {
      const proj = await post("/projects", { mode: "new", name: "Two tasks" });
      const x = (await post("/sessions", { task: "Add yearly billing. [scenario:tasks:pricing.js,README.md]", projectId: proj.id, place: "here" })).id;
      await until("X to hold pricing.js", () => holds(x, "pricing.js"));
      const y = (await post("/sessions", { task: "Add a student discount. [scenario:tasks:pricing.js,README.md]", projectId: proj.id, place: "here" })).id;
      const [xShort, yShort] = [(await until("X's id", () => shortIdOf(x)))!, (await until("Y's id", () => shortIdOf(y)))!];
      // Y is refused pricing.js and does README.md first; X then runs into README.md.
      // Before claims were given back per task, this was the deadlock bench/edits found.
      await until("X to be refused README.md", async () => transcript(xShort).some((e) => e.refused && e.input.file_path.endsWith("README.md")));
      expect(transcript(yShort).some((e) => e.refused && e.input.file_path.endsWith("pricing.js"))).toBe(true);
      // X reports its pricing task done: pricing.js goes to Y, which edits it while its README task is under way.
      // It stays with the task it was handed over for, so reporting that task done gives it back at once.
      await until("Y to report its pricing task done", async () =>
        transcript(yShort).some((e) => e.tool === "desk_task" && e.input.task === "Change pricing.js" && e.input.status === "done"),
      );
      expect(transcript(yShort).find((e) => e.edited === "pricing.js")?.during).toBe("Change README.md");
      expect([await holds(y, "pricing.js"), await holds(y, "README.md")]).toEqual([false, true]);
      await until("both to finish", async () => (await card(x))?.column === "review" && (await card(y))?.column === "review", 90_000);
      for (const s of [xShort, yShort]) expect(editsOf(s)).toEqual(["README.md", "pricing.js"]);
      expect(heard(yShort, "pricing.js is free now and is yours")).toBe(true);
      expect(heard(xShort, "README.md is free now and is yours")).toBe(true);
      expect([stamps(proj.path, "pricing.js"), stamps(proj.path, "README.md")]).toEqual([2, 2]);
      // Nothing waited on a cycle here, and nothing is held any more.
      expect([...transcript(xShort), ...transcript(yShort)].some((e) => JSON.stringify(e.out ?? "").includes("was handed to"))).toBe(false);
      await until("nothing held", async () => (await heldIn(proj.id)).length === 0);
      for (const id of [x, y]) await post(`/sessions/${id}/close`);
    });

    it("two sessions that each need both files, in opposite orders, both finish: the desk breaks the wait cycle", async () => {
      const proj = await post("/projects", { mode: "new", name: "One task" });
      const files = async () => (await desk!.repo.listFiles(proj.id)).map((f) => f.path).sort();
      const x = (await post("/sessions", { task: "Add yearly billing. [scenario:one-task:pricing.js,README.md]", projectId: proj.id, place: "here" })).id;
      await until("X to hold pricing.js", () => holds(x, "pricing.js"));
      const y = (await post("/sessions", { task: "Add euro prices. [scenario:one-task:README.md,pricing.js]", projectId: proj.id, place: "here" })).id;
      await until("Y to hold README.md", () => holds(y, "README.md"));
      const [xShort, yShort] = [(await until("X's id", () => shortIdOf(x)))!, (await until("Y's id", () => shortIdOf(y)))!];
      // X waits for README.md (Y's), then Y for pricing.js (X's): a cycle. X has waited longest, so it gets README.md.
      await until("Y to be told README.md was handed to X", async () => heard(yShort, 'README.md was handed to \\"Add yearly billing\\"'));
      await until("X to be told README.md is its", async () => heard(xShort, "README.md is free now and is yours"));
      await until("both to finish", async () => (await card(x))?.column === "review" && (await card(y))?.column === "review", 90_000);
      for (const s of [xShort, yShort]) expect(editsOf(s)).toEqual(["README.md", "pricing.js"]);
      expect(heard(yShort, "pricing.js is free now and is yours")).toBe(true);
      expect([stamps(proj.path, "pricing.js"), stamps(proj.path, "README.md")]).toEqual([2, 2]);
      expect(await files()).toEqual(["README.md", "pricing.js"]);
      await until("nothing held", async () => (await heldIn(proj.id)).length === 0);
      for (const id of [x, y]) await post(`/sessions/${id}/close`);
    });
  });

  it("M6: desk:backup writes a verified snapshot through export_snapshot", async () => {
    const r = await post("/backup");
    expect(r.bytes).toBeGreaterThan(100_000);
    const db = readFileSync(r.database);
    expect(db.subarray(0, 15).toString()).toBe("SQLite format 3");
    expect(r.shots).toBeGreaterThan(0);
  });

  it("M6: after a restart, Home shows the same sessions in the same columns", async () => {
    const before = (await api<{ cards: SessionCardDTO[] }>("/sessions")).cards;
    const shape = (cs: SessionCardDTO[]) => cs.map((c) => `${c.title}:${c.column}`).sort();
    await desk!.shutdown();
    desk = await startDeskServer({ watch: true });
    let last: SessionCardDTO[] = [];
    const after = await until("the cards to settle", async () => {
      const cs = (await api<{ cards: SessionCardDTO[] }>("/sessions")).cards;
      last = cs;
      return JSON.stringify(shape(cs)) === JSON.stringify(shape(before)) ? cs : null;
    }, 15_000).catch(() => last);
    expect(shape(after)).toEqual(shape(before));
  });
});
