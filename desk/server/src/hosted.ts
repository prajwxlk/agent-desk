/**
 * What a session host's events mean for the desk: live state for the cards,
 * Claude Code's questions and permission prompts, and the Console.
 */
import type { DeskRepo } from "./native/repo.ts";
import type { PermissionBroker } from "./permissions.ts";
import type { AskState, LiveStore, TermState } from "./state.ts";
import { ConsoleStore } from "./console.ts";
import { HostDriver } from "./driver.ts";
import type { HostAnswer, HostEvent, HostRequest } from "./host/protocol.ts";

export class HostedSessions {
  readonly driver: HostDriver;
  readonly console = new ConsoleStore();
  /** The working folder per session, for relative paths in the Console. */
  private cwds = new Map<string, string>();
  /** Called when a turn is over, so queued messages can go. */
  onTurnOver: (deskId: string) => void = () => {};

  constructor(
    private readonly repo: DeskRepo,
    private readonly live: LiveStore,
    private readonly permissions: PermissionBroker,
    private readonly log: (s: string) => void = () => {},
  ) {
    this.driver = new HostDriver(
      (id, e, replay) => this.onEvent(id, e, replay),
      (id) => this.onGone(id),
      log,
    );
  }

  setCwd(deskId: string, cwd: string | undefined) {
    if (cwd) this.cwds.set(deskId, cwd);
  }

  /** Claude Code can take a message now: its host is not running, or it is between turns. */
  canTakeMessage(deskId: string): boolean {
    if (this.driver.isStarting(deskId)) return false;
    if (!this.isLive(deskId)) return true;
    return this.live.peek(deskId)?.host?.state === "idle";
  }

  /** Its host runs and can take messages and controls. */
  isLive(deskId: string): boolean {
    return this.driver.isConnected(deskId) && this.live.peek(deskId)?.host?.state !== "exited";
  }

  private term(deskId: string): TermState {
    const l = this.live.get(deskId);
    l.term ??= { slashCommands: [], skills: [], plugins: [], agents: [], mcp: [], costUsd: 0 };
    return l.term;
  }

  private onEvent(deskId: string, e: HostEvent, replay: boolean) {
    if (replay && e.seq === 1) {
      // Reading the host's log from the start (the desk restarted): rebuild what it held.
      this.console.reset(deskId);
      this.live.update(deskId, (l) => {
        l.ask = undefined;
        if (l.term) l.term.costUsd = 0;
      });
    }
    switch (e.kind) {
      case "sdk":
        return this.onSdk(deskId, e.message);
      case "request":
        return this.onRequest(deskId, e.request);
      case "request_done":
        this.permissions.dropKey(`${deskId}:${e.id}`);
        if (this.live.peek(deskId)?.ask?.requestId === e.id) this.live.update(deskId, (l) => (l.ask = undefined));
        return;
      case "meta":
        return this.live.update(deskId, () => (this.term(deskId).meta = e.meta));
      case "state":
        return this.onState(deskId, e.state, e.sessionId, e.error);
    }
  }

  private onSdk(deskId: string, m: any) {
    this.console.ingest(deskId, m, this.cwds.get(deskId));
    if (m?.type === "system" && m.subtype === "init") {
      this.live.update(deskId, () => {
        const t = this.term(deskId);
        Object.assign(t, {
          model: m.model,
          permissionMode: m.permissionMode,
          version: m.claude_code_version,
          cwd: m.cwd,
          slashCommands: m.slash_commands ?? [],
          skills: m.skills ?? [],
          plugins: (m.plugins ?? []).map((p: any) => p.name),
          agents: m.agents ?? [],
          mcp: (m.mcp_servers ?? []).map((x: any) => ({ name: x.name, status: x.status })),
          outputStyle: m.output_style,
        });
      });
      if (m.cwd) this.cwds.set(deskId, m.cwd);
      void this.recordClaudeId(deskId, m.session_id);
    } else if (m?.type === "conversation_reset" && m.new_conversation_id) {
      void this.recordClaudeId(deskId, m.new_conversation_id);
    } else if (m?.type === "result" && typeof m.total_cost_usd === "number") {
      this.live.update(deskId, () => (this.term(deskId).costUsd += m.total_cost_usd));
    } else if (m?.type === "system" && m.subtype === "status" && m.permissionMode) {
      this.live.update(deskId, () => (this.term(deskId).permissionMode = m.permissionMode));
    }
  }

  private async recordClaudeId(deskId: string, claudeId: string | undefined) {
    if (!claudeId) return;
    const s = await this.repo.getSession(deskId);
    if (s && s.claudeSessionId !== claudeId) await this.repo.updateSession(deskId, { claudeSessionId: claudeId }, "Claude Code continued under a new session id");
  }

