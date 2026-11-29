/**
 * Live session state (from Claude Code, never stored) combined with the
 * durable records in Native into what the UI shows.
 */
import { EventEmitter } from "node:events";
import type {
  ActivityDTO, BlockedDTO, Column, ItemDTO, ItemStatus, NoteDTO, PermissionDTO, ProjectDTO,
  QuestionDTO, SessionCardDTO, SessionPageDTO, SessionState, ShotPairDTO, StrandedDTO, TerminalDTO,
  ClashDTO, HeldFileDTO,
} from "./types.ts";
import type { DeskRepo, ItemRow, NoteRow, QuestionRow, SessionRow, ShotRow } from "./native/repo.ts";
import { normalizeMode, type PermissionMode } from "./config.ts";
import type { HostMeta, HostState } from "./host/protocol.ts";
import { commandList } from "./commands.ts";

/** Claude Code's own question (AskUserQuestion) or plan approval (ExitPlanMode), held by a session host. */
export interface AskState {
  requestId: string;
  kind: "question" | "plan";
  input: Record<string, unknown>;
  questions: Array<{ question: string; header?: string; options: Array<{ label: string; description?: string }>; multiSelect?: boolean }>;
  /** Answers so far, by question text. */
  answers: Record<string, string>;
  plan?: string;
  askedAt: string;
}

/** What Claude Code said about itself in its init message and since. */
export interface TermState {
  model?: string;
  permissionMode?: string;
  version?: string;
  cwd?: string;
  slashCommands: string[];
  skills: string[];
  plugins: string[];
  agents: string[];
  mcp: Array<{ name: string; status: string }>;
  outputStyle?: string;
  meta?: HostMeta;
  costUsd: number;
}

// ---------------------------------------------------------------- live state

export type CliState = "working" | "blocked" | "done" | "failed" | "stopped";

export interface LiveSession {
  deskId: string;
  /** From `claude agents --json`. */
  cli?: { state?: CliState; status?: string; waitingFor?: string; id?: string; pid?: number; seenAt: number };
  /** Latest lines from PostToolUse hooks, newest last. */
  activity: ActivityDTO[];
  /** Files edited according to PostToolUse, for "edits not reported". */
  filesTouched: Set<string>;
  notification?: { type: string; message: string; at: string };
  permission?: PermissionDTO;
  /** Launch problem, e.g. the folder is not trusted by Claude Code. */
  launchError?: { kind: BlockedDTO["kind"]; text: string; command?: string };
  /** When the visible state last changed. */
  stateAt?: string;
  lastState?: SessionState;
  /** The turn ended (Stop hook) without desk_finish or a question. */
  stoppedIdle?: boolean;
  ended?: boolean;
  /** How many times the stop gate has blocked in a row. */
  gateBlocks: number;
  /** The permission mode Claude Code reports in its hooks. */
  mode?: PermissionMode;
  /** A mode picked while a turn runs; the hooks carry it into the session at its next tool call. */
  switchTo?: PermissionMode;
  /** How many times the hooks asked Claude Code to switch to `switchTo`. */
  switchTries?: number;
  /** A permission prompt only Claude Code's own dialog holds, read from the transcript. */
  stranded?: StrandedDTO;
  /** A step approved on the desk for a stranded prompt: its re-run is allowed with no card. */
  preApproved?: { toolName: string; input: string };
  /** When the desk last resumed or launched it: a `claude agents` poll from before then is stale. */
  resumedAt?: number;
  /** The desk is passing on an answer or message with `claude --resume`. */
  delivering?: boolean;
  /** Session host state, for sessions the desk drives through the Agent SDK. */
  host?: { state: HostState; error?: string };
  /** A question or plan approval Claude Code holds for the person. */
  ask?: AskState;
  term?: TermState;
  /** Shell commands run with ! in the Console, waiting to go with the next message. */
  bash?: string[];
  /** --- claims --- Files this session tried to edit while another session held them. */
  clashes?: ClashDTO[];
}

export class LiveStore extends EventEmitter {
  private sessions = new Map<string, LiveSession>();

