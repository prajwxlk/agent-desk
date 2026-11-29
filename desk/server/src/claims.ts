/**
 * File claims through Native's own claim protocol.
 *
 * Before a session edits a file (PreToolUse for Edit, Write, MultiEdit and
 * NotebookEdit), the desk claims that file's record in Native under the
 * session's own run (`start_work`). Native refuses a second session's claim:
 * the desk denies that edit, shows the clash, and tells the waiting session
 * when the file is free. Claims never expire, so the desk gives them back when
 * a session is done, and at start for sessions that finished while it was down.
 *
 * Native decides who holds a file. This module keeps a cache of the holders
 * (the desk is the only process that claims for its sessions), rebuilt from
 * Native at start, and the clash state, which is live and never stored.
 */
import { readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { ActionError } from "./actions.ts";
import type { DeskRepo, SessionRow } from "./native/repo.ts";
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
    `Do your other tasks first and leave ${path} alone: do not get around this with shell commands or by writing the file another way. ` +
    `The desk will tell you when ${path} is free. If you cannot go on without it, call desk_ask.`
  );
}

export const freeNow = (path: string) => `${path} is free now. You can edit it.`;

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
}

function projectDir(path: string): string {
  return isAbsolute(path) ? path : resolve(ROOT, path);
}

/** Finished, closed, stopped, merged or ended: it holds nothing any more. */
function isDone(s: SessionRow): boolean {
  return !!s.finishedAt || s.lifecycle === "completed" || s.lifecycle === "closed" || ["stopped", "ended", "merged"].includes(s.deskState ?? "");
}

export class FileClaims {
  /** File record id → the run holding it in Native. A cache: Native decides. */
  private held = new Map<string, Held>();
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
    return this.lock.run(`${project.id}\n${path}`, async (): Promise<EditVerdict> => {
      const runKey = await this.runFor(s);
      const f = await this.repo.ensureFile(project.id, path);
      const r = await this.repo.claimFile(f.id, runKey);
      if (r.held) {
        const before = this.held.get(f.id);
        this.held.set(f.id, { runKey, sessionId: s.id, projectId: project.id, path });
        this.dropClash(s.id, f.id);
        if (before?.runKey !== runKey) {
          this.onChange?.(s.id);
          if (before?.sessionId) this.onChange?.(before.sessionId);
        }
        return { allow: true };
      }
      const holderRun = r.holderRunKey ?? (await this.repo.fileHolder(f.id)).runKey;
      const holder = holderRun ? await this.sessionOfRun(holderRun) : undefined;
      if (holderRun) this.held.set(f.id, { runKey: holderRun, sessionId: holder?.id, projectId: project.id, path });
      const task = holder ? (await this.repo.listItems(holder.id)).find((i) => i.origin === "asked" && i.lifecycle === "in_progress")?.title : undefined;
      const holderTitle = holder?.title ?? (holderRun ? `another Native run (${holderRun})` : "someone else in Native");
      const who = holder ? `another session on this desk, "${holder.title}"${task ? `, working on "${task}"` : ""}` : holderTitle;
      this.log(`claims: Native refused ${path} to "${s.title}": ${holderTitle} holds it`);
      // An edit that already went ahead (Native answered too late) waits for nothing.
      if (!ctx.late) this.addClash(s.id, { fileId: f.id, path, holderId: holder?.id, holderTitle, since: new Date().toISOString() });
      return { allow: false, reason: refusalReason(path, who) };
    });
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

  private waitersFor(fileId: string, except?: string): string[] {
    return this.live.ids().filter((id) => id !== except && this.live.peek(id)?.clashes?.some((c) => c.fileId === fileId));
  }

  /** The file is free: every session that was refused it is told so, once. */
  private async tellWaiters(fileId: string, path: string) {
    for (const id of this.waitersFor(fileId)) {
      this.dropClash(id, fileId);
      const w = await this.repo.getSession(id);
      // A session that is done, stopped or gone waits for nothing; a message would only resume it.
      if (!w || isDone(w) || this.live.peek(id)?.ended) continue;
      await this.repo.queueMessage(id, freeNow(path));
      this.log(`claims: told "${w.title}" that ${path} is free`);
      this.deliver?.(id);
    }
  }

  // ------------------------------------------------------------ release

  /** The session is done (finished, stopped, closed, merged or ended): give back every file it holds. Never throws. */
  async releaseAll(sessionId: string, why: string): Promise<void> {
    try {
      this.dropClash(sessionId);
      await this.recovered?.catch(() => undefined);
      const s = await this.repo.getSession(sessionId);
      if (!s?.runKey) return;
      for (const [fileId, h] of [...this.held]) if (h.runKey === s.runKey) await this.release(fileId, h, why);
    } catch (e: any) {
      this.log(`claims: giving back the files of ${sessionId} failed: ${e?.message ?? e}`);
    }
  }

  private release(fileId: string, h: Held, why: string): Promise<void> {
    return this.lock.run(`${h.projectId}\n${h.path}`, async () => {
      const cur = this.held.get(fileId);
      if (cur && cur.runKey !== h.runKey) return; // handed over meanwhile
      const r = await this.repo.releaseFile(fileId, h.runKey);
      if (!r.released && !r.free) {
        if (r.holderRunKey) this.held.set(fileId, { ...h, runKey: r.holderRunKey, sessionId: (await this.sessionOfRun(r.holderRunKey))?.id });
        return;
      }
      this.held.delete(fileId);
      this.log(`claims: released ${h.path}: ${why}`);
      if (h.sessionId) this.onChange?.(h.sessionId);
      await this.tellWaiters(fileId, h.path);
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
      const before = this.held.get(f.id);
      this.held.set(f.id, { runKey, sessionId: s.id, projectId: f.projectId, path: f.path });
      this.dropClash(s.id, f.id);
      // Anyone else still waiting now waits for this session.
      for (const id of this.waitersFor(f.id))
        this.live.update(id, (l) => (l.clashes = l.clashes?.map((x) => (x.fileId === f.id ? { ...x, holderId: s.id, holderTitle: s.title } : x))));
      if (before?.sessionId && before.sessionId !== s.id) this.onChange?.(before.sessionId);
      this.onChange?.(s.id);
      this.log(`claims: the person let "${s.title}" edit ${f.path}${now.runKey && now.runKey !== runKey ? ` (taken over from ${now.runKey})` : ""}`);
      await this.repo.queueMessage(s.id, freeNow(f.path));
      this.deliver?.(s.id);
      return { ok: true as const, path: f.path };
    });
  }

  // ------------------------------------------------------------ start

  /** At desk start: read who holds what from Native, and give back files held by sessions that are done. */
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
