/**
 * The only place that runs the `claude` CLI: start, resume, stop, list, logs,
 * and the workspace commands (`claude mcp`, `claude plugin`, `claude auth`).
 * Sessions the desk drives live are run through the Agent SDK in host/host.ts.
 *
 * Background sessions are a research preview, so every command and JSON field
 * the desk depends on is handled here and nowhere else. Tests point
 * DESK_CLAUDE_BIN at a fake.
 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export interface AgentInfo {
  id?: string;
  sessionId?: string;
  state?: "working" | "blocked" | "done" | "failed" | "stopped" | string;
  status?: "busy" | "waiting" | "idle" | string;
  waitingFor?: string;
  cwd?: string;
  name?: string;
  kind?: string;
  pid?: number;
  startedAt?: number;
}

export interface StartOptions {
  cwd: string;
  prompt: string;
  /**
   * UUID the desk chose, passed with --session-id. `--bg` ignores it (2.1.283)
   * and picks its own; the watcher records the real one once it sees the session.
   */
  sessionId: string;
  name: string;
  settingsPath: string;
  mcpConfig: object;
  rulesPath: string;
  permissionMode?: string;
  model?: string;
}

export interface ResumeOptions {
  cwd: string;
  settingsPath: string;
  mcpConfig: object;
  rulesPath: string;
  permissionMode?: string;
}

export class UntrustedFolderError extends Error {
  constructor(readonly folder: string) {
    super(`Claude Code has not trusted ${folder} yet.`);
  }
}

export class ClaudeError extends Error {
  constructor(
    message: string,
    readonly output: string,
  ) {
    super(message);
  }
}

export interface ClaudeCli {
  version(): Promise<string | null>;
  list(all?: boolean): Promise<AgentInfo[]>;
  startBg(o: StartOptions): Promise<{ shortId?: string; output: string }>;
  resumeBg(claudeSessionId: string, message: string, o: ResumeOptions): Promise<{ output: string; newSessionId?: string; shortId?: string; copy?: boolean }>;
  stop(id: string): Promise<string>;
  logs(id: string): Promise<string>;
  startCloud(task: string, cwd: string, name: string): Promise<{ url?: string; output: string }>;
  /** The tool call a session waits on, from its transcript; null when its last call has a result. */
  pendingToolCall(claudeSessionId: string): Promise<{ toolName: string; input: unknown } | null>;
  /** Any other `claude` subcommand (mcp, plugin, auth): its exit code and output. */
  cli(args: string[], opts?: { cwd?: string; timeoutMs?: number }): Promise<RunResult>;
  /** A command that waits on the person in a browser (`mcp login`, `auth login`): resolves when it exits. */
  interactive(args: string[], opts?: { cwd?: string; timeoutMs?: number }): Promise<RunResult>;
}

/**
 * Reads the end of a session's transcript (<config dir>/projects/<folder>/<id>.jsonl):
 * the last tool_use with no tool_result after it is the call waiting for approval.
 */
export async function pendingToolCall(claudeSessionId: string, configDir = process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude")) {
  const root = join(configDir, "projects");
  let file: string | undefined;
  for (const d of await readdir(root).catch(() => [] as string[])) {
    const f = join(root, d, `${claudeSessionId}.jsonl`);
    if (existsSync(f)) {
      file = f;
      break;
    }
  }
  if (!file) return null;
  const lines = (await readFile(file, "utf8")).trimEnd().split("\n").slice(-300);
  const answered = new Set<string>();
  for (let i = lines.length - 1; i >= 0; i--) {
    let j: any;
    try {
      j = JSON.parse(lines[i]!);
    } catch {
      continue;
    }
    const content = j?.message?.content;
    if (!Array.isArray(content)) continue;
    for (const c of [...content].reverse()) {
      if (c?.type === "tool_result") answered.add(c.tool_use_id);
      else if (c?.type === "tool_use") return answered.has(c.id) ? null : { toolName: String(c.name), input: c.input };
    }
  }
  return null;
}

export interface McpListEntry {
  name: string;
  target: string;
  status: "connected" | "needs-auth" | "failed" | "unknown";
  statusText: string;
}