  get(deskId: string): LiveSession {
    let s = this.sessions.get(deskId);
    if (!s) {
      s = { deskId, activity: [], filesTouched: new Set(), gateBlocks: 0 };
      this.sessions.set(deskId, s);
    }
    return s;
  }

  peek(deskId: string): LiveSession | undefined {
    return this.sessions.get(deskId);
  }

  update(deskId: string, fn: (s: LiveSession) => void) {
    const s = this.get(deskId);
    fn(s);
    this.emit("change", deskId);
  }

  /** --- claims --- Every session with live state. */
  ids(): string[] {
    return [...this.sessions.keys()];
  }

  addActivity(deskId: string, a: ActivityDTO) {
    const s = this.get(deskId);
    s.activity.push(a);
    if (s.activity.length > 30) s.activity.splice(0, s.activity.length - 30);
    this.emit("activity", deskId, a);
  }
}

// ---------------------------------------------------------------- derivations

const PLACE_LABEL = { here: "Local", worktree: "Worktree", cloud: "Cloud" } as const;
export const placeLabel = (p: keyof typeof PLACE_LABEL) => PLACE_LABEL[p] ?? p;

function itemStatus(i: ItemRow, openQuestions: QuestionRow[]): ItemStatus {
  if (i.origin === "found" && i.fixed) return "fixed";
  if (i.lifecycle === "completed") return "done";
  if (i.lifecycle === "closed") return "dropped";
  if (i.lifecycle === "blocked" || openQuestions.some((q) => q.changeId === i.id)) return "waiting";
  if (i.lifecycle === "in_progress") return "running";
  if (i.origin !== "asked") return "parked";
  return "todo";
}

function itemNote(i: ItemRow, status: ItemStatus): string {
  if (i.note) return i.note;
  const files = i.files.length ? `${i.files.length} file${i.files.length === 1 ? "" : "s"}` : "";
  switch (status) {
    case "done":
      return files || "Done";
    case "fixed":
      return "Fixed";
    case "waiting":
      return "Waiting on you";
    case "running":
      return "Building now";
    case "parked":
      return i.origin === "found" ? "Parked" : "";
    case "dropped":
      return "Dropped";
    default:
      return "Not started";
  }
}

export function toItemDTO(i: ItemRow, openQuestions: QuestionRow[], sessionTitle?: string): ItemDTO {
  const status = itemStatus(i, openQuestions);
  let originLine: string | undefined;
  const during = i.during ? ` while working on “${i.during}”` : "";
  if (i.origin === "found") originLine = i.fixed ? `Found and fixed${during}.` : `Found${during}. Not started.`;
  void sessionTitle;
  if (i.origin === "suggested") originLine = "Suggested by this session. Not started.";
  if (i.startedSessionId) originLine = "Started in its own session.";
  return {
    id: i.id,
    title: i.title,
    origin: i.origin,
    status,
    note: itemNote(i, status),
    files: i.files,
    goal: i.goal,
    description: i.description,
    found: i.found,
    did: i.did,
    originLine,
    doing: i.doing,
    approach: i.approach,
    visible: i.visible,
    startedSessionId: i.startedSessionId,
    updatedAt: i.updatedAt,
  };
}

export function toQuestionDTO(q: QuestionRow): QuestionDTO {
  return { id: q.id, question: q.question, context: q.context, options: q.options, askedAt: q.askedAt, changeId: q.changeId };
}

export function toShotDTO(s: ShotRow): ShotPairDTO {
  const side = (x?: { path: string; sha256: string; at: string }) =>
    x ? { url: `/api/shots/${encodeURIComponent(x.path.replace(/^data\/shots\//, ""))}`, capturedAt: x.at, sha256: x.sha256, pageUrl: s.url } : undefined;
  return {
    id: s.id,
    changeId: s.changeId,
    label: s.label,
    before: side(s.before),
    after: side(s.after),
    sample: s.sampleBefore || s.sampleAfter ? { before: s.sampleBefore, after: s.sampleAfter } : undefined,
    reviewed: s.reviewed,
  };
}

