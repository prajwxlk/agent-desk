/**
 * What each UI action runs. PLAN.md, "What each UI action runs".
 */
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { spawn } from "node:child_process";
import type { ClaudeCli } from "./claude.ts";
import { UntrustedFolderError } from "./claude.ts";
import type { DeskConfig, PermissionMode } from "./config.ts";
import { normalizeMode, PERMISSION_MODES, sessionToken } from "./config.ts";
import type { DeskRepo, ItemRow, SessionRow } from "./native/repo.ts";
import { AGENT_DIR, DATA_DIR, ROOT, SERVER_URL } from "./paths.ts";
import type { LiveStore } from "./state.ts";
import { summarizePermission } from "./permissions.ts";

export class ActionError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

export function titleFromTask(task: string): string {
  const first = task.trim().split(/(?<=[.!?])\s|\n/)[0] ?? task;
  const clean = first.replace(/[.!?]+$/, "").trim();
  if (clean.length <= 64) return clean[0]?.toUpperCase() + clean.slice(1);
  const cut = clean.slice(0, 64);
  return cut.slice(0, cut.lastIndexOf(" ") > 30 ? cut.lastIndexOf(" ") : 64) + "…";
}

export class DeskActions {
  /** Desk session ids whose `claude --resume` is in flight, so we never resume twice at once. */
  private resuming = new Set<string>();
  /** Desk session ids whose `claude --bg` launch is in flight. */
  private launching = new Set<string>();

  isLaunching(id: string): boolean {
    return this.launching.has(id);
  }

  /** A launch or resume is in flight: what `claude agents` says about it is about to change. */
  isBusy(id: string): boolean {
    return this.launching.has(id) || this.resuming.has(id);
  }

  /** --- claims --- Called when the desk stops, closes or merges a session: gives back the files it holds. */
  onSessionDone?: (sessionId: string, why: string) => Promise<void>;

  constructor(
    private readonly repo: DeskRepo,
    private readonly claude: ClaudeCli,
    private readonly live: LiveStore,
    private readonly config: DeskConfig,
    private readonly log: (s: string) => void = () => {},
  ) {}

  // ------------------------------------------------------------ wiring for each session

  /** desk/agent/settings.json with this session's hook address, plus per-launch overrides. */
  private writeSettings(deskId: string, place: "here" | "worktree" | "cloud"): string {
    const template = JSON.parse(readFileSync(join(AGENT_DIR, "settings.json"), "utf8"));
    delete template.$schema;
    const token = sessionToken(deskId);
    const hookUrl = `${SERVER_URL}/hooks/${token}`;
    for (const groups of Object.values<any>(template.hooks ?? {})) {
      for (const g of groups) for (const h of g.hooks ?? []) if (h.type === "http") h.url = hookUrl;
    }
    if (place === "here") template.worktree = { ...(template.worktree ?? {}), bgIsolation: "none" };
    const dir = join(DATA_DIR, "sessions", deskId);
    mkdirSync(dir, { recursive: true });
    const file = join(dir, "settings.json");
    writeFileSync(file, JSON.stringify(template, null, 2));
    return file;
  }

  private mcpConfig(deskId: string) {
    return { mcpServers: { desk: { type: "http", url: `${SERVER_URL}/mcp/${sessionToken(deskId)}` } } };
  }

  wiringFor(s: SessionRow) {
    return {
      settingsPath: this.writeSettings(s.id, s.place),
      mcpConfig: this.mcpConfig(s.id),
      rulesPath: join(AGENT_DIR, "rules.md"),
      permissionMode: this.modeFor(s),
    };
  }

  /** The mode a session runs in: picked in New session or on its page, else the desk's default. */
  modeFor(s: SessionRow): PermissionMode {
    return normalizeMode(s.permissionMode || this.config.permissionMode)!;
  }

  private projectDir(path: string): string {
    return isAbsolute(path) ? path : resolve(ROOT, path);
  }

  // ------------------------------------------------------------ start