/**
 * `claude mcp list` has no JSON output. Each server is one line:
 *   name: https://example.com/mcp (HTTP) - ✔ Connected
 *   name: npx -y some-server - ✘ Failed to connect
 *   name: https://mcp.example.com - ! Needs authentication
 */
export function parseMcpList(out: string): McpListEntry[] {
  const list: McpListEntry[] = [];
  for (const raw of out.split("\n")) {
    const line = raw.trim();
    const m = /^(.+?):\s+(.+?)\s+-\s+(.+)$/.exec(line);
    if (!m || /^Checking MCP/i.test(line)) continue;
    const text = m[3]!.replace(/^[✔✓✗✘!⚠×]\s*/u, "").trim();
    const status = /connected/i.test(text) && !/fail|not/i.test(text) ? "connected" : /auth/i.test(text) ? "needs-auth" : /fail|error/i.test(text) ? "failed" : "unknown";
    list.push({ name: m[1]!.trim(), target: m[2]!.trim(), status, statusText: text });
  }
  return list;
}

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

function run(bin: string, args: string[], opts: { cwd?: string; timeoutMs?: number; env?: NodeJS.ProcessEnv } = {}): Promise<RunResult> {
  return new Promise((resolve) => {
    const child = spawn(bin, args, {
      cwd: opts.cwd,
      env: opts.env ?? process.env,
      stdio: ["ignore", "pipe", "pipe"],
      shell: process.platform === "win32",
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    const timer = setTimeout(() => child.kill("SIGTERM"), opts.timeoutMs ?? 60_000);
    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: stderr + String(err) });
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? -1, stdout, stderr });
    });
  });
}