export function toNoteDTO(n: NoteRow, names: { projects: Map<string, string>; sessions: Map<string, string> }): NoteDTO {
  const scopeName =
    n.scope === "all" ? "All projects" : n.scope === "project" ? (names.projects.get(n.projectId ?? "") ?? "One project") : "This session only";
  return { id: n.id, title: n.title, body: n.body, scope: n.scope, scopeId: n.scope === "project" ? n.projectId : n.sessionId, scopeName, updatedAt: n.updatedAt };
}

function shotCaptured(s: ShotRow): boolean {
  return !!(s.after || s.sampleAfter);
}

/** Which state a session is in, from Native plus the live CLI view. */
export function deriveState(s: SessionRow, live: LiveSession | undefined, openQuestions: QuestionRow[]): SessionState {
  if (s.place === "cloud" && !s.sample) return "cloud";
  if (s.lifecycle === "closed") return "stopped";
  if (openQuestions.length || live?.ask) return "asking";
  if (live?.permission || live?.launchError) return "blocked";
  if (live?.delivering) return "starting";
  if (s.finishedAt) {
    // A finished session that then failed, or sits at a permission prompt, needs you.
    if (live?.cli?.state === "failed") return "failed";
    if (live?.cli?.state === "blocked" && live.cli.waitingFor === "permission prompt") return "blocked";
    return "finished";
  }
  if (s.sample && s.sampleState) return s.sampleState === "asking" ? "working" : (s.sampleState as SessionState);
  const cli = live?.cli?.state;
  if (cli === "blocked") return "blocked";
  if (cli === "failed") return "failed";
  if (cli === "working") return "working";
  if (s.deskState === "stopped" || cli === "stopped") return "stopped";
  if (live?.ended || s.deskState === "ended") return "ended";
  if (cli === "done" || live?.stoppedIdle) return "idle";
  if (!live?.cli && !live?.activity.length) return "starting";
  return "working";
}

/** The question card for Claude Code's own question or plan approval. */
export function askQuestionDTO(a: AskState): QuestionDTO {
  if (a.kind === "plan")
    return {
      id: a.requestId,
      question: "Approve the plan?",
      context: "Claude Code finished planning and waits for your go-ahead. Pick how it carries on, or say what to change.",
      detail: a.plan,
      source: "plan",
      askedAt: a.askedAt,
      options: [
        { title: "Yes, and auto-accept edits", consequence: "It starts now and makes edits without asking.", recommended: true },
        { title: "Yes, in Auto mode", consequence: "It starts now; a safety check decides what needs you." },
        { title: "Yes, and ask before edits", consequence: "It starts now and asks before each edit." },
        { title: "No, keep planning", consequence: "It stays in plan mode. Say what to change below." },
      ],
    };
  const i = Math.max(0, a.questions.findIndex((q) => !(q.question in a.answers)));
  const q = a.questions[i] ?? { question: "Claude Code has a question.", options: [] };
  return {
    id: a.requestId,
    question: q.question,
    context: q.multiSelect ? "You can pick more than one: type them separated by commas." : q.header ? q.header : "Claude Code asks this before it carries on.",
    source: "ask-user",
    askedAt: a.askedAt,
    multiSelect: !!q.multiSelect,
    ...(a.questions.length > 1 ? { step: { n: i + 1, of: a.questions.length } } : {}),
    options: q.options.map((o) => ({ title: o.label, consequence: o.description ?? "" })),
  };
}

export function columnFor(state: SessionState): Column {
  switch (state) {
    case "asking":
    case "blocked":
    case "failed":
    case "idle":
    case "stopped":
    case "ended":
      return "needs";
    case "finished":
      return "review";
    default:
      return "running";
  }
}

// ---------------------------------------------------------------- view builder

export class DeskView {
  /** --- claims --- Files a session holds in Native (set by main.ts from FileClaims). */
  heldFiles?: (sessionId: string) => HeldFileDTO[];