  async startSession(input: {
    task: string;
    projectId: string;
    place: "here" | "worktree" | "cloud";
    permissionMode?: PermissionMode;
    title?: string;
    fromItemId?: string;
  }): Promise<SessionRow> {
    const task = input.task?.trim();
    if (!task) throw new ActionError("Describe the task first.");
    const project = await this.repo.getProject(input.projectId);
    if (!project) throw new ActionError("Pick a project.");
    if (project.source === "sample") throw new ActionError("That is a sample project from the seed. Add a real project to start a session.");
    const cwd = this.projectDir(project.path);
    if (!existsSync(cwd)) throw new ActionError(`The project folder ${cwd} does not exist.`);
    const title = input.title?.trim() || titleFromTask(task);

    if (input.place === "cloud") {
      const r = await this.claude.startCloud(task, cwd, title);
      const s = await this.repo.createSession({ projectId: project.id, title, task, place: "cloud", cwd, startedFromItemId: input.fromItemId });
      if (r.url) await this.repo.updateSession(s.id, { cloudUrl: r.url }, "record where the cloud session runs");
      return (await this.repo.getSession(s.id))!;
    }

    const id = randomUUID();
    const claudeSessionId = randomUUID();
    const session = await this.repo.createSession({
      id,
      projectId: project.id,
      title,
      task,
      place: input.place,
      cwd,
      claudeSessionId,
      permissionMode: input.permissionMode,
      startedFromItemId: input.fromItemId,
    });
    this.live.update(id, (l) => (l.stateAt = new Date().toISOString()));
    await this.launch(session);
    return (await this.repo.getSession(id))!;
  }

  private async launch(session: SessionRow) {
    const cwd = session.cwd!;
    this.launching.add(session.id);
    this.live.update(session.id, (l) => (l.resumedAt = Date.now()));
    try {
      const r = await this.claude.startBg({
        cwd,
        prompt: session.task,
        sessionId: session.claudeSessionId!,
        name: session.title,
        model: this.config.model || undefined,
        ...this.wiringFor(session),
      });
      this.live.update(session.id, (l) => {
        l.launchError = undefined;
        l.stateAt = new Date().toISOString();
        // --permission-mode set the mode.
        l.switchTo = undefined;
        l.switchTries = 0;
      });
      if (r.shortId) await this.repo.updateSession(session.id, { shortId: r.shortId }, "record the background session's short id");
      this.log(`started ${session.title} (${r.shortId ?? "no short id"})`);
    } catch (e: any) {
      if (e instanceof UntrustedFolderError) {
        this.live.update(session.id, (l) => {
          l.launchError = {
            kind: "untrusted",
            text: "Claude Code has not trusted this folder yet. Run claude in it once, accept the trust prompt, then try again.",
            command: `cd "${cwd}" && claude`,
          };
          l.stateAt = new Date().toISOString();
        });
        return;
      }
      this.live.update(session.id, (l) => {
        l.launchError = { kind: "failed", text: `Could not start: ${e.message}` };
        l.stateAt = new Date().toISOString();
      });
    } finally {
      this.launching.delete(session.id);
    }
  }

  /**
   * Switch a session's permission mode, as Shift+Tab does in Claude Code.
   * Between turns, the next resume passes --permission-mode. During a turn, the
   * hooks switch the running session at its next tool call (hooks.ts).
   */
  async setMode(sessionId: string, mode: PermissionMode) {
    if (!PERMISSION_MODES.includes(mode)) throw new ActionError("Choose a permission mode.");
    const s = await this.mustSession(sessionId);
    if (s.place === "cloud") throw new ActionError("A cloud session's mode is set on claude.ai.");
    if (s.lifecycle === "closed") throw new ActionError("This session is closed.");
    const next = normalizeMode(mode)!;
    await this.repo.updateSession(s.id, { permissionMode: next }, `switch the permission mode to ${next}`);
    const midTurn = !this.canResume(s.id) && !this.live.peek(s.id)?.launchError;
    this.live.update(s.id, (l) => {
      l.switchTo = midTurn && l.mode !== next ? next : undefined;
      l.switchTries = 0;
    });
    return { permissionMode: next };
  }

