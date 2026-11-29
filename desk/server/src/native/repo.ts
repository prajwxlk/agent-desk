/**
 * The typed mapping between the desk and Native. See docs/native-mapping.md.
 *
 * This is the only module that knows a Native type, kind, lifecycle value or
 * facet key. Everything else uses the typed rows and functions below.
 *
 * The desk server is the only writer to the database, so the whole desk graph
 * is read once into memory and reloaded after the desk's own writes.
 */
import { createHash, randomUUID } from "node:crypto";
import type { EngineClient } from "../engine.ts";
import {
  MATCH_LIMIT,
  NOTHING_MATCHED,
  decisionMatch,
  fileHistory,
  goalMatch,
  itemMatch,
  itemStatus,
  noteMatch,
  rankHits,
  relativePath,
  samePath,
  searchTerms,
  workingNow,
  type RecallMatch,
  type RecallResult,
  type SearchHit,
  type WorkingNow,
} from "../recall.ts";

// ---------------------------------------------------------------- rows

export type Lifecycle = "open" | "in_progress" | "blocked" | "completed" | "closed";
export type Origin = "asked" | "found" | "suggested";
export type Place = "here" | "worktree" | "cloud";
export type NoteScope = "all" | "project" | "session";

export interface ProjectRow {
  id: string;
  name: string;
  path: string;
  source: "created" | "cloned" | "linked" | "sample";
  createdAt: string;
}

export interface SessionRow {
  id: string;
  ref: string;
  projectId: string;
  title: string;
  lifecycle: Lifecycle;
  place: Place;
  task: string;
  claudeSessionId?: string;
  shortId?: string;
  cwd?: string;
  createdAt: string;
  updatedAt: string;
  /** Durable desk state: "stopped" when stopped from the desk, "ended" when the process ended. */
  deskState?: string;
  finishedAt?: string;
  summary?: string;
  prUrl?: string;
  tests?: "pass" | "fail" | "none";
  cloudUrl?: string;
  /** `claude --permission-mode` chosen at start; unset means the desk's default. */
  permissionMode?: string;
  /** "host": driven through the Agent SDK by a session host. Unset: a `claude --bg` session. */
  runtime?: "host" | "bg";
  /** Model picked on the desk; unset means the desk's default. */
  model?: string;
  startedFromItemId?: string;
  sample?: boolean;
  /** Seed only: the state the sample session is shown in when no CLI session backs it. */
  sampleState?: string;
  sampleAgo?: string;
  sampleActivity?: string[];
  sampleLine?: string;
  /** --- claims --- The Native run this session's file claims are made under. */
  runKey?: string;
}

export interface CheckRow {
  text: string;
  met: boolean;
}

export interface GoalRow {
  id: string;
  sessionId: string;
  sentence: string;
  checks: CheckRow[];
  updatedAt: string;
}

export interface ItemRow {
  id: string;
  ref: string;
  sessionId: string;
  projectId: string;
  title: string;
  origin: Origin;
  lifecycle: Lifecycle;
  position: number;
  files: string[];
  note?: string;
  goal?: string;
  description?: string;
  doing?: string;
  approach?: string;
  visible?: boolean;
  fixed?: boolean;
  found?: string;
  did?: string;
  /** Found items: the planned task it was found during. */
  during?: string;
  startedSessionId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface QuestionOptionRow {
  title: string;
  consequence: string;
  recommended?: boolean;
  tag?: string;
}

export interface QuestionRow {
  id: string;
  sessionId: string;
  question: string;
  context: string;
  options: QuestionOptionRow[];
  changeId?: string;
  open: boolean;
  answer?: string;
  askedAt: string;
  answeredAt?: string;
}

export interface DecisionRow {
  id: string;
  projectId: string;
  title: string;
  question?: string;
  answer: string;
  sessionId?: string;
  questionId?: string;
  createdAt: string;
}

export interface MessageRow {
  id: string;
  sessionId: string;
  text: string;
  delivered: boolean;
  createdAt: string;
}

export interface ShotSide {
  path: string;
  sha256: string;
  at: string;
}

export interface ShotRow {
  id: string;
  sessionId: string;
  changeId?: string;
  label: string;
  url?: string;
  before?: ShotSide;
  after?: ShotSide;
  reviewed?: "looks-right" | "change-asked";
  sampleBefore?: string;
  sampleAfter?: string;
  createdAt: string;
  updatedAt: string;
}

export interface NoteRow {
  id: string;
  title: string;
  body: string;
  scope: NoteScope;
  projectId?: string;
  sessionId?: string;
  updatedAt: string;
}

// ---------------------------------------------------------------- raw graph

interface Rec {
  id: string;
  type: string;
  kind: string;
  name: string;
  body: string;
  summary: string | null;
  lifecycle: string | null;
  homeId: string | null;
  createdAt: string;
  updatedAt: string;
  role: string;
  f: Record<string, string>;
}

interface Link {
  source: string;
  target: string;
  rel: string;
  note: string | null;
}

class Graph {
  recs = new Map<string, Rec>();
  links: Link[] = [];
  out = new Map<string, Link[]>();
  in = new Map<string, Link[]>();

  add(link: Link) {
    this.links.push(link);
    (this.out.get(link.source) ?? this.out.set(link.source, []).get(link.source)!).push(link);
    (this.in.get(link.target) ?? this.in.set(link.target, []).get(link.target)!).push(link);
  }

  byRole(role: string): Rec[] {
    return [...this.recs.values()].filter((r) => r.role === role);
  }

  /** Records whose outgoing `rel` link points at `target`. */
  sources(target: string, rel: string, role?: string): Rec[] {
    return (this.in.get(target) ?? [])
      .filter((l) => l.rel === rel)
      .map((l) => this.recs.get(l.source))
      .filter((r): r is Rec => !!r && (!role || r.role === role));
  }

  /** Targets of `source`'s outgoing `rel` links. */
  targets(source: string, rel: string, role?: string): Rec[] {
    return (this.out.get(source) ?? [])
      .filter((l) => l.rel === rel)
      .map((l) => this.recs.get(l.target))
      .filter((r): r is Rec => !!r && (!role || r.role === role));
  }
}

// ---------------------------------------------------------------- helpers

const F = "desk."; // facet namespace

function bool(v: string | undefined): boolean | undefined {
  return v === undefined ? undefined : v === "true";
}

function json<T>(v: string | undefined, fallback: T): T {
  if (!v) return fallback;
  try {
    return JSON.parse(v) as T;
  } catch {
    return fallback;
  }
}

function facetValue(v: unknown): string | number | null {
  if (v === undefined || v === null) return null;
  if (typeof v === "boolean") return v ? "true" : "false";
  if (typeof v === "number") return v;
  if (typeof v === "string") return v;
  return JSON.stringify(v);
}

/** Build a `desk.*` facet patch; undefined keys are skipped, null unsets. */
function facets(obj: Record<string, unknown>): Record<string, string | number | null> {
  const out: Record<string, string | number | null> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined) continue;
    out[F + k] = facetValue(v);
  }
  return out;
}

