/**
 * File claims through Native's own claim protocol.
 *
 * Before a session edits a file (PreToolUse for Edit, Write, MultiEdit and
 * NotebookEdit), the desk claims that file's record in Native under the
 * session's own run (`start_work`). Native refuses a second session's claim:
 * the desk denies that edit and shows the clash. Claims never expire, so the
 * desk gives a file back when the task it was claimed for is reported done or
 * dropped, when the session is done, and at start for sessions that finished
 * while it was down. A file given back goes straight to the session that has
 * waited longest for it. Sessions that wait on each other in a circle would
 * wait forever, so the desk breaks the circle by handing one file over.
 *
 * Native decides who holds a file. This module keeps a cache of the holders
 * (the desk is the only process that claims for its sessions), rebuilt from
 * Native at start, and the clash state, which is live and never stored.
 */
import { readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { ActionError } from "./actions.ts";
import type { DeskRepo, ItemRow, SessionRow } from "./native/repo.ts";
import { ROOT } from "./paths.ts";
import type { LiveStore } from "./state.ts";
import type { ClashDTO, HeldFileDTO } from "./types.ts";

// ---------------------------------------------------------------- path keys

/** `p` with symlinks resolved, for a path that may not exist yet. */
export function realPath(p: string): string {
  const abs = resolve(p);
  const rest: string[] = [];
  for (let head = abs; ; ) {
    try {
      return join(realpathSync(head), ...rest);
    } catch {
      const up = dirname(head);
      if (up === head) return abs;
      rest.unshift(basename(head));
      head = up;
    }
  }
}

export interface RepoInfo {
  /** Top folder of the working tree (a worktree's own folder for a worktree). */
  top: string;
  /** The repository's shared git folder: the same for every worktree of one repository. */
  common: string;
}

/** The git working tree that contains `dir` (which need not exist), and the repository it belongs to. */
export function findRepo(dir: string): RepoInfo | null {
  for (let d = resolve(dir); ; d = dirname(d)) {
    const dotGit = join(d, ".git");
    try {
      const st = statSync(dotGit);
      if (st.isDirectory()) return { top: d, common: realPath(dotGit) };
      // A worktree: ".git" is a file pointing at .git/worktrees/<name>, whose
      // "commondir" points back at the shared .git folder.
      const m = /^gitdir:\s*(.+)$/m.exec(readFileSync(dotGit, "utf8"));
      if (m) {
        const gitdir = resolve(d, m[1]!.trim());
        let common = gitdir;
        try {
          common = resolve(gitdir, readFileSync(join(gitdir, "commondir"), "utf8").trim());
        } catch {
          // A submodule or a plain gitdir link: its own repository.
        }
        return { top: d, common: realPath(common) };
      }
    } catch {
      // No .git here; look further up.
    }
    if (dirname(d) === d) return null;
  }
}

function under(top: string, abs: string): string | null {
  const rel = relative(top, abs);
  if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null;
  const parts = rel.split(sep);
  if (parts[0] === ".git") return null;
  return parts.join("/");
}

/**
 * What a session's edit claims: the file's path relative to the top folder of
 * the working tree it is in, when that working tree belongs to the project's
 * repository. The same file in two worktrees of one repository gives the same
 * path. Null for a file outside the project's repository (for a project that is
 * not a git repository: outside the project folder), which is never claimed.
 */
export function claimPath(file: string, opts: { cwd?: string; projectPath: string }): string | null {
  if (!file) return null;
  const project = realPath(opts.projectPath);
  const abs = realPath(isAbsolute(file) ? file : resolve(opts.cwd ?? project, file));
  const projectRepo = findRepo(project);
  if (!projectRepo) return under(project, abs);
  const fileRepo = findRepo(dirname(abs));
  if (!fileRepo || fileRepo.common !== projectRepo.common) return null;
  return under(fileRepo.top, abs);
}

// ---------------------------------------------------------------- texts

export function refusalReason(path: string, who: string): string {
  return (
    `${path} is being edited by ${who}. Native refused this edit so the two sessions do not overwrite each other. ` +
    `Leave ${path} alone: do not get around this with shell commands or by writing the file another way. ` +
    `Do your other tasks first. Finish the task you are on and report it done with desk_task: a task reported done gives back the files it used, so no one waits on you. ` +
    `The desk will tell you when ${path} is yours. If you cannot go on without it, call desk_ask.`
  );
}

export const freeNow = (path: string) => `${path} is free now and is yours: you can edit it.`;

export const handedAway = (path: string, to: string) =>
  `${path} was handed to "${to}" so the two of you don't wait on each other. You'll be told when it is free again.`;

// ---------------------------------------------------------------- wait cycles

/** One session waiting for a file that another session holds. */
export interface WaitEdge {
  waiter: string;
  fileId: string;
  holder: string;
  /** When the waiter was first refused the file (ISO time). */
  since: string;
}

/**
 * A chain of waits from `start` back to itself: `start` waits for a file B
 * holds, B waits for one C holds, and so on, until a holder is `start`. Null
 * when there is none. A session can wait for several files.
 */
export function findWaitCycle(start: string, edges: WaitEdge[]): WaitEdge[] | null {
  const from = new Map<string, WaitEdge[]>();
  for (const e of edges) if (e.waiter !== e.holder) from.set(e.waiter, [...(from.get(e.waiter) ?? []), e]);
  const seen = new Set([start]);
  const chain: WaitEdge[] = [];
  const walk = (at: string): boolean => {
    for (const e of from.get(at) ?? []) {
      chain.push(e);
      if (e.holder === start) return true;
      if (!seen.has(e.holder)) {
        seen.add(e.holder);
        if (walk(e.holder)) return true;
      }
      chain.pop();
    }
    return false;
  };
  return walk(start) ? chain : null;
}

/** The wait in a cycle to end: the one whose waiter has waited longest (the first of a tie). */
export function longestWait(cycle: WaitEdge[]): WaitEdge {
  return cycle.reduce((a, b) => (b.since < a.since ? b : a));
}

// ---------------------------------------------------------------- claims

/** Runs tasks one at a time per key. */
class KeyedLock {
  private tails = new Map<string, Promise<unknown>>();

  run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.tails.get(key) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    const tail = next.catch(() => undefined);
    this.tails.set(key, tail);
    void tail.then(() => {
      if (this.tails.get(key) === tail) this.tails.delete(key);
    });
    return next;
  }
}