  /** Try again after a launch problem, for example once the folder is trusted. */
  async retry(sessionId: string) {
    if (this.launching.has(sessionId)) throw new ActionError("It is starting already.", 409);
    if (!this.live.peek(sessionId)?.launchError) throw new ActionError("This session started; there is nothing to retry.", 409);
    const s = await this.mustSession(sessionId);
    if (!s.claudeSessionId || !s.cwd) throw new ActionError("This session has nothing to retry.");
    await this.launch(s);
  }

  // ------------------------------------------------------------ talk to a session

  private async mustSession(id: string): Promise<SessionRow> {
    const s = await this.repo.getSession(id);
    if (!s) throw new ActionError("No such session.", 404);
    return s;
  }

  /**
   * Safe to `claude --resume` only when Claude Code says the turn is over.
   * A session at a permission prompt, waiting for input, or not yet seen by the
   * watcher (just launched, or the desk just restarted) is not: resuming it would
   * start a second copy. Its messages wait for a hook or the next turn end.
   */
  canResume(id: string): boolean {
    const l = this.live.peek(id);
    if (!l) return false;
    if (l.ended || l.stoppedIdle) return true;
    return l.cli?.state === "done" || l.cli?.state === "stopped" || l.cli?.state === "failed";
  }

  private lastResumeAttempt = new Map<string, number>();

  /**
   * Hand pending messages to a session whose turn is over, with `claude --resume <id> --bg`.
   * A working session gets them in its next desk tool response or hook instead.
   * Never throws: it runs from timers and the watcher.
   */
  async deliverPending(sessionId: string, opts: { retry?: boolean } = {}): Promise<boolean> {
    // Claim the session before any await, so two callers never resume it twice.
    // A call that finds it claimed runs again once the claim ends: the other may
    // have looked before this caller's message was queued.
    if (this.resuming.has(sessionId)) {
      this.deliverAgain.add(sessionId);
      return false;
    }
    if (opts.retry && Date.now() - (this.lastResumeAttempt.get(sessionId) ?? 0) < 20_000) return false;
    this.resuming.add(sessionId);
    let claimed: string[] = [];
    try {
      const s = await this.repo.getSession(sessionId);
      if (!s || !s.claudeSessionId || s.sample || s.place === "cloud" || s.lifecycle === "closed") return false;
      if (!this.canResume(s.id)) return false;
      const pending = await this.repo.claimPending(s.id);
      claimed = pending.map((m) => m.id);
      if (!pending.length) return false;
      this.lastResumeAttempt.set(s.id, Date.now());
      this.live.update(s.id, (l) => (l.delivering = true));
      const text = pending.map((m) => m.text).join("\n\n");
      const r = await this.claude.resumeBg(s.claudeSessionId, text, { cwd: s.cwd!, ...this.wiringFor(s) });
      await this.repo.markDelivered(claimed, "delivered with claude --resume");
      claimed = [];
      await this.recordResume(s, r, "the session was resumed with your message");
      return true;
    } catch (e: any) {
      this.log(`resume failed for ${sessionId}: ${e?.message ?? e}`);
      if (e instanceof UntrustedFolderError)
        this.live.update(sessionId, (l) => (l.launchError = { kind: "untrusted", text: "Claude Code has not trusted this folder yet.", command: `cd "${e.folder}" && claude` }));
      return false;
    } finally {
      if (claimed.length) this.repo.releaseClaims(claimed);
      this.resuming.delete(sessionId);
      if (this.deliverAgain.delete(sessionId)) setImmediate(() => void this.deliverPending(sessionId));
      else if (!this.answering.has(sessionId)) this.endDelivering(sessionId);
    }
  }

  private deliverAgain = new Set<string>();

  private endDelivering(sessionId: string) {
    if (this.live.peek(sessionId)?.delivering) this.live.update(sessionId, (l) => (l.delivering = false));
  }

