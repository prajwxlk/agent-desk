/**
 * New project: a fresh git repo in projects/<name>, a clone of a URL, or a link to an existing folder.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { basename, isAbsolute, join, resolve } from "node:path";
import { homedir } from "node:os";
import type { DeskRepo, ProjectRow } from "./native/repo.ts";
import { PROJECTS_DIR } from "./paths.ts";
import { ActionError } from "./actions.ts";

function git(args: string[], cwd: string): Promise<{ code: number; out: string }> {
  return new Promise((res) => {
    const child = spawn("git", args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("exit", (code) => res({ code: code ?? 1, out }));
    child.on("error", (e) => res({ code: 1, out: String(e) }));
  });
}

export function slugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
}

export async function createProject(
  repo: DeskRepo,
  input: { name?: string; mode: "new" | "clone" | "link"; url?: string; path?: string },
): Promise<ProjectRow> {
  const existing = await repo.listProjects();
  if (input.mode === "link") {
    let p = input.path?.trim();
    if (!p) throw new ActionError("Give the folder's path.");
    if (p.startsWith("~")) p = join(homedir(), p.slice(1));
    if (!isAbsolute(p)) throw new ActionError("Use an absolute path.");
    if (!existsSync(p) || !statSync(p).isDirectory()) throw new ActionError(`${p} is not a folder.`);
    if (existing.some((x) => x.path === p)) throw new ActionError("That folder is already a project.");
    return repo.createProject({ name: input.name?.trim() || basename(p), path: p, source: "linked" });
  }

  const name = input.name?.trim() || (input.url ? basename(input.url).replace(/\.git$/, "") : "");
  if (!name) throw new ActionError("Name the project.");
  const slug = slugify(name);
  if (!slug) throw new ActionError("Use letters or numbers in the name.");
  const dir = join(PROJECTS_DIR, slug);
  if (existsSync(dir)) throw new ActionError(`projects/${slug} already exists.`);
  mkdirSync(PROJECTS_DIR, { recursive: true });

  if (input.mode === "clone") {
    const url = input.url?.trim();
    if (!url) throw new ActionError("Give the repository URL.");
    const r = await git(["clone", url, dir], PROJECTS_DIR);
    if (r.code !== 0) throw new ActionError(`git clone failed: ${r.out.trim().slice(0, 300)}`);
    return repo.createProject({ name, path: dir, source: "cloned" });
  }

  mkdirSync(dir);
  writeFileSync(join(dir, "README.md"), `# ${name}\n`);
  let r = await git(["init", "-b", "main"], dir);
  if (r.code !== 0) r = await git(["init"], dir);
  if (r.code !== 0) throw new ActionError(`git init failed: ${r.out.trim()}`);
  await git(["add", "README.md"], dir);
  // Worktrees need a first commit. Use the person's git identity; fall back only if git has none.
  if ((await git(["commit", "-m", "Start the project"], dir)).code !== 0)
    await git(["-c", "user.name=Agent desk", "-c", "user.email=desk@localhost", "commit", "-m", "Start the project"], dir);
  return repo.createProject({ name, path: resolve(dir), source: "created" });
}