  private onState(deskId: string, state: NonNullable<import("./host/protocol.ts").HostState>, sessionId?: string, error?: string) {
    const now = new Date().toISOString();
    this.live.update(deskId, (l) => {
      const before = l.host?.state;
      l.host = { state, ...(error ? { error } : {}) };
      if (state === "running" || state === "starting") {
        if (l.cli?.state !== "working") l.stateAt = now;
        l.cli = { ...(l.cli ?? {}), state: "working", status: "busy", waitingFor: undefined, seenAt: Date.now() };
        l.stoppedIdle = false;
        l.ended = false;
        l.launchError = undefined;
      } else if (state === "requires_action") {
        l.cli = { ...(l.cli ?? {}), state: "blocked", status: "waiting", waitingFor: "input needed", seenAt: Date.now() };
      } else if (state === "idle") {
        if (l.cli?.state !== "done") l.stateAt = now;
        l.cli = { ...(l.cli ?? {}), state: "done", status: "idle", waitingFor: undefined, seenAt: Date.now() };
      } else if (state === "exited") {
        // Closed between turns (idle for a while, or ended from the desk): nothing changes for the person.
        if (before !== "idle" || error) {
          l.cli = { ...(l.cli ?? {}), state: error ? "failed" : "stopped", status: undefined, waitingFor: undefined, seenAt: Date.now() };
          l.stateAt = now;
        }
        l.ask = undefined;
      }
    });
    if (sessionId) void this.recordClaudeId(deskId, sessionId).catch(() => {});
    if (state === "idle" || state === "exited") setTimeout(() => this.onTurnOver(deskId), 300);
  }

  private onRequest(deskId: string, r: HostRequest) {
    if (r.toolName === "AskUserQuestion" || r.toolName === "ExitPlanMode") {
      const ask: AskState = {
        requestId: r.id,
        kind: r.toolName === "ExitPlanMode" ? "plan" : "question",
        input: r.input,
        questions: Array.isArray(r.input.questions) ? (r.input.questions as AskState["questions"]) : [],
        answers: {},
        plan: typeof r.input.plan === "string" ? r.input.plan : undefined,
        askedAt: r.askedAt,
      };
      this.live.update(deskId, (l) => {
        l.ask = ask;
        l.stateAt = r.askedAt;
      });
      return;
    }
    const key = `${deskId}:${r.id}`;
    if (this.permissions.hasKey(key)) return;
    void this.permissions.request(deskId, r.toolName, r.input, 0, r.suggestions ?? [], { key, askedAt: r.askedAt }).then((d) => {
      if (!d) return;
      const a: HostAnswer = d.behavior === "allow" ? { behavior: "allow", updatedPermissions: d.updatedPermissions, ...(d.updatedInput ? { updatedInput: d.updatedInput as Record<string, unknown> } : {}) } : { behavior: "deny", message: d.message ?? "Denied." };
      this.driver.answer(deskId, r.id, a).catch((e) => this.log(`answering ${r.toolName} for ${deskId} failed: ${e.message}`));
    });
  }

  /**
   * Answer Claude Code's own question or plan approval. Several questions asked
   * at once are answered one at a time; the last answer sends them all.
   * Returns false when no such request is waiting.
   */
  async answerAsk(deskId: string, requestId: string, answer: string): Promise<boolean> {
    const a = this.live.peek(deskId)?.ask;
    if (!a || a.requestId !== requestId) return false;
    if (a.kind === "plan") {
      const t = answer.trim().toLowerCase();
      const mode = t.startsWith("yes, and auto-accept") ? "acceptEdits" : t.startsWith("yes, in auto") ? "auto" : t.startsWith("yes, and ask") ? "default" : null;
      const reply: HostAnswer = mode
        ? { behavior: "allow", updatedPermissions: [{ type: "setMode", mode, destination: "session" }] }
        : { behavior: "deny", message: /^no, keep planning$/i.test(answer.trim()) ? "The person wants you to keep planning." : `The person wants you to keep planning and said: ${answer}` };
      await this.driver.answer(deskId, requestId, reply);
      this.live.update(deskId, (l) => (l.ask = undefined));
      return true;
    }
    const q = a.questions.find((x) => !(x.question in a.answers));
    if (!q) return false;
    const answers = { ...a.answers, [q.question]: answer };
    if (a.questions.some((x) => !(x.question in answers))) {
      this.live.update(deskId, (l) => l.ask && (l.ask.answers = answers));
      return true;
    }
    await this.driver.answer(deskId, requestId, { behavior: "allow", updatedInput: { ...a.input, answers } });
    this.live.update(deskId, (l) => (l.ask = undefined));
    return true;
  }

  private onGone(deskId: string) {
    this.live.update(deskId, (l) => {
      if (l.host?.state !== "exited") {
        const wasIdle = l.host?.state === "idle";
        l.host = { state: "exited" };
        if (!wasIdle) {
          l.cli = { ...(l.cli ?? {}), state: "stopped", status: undefined, waitingFor: undefined, seenAt: Date.now() };
          l.stateAt = new Date().toISOString();
        }
      }
      l.ask = undefined;
    });
    this.permissions.dropFor(deskId);
    this.log(`session host for ${deskId} is gone`);
    // Messages that were waiting go now, by starting it again with --resume.
    setTimeout(() => this.onTurnOver(deskId), 300);
  }
}
