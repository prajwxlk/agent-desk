/**
 * Polls `claude agents --json --all` every 2 seconds and keeps the live state of
 * desk sessions current between hooks. Never reads ~/.claude/jobs/.
 */
import type { AgentInfo, ClaudeCli } from "./claude.ts";
import type { DeskActions } from "./actions.ts";
import type { DeskRepo, SessionRow } from "./native/repo.ts";
import type { CliState, LiveStore } from "./state.ts";

export class SessionWatcher {
  private timer?: NodeJS.Timeout;
  private running = false;
  private failures = 0;
  lastError?: string;
  /** --- claims --- Claude Code reports the session stopped or failed: give back the files it holds. */
  onEnded?: (sessionId: string, why: string) => void;

  constructor(
    private readonly claude: ClaudeCli,
    private readonly repo: DeskRepo,
    private readonly live: LiveStore,
    private readonly actions: DeskActions,
    private readonly pollMs: number,
    private readonly log: (s: string) => void = () => {},
  ) {}

  start() {
    const tick = async () => {
      if (this.running) return;
      this.running = true;
      try {
        await this.poll();
        this.failures = 0;
        this.lastError = undefined;
      } catch (e: any) {
        this.failures++;
        this.lastError = e.message;
        if (this.failures === 1 || this.failures % 30 === 0) this.log(`claude agents --json failed: ${e.message}`);
      } finally {
        this.running = false;
      }
    };
    void tick();
    this.timer = setInterval(tick, this.pollMs);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  static match(s: SessionRow, agents: AgentInfo[]): AgentInfo | undefined {
    return (
      agents.find((a) => a.sessionId && a.sessionId === s.claudeSessionId) ??
      agents.find((a) => a.id && s.shortId && a.id === s.shortId) ??
      undefined
    );
  }

  async poll() {
    // Sessions driven through a session host report through it, not through `claude agents`.
    const sessions = (await this.repo.listSessions()).filter(
      (s) => !s.sample && s.place !== "cloud" && s.lifecycle !== "closed" && s.runtime !== "host" && (s.claudeSessionId || s.shortId),
    );
    if (!sessions.length) return;
    const polledAt = Date.now();
    const agents = await this.claude.list(true);
    for (const s of sessions) {
      // Resumed or launched since this poll began (or right now): its rows are stale.
      if (this.actions.isBusy(s.id) || (this.live.peek(s.id)?.resumedAt ?? 0) >= polledAt) continue;
      const a = SessionWatcher.match(s, agents);
      if (!a) {
        // Claude Code has no such session and the desk never saw it start (for
        // example after a desk restart, when a launch had failed): say so.
        const l = this.live.peek(s.id);
        const age = Date.now() - Date.parse(s.createdAt);
        if (!s.shortId && !s.finishedAt && age > 5_000 && !this.actions.isLaunching(s.id) && !l?.launchError && !l?.cli && !l?.activity.length) {
          this.live.update(s.id, (x) => {
            x.launchError = { kind: "failed", text: "This session did not start. Try again." };
            x.stateAt = new Date().toISOString();
          });
        }
        continue;
      }
      // `--bg` ignores the desk's --session-id, so the first match is by short id:
      // record the real ids, which resume needs.
      const ids: { shortId?: string; claudeSessionId?: string } = {};
      if (a.id && a.id !== s.shortId) ids.shortId = a.id;
      if (a.sessionId && a.sessionId !== s.claudeSessionId) ids.claudeSessionId = a.sessionId;
      if (ids.shortId || ids.claudeSessionId) await this.repo.updateSession(s.id, ids, "record the background session's ids");
      const prev = this.live.peek(s.id)?.cli;
      const state = (a.state as CliState | undefined) ?? (a.status === "busy" ? "working" : a.status === "waiting" ? "blocked" : prev?.state);
      const changed = prev?.state !== state || prev?.status !== a.status || prev?.waitingFor !== a.waitingFor;
      const turnOver = state === "done" || state === "stopped" || state === "failed";
      if (a.waitingFor === "permission prompt") this.actions.checkStranded(s.id);
      if (!changed) {
        if (prev) prev.seenAt = Date.now();
        // Messages that could not be delivered earlier (a failed resume): try again, throttled.
        if (turnOver) void this.actions.deliverPending(s.id, { retry: true });
        continue;
      }
      this.live.update(s.id, (l) => {
        l.cli = { state, status: a.status, waitingFor: a.waitingFor, id: a.id, pid: a.pid, seenAt: Date.now() };
        l.stateAt = new Date().toISOString();
        if (state === "working") l.stoppedIdle = false;
        if (a.waitingFor !== "permission prompt") l.stranded = undefined;
      });
      // --- claims ---
      if (state === "stopped" || state === "failed") this.onEnded?.(s.id, `Claude Code reports the session ${state}`);
      // A session whose turn is over can take queued messages, including the
      // first time the desk sees it after a restart.
      if (turnOver) void this.actions.deliverPending(s.id);
    }
  }
}