  /** After `claude --resume --bg`: record where the session now runs, and that it works. */
  private async recordResume(s: SessionRow, r: { newSessionId?: string; shortId?: string; copy?: boolean }, what: string) {
    // A finished session that takes new work is running again.
    const patch: any = { deskState: null };
    if (s.finishedAt) Object.assign(patch, { finishedAt: null, lifecycle: "in_progress" });
    if (r.newSessionId && r.newSessionId !== s.claudeSessionId) patch.claudeSessionId = r.newSessionId;
    // Claude Code started a copy and works there, while the original sits idle.
    // Follow the copy: the watcher matches it by short id and records its full id.
    else if (r.copy && r.shortId) patch.claudeSessionId = null;
    if (r.shortId) patch.shortId = r.shortId;
    await this.repo.updateSession(s.id, patch, what);
    this.live.update(s.id, (l) => {
      l.stoppedIdle = false;
      l.ended = false;
      l.gateBlocks = 0;
      l.stranded = undefined;
      l.stateAt = new Date().toISOString();
      l.resumedAt = Date.now();
      l.cli = { ...(l.cli ?? { seenAt: Date.now() }), state: "working", status: "busy", waitingFor: undefined, seenAt: Date.now() };
      // --permission-mode set the mode.
      l.switchTo = undefined;
      l.switchTries = 0;
    });
  }

  // ------------------------------------------------------------ prompts only Claude Code's dialog holds

  private strandedChecks = new Set<string>();

  /**
   * Claude Code shows a permission prompt the desk holds no request for (the desk
   * restarted while it waited, for example). After a moment, so a hook on its way
   * can arrive first, read the waiting call from the transcript and show it.
   */
  checkStranded(sessionId: string) {
    const l = this.live.peek(sessionId);
    if (!l || l.permission || l.stranded || this.strandedChecks.has(sessionId)) return;
    this.strandedChecks.add(sessionId);
    setTimeout(() => {
      void (async () => {
        const still = () => {
          const x = this.live.peek(sessionId);
          return !!x && !x.permission && x.cli?.waitingFor === "permission prompt";
        };
        if (!still()) return;
        const s = await this.repo.getSession(sessionId);
        if (!s?.claudeSessionId) return;
        const call = await this.claude.pendingToolCall(s.claudeSessionId);
        if (!call || !still()) return;
        this.live.update(sessionId, (x) => (x.stranded = { toolName: call.toolName, summary: summarizePermission(call.toolName, call.input), input: call.input }));
      })()
        .catch((e) => this.log(`reading the waiting call failed: ${e?.message ?? e}`))
        .finally(() => this.strandedChecks.delete(sessionId));
    }, 3000);
  }

  /**
   * Answer a prompt only Claude Code's own dialog holds. Nothing can answer that
   * dialog from outside, so stop the session and resume it with the answer; an
   * approved step is allowed with no card when it runs again.
   */
  async answerStranded(sessionId: string, a: { behavior: "allow" | "deny"; message?: string }) {
    const s = await this.mustSession(sessionId);
    const call = this.live.peek(s.id)?.stranded;
    if (!call || this.live.peek(s.id)?.permission) throw new ActionError("Nothing is waiting in Claude Code's dialog any more.", 409);
    if (!s.claudeSessionId || !s.cwd) throw new ActionError("This session has nothing to resume.");
    if (this.resuming.has(s.id)) throw new ActionError("It is being resumed already.", 409);
    this.resuming.add(s.id);
    try {
      const shortId = this.live.peek(s.id)?.cli?.id ?? s.shortId;
      if (shortId) {
        await this.claude.stop(shortId);
        // Let it exit (and its SessionEnd arrive) before the resume, or the resume starts a copy.
        for (let i = 0; i < 20; i++) {
          const a2 = (await this.claude.list(true).catch(() => [])).find((x) => x.id === shortId);
          if (!a2 || !["working", "blocked"].includes(a2.state ?? "")) break;
          await new Promise((r) => setTimeout(r, 300));
        }
      }
      if (a.behavior === "allow") this.live.update(s.id, (l) => (l.preApproved = { toolName: call.toolName, input: JSON.stringify(call.input ?? null) }));
      const said = a.message?.trim() ? ` They said: ${a.message.trim()}` : "";
      const text =
        a.behavior === "allow"
          ? `The person approved this step in the Agent desk: ${call.summary}. Run it again now; it will go through.`
          : `The person denied this step in the Agent desk: ${call.summary}.${said} Do not run it. Carry on without it, or ask with desk_ask.`;
      const r = await this.claude.resumeBg(s.claudeSessionId, text, { cwd: s.cwd, ...this.wiringFor(s) });
      await this.recordResume(s, r, a.behavior === "allow" ? "you approved a waiting step" : "you denied a waiting step");
      return { ok: true };
    } finally {
      this.resuming.delete(s.id);
    }
  }