/** How long an edit waits for Native before it is allowed anyway (the hook times out at 5 s). */
const CLAIM_BUDGET_MS = 2_500;

export type EditVerdict = { allow: true } | { allow: false; reason: string };

interface Held {
  runKey: string;
  /** The desk session of that run, when there is one. */
  sessionId?: string;
  projectId: string;
  path: string;
  /**
   * The session's task in progress when it claimed the file (for a file handed
   * to it: when it was refused the file): the file goes back when that task is
   * reported done or dropped. Editing the file again under another task does not
   * change it. None after a desk restart, or when no task was in progress; then
   * any task reported done gives it back, and the next edit records a task.
   */
  taskId?: string;
}

function projectDir(path: string): string {
  return isAbsolute(path) ? path : resolve(ROOT, path);
}

/** Finished, closed, stopped, merged or ended: it holds nothing any more. */
function isDone(s: SessionRow): boolean {
  return !!s.finishedAt || s.lifecycle === "completed" || s.lifecycle === "closed" || ["stopped", "ended", "merged"].includes(s.deskState ?? "");
}

/** The planned task a session is on: in progress, the most recently updated if there are several. */
function currentTask(items: ItemRow[]): ItemRow | undefined {
  return items.filter((i) => i.origin === "asked" && i.lifecycle === "in_progress").sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
}

const waitKey = (sessionId: string, fileId: string) => `${sessionId}\n${fileId}`;

/** At most this many waits are ended per check; each one breaks a cycle. */
const MAX_CYCLE_BREAKS = 5;

type FileAt = { projectId: string; path: string };

export class FileClaims {
  /** File record id → the run holding it in Native. A cache: Native decides. */
  private held = new Map<string, Held>();
  /** Session and file → the task it was on when it was refused that file; it holds the file for that task once it gets it. Live only. */
  private waitTask = new Map<string, string | undefined>();
  private lock = new KeyedLock();
  private recovered?: Promise<void>;
  /** Hand a session its queued messages (actions.deliverPending). */
  deliver?: (sessionId: string) => void;
  /** What a session's card or page shows changed. */
  onChange?: (sessionId: string) => void;

  constructor(
    private readonly repo: DeskRepo,
    private readonly live: LiveStore,
    private readonly log: (s: string) => void = () => {},
    private readonly budgetMs = CLAIM_BUDGET_MS,
  ) {}

  /** Files a session holds, for its page. */
  heldBy(sessionId: string): HeldFileDTO[] {
    return [...this.held]
      .filter(([, h]) => h.sessionId === sessionId)
      .map(([fileId, h]) => ({ fileId, path: h.path }))
      .sort((a, b) => a.path.localeCompare(b.path));
  }