export function parseGoalBody(body: string): { sentence: string; checks: CheckRow[] } {
  const lines = body.split("\n");
  const checks: CheckRow[] = [];
  const text: string[] = [];
  for (const line of lines) {
    const m = /^\s*[-*]\s+\[( |x|X)\]\s+(.*)$/.exec(line);
    if (m) checks.push({ met: m[1]!.toLowerCase() === "x", text: m[2]!.trim() });
    else if (line.trim()) text.push(line.trim());
  }
  return { sentence: text.join(" "), checks };
}

export function goalBody(sentence: string, checks: CheckRow[]): string {
  return `${sentence.trim()}\n\n${checks.map((c) => `- [${c.met ? "x" : " "}] ${c.text}`).join("\n")}\n`;
}

function questionBody(q: { question: string; context: string; options: QuestionOptionRow[] }): string {
  const opts = q.options
    .map((o, i) => `${i + 1}. ${o.title}${o.recommended ? " (recommended)" : ""}: ${o.consequence}`)
    .join("\n");
  return `**${q.question}**\n\n${q.context}\n\n${opts}\n`;
}

// ---------------------------------------------------------------- repo

export interface CreateSessionInput {
  id?: string;
  projectId: string;
  title: string;
  task: string;
  place: Place;
  cwd?: string;
  claudeSessionId?: string;
  shortId?: string;
  permissionMode?: string;
  runtime?: "host" | "bg";
  startedFromItemId?: string;
  lifecycle?: Lifecycle;
  sample?: { state: string; ago?: string; activity?: string[]; line?: string };
  createdAt?: string;
  finishedAt?: string;
  summary?: string;
  prUrl?: string;
  tests?: "pass" | "fail" | "none";
}

export interface SessionPatch {
  title?: string;
  lifecycle?: Lifecycle;
  claudeSessionId?: string | null;
  shortId?: string;
  cwd?: string;
  deskState?: string | null;
  finishedAt?: string | null;
  summary?: string | null;
  prUrl?: string | null;
  tests?: string | null;
  cloudUrl?: string | null;
  permissionMode?: string;
  model?: string | null;
  sampleState?: string | null;
  /** --- claims --- */
  runKey?: string;
}

export interface CreateItemInput {
  sessionId: string;
  title: string;
  origin: Origin;
  lifecycle?: Lifecycle;
  position?: number;
  files?: string[];
  note?: string;
  goal?: string;
  description?: string;
  doing?: string;
  approach?: string;
  visible?: boolean;
  fixed?: boolean;
  found?: string;
  did?: string;
  during?: string;
}

export type ItemPatch = Partial<Omit<CreateItemInput, "sessionId" | "origin">> & {
  startedSessionId?: string;
};

export class DeskRepo {
  private graph?: Graph;
  private loading?: Promise<Graph>;
  private loadingGen = -1;
  /** Bumped by every write. A load that began before a write never becomes the cache. */
  private gen = 0;
  private deskRootId?: string;
  private contextRootId?: string;
  /** Called after every write, so the server can push updates. */
  onChange?: (what: { role: string; id: string }) => void;

  constructor(private readonly engine: EngineClient) {}

  // ------------------------------------------------------------ engine I/O

  private reason(what: string) {
    return `Agent desk: ${what}`;
  }

  private async create(args: Record<string, unknown>, what: string): Promise<string> {
    const r = await this.engine.exec<any>("records_write", "create_record", {
      reason: this.reason(what),
      sources: [],
      confirm: true,
      ...args,
    });
    this.invalidate();
    return r.id;
  }

  private async update(id: string, args: Record<string, unknown>, what: string): Promise<void> {
    await this.engine.exec("records_write", "update_record", { id, reason: this.reason(what), ...args });
    this.invalidate();
  }

  private async archive(id: string, what: string): Promise<void> {
    await this.engine.exec("records_lifecycle", "archive_record", { id, archived: true, reason: this.reason(what) });
    this.invalidate();
  }

  private async sql(sql: string, parameters: unknown[] = []): Promise<any[]> {
    const r = await this.engine.exec<any>("sql_read", "query_sql", { sql, parameters });
    const cols: string[] = r.columns ?? [];
    return (r.rows ?? []).map((row: any) => {
      if (Array.isArray(row)) return Object.fromEntries(cols.map((c, i) => [c, row[i]]));
      return row;
    });
  }

  /** Keyset-paged read: `sql` must take `?1` as the last seen key and order by that key. */
  private async sqlAll(sql: string, keyCol: string, params: unknown[] = []): Promise<any[]> {
    const all: any[] = [];
    let last = "";
    for (;;) {
      const rows = await this.sql(sql, [last, ...params]);
      all.push(...rows);
      if (rows.length < 500) break;
      last = rows[rows.length - 1][keyCol];
    }
    return all;
  }

  invalidate() {
    this.gen++;
    this.graph = undefined;
  }

  private async load(): Promise<Graph> {
    if (this.graph) return this.graph;
    if (this.loading && this.loadingGen === this.gen) return this.loading;
    const gen = this.gen;
    const p = (async () => {
      const g = new Graph();
      const recs = await this.sqlAll(
        `SELECT r.id, r.type, r.kind, r.name, substr(coalesce(r.body, ''), 1, 20000) AS body, r.summary, r.lifecycle,
                r.home_id, r.created_at, r.updated_at, f.value AS role
           FROM records r JOIN facet_values f ON f.record_id = r.id AND f.key = 'desk.role'
          WHERE r.archived = 0 AND r.id > ?1
          ORDER BY r.id LIMIT 500`,
        "id",
      );
      for (const r of recs) {
        g.recs.set(r.id, {
          id: r.id,
          type: r.type,
          kind: r.kind,
          name: r.name ?? "",
          body: r.body ?? "",
          summary: r.summary,
          lifecycle: r.lifecycle,
          homeId: r.home_id,
          createdAt: r.created_at,
          updatedAt: r.updated_at,
          role: String(r.role),
          f: {},
        });
      }
      const fs = await this.sqlAll(
        `SELECT f.id, f.record_id, f.key, f.value
           FROM facet_values f
          WHERE f.key LIKE 'desk.%' AND f.id > ?1
            AND f.record_id IN (SELECT record_id FROM facet_values WHERE key = 'desk.role')
          ORDER BY f.id LIMIT 500`,
        "id",
      );
      for (const f of fs) {
        const rec = g.recs.get(f.record_id);
        if (rec) rec.f[String(f.key).slice(F.length)] = f.value === null ? "" : String(f.value);
      }
      const ls = await this.sqlAll(
        `SELECT l.id, l.source_id, l.target_id, l.relationship, l.note
           FROM links l
          WHERE l.id > ?1 AND l.source_id IN (SELECT record_id FROM facet_values WHERE key = 'desk.role')
          ORDER BY l.id LIMIT 500`,
        "id",
      );
      for (const l of ls) {
        if (!g.recs.has(l.source_id) || !g.recs.has(l.target_id)) continue;
        g.add({ source: l.source_id, target: l.target_id, rel: l.relationship, note: l.note });
      }
      // Engine calls run one at a time, so a load that started after the last
      // write has seen it. Cache only such a load.
      if (this.gen === gen) this.graph = g;
      return g;
    })();
    this.loading = p;
    this.loadingGen = gen;
    try {
      return await p;
    } finally {
      if (this.loading === p) this.loading = undefined;
    }
  }

