import { dirname, resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";

/** The workspace folder: agent-desk/. Override with DESK_ROOT (tests use a temp folder). */
export const ROOT = process.env.DESK_ROOT
  ? resolve(process.env.DESK_ROOT)
  : resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

export const DATA_DIR = process.env.DESK_DATA_DIR ? resolve(process.env.DESK_DATA_DIR) : join(ROOT, "data");
export const DB_PATH = join(DATA_DIR, "native.db");
export const SHOTS_DIR = join(DATA_DIR, "shots");
export const BACKUPS_DIR = join(DATA_DIR, "backups");
export const PID_FILE = join(DATA_DIR, "desk-server.pid");
export const PROJECTS_DIR = process.env.DESK_PROJECTS_DIR ? resolve(process.env.DESK_PROJECTS_DIR) : join(ROOT, "projects");
export const AGENT_DIR = join(ROOT, "desk", "agent");
export const ENGINE_DIR = join(ROOT, "vendor", "native");

export interface EnginePin {
  repo: string;
  commit: string;
  rustToolchain: string;
  binary: string;
  surface: "executor" | "legacy" | "lean";
}

export function enginePin(): EnginePin {
  return JSON.parse(readFileSync(join(ROOT, "desk", "engine.json"), "utf8"));
}

export function engineBinary(): string {
  if (process.env.DESK_ENGINE_BIN) return resolve(process.env.DESK_ENGINE_BIN);
  const exe = process.platform === "win32" ? "mcp-stdio.exe" : "mcp-stdio";
  return join(ENGINE_DIR, "target", "debug", exe);
}

export const SERVER_HOST = "127.0.0.1";
export const SERVER_PORT = Number(process.env.DESK_SERVER_PORT ?? 4311);
export const WEB_PORT = Number(process.env.DESK_WEB_PORT ?? 4310);
export const SERVER_URL = `http://${SERVER_HOST}:${SERVER_PORT}`;