  /**
   * PreToolUse for an edit: claim the file for the session in Native, or say
   * why not. Fails open: a slow or failing engine never blocks an edit.
   */
  async checkEdit(s: SessionRow, file: string, cwd?: string): Promise<EditVerdict> {
    const ctx = { late: false };
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<EditVerdict>((res) => {
      timer = setTimeout(() => {
        ctx.late = true;
        this.log(`claims: Native did not answer within ${this.budgetMs} ms for ${file}; the edit goes ahead`);
        res({ allow: true });
      }, this.budgetMs);
    });
    const work = this.claimForEdit(s, file, cwd, ctx).catch((e): EditVerdict => {
      this.log(`claims: could not claim ${file} for "${s.title}": ${e?.message ?? e}; the edit goes ahead`);
      return { allow: true };
    });
    try {
      return await Promise.race([work, late]);
    } finally {
      clearTimeout(timer);
    }
  }

  private async claimForEdit(s: SessionRow, file: string, cwd: string | undefined, ctx: { late: boolean }): Promise<EditVerdict> {
    if (s.sample || s.place === "cloud" || s.lifecycle === "closed") return { allow: true };
    const project = await this.repo.getProject(s.projectId);
    if (!project || project.source === "sample") return { allow: true };
    const path = claimPath(file, { cwd: cwd ?? s.cwd, projectPath: projectDir(project.path) });
    if (!path) return { allow: true };
    const out = await this.lock.run(`${project.id}\n${path}`, async (): Promise<{ verdict: EditVerdict; fileId: string }> => {
      const items = this.repo.listItems(s.id).catch((): ItemRow[] => []);
      const runKey = await this.runFor(s);
      const f = await this.repo.ensureFile(project.id, path);
      const r = await this.repo.claimFile(f.id, runKey);
      const task = currentTask(await items);
      if (r.held) {
        const before = this.held.get(f.id);
        // A file the session holds already stays with the task it was claimed for:
        // sessions often edit it again while another task is in progress.
        const taskId = (before?.runKey === runKey ? before.taskId : undefined) ?? task?.id;
        this.held.set(f.id, { runKey, sessionId: s.id, projectId: project.id, path, taskId });
        this.waitTask.delete(waitKey(s.id, f.id));
        this.dropClash(s.id, f.id);
        if (before?.runKey !== runKey) {
          this.onChange?.(s.id);
          if (before?.sessionId) this.onChange?.(before.sessionId);
        }
        return { verdict: { allow: true }, fileId: f.id };
      }
      const holderRun = r.holderRunKey ?? (await this.repo.fileHolder(f.id)).runKey;
      const holder = holderRun ? await this.sessionOfRun(holderRun) : undefined;
      const known = this.held.get(f.id);
      if (holderRun)
        this.held.set(f.id, { runKey: holderRun, sessionId: holder?.id, projectId: project.id, path, taskId: known?.runKey === holderRun ? known.taskId : undefined });
      const holderTask = holder ? currentTask(await this.repo.listItems(holder.id))?.title : undefined;
      const holderTitle = holder?.title ?? (holderRun ? `another Native run (${holderRun})` : "someone else in Native");
      const who = holder ? `another session on this desk, "${holder.title}"${holderTask ? `, working on "${holderTask}"` : ""}` : holderTitle;
      this.log(`claims: Native refused ${path} to "${s.title}": ${holderTitle} holds it`);
      // An edit that already went ahead (Native answered too late) waits for nothing.
      if (!ctx.late) {
        this.addClash(s.id, { fileId: f.id, path, holderId: holder?.id, holderTitle, since: new Date().toISOString() });
        this.waitTask.set(waitKey(s.id, f.id), task?.id);
      }
      return { verdict: { allow: false, reason: refusalReason(path, who) }, fileId: f.id };
    });
    if (out.verdict.allow || ctx.late) return out.verdict;
    // This wait may close a circle of sessions waiting on each other: break it.
    await this.breakCycles(s.id, { sessionId: s.id, fileId: out.fileId });
    // The wait ended was this one: the file is this session's now.
    if (this.held.get(out.fileId)?.sessionId === s.id) return { allow: true };
    return out.verdict;
  }

