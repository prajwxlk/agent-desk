/**
 * Desk settings, with defaults. Read from desk/desk.config.json if present.
 * These are the decisions PLAN.md leaves to Prajwal; the defaults are the cautious choice.
 */
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { createHmac, randomBytes } from "node:crypto";
import { DATA_DIR, ROOT } from "./paths.ts";
import type { PermissionMode } from "./types.ts";

export type { PermissionMode };
export const PERMISSION_MODES: readonly PermissionMode[] = ["default", "acceptEdits", "auto", "plan", "bypassPermissions", "dontAsk", "manual"];

/** Claude Code's hooks report Manual as "default"; the desk calls it "manual", as `--permission-mode` does. */
export function normalizeMode(m: string | undefined): PermissionMode | undefined {
  if (!m) return undefined;
  return (m === "default" ? "manual" : m) as PermissionMode;
}

/** Lower is stricter. */
export function modeRank(m: string | undefined): number {
  switch (normalizeMode(m)) {
    case "plan":
    case "dontAsk":
      return 0;
    case "acceptEdits":
      return 2;
    case "auto":
      return 3;
    case "bypassPermissions":
      return 4;
    default:
      return 1;
  }
}

export interface DeskConfig {
  /**
   * Default permission mode for desk-started sessions; New session can pick another.
   * acceptEdits: edits run, shell commands ask.
   */
  permissionMode: PermissionMode;
  /** "open": Merge opens the pull request page. "gh": the desk runs `gh pr merge`. */
  merge: "open" | "gh";
  /** Model for desk-started sessions; empty uses Claude Code's default. */
  model: string;
  /** How often to poll `claude agents --json`, in ms. */
  pollMs: number;
  /**
   * How new sessions run. "host": the desk drives Claude Code through the Agent SDK
   * (Console, slash commands, Esc, live mode and model). "bg": a `claude --bg`
   * background session, reached only through hooks and resume.
   */
  runtime: "host" | "bg";
  /** A session host closes after this many idle minutes; the next message starts it again. 0 = never. */
  hostIdleMinutes: number;
}

const DEFAULTS: DeskConfig = { permissionMode: "acceptEdits", merge: "open", model: "", pollMs: 2000, runtime: "host", hostIdleMinutes: 60 };

export function loadConfig(): DeskConfig {
  const file = join(ROOT, "desk", "desk.config.json");
  let fromFile: Partial<DeskConfig> = {};
  if (existsSync(file)) {
    try {
      fromFile = JSON.parse(readFileSync(file, "utf8"));
    } catch (e: any) {
      console.error(`desk.config.json is not valid JSON: ${e.message}. Using defaults.`);
    }
  }
  const cfg = { ...DEFAULTS, ...fromFile };
  if (process.env.DESK_PERMISSION_MODE) cfg.permissionMode = process.env.DESK_PERMISSION_MODE as any;
  if (process.env.DESK_POLL_MS) cfg.pollMs = Number(process.env.DESK_POLL_MS);
  if (process.env.DESK_RUNTIME === "host" || process.env.DESK_RUNTIME === "bg") cfg.runtime = process.env.DESK_RUNTIME;
  if (process.env.DESK_HOST_IDLE_MINUTES) cfg.hostIdleMinutes = Number(process.env.DESK_HOST_IDLE_MINUTES);
  return cfg;
}

/** A per-install secret; session tokens are derived from it, so none are stored. */
function secret(): Buffer {
  const file = join(DATA_DIR, "desk-secret");
  if (!existsSync(file)) {
    mkdirSync(DATA_DIR, { recursive: true });
    writeFileSync(file, randomBytes(32).toString("hex"), { mode: 0o600 });
  }
  return Buffer.from(readFileSync(file, "utf8").trim(), "hex");
}

let cachedSecret: Buffer | undefined;

/** Token for one desk session: in its hook URLs and its MCP address. */
export function sessionToken(deskSessionId: string): string {
  cachedSecret ??= secret();
  const mac = createHmac("sha256", cachedSecret).update(deskSessionId).digest("hex").slice(0, 24);
  return `${deskSessionId}.${mac}`;
}

/** Returns the desk session id if the token is genuine. */
export function verifyToken(token: string): string | null {
  const dot = token.lastIndexOf(".");
  if (dot < 0) return null;
  const id = token.slice(0, dot);
  return sessionToken(id) === token ? id : null;
}
