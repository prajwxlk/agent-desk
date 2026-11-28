/**
 * What the desk server and a session host say to each other.
 *
 * A session host is one detached Node process per desk session. It runs one
 * Claude Code session through the Agent SDK in streaming-input mode, so the
 * session stays open between turns and survives a desk server restart. The desk
 * talks to it over HTTP on 127.0.0.1 with a bearer token.
 */

/** Written by the desk to data/sessions/<deskId>/host-config.json; read by the host at start. */
export interface HostConfig {
  deskId: string;
  /** Bearer token for the host's HTTP API. */
  token: string;
  cwd: string;
  /** The Claude Code session id: created with this id, or resumed when `resume` is set. */
  claudeSessionId: string;
  resume: boolean;
  /** Continue a turn that a crash or a kill cut short (CLAUDE_CODE_RESUME_INTERRUPTED_TURN). */
  resumeInterruptedTurn?: boolean;
  /** First message, sent as soon as the session starts. */
  prompt?: HostSend;
  permissionMode?: string;
  model?: string;
  /** Per-session settings file: the desk's hooks. */
  settingsPath: string;
  /** The desk tools, and anything else passed with --mcp-config. */
  mcpServers: Record<string, unknown>;
  /** desk/agent/rules.md, appended to Claude Code's own system prompt. */
  appendSystemPrompt: string;
  additionalDirectories?: string[];
  /** Claude Code to run. Unset: the SDK's bundled Claude Code. */
  claudeBin?: string;
  /** Exit after this many minutes idle with nothing waiting on the person. 0 = never. */
  idleMinutes: number;
}

/** Written by the host to data/sessions/<deskId>/host.json once it listens. */
export interface HostInfo {
  pid: number;
  port: number;
  startedAt: string;
}

export type HostState = "starting" | "running" | "idle" | "requires_action" | "exited";

/** Something only the person can answer: Claude Code's canUseTool. */
export interface HostRequest {
  id: string;
  toolName: string;
  input: Record<string, unknown>;
  /** "Yes, and don't ask again" choices, as Claude Code's dialog offers them. */
  suggestions: unknown[];
  title?: string;
  description?: string;
  decisionReason?: string;
  toolUseId?: string;
  askedAt: string;
}

export interface HostMeta {
  commands: Array<{ name: string; description: string; argumentHint: string; aliases?: string[]; builtin?: boolean }>;
  models: Array<{ value: string; displayName: string; description: string; supportedEffortLevels?: string[] }>;
  account?: Record<string, unknown>;
}

/** One entry of the host's event log. `seq` 0 means live only (not replayed). */
export type HostEvent =
  | { seq: number; at: string; kind: "sdk"; message: any }
  | { seq: number; at: string; kind: "request"; request: HostRequest }
  | { seq: number; at: string; kind: "request_done"; id: string }
  | { seq: number; at: string; kind: "state"; state: HostState; sessionId?: string; error?: string }
  | { seq: number; at: string; kind: "meta"; meta: HostMeta };

/** The result handed back to Claude Code for a request. */
export type HostAnswer =
  | { behavior: "allow"; updatedInput?: Record<string, unknown>; updatedPermissions?: unknown[] }
  | { behavior: "deny"; message: string; interrupt?: boolean };

/** A user message: text, plus images as base64. */
export interface HostSend {
  text: string;
  images?: Array<{ mediaType: string; data: string }>;
}

/** Calls on the session's Query object, as Claude Code's terminal does them. */
export type HostControl =
  | { op: "interrupt" }
  | { op: "setPermissionMode"; mode: string }
  | { op: "setModel"; model?: string }
  | { op: "supportedCommands" }
  | { op: "supportedModels" }
  | { op: "mcpStatus" }
  | { op: "mcpReconnect"; name: string }
  | { op: "mcpToggle"; name: string; enabled: boolean }
  | { op: "contextUsage" }
  | { op: "rewindFiles"; userMessageId: string; dryRun?: boolean }
  | { op: "reloadPlugins" }
  | { op: "reloadSkills" }
  | { op: "accountInfo" };