  /** Sessions with an answer being written, so a double submit cannot answer twice. */
  private answering = new Set<string>();

  async answer(sessionId: string, input: { questionId?: string; answer: string }) {
    const answer = input.answer?.trim();
    if (!answer) throw new ActionError("Type an answer first.");
    if (this.answering.has(sessionId)) throw new ActionError("This question is being answered already.", 409);
    this.answering.add(sessionId);
    try {
      return await this.answerOnce(sessionId, answer, input.questionId);
    } finally {
      this.answering.delete(sessionId);
    }
  }

  private async answerOnce(sessionId: string, answer: string, questionId?: string) {
    const input = { questionId };
    const s = await this.mustSession(sessionId);
    const open = (await this.repo.listQuestions(s.id)).filter((q) => q.open);
    const q = input.questionId ? open.find((x) => x.id === input.questionId) : open[0];
    if (!q) throw new ActionError("This question was already answered.", 409);
    // Between resolving the question and the resume, the card says it resumes.
    if (!s.sample) this.live.update(s.id, (l) => (l.delivering = true));
    try {
      return await this.answerQueued(s, q, answer);
    } finally {
      // A delivery still running (or about to run again) ends it instead.
      if (!this.resuming.has(s.id) && !this.deliverAgain.has(s.id)) this.endDelivering(s.id);
    }
  }

  private async answerQueued(s: SessionRow, q: { id: string; question: string; changeId?: string }, answer: string) {
    // Queue the answer before resolving the question, so a Stop hook arriving in
    // between always sees either the open question or the pending answer.
    if (!s.sample) await this.repo.queueMessage(s.id, `The person answered your question "${q.question}": ${answer}\n\nCarry on from here.`);
    const decision = await this.repo.answerQuestion(q.id, answer);
    if (q.changeId) {
      const item = await this.repo.getItem(q.changeId);
      if (item?.lifecycle === "blocked") await this.repo.updateItem(item.id, { lifecycle: "in_progress" }, "your answer unblocked this task");
    }
    if (s.lifecycle === "blocked" || s.sample)
      await this.repo.updateSession(s.id, { lifecycle: "in_progress", sampleState: s.sample ? "working" : undefined }, "the open question was answered");
    if (!s.sample) await this.deliverPending(s.id);
    this.live.update(s.id, (l) => (l.stateAt = new Date().toISOString()));
    return decision;
  }

  async message(sessionId: string, text: string) {
    text = text?.trim();
    if (!text) throw new ActionError("Type a message first.");
    const s = await this.mustSession(sessionId);
    await this.repo.queueMessage(s.id, text);
    const delivered = await this.deliverPending(s.id);
    return { delivered, queued: !delivered };
  }

  /** Finished session: ask for a change. Reopens it with your note. */
  async askForChange(sessionId: string, text: string) {
    text = text?.trim();
    if (!text) throw new ActionError("Say what to change first.");
    const s = await this.mustSession(sessionId);
    await this.repo.updateSession(s.id, { finishedAt: null, lifecycle: "in_progress", sampleState: s.sample ? "working" : undefined }, "the person asked for a change");
    if (!s.sample) {
      await this.repo.queueMessage(s.id, `The person reviewed your work and asks for a change: ${text}\n\nMake the change, report it with the desk tools, then call desk_finish again.`);
      await this.deliverPending(s.id);
    }
  }