  constructor(
    private readonly repo: DeskRepo,
    private readonly live: LiveStore,
    private readonly defaultMode: PermissionMode = "acceptEdits",
  ) {}

  /** The Console's view of Claude Code: model, mode, commands, MCP servers. */
  terminal(s: SessionRow, live: LiveSession | undefined): TerminalDTO {
    const t = live?.term;
    const host = live?.host?.state;
    const meta = t?.meta;
    return {
      live: s.runtime === "host" && !!host && host !== "exited",
      state: host ?? "unknown",
      model: t?.model ?? (s.model || undefined),
      permissionMode: (t?.permissionMode === "default" ? "manual" : t?.permissionMode) as PermissionMode | undefined ?? ((s.permissionMode || this.defaultMode) as PermissionMode),
      version: t?.version,
      cwd: t?.cwd ?? s.cwd,
      commands: commandList(meta?.commands, t?.slashCommands, s.runtime === "host"),
      models: (meta?.models ?? []).map((m) => ({ value: m.value, displayName: m.displayName, description: m.description })),
      mcp: t?.mcp ?? [],
      skills: t?.skills ?? [],
      plugins: t?.plugins ?? [],
      agents: t?.agents ?? [],
      outputStyle: t?.outputStyle,
      costUsd: t?.costUsd || undefined,
      pendingBash: live?.bash?.length ?? 0,
    };
  }

  async projects(): Promise<ProjectDTO[]> {
    const [projects, sessions] = await Promise.all([this.repo.listProjects(), this.repo.listSessions()]);
    return projects.map((p) => ({
      id: p.id,
      name: p.name,
      path: p.path,
      sessionCount: sessions.filter((s) => s.projectId === p.id && s.lifecycle !== "closed").length,
    }));
  }

  private stateLine(state: SessionState, s: SessionRow, q: QuestionRow | undefined, live: LiveSession | undefined, items: ItemRow[]): string {
    switch (state) {
      case "asking":
        return `Question: ${q?.question ?? ""}`;
      case "blocked":
        if (live?.launchError) return live.launchError.text;
        if (live?.permission) return `Permission: ${live.permission.summary}`;
        if (live?.stranded) return `Permission: ${live.stranded.summary}`;
        return live?.cli?.waitingFor === "permission prompt"
          ? "Permission: waiting for approval. Approve it in Claude Code."
          : `Waiting: ${live?.cli?.waitingFor ?? "needs input in Claude Code"}`;
      case "failed":
        return "The session failed. Open it in Claude Code to see why.";
      case "finished": {
        const pr = s.prUrl ? `PR #${s.prUrl.split("/").pop()}` : "Finished";
        const tests = s.tests === "pass" ? " · checks passed" : s.tests === "fail" ? " · tests fail" : "";
        return pr + tests;
      }
      case "idle":
        return "Stopped without reporting back. Send it a message or close it.";
      case "stopped":
        return s.lifecycle === "closed" ? "Closed." : "Stopped. Send it a message to resume, or close it.";
      case "ended":
        return "The session ended.";
      case "cloud":
        return "Running in the cloud. Open it on claude.ai.";
      case "starting":
        return live?.delivering ? "Resuming with your message…" : "Starting…";
      default: {
        const now = items.find((i) => i.lifecycle === "in_progress");
        const act = live?.activity.at(-1);
        if (now?.doing) return `Now: ${lower(now.doing)}`;
        if (s.sample && s.sampleActivity?.length) return `Now: ${s.sampleActivity[0]}`;
        if (now) return `Now: ${lower(now.title)}`;
        if (act) return `Now: ${act.text}`;
        return "Now: planning";
      }
    }
  }

