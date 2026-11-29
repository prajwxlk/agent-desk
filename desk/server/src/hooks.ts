/**
 * Receives Claude Code hook posts: the live activity line, state flips, the
 * stop gate, permission requests, and message delivery to a working session.
 *
 * Each session's settings point its hooks at /hooks/<token>, so a hook is only
 * accepted for a session the desk started.
 */
import express, { type Request, type Response } from "express";
import { relative, isAbsolute } from "node:path";
import { modeRank, normalizeMode, verifyToken, type PermissionMode } from "./config.ts";
import type { DeskActions } from "./actions.ts";
import type { FileClaims } from "./claims.ts";
import type { DeskRepo, SessionRow } from "./native/repo.ts";
import type { PermissionBroker } from "./permissions.ts";
import type { LiveStore } from "./state.ts";
import type { ActivityDTO } from "./types.ts";

export interface HookBody {
  session_id?: string;
  cwd?: string;
  hook_event_name?: string;
  tool_name?: string;
  tool_input?: any;
  tool_response?: any;
  notification_type?: string;
  message?: string;
  stop_hook_active?: boolean;
  last_assistant_message?: string;
  reason?: string;
  source?: string;
  /** "default" (Manual), "acceptEdits", "auto", "plan", "dontAsk" or "bypassPermissions". */
  permission_mode?: string;
  /** PermissionRequest: the "don't ask again" updates Claude Code's dialog would offer. */
  permission_suggestions?: unknown[];
}

/**
 * How long the desk holds a PermissionRequest open: just under the hook timeout
 * in desk/agent/settings.json (86400 s). Past it, Claude Code's own dialog takes over.
 */
export const PERMISSION_HOLD_MS = 86_340_000;

const EDIT_TOOLS = new Set(["Edit", "MultiEdit", "Write", "NotebookEdit"]);

/** Tools every mode allows: a mode switch rides on one of these with no prompt. */
const SAFE_TOOLS = new Set(["Read", "Glob", "Grep", "LS", "NotebookRead", "TodoWrite", "ToolSearch"]);
const isSafeTool = (name: string | undefined) => !!name && (SAFE_TOOLS.has(name) || name.startsWith("mcp__desk__"));

/** After this many `setMode` answers that did not take, stop asking (bypass needs it at launch, for example). */
const MAX_SWITCH_TRIES = 3;

function rel(file: string | undefined, cwd: string | undefined): string {
  if (!file) return "";
  if (cwd && isAbsolute(file)) {
    const r = relative(cwd, file);
    if (!r.startsWith("..")) return r;
  }
  return file;
}

function short(s: unknown, n = 90): string {
  const t = String(s ?? "").replace(/\s+/g, " ").trim();
  return t.length > n ? t.slice(0, n - 1) + "…" : t;
}

/** "Edit src/pricing/BillingToggle.tsx" plus "Edited BillingToggle.tsx". */
export function describeTool(tool: string, input: any, cwd?: string): ActivityDTO {
  const at = new Date().toISOString();
  const file = rel(input?.file_path ?? input?.notebook_path ?? input?.path, cwd);
  const base = file.split(/[\\/]/).pop() ?? file;
  switch (tool) {
    case "Edit":
    case "MultiEdit":
      return { at, line: `Edit ${file}`, text: `Edited ${base}` };
    case "Write":
      return { at, line: `Write ${file}`, text: `Wrote ${base}` };
    case "Read":
      return { at, line: `Read ${file}`, text: `Read ${base}` };
    case "NotebookEdit":
      return { at, line: `NotebookEdit ${file}`, text: `Edited ${base}` };
    case "Bash":
      return { at, line: `Bash ${short(input?.command, 120)}`, text: `Ran ${short(input?.description || input?.command, 60)}` };
    case "Grep":
      return { at, line: `Grep ${short(input?.pattern, 60)}`, text: `Searched for ${short(input?.pattern, 40)}` };
    case "Glob":
      return { at, line: `Glob ${short(input?.pattern, 60)}`, text: `Looked for ${short(input?.pattern, 40)}` };
    case "WebFetch":
      return { at, line: `WebFetch ${short(input?.url, 100)}`, text: `Fetched ${short(input?.url, 50)}` };
    case "WebSearch":
      return { at, line: `WebSearch ${short(input?.query, 80)}`, text: `Searched the web for ${short(input?.query, 40)}` };
    case "Task":
    case "Agent":
      return { at, line: `${tool} ${short(input?.description, 80)}`, text: `Started a helper: ${short(input?.description, 50)}` };
    case "TodoWrite":
      return { at, line: "TodoWrite", text: "Updated its to-do list" };
  }
  if (tool.startsWith("mcp__desk__")) {
    const t = tool.slice("mcp__desk__".length);
    const label: Record<string, string> = {
      desk_begin: "Shared its plan",
      desk_task: input?.status === "done" ? `Finished: ${short(input?.task, 50)}` : `Started: ${short(input?.task, 50)}`,
      desk_found: `Found: ${short(input?.title, 50)}`,
      desk_suggest: `Suggested: ${short(input?.title, 50)}`,
      desk_shot: `Captured the ${input?.when ?? ""} picture`,
      desk_ask: "Asked you a question",
      desk_finish: "Reported that it is done",
      desk_recall: "Looked up earlier work",
    };
    return { at, line: `${t} ${short(input?.task ?? input?.title ?? input?.url ?? input?.query ?? "", 80)}`.trim(), text: label[t] ?? t };
  }
  return { at, line: `${tool} ${short(JSON.stringify(input ?? {}), 80)}`, text: `Used ${tool}` };
}