const SHORT_ID = /\b([0-9a-f]{8})\b/;
const UUID = /\b([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/;

/**
 * What `claude --bg` and `claude --resume <id> --bg` print. Resuming a session
 * that is still alive (its turn is over but it waits for the next message)
 * starts a copy under a new id, seen on 2.1.283:
 *
 *   note: session 9e75ed13 is already running in the background, so this started a copy as a41ad84e. `claude attach 9e75ed13` opens the original.
 *   backgrounded · a41ad84e
 */
export function parseBgOutput(out: string): { shortId?: string; copy: boolean; newSessionId?: string } {
  const copy = /started a copy as ([0-9a-f]{8})\b/i.exec(out)?.[1];
  const backgrounded = /backgrounded\s*·\s*([0-9a-f]{8})\b/i.exec(out)?.[1];
  return {
    shortId: copy ?? backgrounded ?? SHORT_ID.exec(out.replace(UUID, ""))?.[1],
    copy: !!copy,
    newSessionId: /note:.*?([0-9a-f]{8}-[0-9a-f-]{27})/i.exec(out)?.[1],
  };
}

/**
 * A background session whose turn is over stays alive waiting for its next
 * message, and `claude agents` reports it as `state: "blocked", status: "idle"`
 * (seen on 2.1.283), the same state as a session held by a dialog. Without
 * `waitingFor` nothing holds it: the turn is over, so call it done.
 */
export function normalizeAgent(a: AgentInfo): AgentInfo {
  if (a.state === "blocked" && a.status === "idle" && !a.waitingFor) return { ...a, state: "done" };
  return a;
}

function checkTrust(r: RunResult, cwd: string) {
  const all = r.stdout + r.stderr;
  if (/Workspace not trusted/i.test(all)) throw new UntrustedFolderError(cwd);
}

export class RealClaude implements ClaudeCli {
  private inlineRules = process.env.DESK_INLINE_RULES === "1";

  constructor(readonly bin: string = process.env.DESK_CLAUDE_BIN || "claude") {}

  async version(): Promise<string | null> {
    const r = await run(this.bin, ["--version"], { timeoutMs: 15_000 });
    return r.code === 0 ? r.stdout.trim() : null;
  }

  async list(all = true): Promise<AgentInfo[]> {
    const r = await run(this.bin, ["agents", "--json", ...(all ? ["--all"] : [])], { timeoutMs: 15_000 });
    if (r.code !== 0) throw new ClaudeError(`claude agents --json failed: ${r.stderr.trim() || r.stdout.trim()}`, r.stderr);
    const text = r.stdout.trim();
    const start = text.indexOf("[");
    if (start < 0) return [];
    try {
      const arr = JSON.parse(text.slice(start));
      return Array.isArray(arr) ? arr.map(normalizeAgent) : [];
    } catch {
      return [];
    }
  }

  private wiring(o: { settingsPath: string; mcpConfig: object; rulesPath: string; permissionMode?: string }): string[] {
    const args = ["--settings", o.settingsPath, "--mcp-config", JSON.stringify(o.mcpConfig)];
    if (this.inlineRules) args.push("--append-system-prompt", readFileSync(o.rulesPath, "utf8"));
    else args.push("--append-system-prompt-file", o.rulesPath);
    if (o.permissionMode) args.push("--permission-mode", o.permissionMode);
    return args;
  }

  async startBg(o: StartOptions): Promise<{ shortId?: string; output: string }> {
    const args = ["--bg", "--session-id", o.sessionId, "--name", o.name, ...this.wiring(o)];
    if (o.model) args.push("--model", o.model);
    args.push("--", o.prompt);
    let r = await run(this.bin, args, { cwd: o.cwd, timeoutMs: 90_000 });
    if (r.code !== 0 && !this.inlineRules && /unknown option.*append-system-prompt-file/i.test(r.stderr + r.stdout)) {
      // Older CLI: pass the rules inline instead.
      this.inlineRules = true;
      return this.startBg(o);
    }
    checkTrust(r, o.cwd);
    if (r.code !== 0) throw new ClaudeError(`claude --bg failed: ${(r.stderr || r.stdout).trim().slice(0, 500)}`, r.stdout + r.stderr);
    const out = r.stdout + r.stderr;
    return { shortId: parseBgOutput(out).shortId, output: out };
  }

  async resumeBg(claudeSessionId: string, message: string, o: ResumeOptions) {
    const args = ["--resume", claudeSessionId, "--bg", ...this.wiring(o), "--", message];
    const r = await run(this.bin, args, { cwd: o.cwd, timeoutMs: 90_000 });
    checkTrust(r, o.cwd);
    if (r.code !== 0) throw new ClaudeError(`claude --resume --bg failed: ${(r.stderr || r.stdout).trim().slice(0, 500)}`, r.stdout + r.stderr);
    const out = r.stdout + r.stderr;
    return { output: out, ...parseBgOutput(out) };
  }

  async stop(id: string): Promise<string> {
    const r = await run(this.bin, ["stop", id], { timeoutMs: 30_000 });
    if (r.code !== 0) throw new ClaudeError(`claude stop failed: ${(r.stderr || r.stdout).trim()}`, r.stderr);
    return r.stdout.trim();
  }

  async logs(id: string): Promise<string> {
    const r = await run(this.bin, ["logs", id], { timeoutMs: 30_000 });
    return (r.stdout || r.stderr).trim();
  }

  pendingToolCall(claudeSessionId: string) {
    return pendingToolCall(claudeSessionId);
  }

  cli(args: string[], opts: { cwd?: string; timeoutMs?: number } = {}): Promise<RunResult> {
    return run(this.bin, args, { cwd: opts.cwd, timeoutMs: opts.timeoutMs ?? 120_000 });
  }

  interactive(args: string[], opts: { cwd?: string; timeoutMs?: number } = {}): Promise<RunResult> {
    return run(this.bin, args, { cwd: opts.cwd, timeoutMs: opts.timeoutMs ?? 10 * 60_000 });
  }

  async startCloud(task: string, cwd: string, name: string): Promise<{ url?: string; output: string }> {
    const r = await run(this.bin, ["--cloud", task, "--name", name], { cwd, timeoutMs: 120_000 });
    const out = r.stdout + r.stderr;
    if (r.code !== 0) throw new ClaudeError(`claude --cloud failed: ${out.trim().slice(0, 500)}`, out);
    return { url: /https:\/\/claude\.ai\/code\/[^\s"')]+/.exec(out)?.[0], output: out };
  }
}
