/**
 * Recall: what `desk_recall` (and `working_now` in `desk_begin`) tell a session
 * about earlier and parallel work.
 *
 * Pure shaping over the repo's typed rows, so it can be tested without the
 * engine. Finding the records is the repo's job: it asks Native's own
 * full-text search (see the recall block in native/repo.ts) and hands the hits
 * and rows to the functions here.
 */
import type { DecisionRow, GoalRow, ItemRow, NoteRow, SessionRow } from "./native/repo.ts";

/** At most this many matches come back. */
export const MATCH_LIMIT = 8;
/** Excerpts are cut to this many characters. */
export const EXCERPT_MAX = 240;
/** At most this many words of a query are searched for. */
const TERM_LIMIT = 6;
const WORKING_LIMIT = 8;
const FILES_PER_SESSION = 12;
const FILES_PER_MATCH = 8;
const TOUCHES_PER_FILE = 6;

// Native's search ANDs every word it is given, so "what did we decide about the
// toggle" would match nothing. These words are dropped before searching.
const STOPWORDS = new Set(
  (
    "a about after again all also am an and any are as at be been before but by can could did do does doing done " +
    "for from had has have how i if in into is it its just me my no not of on or our out over same should so some " +
    "than that the their them then there these they this those to too us was we were what when where which while " +
    "who why will with would you your"
  ).split(" "),
);

// ---------------------------------------------------------------- text

/** The words of a plain-words query worth searching for, lowercased, in order, without repeats. */
export function searchTerms(query: string): string[] {
  const words = query.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const kept = words.filter((w) => w.length > 1 && !STOPWORDS.has(w));
  return [...new Set(kept.length ? kept : words)].slice(0, TERM_LIMIT);
}

/** One line of at most `max` characters, cut at a word. */
export function excerpt(text: string | null | undefined, max = EXCERPT_MAX): string {
  const t = String(text ?? "").replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return (space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,.;:]+$/, "") + "…";
}

/** Native marks matched words in a snippet with [brackets]; drop the marks. */
export function cleanSnippet(snippet: string): string {
  return snippet.replace(/\[([^[\]\n]*)\]/g, "$1").replace(/\s+/g, " ").trim();
}

/** Minutes are enough: 2026-11-29T10:12Z. */
export function when(iso: string | null | undefined): string {
  const t = String(iso ?? "");
  return /^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(t) ? `${t.slice(0, 16)}Z` : t;
}

function sentences(...parts: Array<string | null | undefined>): string {
  return parts
    .map((p) => String(p ?? "").trim())
    .filter(Boolean)
    .map((p) => (/[.!?…:]$/.test(p) ? p : `${p}.`))
    .join(" ");
}

// ---------------------------------------------------------------- ranking

/** One hit from one call to Native's search. Lower score is better, as Native ranks. */
export interface SearchHit {
  id: string;
  score: number;
  snippet?: string;
  /** A near miss Native offered (a name prefix or a mid-word name match), not a full-text hit. */
  weak?: boolean;
}

export interface RankedHit {
  id: string;
  /** How many of the query's words this record matched. */
  terms: number;
  score: number;
  weak: boolean;
  snippet?: string;
}

/**
 * Merge the search passes (one with every word, then one per word when that
 * found too little): records that match more of the words first, full-text
 * hits before near misses, then Native's own score.
 */
export function rankHits(passes: Array<{ terms: string[]; hits: SearchHit[] }>): RankedHit[] {
  const by = new Map<string, { terms: Set<string>; score: number; weak: boolean; snippet?: string }>();
  for (const pass of passes)
    for (const h of pass.hits) {
      const e = by.get(h.id) ?? { terms: new Set<string>(), score: Number.POSITIVE_INFINITY, weak: true };
      for (const t of pass.terms) e.terms.add(t);
      if (!h.weak) e.weak = false;
      e.score = Math.min(e.score, Number.isFinite(h.score) ? h.score : 0);
      if (!e.snippet && h.snippet) e.snippet = h.snippet;
      by.set(h.id, e);
    }
  return [...by.entries()]
    .map(([id, e]) => ({ id, terms: e.terms.size, score: e.score, weak: e.weak, snippet: e.snippet }))
    .sort((a, b) => b.terms - a.terms || Number(a.weak) - Number(b.weak) || a.score - b.score || a.id.localeCompare(b.id));
}