  /** The session's own Native run, minted the first time it claims a file. */
  private async runFor(s: SessionRow): Promise<string> {
    if (s.runKey) return s.runKey;
    return this.lock.run(`run\n${s.id}`, async () => {
      const fresh = await this.repo.getSession(s.id);
      if (fresh?.runKey) return fresh.runKey;
      const project = await this.repo.getProject(s.projectId);
      return this.repo.mintSessionRun(s.id, `Agent desk session "${s.title}"${project ? ` in ${project.name}` : ""}: claims each file before it edits it.`);
    });
  }

  private async sessionOfRun(runKey: string): Promise<SessionRow | undefined> {
    return (await this.repo.listSessions()).find((x) => x.runKey === runKey);
  }

  // ------------------------------------------------------------ clash state (live)

  private addClash(sessionId: string, c: ClashDTO) {
    this.live.update(sessionId, (l) => {
      const list = l.clashes ?? [];
      const i = list.findIndex((x) => x.fileId === c.fileId);
      if (i >= 0) list[i] = { ...c, since: list[i]!.since };
      else list.push(c);
      l.clashes = list;
    });
  }

  /** Clear one clash, or all of a session's clashes. Quiet when there is none. */
  private dropClash(sessionId: string, fileId?: string) {
    if (!this.live.peek(sessionId)?.clashes?.some((c) => !fileId || c.fileId === fileId)) return;
    this.live.update(sessionId, (l) => {
      const left = fileId ? (l.clashes ?? []).filter((c) => c.fileId !== fileId) : [];
      l.clashes = left.length ? left : undefined;
    });
  }

  /** Forget everything a session waits for. */
  private dropWaits(sessionId: string) {
    this.dropClash(sessionId);
    for (const k of [...this.waitTask.keys()]) if (k.startsWith(`${sessionId}\n`)) this.waitTask.delete(k);
  }

  private waitersFor(fileId: string): string[] {
    return this.live.ids().filter((id) => this.live.peek(id)?.clashes?.some((c) => c.fileId === fileId));
  }

  /** Sessions waiting for the file, the one that has waited longest first. */
  private queueFor(fileId: string): string[] {
    const since = (id: string) => this.live.peek(id)?.clashes?.find((c) => c.fileId === fileId)?.since ?? "";
    return this.waitersFor(fileId).sort((a, b) => since(a).localeCompare(since(b)));
  }

  /** The session, while it can still wait for a file. One that is done, stopped or gone waits for nothing: a message would only resume it. */
  private async stillWaiting(id: string): Promise<SessionRow | undefined> {
    const w = await this.repo.getSession(id);
    if (w && !isDone(w) && !this.live.peek(id)?.ended) return w;
    this.dropWaits(id);
    return undefined;
  }

  // ------------------------------------------------------------ handing a file over

  /**
   * Inside the file's lock, once `w` holds the file in Native: the cache
   * follows, `w` stops waiting for it and holds it for the task it was on when
   * it was refused, and anyone else still waiting now waits for `w`.
   */
  private given(fileId: string, f: FileAt, w: SessionRow, runKey: string, from: string | undefined) {
    const k = waitKey(w.id, fileId);
    this.held.set(fileId, { runKey, sessionId: w.id, projectId: f.projectId, path: f.path, taskId: this.waitTask.get(k) });
    this.waitTask.delete(k);
    this.dropClash(w.id, fileId);
    for (const id of this.waitersFor(fileId))
      this.live.update(id, (l) => (l.clashes = l.clashes?.map((x) => (x.fileId === fileId ? { ...x, holderId: w.id, holderTitle: w.title } : x))));
    if (from && from !== w.id) this.onChange?.(from);
    this.onChange?.(w.id);
  }

  private async tellFree(w: SessionRow, path: string) {
    await this.repo.queueMessage(w.id, freeNow(path));
    this.log(`claims: told "${w.title}" that ${path} is free now and is theirs`);
    this.deliver?.(w.id);
  }

  /**
   * Inside the file's lock: claim the file in Native for `w`, first taking it
   * from the run `fromRun` when one holds it (a same-account takeover).
   * False when Native refuses: the file changed hands meanwhile.
   */
  private async handTo(fileId: string, f: FileAt, w: SessionRow, from?: { runKey: string; sessionId?: string }): Promise<boolean> {
    const runKey = await this.runFor(w);
    if (from && from.runKey !== runKey) {
      const r = await this.repo.releaseFile(fileId, runKey, from.runKey);
      if (!r.released && !r.free) {
        this.log(`claims: could not hand ${f.path} to "${w.title}": it changed hands in Native`);
        return false;
      }
    }
    const c = await this.repo.claimFile(fileId, runKey);
    if (!c.held) {
      this.log(`claims: could not hand ${f.path} to "${w.title}": another run took it first`);
      return false;
    }
    this.given(fileId, f, w, runKey, from?.sessionId);
    return true;
  }