  private async build(
    s: SessionRow,
    ctx: { projects: Map<string, string>; items: ItemRow[]; questions: QuestionRow[]; shots: ShotRow[]; notes: number; goal?: string },
  ): Promise<SessionCardDTO> {
    const live = this.live.peek(s.id);
    const openQs = ctx.questions.filter((q) => q.open);
    const state = deriveState(s, live, openQs);
    const asked = ctx.items.filter((i) => i.origin === "asked");
    const found = ctx.items.filter((i) => i.origin === "found");
    const suggested = ctx.items.filter((i) => i.origin === "suggested");
    const counted = [...asked, ...found];
    const done = counted.filter((i) => i.lifecycle === "completed" || (i.origin === "found" && i.fixed)).length;
    const q = openQs[0];
    const ask = !q && live?.ask ? askQuestionDTO(live.ask) : undefined;
    let meta = counted.length ? `${done} of ${counted.length} tasks` : "No plan yet";
    if (found.length) meta += ` · ${found.length} found`;
    if (state === "finished" && s.tests === "pass") meta += " · tests pass";
    const captured = ctx.shots.filter(shotCaptured).length;

    // When did the current state begin?
    let stateAt = s.updatedAt;
    if (state === "asking" && q) stateAt = q.askedAt;
    else if (state === "asking" && ask) stateAt = ask.askedAt;
    else if (state === "finished" && s.finishedAt) stateAt = s.finishedAt;
    else if (live?.stateAt) stateAt = live.stateAt;
    else if (s.sample) stateAt = s.createdAt;

    let blocked: BlockedDTO | undefined;
    if (state === "blocked" || state === "failed") {
      if (s.sample && s.sampleLine)
        blocked = { kind: "permission", text: s.sampleLine.replace(/^Permission: /, ""), command: `claude attach ${s.ref}` };
      else if (live?.launchError) blocked = { kind: live.launchError.kind, text: live.launchError.text, command: live.launchError.command };
      else if (live?.permission) blocked = { kind: "permission", text: live.permission.summary, permission: live.permission, command: s.shortId ? `claude attach ${s.shortId}` : undefined };
      else if (live?.stranded && live.cli?.waitingFor === "permission prompt")
        blocked = { kind: "permission", text: live.stranded.summary, stranded: live.stranded, command: s.shortId ? `claude attach ${s.shortId}` : undefined };
      else if (state === "failed") blocked = { kind: "failed", text: "The session failed.", command: s.shortId ? `claude logs ${s.shortId}` : undefined };
      else blocked = { kind: live?.cli?.waitingFor === "permission prompt" ? "permission" : "input", text: live?.cli?.waitingFor ?? "Needs input", command: s.shortId ? `claude attach ${s.shortId}` : undefined };
    }

    const nowItem = ctx.items.find((i) => i.lifecycle === "in_progress");
    const lastDone = [...ctx.items].filter((i) => i.lifecycle === "completed" || i.fixed).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
    const shotPairs = ctx.shots.map(toShotDTO);
    return {
      id: s.id,
      ref: s.ref,
      title: s.title,
      project: { id: s.projectId, name: ctx.projects.get(s.projectId) ?? "Project" },
      place: s.place,
      state,
      column: columnFor(state),
      createdAt: s.createdAt,
      updatedAt: s.updatedAt,
      stateSince: stateAt,
      stateLine:
        s.sample && s.sampleLine && state === s.sampleState
          ? s.sampleLine
          : ask
            ? ask.source === "plan"
              ? "Plan: waiting for your approval"
              : `Question: ${ask.question}`
            : this.stateLine(state, s, q, live, ctx.items),
      progress: { done, total: counted.length },
      meta,
      goal: ctx.goal,
      question: q ? toQuestionDTO(q) : ask,
      blocked,
      preview: {
        now:
          state === "asking"
            ? q?.changeId && ctx.items.some((i) => i.id === q.changeId)
              ? `“${ctx.items.find((i) => i.id === q.changeId)!.title}” waits on your answer.`
              : "Waiting on your answer."
            : state === "finished"
              ? "Finished. Waiting for your review."
              : state === "blocked" || state === "failed"
                ? blocked?.kind === "permission"
                  ? `Paused at a permission prompt${nowItem ? ` during “${nowItem.title}”` : ""}.`
                  : blocked?.kind === "untrusted"
                    ? "Waiting for Claude Code to trust the project folder."
                    : (blocked?.text ?? "Paused.")
                : state === "idle" || state === "stopped"
                  ? "Stopped. Nothing is running."
              : nowItem?.doing ?? nowItem?.title ?? live?.activity.at(-1)?.text ?? (s.sampleActivity?.[0] ? cap(s.sampleActivity[0]) : "Planning the work."),
        latest: lastDone ? (lastDone.origin === "found" && lastDone.did ? lastDone.did : `${lastDone.title}.`) : "Nothing finished yet.",
        changes: `${done} of ${counted.length} done${found.length ? ` · ${found.length} found` : ""}`,
        shots: { captured, total: ctx.shots.length, pairs: shotPairs.slice(0, 2) },
        suggestedCount: suggested.filter((i) => i.lifecycle === "open").length + found.filter((i) => !i.fixed && i.lifecycle === "open").length,
        notesCount: ctx.notes,
      },
      prUrl: s.prUrl,
      claudeId: s.claudeSessionId,
      cloudUrl: s.cloudUrl,
      clash: live?.clashes?.[0], // --- claims ---
      ...(s.place === "cloud"
        ? {}
        : { permissionMode: normalizeMode(s.permissionMode || this.defaultMode), liveMode: live?.mode, modeSwitching: !!live?.switchTo }),
      ...(s.runtime === "host" ? { runtime: "host" as const } : {}),
      ...(s.sample ? { sample: true as const } : {}),
    };
  }