// ---------------------------------------------------------------- status words

export function sessionStatus(s: SessionRow): string {
  if (s.lifecycle === "closed") return "closed";
  if (s.deskState === "merged") return "merged";
  if (s.finishedAt || s.lifecycle === "completed") return "finished";
  if (s.deskState === "stopped") return "stopped";
  if (s.deskState === "ended") return "ended";
  if (s.lifecycle === "blocked") return "waiting on an answer";
  return "in progress";
}

/** Still at work: not finished, closed, merged, stopped or ended. */
export function isWorkingNow(s: SessionRow): boolean {
  return !s.sample && ["in progress", "waiting on an answer"].includes(sessionStatus(s));
}

export function itemStatus(i: ItemRow): string {
  if (i.origin === "found" && i.fixed) return "fixed";
  switch (i.lifecycle) {
    case "open":
      return i.origin === "asked" ? "planned" : i.origin === "found" ? "parked" : "suggested";
    case "in_progress":
      return i.origin === "asked" ? "in progress" : "started";
    case "blocked":
      return "waiting on an answer";
    case "completed":
      return "done";
    case "closed":
      return "dropped";
  }
  return String(i.lifecycle);
}

// ---------------------------------------------------------------- matches

export type MatchKind = "decision" | "note" | "change" | "found" | "parked" | "suggested" | "goal";

export interface RecallMatch {
  kind: MatchKind;
  title: string;
  /** The session it came from, if any. */
  session?: string;
  /** Another project's name, when the scope is every project. */
  project?: string;
  excerpt: string;
  when: string;
  status: string;
  /** Changes and found items: the files they touched. */
  files?: string[];
}

interface MatchContext {
  session?: string;
  project?: string;
}

function match(kind: MatchKind, title: string, ctx: MatchContext, rest: { excerpt: string; when: string; status: string; files?: string[] }): RecallMatch {
  return {
    kind,
    title: excerpt(title, 160),
    ...(ctx.session ? { session: ctx.session } : {}),
    ...(ctx.project ? { project: ctx.project } : {}),
    excerpt: excerpt(rest.excerpt),
    when: when(rest.when),
    status: rest.status,
    ...(rest.files?.length ? { files: rest.files.slice(0, FILES_PER_MATCH) } : {}),
  };
}

export function decisionMatch(d: DecisionRow, ctx: MatchContext & { context?: string }): RecallMatch {
  return match("decision", d.question ?? d.title, ctx, {
    excerpt: sentences(`Answer: ${d.answer}`, ctx.context && `Context: ${ctx.context}`),
    when: d.createdAt,
    status: "decided",
  });
}

const NOTE_STATUS = { all: "note for every project", project: "note for the project", session: "note for one session" } as const;

export function noteMatch(n: NoteRow, ctx: MatchContext & { snippet?: string }): RecallMatch {
  // A long note is shown around the words that matched, as Native cut it.
  const snippet = ctx.snippet ? cleanSnippet(ctx.snippet) : "";
  const text = n.body.length > EXCERPT_MAX && snippet ? (snippet.startsWith("…") ? snippet : `… ${snippet}`) : n.body;
  return match("note", n.title, ctx, { excerpt: text, when: n.updatedAt, status: NOTE_STATUS[n.scope] ?? "note" });
}

export function itemMatch(i: ItemRow, ctx: MatchContext): RecallMatch {
  const kind: MatchKind = i.origin === "asked" ? "change" : i.origin === "suggested" ? "suggested" : i.fixed ? "found" : "parked";
  const text =
    kind === "change"
      ? sentences(i.doing, i.approach, i.note) || sentences(i.description)
      : kind === "found"
        ? sentences(i.found, i.did && `Did: ${i.did}`)
        : sentences(i.goal, i.description) || sentences(i.found);
  return match(kind, i.title, ctx, { excerpt: text, when: i.updatedAt, status: itemStatus(i), files: i.files });
}

/** A session's goal, or the session itself when it never set one. */
export function goalMatch(s: SessionRow, goal: GoalRow | null, ctx: { project?: string }): RecallMatch {
  const met = goal?.checks.filter((c) => c.met).length ?? 0;
  return match("goal", goal?.sentence || s.title, { session: s.title, project: ctx.project }, {
    excerpt: sentences(s.summary ? `Summary: ${s.summary}` : `Task: ${s.task}`, goal?.checks.length ? `Checks met: ${met} of ${goal.checks.length}` : ""),
    when: s.finishedAt ?? goal?.updatedAt ?? s.updatedAt,
    status: sessionStatus(s),
  });
}

