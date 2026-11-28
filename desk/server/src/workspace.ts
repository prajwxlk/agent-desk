/**
 * The Claude Code screen: what `claude mcp`, `claude plugin` and `claude auth`
 * do in a terminal, plus the skills, commands and subagents on disk.
 * Everything here changes Claude Code's own configuration, so new sessions (and
 * running ones, after a reload) see the same servers and plugins as a terminal.
 */
import express, { type NextFunction, type Request, type Response } from "express";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { ActionError } from "./actions.ts";
import { parseMcpList, type ClaudeCli } from "./claude.ts";
import type { EventHub } from "./events.ts";
import type { DeskRepo } from "./native/repo.ts";
import { ROOT } from "./paths.ts";

const wrap =
  (fn: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction) =>
    fn(req, res).catch(next);

const SCOPES = ["local", "project", "user"] as const;
const NAME = /^[\w.@:/ -]{1,120}$/;

function claudeDir(): string {
  return process.env.CLAUDE_CONFIG_DIR ? resolve(process.env.CLAUDE_CONFIG_DIR) : join(homedir(), ".claude");
}

/** name and description from a SKILL.md or command/agent file's front matter. */
function frontMatter(file: string): { name?: string; description?: string } {
  try {
    const text = readFileSync(file, "utf8").slice(0, 4000);
    const m = /^---\s*\n([\s\S]*?)\n---/.exec(text);
    if (!m) return { description: text.split("\n").find((l) => l.trim() && !l.startsWith("#"))?.trim().slice(0, 200) };
    const get = (k: string) => new RegExp(`^${k}:\\s*(.*)$`, "m").exec(m[1]!)?.[1]?.trim().replace(/^["']|["']$/g, "");
    return { name: get("name"), description: get("description")?.slice(0, 300) };
  } catch {
    return {};
  }
}

export interface SkillEntry {
  kind: "skill" | "command" | "agent";
  name: string;
  description: string;
  /** Where it comes from: "user", "project", or "plugin <id>". */
  from: string;
  path: string;
}

function scan(dir: string, from: string, prefix = ""): SkillEntry[] {
  const out: SkillEntry[] = [];
  const list = (d: string) => {
    try {
      return readdirSync(d);
    } catch {
      return [];
    }
  };
  for (const n of list(join(dir, "skills"))) {
    const f = join(dir, "skills", n, "SKILL.md");
    if (existsSync(f)) {
      const fm = frontMatter(f);
      out.push({ kind: "skill", name: prefix + (fm.name || n), description: fm.description ?? "", from, path: f });
    }
  }
  for (const n of list(join(dir, "commands"))) {
    const f = join(dir, "commands", n);
    if (n.endsWith(".md") && statSync(f).isFile()) out.push({ kind: "command", name: prefix + n.replace(/\.md$/, ""), description: frontMatter(f).description ?? "", from, path: f });
  }
  for (const n of list(join(dir, "agents"))) {
    const f = join(dir, "agents", n);
    if (n.endsWith(".md") && statSync(f).isFile()) {
      const fm = frontMatter(f);
      out.push({ kind: "agent", name: fm.name || n.replace(/\.md$/, ""), description: fm.description ?? "", from, path: f });
    }
  }
  return out;
}

function parseJson<T>(text: string, fallback: T): T {
  const start = text.search(/[[{]/);
  if (start < 0) return fallback;
  try {
    return JSON.parse(text.slice(start));
  } catch {
    return fallback;
  }
}

export function workspaceRouter(deps: {
  claude: ClaudeCli;
  repo: DeskRepo;
  hub: EventHub;
  /** Running sessions to reload after plugins change. */
  reloadPlugins: () => Promise<number>;
}) {
  const { claude, repo, hub } = deps;
  const r = express.Router();
  r.use(express.json({ limit: "1mb" }));

  /** The folder `claude mcp` runs in: a project's, for its local and project servers. */
  async function folder(projectId: unknown): Promise<string> {
    if (typeof projectId === "string" && projectId) {
      const p = await repo.getProject(projectId);
      if (p && p.source !== "sample") {
        const dir = isAbsolute(p.path) ? p.path : resolve(ROOT, p.path);
        if (existsSync(dir)) return dir;
      }
    }
    return ROOT;
  }

  const fail = (what: string, out: { stdout: string; stderr: string }) => {
    const text = (out.stderr || out.stdout).trim().split("\n").slice(-4).join(" ").slice(0, 400);
    return new ActionError(`${what}: ${text || "Claude Code gave no reason."}`);
  };

  // ---------------------------------------------------------------- account and versions
  r.get("/overview", wrap(async (_req, res) => {
    const [version, auth] = await Promise.all([claude.cli(["--version"], { timeoutMs: 15_000 }), claude.cli(["auth", "status", "--json"], { timeoutMs: 20_000 })]);
    let bundled: string | undefined;
    try {
      const entry = fileURLToPath(import.meta.resolve("@anthropic-ai/claude-agent-sdk"));
      bundled = JSON.parse(readFileSync(join(dirname(entry), "package.json"), "utf8")).claudeCodeVersion;
    } catch {}
    const a = parseJson<any>(auth.stdout, {});
    res.json({
      version: version.code === 0 ? version.stdout.trim() : null,
      bundledVersion: bundled ?? null,
      sessionBin: process.env.DESK_SESSION_CLAUDE_BIN ? "custom" : "bundled",
      auth: { loggedIn: !!a.loggedIn, method: a.authMethod ?? null, email: a.email ?? null, org: a.orgName ?? null, plan: a.subscriptionType ?? null },
    });
  }));

  r.post("/auth/login", wrap(async (_req, res) => {
    void claude.interactive(["auth", "login"]).then((out) =>
      hub.send({ type: "claude", message: out.code === 0 ? "Signed in to Claude Code." : `Sign-in did not finish: ${(out.stderr || out.stdout).trim().slice(0, 200)}` }),
    );
    res.json({ started: true });
  }));

  // ---------------------------------------------------------------- MCP servers
  r.get("/mcp", wrap(async (req, res) => {
    const out = await claude.cli(["mcp", "list"], { cwd: await folder(req.query.projectId), timeoutMs: 90_000 });
    if (out.code !== 0 && !out.stdout.trim()) throw fail("claude mcp list failed", out);
    res.json(parseMcpList(out.stdout));
  }));

  r.get("/mcp/:name", wrap(async (req, res) => {
    const out = await claude.cli(["mcp", "get", String(req.params.name)], { cwd: await folder(req.query.projectId), timeoutMs: 60_000 });
    res.json({ ok: out.code === 0, text: (out.stdout || out.stderr).trim() });
  }));

  r.post("/mcp", wrap(async (req, res) => {
    const b = req.body ?? {};
    const name = String(b.name ?? "").trim();
    const transport = b.transport === "stdio" ? "stdio" : b.transport === "sse" ? "sse" : "http";
    const scope = SCOPES.includes(b.scope) ? b.scope : "local";
    const target = String(b.target ?? "").trim();
    if (!/^[\w.-]{1,64}$/.test(name)) throw new ActionError("Name it with letters, digits, dots, dashes or underscores.");
    if (!target) throw new ActionError(transport === "stdio" ? "Give the command that starts the server." : "Give the server's URL.");
    if (transport !== "stdio" && !/^https?:\/\//.test(target)) throw new ActionError("The URL must start with http:// or https://.");
    const env = Object.entries<string>(b.env ?? {}).filter(([k]) => /^[A-Za-z_][\w]*$/.test(k));
    const headers = Object.entries<string>(b.headers ?? {}).filter(([k]) => /^[\w-]+$/.test(k));
    const args =
      transport === "stdio"
        ? ["mcp", "add", "-s", scope, ...env.flatMap(([k, v]) => ["-e", `${k}=${v}`]), name, "--", ...String(target).split(/\s+/), ...(Array.isArray(b.args) ? b.args.map(String) : [])]
        : ["mcp", "add", "-s", scope, "-t", transport, ...headers.flatMap(([k, v]) => ["-H", `${k}: ${v}`]), name, target];
    const out = await claude.cli(args, { cwd: await folder(b.projectId), timeoutMs: 60_000 });
    if (out.code !== 0) throw fail("Could not add the server", out);
    hub.send({ type: "claude", message: `Added MCP server ${name}. New sessions load it; reload a running one to use it there.` });
    res.status(201).json({ ok: true, output: out.stdout.trim() });
  }));

  r.delete("/mcp/:name", wrap(async (req, res) => {
    const name = String(req.params.name);
    if (!NAME.test(name)) throw new ActionError("No such server.");
    const scope = SCOPES.includes(req.query.scope as any) ? ["-s", String(req.query.scope)] : [];
    const out = await claude.cli(["mcp", "remove", ...scope, name], { cwd: await folder(req.query.projectId), timeoutMs: 60_000 });
    if (out.code !== 0) throw fail("Could not remove the server", out);
    res.json({ ok: true });
  }));

  r.post("/mcp/:name/login", wrap(async (req, res) => {
    const name = String(req.params.name);
    if (!NAME.test(name)) throw new ActionError("No such server.");
    const cwd = await folder(req.body?.projectId);
    void claude.interactive(["mcp", "login", name], { cwd }).then((out) =>
      hub.send({ type: "claude", message: out.code === 0 ? `Signed in to ${name}.` : `Sign-in to ${name} did not finish: ${(out.stderr || out.stdout).trim().slice(-200)}` }),
    );
    res.json({ started: true });
  }));

  // ---------------------------------------------------------------- plugins and marketplaces
  r.get("/plugins", wrap(async (_req, res) => {
    const out = await claude.cli(["plugin", "list", "--json"], { timeoutMs: 60_000 });
    if (out.code !== 0) throw fail("claude plugin list failed", out);
    res.json(parseJson(out.stdout, []));
  }));

  r.get("/plugins/available", wrap(async (_req, res) => {
    const out = await claude.cli(["plugin", "list", "--available", "--json"], { timeoutMs: 120_000 });
    if (out.code !== 0) throw fail("claude plugin list --available failed", out);
    const data = parseJson<any>(out.stdout, []);
    res.json(Array.isArray(data) ? data : (data.available ?? []));
  }));

  r.post("/plugins/:action", wrap(async (req, res) => {
    const action = String(req.params.action);
    if (!["install", "uninstall", "enable", "disable", "update"].includes(action)) throw new ActionError("Unknown plugin action.");
    const id = String(req.body?.id ?? "");
    if (!NAME.test(id)) throw new ActionError("Name the plugin as name@marketplace.");
    const scope = SCOPES.includes(req.body?.scope) ? ["-s", req.body.scope] : [];
    const out = await claude.cli(["plugin", action, id, ...scope, "--json"], { timeoutMs: 180_000 });
    if (out.code !== 0) throw fail(`claude plugin ${action} failed`, out);
    const reloaded = await deps.reloadPlugins().catch(() => 0);
    hub.send({ type: "claude", message: `Plugin ${id}: ${action} done${reloaded ? `; reloaded in ${reloaded} running session${reloaded === 1 ? "" : "s"}` : ""}.` });
    res.json({ ok: true, result: parseJson(out.stdout, null), reloaded });
  }));

  r.get("/marketplaces", wrap(async (_req, res) => {
    const out = await claude.cli(["plugin", "marketplace", "list", "--json"], { timeoutMs: 60_000 });
    if (out.code !== 0) throw fail("claude plugin marketplace list failed", out);
    res.json(parseJson(out.stdout, []));
  }));

  r.post("/marketplaces", wrap(async (req, res) => {
    const source = String(req.body?.source ?? "").trim();
    if (!source || source.length > 500) throw new ActionError("Give a GitHub repo (owner/name), a git URL or a folder.");
    const out = await claude.cli(["plugin", "marketplace", "add", source], { timeoutMs: 180_000 });
    if (out.code !== 0) throw fail("Could not add the marketplace", out);
    res.status(201).json({ ok: true });
  }));

  r.post("/marketplaces/:name/update", wrap(async (req, res) => {
    const out = await claude.cli(["plugin", "marketplace", "update", String(req.params.name)], { timeoutMs: 180_000 });
    if (out.code !== 0) throw fail("Could not update the marketplace", out);
    res.json({ ok: true });
  }));

  r.delete("/marketplaces/:name", wrap(async (req, res) => {
    const out = await claude.cli(["plugin", "marketplace", "remove", String(req.params.name)], { timeoutMs: 60_000 });
    if (out.code !== 0) throw fail("Could not remove the marketplace", out);
    res.json({ ok: true });
  }));

  // ---------------------------------------------------------------- skills, commands, subagents
  r.get("/skills", wrap(async (req, res) => {
    const out: SkillEntry[] = [...scan(claudeDir(), "user")];
    const dir = await folder(req.query.projectId);
    if (dir !== ROOT || req.query.projectId) out.push(...scan(join(dir, ".claude"), "project"));
    const plugins = parseJson<any[]>((await claude.cli(["plugin", "list", "--json"], { timeoutMs: 60_000 })).stdout, []);
    for (const p of plugins) {
      if (!p?.enabled || !p.installPath) continue;
      const pname = String(p.id ?? "").split("@")[0];
      out.push(...scan(p.installPath, `plugin ${p.id}`, `${pname}:`));
    }
    res.json(out);
  }));

  r.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    const status = err instanceof ActionError ? err.status : 500;
    if (status >= 500) console.error("[claude]", err);
    res.status(status).json({ error: err.message ?? String(err) });
  });
  return r;
}