  // ------------------------------------------------------------ roots

  /** Make sure the "Agent desk" folder and its Context folder exist. */
  async ensureRoots(): Promise<{ deskRootId: string; contextRootId: string }> {
    const g = await this.load();
    let desk = g.byRole("desk-root")[0];
    if (!desk) {
      const id = await this.create(
        {
          type: "Collection",
          kind: "folder",
          name: "Agent desk",
          home_id: "native:root",
          persistence: "enduring",
          body: "Everything the Agent desk keeps: one folder per project, with its sessions, changes, decisions and before-and-after pictures.",
          facets: facets({ role: "desk-root" }),
        },
        "create the desk's root folder",
      );
      this.deskRootId = id;
    } else this.deskRootId = desk.id;
    const g2 = await this.load();
    let ctx = g2.byRole("context-root")[0];
    if (!ctx) {
      this.contextRootId = await this.create(
        {
          type: "Collection",
          kind: "folder",
          name: "Context",
          home_id: this.deskRootId,
          persistence: "enduring",
          body: "Notes every desk session reads before it starts.",
          facets: facets({ role: "context-root" }),
        },
        "create the folder for context notes that apply to every project",
      );
    } else this.contextRootId = ctx.id;
    return { deskRootId: this.deskRootId!, contextRootId: this.contextRootId! };
  }

  // ------------------------------------------------------------ projects

  private toProject(r: Rec): ProjectRow {
    return { id: r.id, name: r.name, path: r.f.path ?? "", source: (r.f.source as any) ?? "created", createdAt: r.createdAt };
  }

  async listProjects(): Promise<ProjectRow[]> {
    const g = await this.load();
    return g.byRole("project").map((r) => this.toProject(r)).sort((a, b) => a.name.localeCompare(b.name));
  }

  async getProject(id: string): Promise<ProjectRow | null> {
    const g = await this.load();
    const r = g.recs.get(id);
    return r && r.role === "project" ? this.toProject(r) : null;
  }

  async createProject(input: { name: string; path: string; source: ProjectRow["source"] }): Promise<ProjectRow> {
    if (!this.deskRootId) await this.ensureRoots();
    const id = await this.create(
      {
        type: "Collection",
        kind: "folder",
        name: input.name,
        home_id: this.deskRootId,
        persistence: "enduring",
        facets: facets({ role: "project", path: input.path, source: input.source }),
      },
      `add the project ${input.name}`,
    );
    return (await this.getProject(id))!;
  }

  // ------------------------------------------------------------ sessions

  private toSession(r: Rec): SessionRow {
    return {
      id: r.id,
      ref: r.id.slice(0, 7),
      projectId: r.homeId ?? "",
      title: r.name,
      lifecycle: (r.lifecycle as Lifecycle) ?? "in_progress",
      place: (r.f.place as Place) ?? "here",
      task: r.f.task ?? r.body ?? "",
      claudeSessionId: r.f.claude_session_id || undefined,
      shortId: r.f.short_id || undefined,
      cwd: r.f.cwd || undefined,
      createdAt: r.f.created_at || r.createdAt,
      updatedAt: r.updatedAt,
      deskState: r.f.state || undefined,
      finishedAt: r.f.finished_at || undefined,
      summary: r.f.summary || undefined,
      prUrl: r.f.pr_url || undefined,
      tests: (r.f.tests as any) || undefined,
      cloudUrl: r.f.cloud_url || undefined,
      permissionMode: r.f.permission_mode || undefined,
      runtime: r.f.runtime === "host" ? "host" : undefined,
      model: r.f.model || undefined,
      startedFromItemId: r.f.started_from || undefined,
      sample: r.f.sample === "true",
      sampleState: r.f.sample_state || undefined,
      sampleAgo: r.f.sample_ago || undefined,
      sampleActivity: json<string[]>(r.f.sample_activity, []),
      sampleLine: r.f.sample_line || undefined,
      runKey: r.f.run_key || undefined, // --- claims ---
    };
  }

  async listSessions(): Promise<SessionRow[]> {
    const g = await this.load();
    return g.byRole("session").map((r) => this.toSession(r));
  }

  async getSession(id: string): Promise<SessionRow | null> {
    const g = await this.load();
    const r = g.recs.get(id);
    if (r?.role === "session") return this.toSession(r);
    // Accept a short reference too.
    const m = g.byRole("session").find((s) => s.id.startsWith(id));
    return m ? this.toSession(m) : null;
  }

  async findSessionByClaudeId(claudeSessionId: string): Promise<SessionRow | null> {
    const g = await this.load();
    const r = g.byRole("session").find((s) => s.f.claude_session_id === claudeSessionId);
    return r ? this.toSession(r) : null;
  }

  async createSession(input: CreateSessionInput): Promise<SessionRow> {
    const id = input.id ?? randomUUID();
    const links: any[] = [];
    if (input.startedFromItemId) links.push({ target_id: input.startedFromItemId, relationship: "derived_from", note: "started from this item" });
    await this.create(
      {
        id,
        type: "WorkItem",
        kind: "epic",
        name: input.title,
        home_id: input.projectId,
        lifecycle: input.lifecycle ?? "in_progress",
        body: input.task,
        links,
        facets: facets({
          role: "session",
          place: input.place,
          task: input.task,
          cwd: input.cwd,
          claude_session_id: input.claudeSessionId,
          short_id: input.shortId,
          permission_mode: input.permissionMode,
          runtime: input.runtime,
          started_from: input.startedFromItemId,
          created_at: input.createdAt,
          sample: input.sample ? true : undefined,
          sample_state: input.sample?.state,
          sample_ago: input.sample?.ago,
          sample_activity: input.sample?.activity ? JSON.stringify(input.sample.activity) : undefined,
          sample_line: input.sample?.line,
          finished_at: input.finishedAt,
          summary: input.summary,
          pr_url: input.prUrl,
          tests: input.tests,
        }),
        idempotency_key: `desk-session-${id}`,
      },
      `record a new Claude Code session: ${input.title}`,
    );
    return (await this.getSession(id))!;
  }