  async cards(): Promise<SessionCardDTO[]> {
    const [sessions, projects, items, questions, shots, notes, goals] = await Promise.all([
      this.repo.listSessions(),
      this.repo.listProjects(),
      this.repo.listItems(),
      this.repo.listQuestions(),
      this.repo.listShots(),
      this.repo.listNotes(),
      Promise.resolve(null),
    ]);
    void goals;
    const pmap = new Map(projects.map((p) => [p.id, p.name]));
    const out: SessionCardDTO[] = [];
    for (const s of sessions) {
      if (s.lifecycle === "closed") continue;
      const goal = await this.repo.getGoal(s.id);
      const sNotes = notes.filter((n) => n.scope === "all" || (n.scope === "project" && n.projectId === s.projectId) || (n.scope === "session" && n.sessionId === s.id));
      out.push(
        await this.build(s, {
          projects: pmap,
          items: items.filter((i) => i.sessionId === s.id),
          questions: questions.filter((q) => q.sessionId === s.id),
          shots: shots.filter((x) => x.sessionId === s.id),
          notes: sNotes.length,
          goal: goal?.sentence,
        }),
      );
    }
    // Needs you: longest wait first. Running and review: most recent first.
    const order: Record<string, number> = { needs: 0, running: 1, review: 2, ended: 3 };
    out.sort((a, b) =>
      a.column !== b.column
        ? order[a.column]! - order[b.column]!
        : a.column === "needs"
          ? a.stateSince.localeCompare(b.stateSince)
          : b.stateSince.localeCompare(a.stateSince),
    );
    return out;
  }

  async page(id: string): Promise<SessionPageDTO | null> {
    const s = await this.repo.getSession(id);
    if (!s) return null;
    const [projects, items, questions, shots, notes, goal, allCards] = await Promise.all([
      this.repo.listProjects(),
      this.repo.listItems(s.id),
      this.repo.listQuestions(s.id),
      this.repo.listShots(s.id),
      this.repo.notesFor(s.id),
      this.repo.getGoal(s.id),
      this.cards(),
    ]);
    const pmap = new Map(projects.map((p) => [p.id, p.name]));
    const card = await this.build(s, { projects: pmap, items, questions, shots, notes: notes.length, goal: goal?.sentence });
    const openQs = questions.filter((q) => q.open);
    const live = this.live.peek(s.id);
    const asked = items.filter((i) => i.origin === "asked");
    const filesChanged = new Set([...items.flatMap((i) => i.files), ...(live?.filesTouched ?? [])]).size;
    const nowItem = items.find((i) => i.lifecycle === "in_progress" && i.origin === "asked") ?? items.find((i) => i.lifecycle === "in_progress");

    const activity: ActivityDTO[] = live?.activity.length
      ? [...live.activity].reverse()
      : (s.sampleActivity ?? []).map((line, i) => ({ at: new Date(Date.now() - i * 60_000).toISOString(), line, text: line }));
    const latestDone = [...items]
      .filter((i) => i.lifecycle === "completed" || i.fixed)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map((i) => ({ at: i.updatedAt, line: i.title, text: i.origin === "found" && i.did ? i.did : `Finished: ${i.title}` }));
    const shotEvents = shots.flatMap((x) => [
      ...(x.before ? [{ at: x.before.at, line: `desk_shot before ${x.label}`, text: `Captured the before picture of ${lower(x.label)}` }] : []),
      ...(x.after ? [{ at: x.after.at, line: `desk_shot after ${x.label}`, text: `Captured the after picture of ${lower(x.label)}` }] : []),
    ]);
    const latest = live?.activity.length
      ? [...live.activity].reverse().slice(0, 3)
      : [...latestDone, ...shotEvents].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 3);