  /** Inside the file's lock, once it is free: the session that has waited longest gets it and is told. The others keep waiting, now for that session. */
  private async handToWaiter(fileId: string, f: FileAt): Promise<string | undefined> {
    for (const id of this.queueFor(fileId)) {
      const w = await this.stillWaiting(id);
      if (!w) continue;
      if (!(await this.handTo(fileId, f, w))) return undefined;
      await this.tellFree(w, f.path);
      return w.id;
    }
    return undefined;
  }

  // ------------------------------------------------------------ wait cycles

  /** Every desk session waiting for a file another desk session holds, from the live clashes. */
  private waits(): WaitEdge[] {
    const out: WaitEdge[] = [];
    for (const id of this.live.ids()) {
      const l = this.live.peek(id);
      if (!l?.clashes || l.ended) continue;
      for (const c of l.clashes) {
        const holder = this.held.get(c.fileId)?.sessionId;
        if (holder && holder !== id) out.push({ waiter: id, fileId: c.fileId, holder, since: c.since });
      }
    }
    return out;
  }

  /**
   * Claims never expire, so sessions that wait on each other in a circle wait
   * forever. Follow the waits from `start`; when they come back to it, hand the
   * file whose waiter has waited longest from its holder to that waiter, and
   * look again. `quiet` is the edit being decided now, which needs no message.
   * Never throws.
   */
  private async breakCycles(start: string, quiet?: { sessionId: string; fileId: string }): Promise<void> {
    try {
      for (let i = 0; i < MAX_CYCLE_BREAKS; i++) {
        const cycle = findWaitCycle(start, this.waits());
        if (!cycle) return;
        if (!(await this.breakAt(longestWait(cycle), quiet))) return;
      }
    } catch (e: any) {
      this.log(`claims: breaking a wait cycle failed: ${e?.message ?? e}`);
    }
  }

  /** Hand the file of one wait from its holder to its waiter. False when nothing could change. */
  private async breakAt(e: WaitEdge, quiet?: { sessionId: string; fileId: string }): Promise<boolean> {
    const at = this.held.get(e.fileId);
    if (!at) return false;
    return this.lock.run(`${at.projectId}\n${at.path}`, async () => {
      const h = this.held.get(e.fileId);
      if (!h || h.sessionId !== e.holder) return true; // changed hands meanwhile: look again
      const w = await this.stillWaiting(e.waiter);
      if (!w) return true;
      const prev = await this.repo.getSession(e.holder);
      if (!(await this.handTo(e.fileId, h, w, h))) return false;
      this.log(`claims: broke a wait cycle: handed ${h.path} from "${prev?.title ?? h.runKey}" to "${w.title}", who waited longest`);
      if (!(quiet?.sessionId === w.id && quiet.fileId === e.fileId)) await this.tellFree(w, h.path);
      if (prev && !isDone(prev)) {
        // The previous holder now waits for the file, like any other session refused it.
        this.addClash(prev.id, { fileId: e.fileId, path: h.path, holderId: w.id, holderTitle: w.title, since: new Date().toISOString() });
        this.waitTask.set(waitKey(prev.id, e.fileId), h.taskId);
        await this.repo.queueMessage(prev.id, handedAway(h.path, w.title));
        this.log(`claims: told "${prev.title}" that ${h.path} was handed to "${w.title}"`);
        this.deliver?.(prev.id);
      }
      return true;
    });
  }

  // ------------------------------------------------------------ release

  /** The session is done (finished, stopped, closed, merged or ended): give back every file it holds. Never throws. */
  async releaseAll(sessionId: string, why: string): Promise<void> {
    try {
      this.dropWaits(sessionId);
      await this.releaseWhere(sessionId, () => true, why);
    } catch (e: any) {
      this.log(`claims: giving back the files of ${sessionId} failed: ${e?.message ?? e}`);
    }
  }

  /**
   * The session reported a task done or dropped: give back the files claimed
   * under that task, and those claimed under no known task. Never throws.
   */
  async releaseTask(sessionId: string, task: { id: string; title: string }, status: "done" | "dropped"): Promise<void> {
    try {
      await this.releaseWhere(sessionId, (h) => !h.taskId || h.taskId === task.id, `the session reported "${task.title}" ${status}`);
    } catch (e: any) {
      this.log(`claims: giving back the files of ${sessionId} for "${task.title}" failed: ${e?.message ?? e}`);
    }
  }