const STOP_REASON_UNREPORTED =
  "You stopped without reporting to the Agent desk. If every planned task is done, call desk_finish with a short summary and whether tests pass. If you need a decision from the person, call desk_ask and then end your turn. Then stop.";

interface HookCtx {
  /** Message ids this request is handing over. */
  claimed: string[];
  deadline: number;
}

export function hooksRouter(deps: {
  repo: DeskRepo;
  live: LiveStore;
  actions: DeskActions;
  permissions: PermissionBroker;
  onChange: (sessionId: string) => void;
  /** Extra stop-gate check from M4: a visible task done with no after picture. */
  missingAfterShot?: (s: SessionRow) => Promise<string | null>;
  /** --- claims --- File claims in Native. */
  claims?: FileClaims;
  log?: (s: string) => void;
}) {
  const { repo, live, actions, permissions } = deps;
  const r = express.Router();
  r.use(express.json({ limit: "2mb" }));

  r.post("/:token", async (req: Request, res: Response) => {
    const deskId = verifyToken(String(req.params.token));
    if (!deskId) return res.status(403).json({});
    const body = (req.body ?? {}) as HookBody;
    // Claude Code gives up on a hook after its timeout (desk/agent/settings.json):
    // never hand over a message after that, or it is lost.
    const budget = body.hook_event_name === "Stop" ? 8_000 : body.hook_event_name === "PostToolUse" ? 3_500 : 0;
    const ctx: HookCtx = { claimed: [], deadline: Date.now() + budget };
    try {
      const s = await repo.getSession(deskId);
      if (!s) return res.status(404).json({});
      const out = await handle(s, body, ctx);
      if (ctx.claimed.length) {
        const ids = ctx.claimed;
        // Delivered only once the answer is actually sent.
        res.on("finish", () => void repo.markDelivered(ids, "delivered through a hook").catch((e) => deps.log?.(`marking delivered failed: ${e.message}`)));
        res.on("close", () => {
          if (!res.writableFinished) repo.releaseClaims(ids);
        });
      }
      res.json(out ?? {});
    } catch (e: any) {
      repo.releaseClaims(ctx.claimed);
      deps.log?.(`hook ${body.hook_event_name} failed: ${e.message}`);
      if (!res.headersSent) res.json({});
    }
  });

  async function pendingText(s: SessionRow, ctx: HookCtx): Promise<string | null> {
    if (Date.now() > ctx.deadline) return null;
    const msgs = await repo.claimPending(s.id);
    if (!msgs.length) return null;
    if (Date.now() > ctx.deadline) {
      repo.releaseClaims(msgs.map((m) => m.id));
      return null;
    }
    ctx.claimed.push(...msgs.map((m) => m.id));
    return msgs.map((m) => `Message from the person, sent from the Agent desk:\n${m.text}`).join("\n\n");
  }

  /** Record the mode Claude Code reports; a pending switch is done once it reports that mode. */
  function trackMode(s: SessionRow, reported: PermissionMode | undefined) {
    if (!reported) return;
    const l = live.peek(s.id);
    const done = l?.switchTo === reported;
    const givenUp = !!l?.switchTo && !done && (l.switchTries ?? 0) >= MAX_SWITCH_TRIES;
    if (l?.mode === reported && !done && !givenUp) return;
    live.update(s.id, (x) => {
      x.mode = reported;
      if (done || givenUp) {
        x.switchTo = undefined;
        x.switchTries = 0;
      }
    });
  }

  /** The mode to switch the session to now, if the person picked one mid-turn. */
  function pendingSwitch(s: SessionRow, b: HookBody): PermissionMode | undefined {
    const l = live.peek(s.id);
    const cur = normalizeMode(b.permission_mode);
    if (!l?.switchTo || !cur || l.switchTo === cur || (l.switchTries ?? 0) >= MAX_SWITCH_TRIES) return undefined;
    return l.switchTo;
  }

  function setMode(s: SessionRow, mode: PermissionMode) {
    live.update(s.id, (l) => (l.switchTries = (l.switchTries ?? 0) + 1));
    return [{ type: "setMode", mode, destination: "session" }];
  }

  async function handle(s: SessionRow, b: HookBody, ctx: HookCtx): Promise<object | void> {
    const now = new Date().toISOString();
    trackMode(s, normalizeMode(b.permission_mode));
    switch (b.hook_event_name) {
      case "SessionStart": {
        live.update(s.id, (l) => {
          l.gateBlocks = 0;
          l.ended = false;
          l.stoppedIdle = false;
          l.launchError = undefined;
          l.cli = { ...(l.cli ?? {}), state: "working", seenAt: Date.now() };
          l.stateAt = now;
        });
        // A resume can continue under a new id; keep the record pointing at the live one.
        if (b.session_id && b.session_id !== s.claudeSessionId)
          await repo.updateSession(s.id, { claudeSessionId: b.session_id }, "Claude Code continued the session under a new id");
        deps.onChange(s.id);
        return;
      }

      case "PostToolUse": {
        const a = describeTool(b.tool_name ?? "tool", b.tool_input, b.cwd ?? s.cwd);
        live.addActivity(s.id, a);
        live.update(s.id, (l) => {
          l.stoppedIdle = false;
          if (l.cli?.state !== "working") l.stateAt = now;
          l.cli = { ...(l.cli ?? {}), state: "working", status: "busy", seenAt: Date.now() };
          if (EDIT_TOOLS.has(b.tool_name ?? "")) {
            const f = rel(b.tool_input?.file_path ?? b.tool_input?.notebook_path, b.cwd ?? s.cwd);
            if (f) l.filesTouched.add(f);
          }
        });
        // Desk tools deliver messages in their own response.
        if ((b.tool_name ?? "").startsWith("mcp__desk__")) return;
        const text = await pendingText(s, ctx);
        if (text) return { hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: text } };
        return;
      }

      case "Notification": {
        live.update(s.id, (l) => {
          l.notification = { type: b.notification_type ?? "", message: b.message ?? "", at: now };
          l.stateAt = now;
          if (b.notification_type === "permission_prompt" || b.notification_type === "agent_needs_input")
            l.cli = { ...(l.cli ?? {}), state: "blocked", status: "waiting", waitingFor: b.notification_type === "permission_prompt" ? "permission prompt" : "input needed", seenAt: Date.now() };
          if (b.notification_type === "agent_completed" || b.notification_type === "idle_prompt")
            l.cli = { ...(l.cli ?? {}), state: "done", status: "idle", seenAt: Date.now() };
        });
        deps.onChange(s.id);
        if (b.notification_type === "agent_completed" || b.notification_type === "idle_prompt") setTimeout(() => void actions.deliverPending(s.id), 1500);
        return;
      }

      case "Stop": {
        const l = live.get(s.id);
        // A Stop that is not a continuation from our own block starts a new count:
        // the gate blocks at most once per stop.
        if (!b.stop_hook_active) l.gateBlocks = 0;
        // Read the question before the messages: answering writes the message
        // first and resolves the question second, so in this order an answer
        // landing in between is always seen as one or the other.
        const openQ = (await repo.listQuestions(s.id)).some((q) => q.open);
        // Messages that arrived while it worked: continue the turn with them.
        const text = await pendingText(s, ctx);
        if (text) {
          l.gateBlocks++;
          return { decision: "block", reason: text };
        }
        const already = b.stop_hook_active && l.gateBlocks > 0;
        const fresh = await repo.getSession(s.id);
        let reason: string | null = null;
        if (!already && !openQ) {
          if (!fresh?.finishedAt) reason = STOP_REASON_UNREPORTED;
          else if (deps.missingAfterShot) reason = await deps.missingAfterShot(fresh);
        }
        if (reason && process.env.DESK_DEBUG_GATE) {
          const qs = await repo.listQuestions(s.id);
          const ms = await repo.listMessages(s.id, false);
          deps.log?.(`DEBUG gate ${s.title}: questions=${JSON.stringify(qs.map((q) => [q.question.slice(0, 20), q.open, q.askedAt]))} messages=${JSON.stringify(ms.map((m) => [m.text.slice(0, 30), m.delivered, m.createdAt]))} now=${new Date().toISOString()}`);
        }
        if (reason) {
          l.gateBlocks++;
          deps.log?.(`stop gate: sent ${s.title} back (${reason.slice(0, 60)}…)`);
          return { decision: "block", reason };
        }
        live.update(s.id, (x) => {
          x.gateBlocks = 0;
          x.stoppedIdle = !openQ && !fresh?.finishedAt;
          x.cli = { ...(x.cli ?? {}), state: "done", status: "idle", seenAt: Date.now() };
          x.stateAt = now;
        });
        deps.onChange(s.id);
        setTimeout(() => void actions.deliverPending(s.id), 1500);
        return;
      }

      case "PreToolUse": {
        // --- claims --- Claim the file in Native before an edit; Native refuses
        // it while another session holds the file, and so does the edit.
        if (deps.claims && EDIT_TOOLS.has(b.tool_name ?? "")) {
          const file = b.tool_input?.file_path ?? b.tool_input?.notebook_path;
          if (typeof file === "string" && file) {
            const v = await deps.claims.checkEdit(s, file, b.cwd);
            if (!v.allow) return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: v.reason } };
          }
        }
        // A mode switch reaches a running session only through a PermissionRequest
        // answer (`setMode`), so ask for one: on a safe tool it is allowed with no
        // prompt. Switching to a stricter mode, every step waits for it.
        const want = pendingSwitch(s, b);
        if (!want || !(isSafeTool(b.tool_name) || modeRank(want) < modeRank(b.permission_mode))) return;
        return {
          hookSpecificOutput: {
            hookEventName: "PreToolUse",
            permissionDecision: "ask",
            permissionDecisionReason: `The person switched this session to ${want} mode in the Agent desk.`,
          },
        };
      }

      case "PermissionRequest": {
        const want = pendingSwitch(s, b);
        if (want && isSafeTool(b.tool_name))
          return { hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow", updatedPermissions: setMode(s, want) } } };
        // The re-run of a step the person approved on the desk for a stranded prompt.
        const pre = live.peek(s.id)?.preApproved;
        if (pre && pre.toolName === b.tool_name && pre.input === JSON.stringify(b.tool_input ?? null)) {
          live.update(s.id, (l) => (l.preApproved = undefined));
          return { hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow", ...(want ? { updatedPermissions: setMode(s, want) } : {}) } } };
        }
        const suggestions = Array.isArray(b.permission_suggestions) ? b.permission_suggestions : [];
        const decision = await permissions.request(s.id, b.tool_name ?? "tool", b.tool_input, PERMISSION_HOLD_MS, suggestions);
        if (!decision) return; // fall back to Claude Code's own prompt
        if (decision.behavior === "deny") return { hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "deny", message: decision.message } } };
        const after = pendingSwitch(s, b);
        const updates = [...(decision.updatedPermissions ?? []), ...(after ? setMode(s, after) : [])];
        return {
          hookSpecificOutput: {
            hookEventName: "PermissionRequest",
            decision: {
              behavior: "allow",
              ...(decision.updatedInput !== undefined ? { updatedInput: decision.updatedInput } : {}),
              ...(updates.length ? { updatedPermissions: updates } : {}),
            },
          },
        };
      }

      case "SessionEnd": {
        permissions.dropFor(s.id);
        live.update(s.id, (l) => {
          l.ended = true;
          l.stateAt = now;
          l.cli = { ...(l.cli ?? {}), state: l.cli?.state === "working" ? "stopped" : l.cli?.state, status: undefined, seenAt: Date.now() };
        });
        deps.onChange(s.id);
        void deps.claims?.releaseAll(s.id, "the session ended"); // --- claims ---
        return;
      }
    }
  }

  return r;
}