    const needsYou = allCards.filter((c) => c.column === "needs").map((c) => c.id);
    const changes = asked.map((i) => toItemDTO(i, openQs));
    // Files the hooks saw edited that no task reported: the session forgot to report.
    const reported = new Set(items.flatMap((i) => i.files.map((f) => f.replace(/^\.\//, ""))));
    const unreported = [...(live?.filesTouched ?? [])].filter((f) => !reported.has(f) && ![...reported].some((r) => f.endsWith(`/${r}`) || r.endsWith(`/${f}`)));
    if (unreported.length)
      changes.push({
        id: `unreported-${s.id}`,
        title: "Edits not reported",
        origin: "asked",
        status: "todo",
        note: `${unreported.length} file${unreported.length === 1 ? "" : "s"}`,
        files: unreported,
        updatedAt: new Date().toISOString(),
      });
    return {
      card,
      goal: goal ? { id: goal.id, sentence: goal.sentence, checks: goal.checks } : undefined,
      changes,
      found: items.filter((i) => i.origin === "found").map((i) => toItemDTO(i, openQs)),
      suggested: items.filter((i) => i.origin === "suggested").map((i) => toItemDTO(i, openQs)),
      shots: shots.map(toShotDTO),
      notes: notes.map((n) => toNoteDTO(n, { projects: pmap, sessions: new Map([[s.id, s.title]]) })),
      answers: questions
        .filter((q) => !q.open)
        .map((q) => ({ id: q.id, questionId: q.id, answer: q.answer ?? "", answeredAt: q.answeredAt ?? "" })),
      working:
        card.state === "working" || card.state === "starting"
          ? {
              doing: nowItem?.doing ?? nowItem?.title ?? (s.sample ? s.title : items.length ? "Between tasks" : "Planning the work"),
              approach: nowItem?.approach ?? "",
              activity: activity[0] ?? null,
              latest,
            }
          : undefined,
      finished: s.finishedAt ? { summary: s.summary ?? "", prUrl: s.prUrl, testsPass: s.tests === "pass" ? true : s.tests === "fail" ? false : undefined, filesChanged } : undefined,
      filesChanged,
      testsPass: s.tests === "pass" ? true : s.tests === "fail" ? false : undefined,
      needsYou,
      cwd: s.cwd,
      attachCommand:
        s.runtime !== "host" && s.shortId ? `claude attach ${s.shortId}` : s.claudeSessionId ? `cd "${live?.term?.cwd ?? s.cwd}" && claude --resume ${s.claudeSessionId}` : undefined,
      terminal: s.place === "cloud" || s.sample ? undefined : this.terminal(s, live),
      files: { held: this.heldFiles?.(s.id) ?? [], clashes: [...(live?.clashes ?? [])] }, // --- claims ---
    };
  }
}

function lower(s: string): string {
  return s ? s[0]!.toLowerCase() + s.slice(1) : s;
}
function cap(s: string): string {
  return s ? s[0]!.toUpperCase() + s.slice(1) : s;
}