  /** Finished session: merge. By default this only opens the pull request; see desk.config.json. */
  async merge(sessionId: string): Promise<{ opened?: string; merged?: boolean; output?: string }> {
    const s = await this.mustSession(sessionId);
    if (!s.prUrl) throw new ActionError("This session has no pull request.");
    if (this.config.merge !== "gh") return { opened: s.prUrl };
    const out = await new Promise<{ code: number; text: string }>((res) => {
      const child = spawn("gh", ["pr", "merge", s.prUrl!, "--merge"], { cwd: s.cwd, stdio: ["ignore", "pipe", "pipe"] });
      let text = "";
      child.stdout.on("data", (d) => (text += d));
      child.stderr.on("data", (d) => (text += d));
      child.on("exit", (code) => res({ code: code ?? 1, text }));
      child.on("error", (e) => res({ code: 1, text: String(e) }));
    });
    if (out.code !== 0) throw new ActionError(`gh pr merge failed: ${out.text.trim().slice(0, 300)}`);
    await this.repo.updateSession(s.id, { deskState: "merged", lifecycle: "completed" }, "the pull request was merged");
    await this.onSessionDone?.(s.id, "its pull request was merged"); // --- claims ---
    return { merged: true, output: out.text };
  }

  async stop(sessionId: string) {
    const s = await this.mustSession(sessionId);
    if (s.sample) {
      await this.repo.updateSession(s.id, { sampleState: "stopped", deskState: "stopped" }, "the person stopped the session");
      return;
    }
    const id = s.shortId ?? this.live.peek(s.id)?.cli?.id;
    if (id) await this.claude.stop(id);
    await this.repo.updateSession(s.id, { deskState: "stopped" }, "the person stopped the session");
    this.live.update(s.id, (l) => {
      if (l.cli) l.cli.state = "stopped";
      l.stateAt = new Date().toISOString();
    });
    await this.onSessionDone?.(s.id, "the person stopped the session"); // --- claims ---
  }

  /** Take a session off Home. Nothing is deleted. */
  async close(sessionId: string) {
    const s = await this.mustSession(sessionId);
    await this.repo.updateSession(s.id, { lifecycle: "closed" }, "the person closed the session");
    await this.onSessionDone?.(s.id, "the person closed the session"); // --- claims ---
  }

  // ------------------------------------------------------------ parked and suggested items

  /** Items being started right now, so a double click cannot launch two sessions. */
  private startingItems = new Set<string>();

  async startItem(itemId: string, where: "here" | "worktree" | "cloud") {
    if (this.startingItems.has(itemId)) throw new ActionError("That item is being started already.", 409);
    this.startingItems.add(itemId);
    try {
      return await this.startItemOnce(itemId, where);
    } finally {
      this.startingItems.delete(itemId);
    }
  }

  private async startItemOnce(itemId: string, where: "here" | "worktree" | "cloud") {
    const item = await this.repo.getItem(itemId);
    if (!item) throw new ActionError("No such item.", 404);
    if (item.origin === "asked") throw new ActionError("That is a planned task, not a parked or suggested item.");
    if (item.startedSessionId || item.lifecycle !== "open") throw new ActionError("That item was already started.", 409);
    const parent = await this.mustSession(item.sessionId);
    const brief = itemBrief(item);

    if (where === "here") {
      // Continue the same session with the item as its next task.
      await this.repo.updateItem(item.id, { lifecycle: "in_progress" }, "the person started this item in the same session");
      if (!parent.sample) {
        await this.repo.queueMessage(
          parent.id,
          `The person asks you to start this ${item.origin === "found" ? "parked item" : "suggestion"} next, after your current task:\n\n${brief}\n\nAdd it to your plan with desk_task (status "started" when you begin) and report it like any other task.`,
        );
        await this.deliverPending(parent.id);
      }
      return { sessionId: parent.id };
    }

    if (parent.sample) {
      await this.repo.updateItem(item.id, { lifecycle: "in_progress" }, "the person started this sample item");
      return { sessionId: parent.id, sample: true };
    }
    const s = await this.startSession({ task: brief, projectId: parent.projectId, place: where, title: item.title, fromItemId: item.id });
    await this.repo.updateItem(item.id, { lifecycle: "in_progress", startedSessionId: s.id }, "the person started this item in its own session");
    return { sessionId: s.id };
  }
}

export function itemBrief(item: ItemRow): string {
  return [
    item.title,
    item.goal ? `Goal: ${item.goal}` : "",
    item.description ? `Description: ${item.description}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}