  async updateSession(id: string, patch: SessionPatch, what = "update a session"): Promise<void> {
    const args: Record<string, unknown> = {};
    if (patch.title !== undefined) args.name = patch.title;
    if (patch.lifecycle !== undefined) args.lifecycle = patch.lifecycle;
    const f = facets({
      claude_session_id: patch.claudeSessionId,
      short_id: patch.shortId,
      cwd: patch.cwd,
      state: patch.deskState,
      finished_at: patch.finishedAt,
      summary: patch.summary,
      pr_url: patch.prUrl,
      tests: patch.tests,
      cloud_url: patch.cloudUrl,
      permission_mode: patch.permissionMode,
      model: patch.model,
      sample_state: patch.sampleState,
      run_key: patch.runKey, // --- claims ---
    });
    if (Object.keys(f).length) args.facets = f;
    if (!Object.keys(args).length) return;
    await this.update(id, args, what);
    this.onChange?.({ role: "session", id });
  }

  // ------------------------------------------------------------ goal

  private toGoal(r: Rec, sessionId: string): GoalRow {
    const { sentence, checks } = parseGoalBody(r.body);
    return { id: r.id, sessionId, sentence: sentence || r.name, checks, updatedAt: r.updatedAt };
  }

  async getGoal(sessionId: string): Promise<GoalRow | null> {
    const g = await this.load();
    const r = g.sources(sessionId, "relates_to", "goal")[0];
    return r ? this.toGoal(r, sessionId) : null;
  }

  async setGoal(sessionId: string, sentence: string, checks: CheckRow[]): Promise<GoalRow> {
    const session = await this.getSession(sessionId);
    if (!session) throw new Error(`no session ${sessionId}`);
    const g = await this.load();
    const existing = g.sources(session.id, "relates_to", "goal")[0];
    const body = goalBody(sentence, checks);
    if (existing) {
      await this.update(
        existing.id,
        { name: sentence.slice(0, 200), body_set: body, if_unmodified_since: existing.updatedAt },
        "update the session's goal",
      );
    } else {
      await this.create(
        {
          type: "Outcome",
          kind: "milestone",
          name: sentence.slice(0, 200),
          home_id: session.projectId,
          body,
          links: [{ target_id: session.id, relationship: "relates_to", note: "goal of this session" }],
          facets: facets({ role: "goal" }),
        },
        "record the goal a session is working towards",
      );
    }
    this.onChange?.({ role: "goal", id: session.id });
    return (await this.getGoal(session.id))!;
  }

  async markChecks(sessionId: string, met: Array<number | string>): Promise<void> {
    const goal = await this.getGoal(sessionId);
    if (!goal || !met.length) return;
    let changed = false;
    const checks = goal.checks.map((c, i) => {
      const hit = met.some((m) => (typeof m === "number" ? m === i || m === i + 1 : c.text.toLowerCase() === String(m).toLowerCase()));
      if (hit && !c.met) changed = true;
      return hit ? { ...c, met: true } : c;
    });
    if (changed) await this.setGoal(sessionId, goal.sentence, checks);
  }

  // ------------------------------------------------------------ items

  private toItem(r: Rec, g: Graph): ItemRow {
    const session = g.targets(r.id, "part_of", "session")[0];
    const started = g.sources(r.id, "derived_from", "session")[0];
    return {
      id: r.id,
      ref: r.id.slice(0, 7),
      sessionId: session?.id ?? "",
      projectId: r.homeId ?? "",
      title: r.name,
      origin: (r.f.origin as Origin) ?? "asked",
      lifecycle: (r.lifecycle as Lifecycle) ?? "open",
      position: Number(r.f.position ?? 0),
      files: json<string[]>(r.f.files, []),
      note: r.f.note || undefined,
      goal: r.summary || undefined,
      description: r.body || undefined,
      doing: r.f.doing || undefined,
      approach: r.f.approach || undefined,
      visible: bool(r.f.visible),
      fixed: bool(r.f.fixed),
      found: r.f.found || undefined,
      did: r.f.did || undefined,
      during: r.f.during || undefined,
      startedSessionId: started?.id ?? (r.f.started_session || undefined),
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    };
  }

  async listItems(sessionId?: string): Promise<ItemRow[]> {
    const g = await this.load();
    const recs = sessionId ? g.sources(sessionId, "part_of", "item") : g.byRole("item");
    return recs.map((r) => this.toItem(r, g)).sort((a, b) => a.position - b.position || a.createdAt.localeCompare(b.createdAt));
  }

  async getItem(id: string): Promise<ItemRow | null> {
    const g = await this.load();
    const r = g.recs.get(id) ?? g.byRole("item").find((x) => x.id.startsWith(id));
    return r && r.role === "item" ? this.toItem(r, g) : null;
  }

  async createItem(input: CreateItemInput): Promise<ItemRow> {
    const session = await this.getSession(input.sessionId);
    if (!session) throw new Error(`no session ${input.sessionId}`);
    const existing = await this.listItems(session.id);
    const id = randomUUID();
    await this.create(
      {
        id,
        type: "WorkItem",
        kind: "task",
        name: input.title,
        home_id: session.projectId,
        lifecycle: input.lifecycle ?? "open",
        summary: input.goal,
        body: input.description,
        links: [{ target_id: session.id, relationship: "part_of" }],
        facets: facets({
          role: "item",
          origin: input.origin,
          position: input.position ?? existing.length + 1,
          files: input.files?.length ? JSON.stringify(input.files) : undefined,
          note: input.note,
          doing: input.doing,
          approach: input.approach,
          visible: input.visible,
          fixed: input.fixed,
          found: input.found,
          did: input.did,
          during: input.during,
        }),
      },
      input.origin === "asked"
        ? `record a planned task of the session "${session.title}"`
        : input.origin === "found"
          ? `record something the session "${session.title}" found outside its ask`
          : `record follow-up work the session "${session.title}" suggested`,
    );
    this.onChange?.({ role: "item", id: session.id });
    return (await this.getItem(id))!;
  }

  async updateItem(id: string, patch: ItemPatch, what = "update a task"): Promise<ItemRow> {
    const item = await this.getItem(id);
    if (!item) throw new Error(`no item ${id}`);
    const args: Record<string, unknown> = {};
    if (patch.title !== undefined) args.name = patch.title;
    if (patch.lifecycle !== undefined) args.lifecycle = patch.lifecycle;
    if (patch.goal !== undefined) args.summary = patch.goal;
    if (patch.description !== undefined) {
      args.body_set = patch.description;
      args.if_unmodified_since = item.updatedAt;
    }
    const f = facets({
      position: patch.position,
      files: patch.files ? JSON.stringify(patch.files) : undefined,
      note: patch.note,
      doing: patch.doing,
      approach: patch.approach,
      visible: patch.visible,
      fixed: patch.fixed,
      found: patch.found,
      did: patch.did,
      started_session: patch.startedSessionId,
    });
    if (Object.keys(f).length) args.facets = f;
    if (Object.keys(args).length) await this.update(item.id, args, what);
    this.onChange?.({ role: "item", id: item.sessionId });
    return (await this.getItem(item.id))!;
  }

  // ------------------------------------------------------------ questions and answers