// ---------------------------------------------------------------- working now

export interface WorkingNow {
  session: string;
  goal?: string;
  /** The planned task it is on now. */
  task?: string;
  /** What it said it is building, in plain words. */
  doing?: string;
  /** Files its tasks reported so far, most recent first. */
  files: string[];
  /** Files this session holds a claim on in Native right now; absent when none. */
  holding?: string[];
}

function newestFirst<T extends { updatedAt: string }>(xs: T[]): T[] {
  return [...xs].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function workingNowEntry(s: SessionRow, goal: GoalRow | null, items: ItemRow[], holding: string[] = []): WorkingNow {
  const asked = newestFirst(items.filter((i) => i.origin === "asked"));
  const current = asked.find((i) => i.lifecycle === "in_progress") ?? asked.find((i) => i.lifecycle === "blocked");
  return {
    session: s.title,
    ...(goal?.sentence ? { goal: excerpt(goal.sentence, 200) } : {}),
    ...(current ? { task: current.title } : {}),
    ...(current?.doing ? { doing: excerpt(current.doing, 160) } : {}),
    files: [...new Set(newestFirst(items).flatMap((i) => i.files))].slice(0, FILES_PER_SESSION),
    ...(holding.length ? { holding: holding.slice(0, FILES_PER_SESSION) } : {}),
  };
}

/** Other sessions of the project still at work, most recently active first. */
export function workingNow(
  me: SessionRow,
  sessions: SessionRow[],
  detail: (s: SessionRow) => { goal: GoalRow | null; items: ItemRow[]; holding?: string[] },
): WorkingNow[] {
  return newestFirst(sessions.filter((s) => s.id !== me.id && s.projectId === me.projectId && isWorkingNow(s)))
    .slice(0, WORKING_LIMIT)
    .map((s) => {
      const d = detail(s);
      return workingNowEntry(s, d.goal, d.items, d.holding);
    });
}

// ---------------------------------------------------------------- files

export interface FileTouch {
  session: string;
  task: string;
  when: string;
  status: string;
  project?: string;
}

/** A path as the caller gave it, made relative to the project folder when it is inside it. */
export function relativePath(path: string, roots: Array<string | undefined>): string {
  let p = path.trim().replace(/\\/g, "/");
  for (const root of roots) {
    if (!root) continue;
    const r = root.replace(/\\/g, "/").replace(/\/+$/, "") + "/";
    if (p.startsWith(r)) {
      p = p.slice(r.length);
      break;
    }
  }
  return p.replace(/^(\.\/)+/, "");
}

/** Same file, allowing one side to be absolute or longer (a worktree path, say). */
export function samePath(a: string, b: string): boolean {
  const x = a.replace(/^(\.\/)+/, "");
  const y = b.replace(/^(\.\/)+/, "");
  return x === y || x.endsWith(`/${y}`) || y.endsWith(`/${x}`);
}

/** For each path asked about: which sessions and tasks touched it, newest first. */
export function fileHistory(
  paths: Array<{ key: string; path: string }>,
  touches: Array<{ files: string[]; session: string; task: string; updatedAt: string; status: string; project?: string }>,
): Record<string, FileTouch[]> {
  const out: Record<string, FileTouch[]> = {};
  for (const { key, path } of paths) {
    out[key] = newestFirst(touches.filter((t) => t.files.some((f) => samePath(f, path))))
      .slice(0, TOUCHES_PER_FILE)
      .map((t) => {
        const touch: FileTouch = { session: t.session, task: t.task, when: when(t.updatedAt), status: t.status };
        if (t.project) touch.project = t.project;
        return touch;
      });
  }
  return out;
}

// ---------------------------------------------------------------- the reply

export interface RecallResult {
  matches: RecallMatch[];
  working_now: WorkingNow[];
  files?: Record<string, FileTouch[]>;
  /** For each path asked about that another session holds a claim on: that session. */
  being_edited?: Record<string, string>;
  note?: string;
}

export const NOTHING_MATCHED = "Nothing on the desk matched those words. Try fewer or different words, or name the files in files.";