  private async releaseWhere(sessionId: string, pick: (h: Held) => boolean, why: string): Promise<void> {
    await this.recovered?.catch(() => undefined);
    const s = await this.repo.getSession(sessionId);
    if (!s?.runKey) return;
    for (const [fileId, h] of [...this.held]) {
      if (h.runKey !== s.runKey || !pick(h)) continue;
      const to = await this.release(fileId, h, why);
      // The session given the file may now be in a circle of waits.
      if (to) await this.breakCycles(to);
    }
  }

  /** Give a file back in Native and hand it to the session that has waited longest for it. Returns that session. */
  private release(fileId: string, h: Held, why: string): Promise<string | undefined> {
    return this.lock.run(`${h.projectId}\n${h.path}`, async () => {
      const cur = this.held.get(fileId);
      if (cur && cur.runKey !== h.runKey) return undefined; // handed over meanwhile
      const r = await this.repo.releaseFile(fileId, h.runKey);
      if (!r.released && !r.free) {
        if (r.holderRunKey) this.held.set(fileId, { ...h, runKey: r.holderRunKey, sessionId: (await this.sessionOfRun(r.holderRunKey))?.id, taskId: undefined });
        return undefined;
      }
      this.held.delete(fileId);
      this.log(`claims: released ${h.path}: ${why}`);
      if (h.sessionId) this.onChange?.(h.sessionId);
      return this.handToWaiter(fileId, h);
    });
  }

  // ------------------------------------------------------------ Let it edit

  /**
   * The person hands a file to a session that waits for it: a same-account
   * takeover in Native (release with the holder's run as expected holder, then
   * claim under the waiting session's run), and the session is told it is free.
   */
  async letEdit(sessionId: string, fileId: string): Promise<{ ok: true; path: string }> {
    const s = await this.repo.getSession(sessionId);
    if (!s) throw new ActionError("No such session.", 404);
    if (s.lifecycle === "closed") throw new ActionError("This session is closed.");
    const f = await this.repo.getFile(fileId);
    if (!f) throw new ActionError("No such file.", 404);
    return this.lock.run(`${f.projectId}\n${f.path}`, async () => {
      const runKey = await this.runFor(s);
      const now = await this.repo.fileHolder(f.id);
      if (now.claimed && now.runKey !== runKey) {
        if (!now.runKey) throw new ActionError("Someone outside this desk holds the file in Native, so it cannot be handed over from here.", 409);
        const r = await this.repo.releaseFile(f.id, runKey, now.runKey);
        if (!r.released && !r.free) throw new ActionError("The file changed hands meanwhile. Try again.", 409);
      }
      const c = await this.repo.claimFile(f.id, runKey);
      if (!c.held) throw new ActionError("Another session took the file first. Try again.", 409);
      this.given(f.id, f, s, runKey, this.held.get(f.id)?.sessionId);
      this.log(`claims: the person let "${s.title}" edit ${f.path}${now.runKey && now.runKey !== runKey ? ` (taken over from ${now.runKey})` : ""}`);
      await this.repo.queueMessage(s.id, freeNow(f.path));
      this.deliver?.(s.id);
      return { ok: true as const, path: f.path };
    });
  }

  // ------------------------------------------------------------ start

  /** At desk start: read who holds what from Native (the task of each claim is unknown now), and give back files held by sessions that are done. */
  recover(): Promise<void> {
    this.recovered = (async () => {
      const [holders, sessions] = await Promise.all([this.repo.fileHolders(), this.repo.listSessions()]);
      const byRun = new Map(sessions.filter((s) => s.runKey).map((s) => [s.runKey!, s]));
      for (const { file, runKey } of holders)
        if (!this.held.has(file.id)) this.held.set(file.id, { runKey, sessionId: byRun.get(runKey)?.id, projectId: file.projectId, path: file.path });
      let released = 0;
      for (const [fileId, h] of [...this.held]) {
        const s = byRun.get(h.runKey);
        if (!s || !isDone(s)) continue;
        await this.release(fileId, h, `"${s.title}" was done before the desk started`);
        released++;
      }
      if (holders.length) this.log(`claims: ${holders.length} file claim${holders.length === 1 ? "" : "s"} in Native at start; gave back ${released} held by sessions that are done`);
    })();
    this.recovered.catch((e) => this.log(`claims: reading claims at start failed: ${e?.message ?? e}`));
    return this.recovered;
  }
}