  private toQuestion(r: Rec, g: Graph): QuestionRow {
    const session = g.targets(r.id, "part_of", "session")[0];
    const q = json<{ question?: string; context?: string; options?: QuestionOptionRow[] }>(r.f.question, {});
    return {
      id: r.id,
      sessionId: session?.id ?? "",
      question: q.question ?? r.name,
      context: q.context ?? "",
      options: q.options ?? [],
      changeId: r.f.change_id || undefined,
      open: r.lifecycle !== "resolved",
      answer: r.lifecycle === "resolved" ? (r.summary ?? undefined) : undefined,
      askedAt: r.f.asked_at || r.createdAt,
      answeredAt: r.lifecycle === "resolved" ? r.updatedAt : undefined,
    };
  }

  async listQuestions(sessionId?: string): Promise<QuestionRow[]> {
    const g = await this.load();
    const recs = sessionId ? g.sources(sessionId, "part_of", "question") : g.byRole("question");
    return recs.map((r) => this.toQuestion(r, g)).sort((a, b) => a.askedAt.localeCompare(b.askedAt));
  }

  async getQuestion(id: string): Promise<QuestionRow | null> {
    const g = await this.load();
    const r = g.recs.get(id);
    return r?.role === "question" ? this.toQuestion(r, g) : null;
  }

  async createQuestion(
    sessionId: string,
    q: { question: string; context: string; options: QuestionOptionRow[]; changeId?: string; askedAt?: string },
  ): Promise<QuestionRow> {
    const session = await this.getSession(sessionId);
    if (!session) throw new Error(`no session ${sessionId}`);
    const id = randomUUID();
    await this.create(
      {
        id,
        type: "Annotation",
        kind: "comment",
        name: q.question.slice(0, 200),
        lifecycle: "open",
        body: questionBody(q),
        links: [{ target_id: session.id, relationship: "part_of" }],
        facets: facets({
          role: "question",
          question: JSON.stringify({ question: q.question, context: q.context, options: q.options }),
          change_id: q.changeId,
          asked_at: q.askedAt,
        }),
      },
      `record a question the session "${session.title}" needs answered`,
    );
    this.onChange?.({ role: "question", id: session.id });
    return (await this.getQuestion(id))!;
  }

  /** Resolve the question and record the answer as a decision that later sessions find. */
  async answerQuestion(questionId: string, answer: string): Promise<DecisionRow> {
    const q = await this.getQuestion(questionId);
    if (!q) throw new Error(`no question ${questionId}`);
    const session = await this.getSession(q.sessionId);
    if (!session) throw new Error(`question ${questionId} has no session`);
    const links: any[] = [
      { target_id: q.id, relationship: "relates_to", note: "answers this question" },
      { target_id: session.id, relationship: "relates_to", note: "decided for this session" },
    ];
    if (q.changeId) links.push({ target_id: q.changeId, relationship: "relates_to", note: "unblocks this change" });
    const id = randomUUID();
    await this.create(
      {
        id,
        type: "Resolution",
        kind: "decision",
        name: `${q.question.replace(/\?$/, "")}: ${answer}`.slice(0, 200),
        home_id: session.projectId,
        body: `Asked by the session "${session.title}": ${q.question}\n\n${q.context}\n\nAnswer: ${answer}\n`,
        links,
        facets: facets({ role: "answer", question: q.question, answer }),
      },
      `record the person's answer to "${q.question}"`,
    );
    if (q.open) await this.update(q.id, { lifecycle: "resolved", summary: answer }, "mark the question answered");
    this.onChange?.({ role: "question", id: session.id });
    const d = (await this.listDecisions(session.projectId)).find((x) => x.id === id)!;
    return d;
  }

  private toDecision(r: Rec, g: Graph): DecisionRow {
    return {
      id: r.id,
      projectId: r.homeId ?? "",
      title: r.name,
      question: r.f.question,
      answer: r.f.answer ?? "",
      sessionId: g.targets(r.id, "relates_to", "session")[0]?.id,
      questionId: g.targets(r.id, "relates_to", "question")[0]?.id,
      createdAt: r.createdAt,
    };
  }

  async listDecisions(projectId?: string): Promise<DecisionRow[]> {
    const g = await this.load();
    return g
      .byRole("answer")
      .filter((r) => !projectId || r.homeId === projectId)
      .map((r) => this.toDecision(r, g))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  // ------------------------------------------------------------ messages

  async queueMessage(sessionId: string, text: string): Promise<MessageRow> {
    const session = await this.getSession(sessionId);
    if (!session) throw new Error(`no session ${sessionId}`);
    const id = randomUUID();
    await this.create(
      {
        id,
        type: "Annotation",
        kind: "comment",
        name: text.slice(0, 120),
        lifecycle: "open",
        body: text,
        links: [{ target_id: session.id, relationship: "part_of" }],
        facets: facets({ role: "message" }),
      },
      `keep a message from the person for the session "${session.title}" until it is delivered`,
    );
    return { id, sessionId: session.id, text, delivered: false, createdAt: new Date().toISOString() };
  }

  async listMessages(sessionId: string, pendingOnly = true): Promise<MessageRow[]> {
    const g = await this.load();
    return g
      .sources(sessionId, "part_of", "message")
      .filter((r) => !pendingOnly || r.lifecycle !== "resolved")
      .map((r) => ({ id: r.id, sessionId, text: r.body, delivered: r.lifecycle === "resolved", createdAt: r.createdAt }))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  /** Message ids some channel is delivering right now. Claimed synchronously, so two channels never take the same message. */
  private claimed = new Set<string>();

  /**
   * Take the pending messages no other channel has taken. The claim is made with
   * no await between the read and the claim, so it is atomic in this process.
   * Follow with markDelivered (it went out) or releaseClaims (it did not).
   */
  async claimPending(sessionId: string): Promise<MessageRow[]> {
    const pending = await this.listMessages(sessionId);
    const mine = pending.filter((m) => !this.claimed.has(m.id));
    for (const m of mine) this.claimed.add(m.id);
    return mine;
  }

  releaseClaims(ids: string[]) {
    for (const id of ids) this.claimed.delete(id);
  }

  async markDelivered(ids: string[], how: string): Promise<void> {
    try {
      for (const id of ids) await this.update(id, { lifecycle: "resolved", summary: how }, "mark a message delivered");
    } finally {
      // Once resolved, listMessages no longer returns them; the claim can go.
      this.releaseClaims(ids);
    }
  }

  // ------------------------------------------------------------ before and after

  private toShot(r: Rec, g: Graph): ShotRow {
    const change = g.targets(r.id, "part_of", "item")[0];
    const session = change ? g.targets(change.id, "part_of", "session")[0] : g.targets(r.id, "part_of", "session")[0];
    const side = (k: "before" | "after"): ShotSide | undefined =>
      r.f[`${k}_path`] ? { path: r.f[`${k}_path`]!, sha256: r.f[`${k}_sha256`] ?? "", at: r.f[`${k}_at`] ?? r.updatedAt } : undefined;
    return {
      id: r.id,
      sessionId: session?.id ?? "",
      changeId: change?.id,
      label: r.name,
      url: r.f.url || undefined,
      before: side("before"),
      after: side("after"),
      reviewed: (r.f.reviewed as any) || undefined,
      sampleBefore: r.f.sample_before || undefined,
      sampleAfter: r.f.sample_after || undefined,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    };
  }

  async listShots(sessionId?: string): Promise<ShotRow[]> {
    const g = await this.load();
    return g
      .byRole("shot")
      .map((r) => this.toShot(r, g))
      .filter((s) => !sessionId || s.sessionId === sessionId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  async getShot(id: string): Promise<ShotRow | null> {
    const g = await this.load();
    const r = g.recs.get(id);
    return r?.role === "shot" ? this.toShot(r, g) : null;
  }

  /** Create or fill in the before/after pair for a change (or a session, when no change is named). */
  async saveShot(input: {
    sessionId: string;
    changeId?: string;
    label: string;
    url?: string;
    when: "before" | "after";
    side?: ShotSide;
    sample?: string;
  }): Promise<ShotRow> {
    const session = await this.getSession(input.sessionId);
    if (!session) throw new Error(`no session ${input.sessionId}`);
    const shots = await this.listShots(session.id);
    const existing = shots.find((s) =>
      input.changeId ? s.changeId === input.changeId && (s.label === input.label || !s[input.when]) : s.label === input.label,
    );
    const sideFacets = input.side
      ? { [`${input.when}_path`]: input.side.path, [`${input.when}_sha256`]: input.side.sha256, [`${input.when}_at`]: input.side.at }
      : {};
    const sampleFacets = input.sample ? { [`sample_${input.when}`]: input.sample } : {};
    if (existing) {
      await this.update(existing.id, { facets: facets({ url: input.url, ...sideFacets, ...sampleFacets }) }, `add the ${input.when} picture`);
      this.onChange?.({ role: "shot", id: session.id });
      return (await this.getShot(existing.id))!;
    }
    const id = randomUUID();
    await this.create(
      {
        id,
        type: "Document",
        kind: "before-after",
        name: input.label,
        home_id: session.projectId,
        links: [{ target_id: input.changeId ?? session.id, relationship: "part_of" }],
        facets: facets({ role: "shot", url: input.url, ...sideFacets, ...sampleFacets }),
      },
      `record the ${input.when} picture of "${input.label}"`,
    );
    this.onChange?.({ role: "shot", id: session.id });
    return (await this.getShot(id))!;
  }

  async reviewShot(id: string, reviewed: "looks-right" | "change-asked"): Promise<void> {
    const shot = await this.getShot(id);
    if (!shot) throw new Error(`no before/after pair ${id}`);
    await this.update(id, { facets: facets({ reviewed }) }, "record the person's review of a before and after pair");
    this.onChange?.({ role: "shot", id: shot.sessionId });
  }

  // ------------------------------------------------------------ context notes

  private toNote(r: Rec, g: Graph): NoteRow {
    const scope = (r.f.scope as NoteScope) ?? "all";
    const session = g.targets(r.id, "relates_to", "session")[0];
    return {
      id: r.id,
      title: r.name,
      body: r.body,
      scope,
      projectId: scope === "all" ? undefined : (r.homeId ?? undefined),
      sessionId: session?.id,
      updatedAt: r.updatedAt,
    };
  }

  async listNotes(): Promise<NoteRow[]> {
    const g = await this.load();
    return g
      .byRole("context")
      .map((r) => this.toNote(r, g))
      .sort((a, b) => a.title.localeCompare(b.title));
  }

  /** Notes a session reads: everything, its project, and its own. */
  async notesFor(sessionId: string): Promise<NoteRow[]> {
    const session = await this.getSession(sessionId);
    if (!session) return [];
    return (await this.listNotes()).filter(
      (n) => n.scope === "all" || (n.scope === "project" && n.projectId === session.projectId) || (n.scope === "session" && n.sessionId === session.id),
    );
  }

  async createNote(input: { title: string; body: string; scope: NoteScope; projectId?: string; sessionId?: string; sample?: boolean }): Promise<NoteRow> {
    if (!this.contextRootId) await this.ensureRoots();
    let home = this.contextRootId!;
    const links: any[] = [];
    if (input.scope === "project") {
      if (!input.projectId) throw new Error("a project note needs a project");
      home = input.projectId;
    }
    if (input.scope === "session") {
      const session = input.sessionId ? await this.getSession(input.sessionId) : null;
      if (!session) throw new Error("a session note needs a session");
      home = session.projectId;
      links.push({ target_id: session.id, relationship: "relates_to", note: "context for this session" });
    }
    const id = randomUUID();
    await this.create(
      {
        id,
        type: "Document",
        kind: "note",
        name: input.title,
        body: input.body,
        home_id: home,
        links,
        facets: facets({ role: "context", scope: input.scope, sample: input.sample ? true : undefined }),
      },
      `keep a context note the person added for ${input.scope === "all" ? "every session" : input.scope === "project" ? "one project" : "one session"}`,
    );
    this.onChange?.({ role: "context", id });
    const g = await this.load();
    return this.toNote(g.recs.get(id)!, g);
  }

  async archiveNote(id: string): Promise<void> {
    await this.archive(id, "the person removed this context note");
    this.onChange?.({ role: "context", id });
  }

  // --- recall ---
  //
  // desk_recall: a working session asks about earlier and parallel work.
  // The words are matched by Native's own full-text search
  // (records_read.search: FTS5 over record names and bodies, stemmed, ranked,
  // scoped to a folder's subtree). Native's index holds names and bodies only,
  // not summaries or facets, so a task is found by its title and description,
  // not by its note, approach or files; files are looked up in the desk graph.
  // The graph then keeps the desk records in scope, and src/recall.ts shapes them.

  /** One call to Native's search. Near misses (name prefixes, mid-word name matches) only when asked. */
  private async searchNative(query: string, scope: string | undefined, limit: number, nearMisses: boolean): Promise<SearchHit[]> {
    const r = await this.engine.exec<any>("records_read", "search", { query, limit, ...(scope ? { scope } : {}) });
    const hits: SearchHit[] = (r.hits ?? []).map((h: any) => ({ id: String(h.id), score: Number(h.score ?? 0), snippet: h.snippet || undefined }));
    if (nearMisses)
      for (const h of [...(r.near_misses?.name_prefix ?? []), ...(r.near_misses?.name_infix ?? [])])
        hits.push({ id: String(h.id), score: Number(h.score ?? 0), weak: true });
    return hits;
  }

  /** Other sessions of the same project still at work, with the files each holds a claim on. */
  async workingNow(sessionId: string): Promise<WorkingNow[]> {
    const me = await this.getSession(sessionId);
    if (!me) return [];
    const g = await this.load();
    const sessions = g.byRole("session").map((r) => this.toSession(r));
    const held = await this.heldBySession(me.projectId, sessions);
    return workingNow(me, sessions, (s) => {
      const goal = g.sources(s.id, "relates_to", "goal")[0];
      return {
        goal: goal ? this.toGoal(goal, s.id) : null,
        items: g.sources(s.id, "part_of", "item").map((r) => this.toItem(r, g)),
        holding: held.get(s.id),
      };
    });
  }

  /**
   * Files of a project that sessions hold a claim on, read from Native's work
   * state, by session. Empty when the engine cannot say: recall still answers.
   */
  private async heldBySession(projectId: string, sessions: SessionRow[]): Promise<Map<string, string[]>> {
    const byRun = new Map(sessions.filter((s) => s.runKey).map((s) => [s.runKey!, s.id]));
    const out = new Map<string, string[]>();
    try {
      for (const { file, runKey } of await this.fileHolders()) {
        const sid = byRun.get(runKey);
        if (!sid || file.projectId !== projectId) continue;
        out.set(sid, [...(out.get(sid) ?? []), file.path]);
      }
    } catch {
      // Holdings are extra; a failed read must not fail the lookup.
    }
    return out;
  }

  async recall(sessionId: string, a: { query: string; files?: string[]; scope?: "project" | "all" }): Promise<RecallResult> {
    const me = await this.getSession(sessionId);
    if (!me) throw new Error(`no session ${sessionId}`);
    const g = await this.load();
    const everywhere = a.scope === "all";
    const projects = new Map(g.byRole("project").map((r) => [r.id, this.toProject(r)]));
    const sessions = new Map(g.byRole("session").map((r) => [r.id, this.toSession(r)]));

    const sessionOf = (r: Rec): string | undefined => {
      if (r.role === "session") return r.id;
      if (r.role === "item") return g.targets(r.id, "part_of", "session")[0]?.id;
      return g.targets(r.id, "relates_to", "session")[0]?.id; // goal, answer, session note
    };
    // Notes for every project live in the Context folder and belong to no project.
    const projectOf = (r: Rec): string | undefined => (r.role === "context" && (r.f.scope ?? "all") === "all" ? undefined : (r.homeId ?? undefined));
    const inScope = (r: Rec): boolean => {
      if (!["answer", "context", "item", "goal", "session"].includes(r.role)) return false;
      // Its own plan is not earlier work; its own decisions and notes still count.
      if (sessionOf(r) === me.id && !["answer", "context"].includes(r.role)) return false;
      const pid = projectOf(r);
      if (!pid || pid === me.projectId) return true;
      return everywhere && projects.get(pid)?.source !== "sample";
    };

    // One search with every word; if that finds too little, one per word.
    // Project scope searches the project's folder and the Context folder.
    const roots = everywhere ? [g.byRole("desk-root")[0]?.id] : [me.projectId, ...g.byRole("context-root").map((r) => r.id)];
    const terms = searchTerms(a.query);
    const passes: Array<{ terms: string[]; hits: SearchHit[] }> = [];
    const pass = async (words: string[], limit: number) => {
      for (const root of roots) passes.push({ terms: words, hits: await this.searchNative(words.join(" "), root, limit, words.length === 1) });
    };
    const found = () => rankHits(passes).filter((h) => g.recs.has(h.id) && inScope(g.recs.get(h.id)!)).length;
    if (terms.length) await pass(terms, 30);
    if (terms.length > 1 && found() < MATCH_LIMIT) for (const t of terms) await pass([t], 20);

    const matches: RecallMatch[] = [];
    const seen = new Set<string>();
    for (const h of rankHits(passes)) {
      if (matches.length >= MATCH_LIMIT) break;
      const r = g.recs.get(h.id);
      if (!r || !inScope(r)) continue;
      const sid = sessionOf(r);
      const s = sid ? sessions.get(sid) : undefined;
      // A session and its goal are one match.
      const key = r.role === "session" || r.role === "goal" ? `session:${sid}` : r.id;
      if (seen.has(key)) continue;
      seen.add(key);
      const pid = projectOf(r);
      const ctx = { session: s?.title, project: everywhere && pid && pid !== me.projectId ? projects.get(pid)?.name : undefined };
      if (r.role === "answer") {
        const d = this.toDecision(r, g);
        const q = d.questionId ? g.recs.get(d.questionId) : undefined;
        matches.push(decisionMatch(d, { ...ctx, context: q ? this.toQuestion(q, g).context : undefined }));
      } else if (r.role === "context") matches.push(noteMatch(this.toNote(r, g), { ...ctx, snippet: h.snippet }));
      else if (r.role === "item") matches.push(itemMatch(this.toItem(r, g), ctx));
      else if (s) {
        const goal = g.sources(s.id, "relates_to", "goal")[0];
        matches.push(goalMatch(s, goal ? this.toGoal(goal, s.id) : null, ctx));
      }
    }

    const out: RecallResult = { matches, working_now: await this.workingNow(me.id) };
    if (a.files?.length) {
      const touches = g
        .byRole("item")
        .filter(inScope)
        .map((r) => this.toItem(r, g))
        .filter((i) => i.files.length)
        .map((i) => ({
          files: i.files,
          session: sessions.get(i.sessionId)?.title ?? "",
          task: i.title,
          updatedAt: i.updatedAt,
          status: itemStatus(i),
          project: i.projectId !== me.projectId ? projects.get(i.projectId)?.name : undefined,
        }));
      const folders = [me.cwd, projects.get(me.projectId)?.path];
      out.files = fileHistory(
        a.files.filter((f) => f.trim()).map((f) => ({ key: f.trim(), path: relativePath(f, folders) })),
        touches,
      );
      const editing = new Map<string, string>();
      for (const w of out.working_now) for (const h of w.holding ?? []) editing.set(h, w.session);
      for (const f of a.files.filter((x) => x.trim())) {
        const path = relativePath(f, folders);
        const who = [...editing].find(([h]) => samePath(h, path))?.[1];
        if (who) (out.being_edited ??= {})[f.trim()] = who;
      }
    }
    if (!matches.length) out.note = NOTHING_MATCHED;
    return out;
  }

  /** Remove every desk record (used by the seed's --reset). Archives; nothing is deleted. */
  async archiveSamples(): Promise<number> {
    const g = await this.load();
    const ids = new Set<string>();
    const sampleProjects = new Set(g.byRole("project").filter((p) => p.f.source === "sample").map((p) => p.id));
    for (const id of sampleProjects) ids.add(id);
    for (const r of g.recs.values()) {
      if (r.homeId && sampleProjects.has(r.homeId)) ids.add(r.id);
      if (r.role === "session" && r.f.sample === "true") ids.add(r.id);
      if (r.role === "context" && r.f.sample === "true") ids.add(r.id);
      // Questions and messages whose session is gone.
      if ((r.role === "question" || r.role === "message") && !g.targets(r.id, "part_of", "session").length) ids.add(r.id);
    }
    // Everything that points at what is being archived (comments live in Unfiled).
    let grew = true;
    while (grew) {
      grew = false;
      for (const id of [...ids])
        for (const l of g.in.get(id) ?? [])
          if (!ids.has(l.source) && l.rel === "part_of") {
            ids.add(l.source);
            grew = true;
          }
    }
    // Native counts archived records as live members of their folder, so a folder
    // that held anything can never be archived. Sample project folders stay; the
    // seed reuses them.
    const order = [...ids].filter((id) => g.recs.get(id)?.type !== "Collection");
    for (const id of order) await this.archive(id, "reset the desk's sample data");
    return order.length;
  }

  // ------------------------------------------------------------ --- claims ---
  //
  // One record per file of a project's repository (`Document/note`, desk.role
  // = file, homed in the project folder). Sessions claim it with Native's own
  // claim protocol (`start_work`), each under its own run, so Native refuses a
  // second session's claim. See docs/native-mapping.md, "File".

  private toFile(r: Rec): FileRow {
    return { id: r.id, projectId: r.homeId ?? "", path: r.f.path ?? r.name, createdAt: r.createdAt };
  }

  async listFiles(projectId?: string): Promise<FileRow[]> {
    const g = await this.load();
    return g
      .byRole("file")
      .map((r) => this.toFile(r))
      .filter((f) => !projectId || f.projectId === projectId);
  }

  async getFile(id: string): Promise<FileRow | null> {
    const g = await this.load();
    const r = g.recs.get(id);
    return r?.role === "file" ? this.toFile(r) : null;
  }

  /**
   * The project's record for a file, created the first time a session edits it.
   * Callers serialise calls per (project, path); the idempotency key covers a
   * second desk process replaying the same create.
   */
  async ensureFile(projectId: string, path: string): Promise<FileRow> {
    const existing = (await this.listFiles(projectId)).find((f) => f.path === path);
    if (existing) return existing;
    const project = await this.getProject(projectId);
    if (!project) throw new Error(`no project ${projectId}`);
    const id = randomUUID();
    const key = createHash("sha256").update(`${projectId}\n${path}`).digest("hex").slice(0, 32);
    const made = await this.create(
      {
        id,
        type: "Document",
        kind: "note",
        name: path,
        home_id: projectId,
        persistence: "enduring",
        body: `\`${path}\` in the ${project.name} repository, relative to its top folder. Agent desk sessions claim this record in Native while they edit the file, so a second session's edit is refused until it is released.\n`,
        facets: facets({ role: "file", path }),
        idempotency_key: `desk-file-${key}`,
      },
      `record the file ${path} so sessions can claim it while they edit it`,
    );
    return (await this.getFile(made))!;
  }

  /** The agent identity of this desk process's run: the first two words of the bootstrap key. */
  private agentKey(): string | undefined {
    const parts = this.engine.runKey?.split("-");
    return parts && parts.length === 3 ? `${parts[0]}-${parts[1]}` : undefined;
  }

  /**
   * Mint a Native run for a session (`set_intent` under `new:<agent_key>`) and
   * keep its key on the session record, so its claims survive a desk restart.
   */
  async mintSessionRun(sessionId: string, intent: string): Promise<string> {
    const agent = this.agentKey();
    const r = await this.engine.exec<any>("coordination_write", "set_intent", { intent: intent.slice(0, 2000) }, { runKey: agent ? `new:${agent}` : "new" });
    const runKey = r?.run_context?.run_key;
    if (typeof runKey !== "string" || !runKey) throw new Error("Native did not mint a run for the session");
    await this.updateSession(sessionId, { runKey }, "keep the Native run this session claims files under");
    return runKey;
  }

  /** Claim a file for a run. Refused when another run holds it; claiming again what the run holds is a no-op. */
  async claimFile(fileId: string, runKey: string): Promise<ClaimResult> {
    try {
      const r = await this.engine.exec<any>("coordination_write", "start_work.claim", { record_id: fileId }, { runKey });
      return { held: true, changed: r?.changed !== false };
    } catch (e: any) {
      const msg = String(e?.message ?? e);
      if (!/already claimed/.test(msg)) throw e;
      return { held: false, holderRunKey: RUN_IN_MESSAGE.exec(msg)?.[1] };
    }
  }

  /**
   * Release a file. With `expectedHolder`, another run of the desk's account
   * takes the claim back from that holder (same-account takeover); without it,
   * only the holding run itself can release.
   */
  async releaseFile(fileId: string, runKey: string, expectedHolder?: string): Promise<ReleaseResult> {
    try {
      const args: Record<string, unknown> = { record_id: fileId };
      if (expectedHolder) args.expected_holder_run_key = expectedHolder;
      await this.engine.exec("coordination_write", "start_work.release", args, { runKey });
      return { released: true };
    } catch (e: any) {
      const msg = String(e?.message ?? e);
      if (/is not claimed/.test(msg)) return { released: false, free: true };
      if (/claimed by|holder changed|expected_holder_run_key/.test(msg)) return { released: false, free: false, holderRunKey: RUN_IN_MESSAGE.exec(msg)?.[1] };
      throw e;
    }
  }

  /** Who holds a file now, read from Native without writing. */
  async fileHolder(fileId: string): Promise<{ claimed: boolean; runKey?: string }> {
    const r = await this.engine.exec<any>("coordination_read", "start_work.preview", { record_id: fileId });
    return { claimed: !!r?.claimed, runKey: r?.held_by_run_key ?? r?.work_state?.target?.run_key ?? undefined };
  }

  /** Every claimed file record with its holding run, from Native's work state (50 records a call). */
  async fileHolders(): Promise<Array<{ file: FileRow; runKey: string }>> {
    const g = await this.load();
    const out: Array<{ file: FileRow; runKey: string }> = [];
    for (let offset = 0; ; offset += 50) {
      const r = await this.engine.exec<any>("records_read", "query_record", {
        steps: [{ step: "filter", types: ["Document"], kinds: ["note"], facets: [{ key: F + "role", eq: "file" }] }],
        include_coordination: true,
        limit: 50,
        offset,
      });
      const recs: any[] = r?.records ?? [];
      for (const rec of recs) {
        const runKey = rec?.work_state?.state === "claimed" ? rec.work_state.target?.run_key : undefined;
        const f = g.recs.get(rec?.id);
        if (runKey && f?.role === "file") out.push({ file: this.toFile(f), runKey });
      }
      if (!r?.has_more || !recs.length) break;
    }
    return out;
  }
}

// ---------------------------------------------------------------- --- claims --- rows

export interface FileRow {
  id: string;
  projectId: string;
  /** Relative to the top folder of the project's repository, with forward slashes. */
  path: string;
  createdAt: string;
}

export type ClaimResult = { held: true; changed: boolean } | { held: false; holderRunKey?: string };
export type ReleaseResult = { released: true } | { released: false; free: boolean; holderRunKey?: string };

/** A run key in an engine message: handle-disambiguator-run_id. */
const RUN_IN_MESSAGE = /claimed by run ([a-z]+-[a-z]+-[0-9a-z]{6})\b/;
