/**
 * Slash commands typed in the Console: which ones go to Claude Code as text,
 * which ones the desk does itself, and which only work in a terminal.
 *
 * Claude Code runs slash commands sent as a user message (`/compact focus on X`,
 * `/my-skill args`, `/plugin:skill`, `/mcp__server__prompt a b`). Commands that
 * open a dialog in the terminal have a desk screen instead. See docs/terminal-parity.md.
 */
import type { SlashCommandDTO } from "./types.ts";

/** Done by the desk: a picker, a dialog, or a desk screen. */
export const DESK_COMMANDS: Array<Omit<SlashCommandDTO, "source" | "route">> = [
  { name: "model", description: "Pick the model for this session", argumentHint: "[model]" },
  { name: "permissions", description: "Switch the permission mode (Shift+Tab)", argumentHint: "[mode]" },
  { name: "mcp", description: "MCP servers: status, reconnect, enable or disable", argumentHint: "[reconnect|enable|disable <server>]" },
  { name: "plugin", description: "Install and manage plugins and marketplaces" },
  { name: "skills", description: "Skills, commands and subagents this session can use" },
  { name: "agents", description: "Subagents this session can use" },
  { name: "rewind", description: "Undo file changes back to an earlier message" },
  { name: "export", description: "Download the conversation as Markdown" },
  { name: "resume", description: "Open another session" },
  { name: "status", description: "Version, model, mode, folder and account" },
  { name: "login", description: "Sign in to Claude Code" },
  { name: "terminal", description: "Open this session in a terminal instead" },
  { name: "exit", description: "End the session (the conversation is kept)" },
];
const DESK = new Set(DESK_COMMANDS.map((c) => c.name));
/** With arguments these go to Claude Code: `/mcp reconnect x` works without a terminal. */
const DESK_ONLY_WITHOUT_ARGS = new Set(["mcp"]);
const ALIASES: Record<string, string> = { plugins: "plugin", quit: "exit", permission: "permissions", "allowed-tools": "permissions" };

/** Built-ins that need Claude Code's full-screen terminal UI. */
export const TERMINAL_ONLY = new Set([
  "theme", "terminal-setup", "vim", "hooks", "memory", "statusline", "ide", "install-github-app", "install-slack-app",
  "doctor", "bug", "feedback", "logout", "privacy-settings", "release-notes", "upgrade", "keybindings", "config",
]);
/** `/config key=value` works without a terminal; `/config` alone opens a dialog. */
const TERMINAL_ONLY_WITHOUT_ARGS = new Set(["config"]);

function sourceOf(name: string, builtin?: boolean): SlashCommandDTO["source"] {
  if (builtin) return "builtin";
  if (name.startsWith("mcp__")) return "mcp";
  if (name.includes(":")) return "plugin";
  return "custom";
}

/**
 * Everything the `/` menu offers: the session's own commands (from Claude Code's
 * supportedCommands, or the names in its init message), plus the desk's.
 */
export function commandList(
  commands: Array<{ name: string; description: string; argumentHint?: string; builtin?: boolean }> | undefined,
  initNames: string[] | undefined,
  live: boolean,
): SlashCommandDTO[] {
  const out = new Map<string, SlashCommandDTO>();
  for (const c of DESK_COMMANDS) out.set(c.name, { ...c, source: "desk", route: "desk" });
  const fromClaude = commands?.length
    ? commands.map((c) => ({ name: c.name.replace(/^\//, ""), description: c.description ?? "", argumentHint: c.argumentHint || undefined, builtin: c.builtin }))
    : (initNames ?? []).map((n) => ({ name: n.replace(/^\//, ""), description: "", argumentHint: undefined, builtin: undefined }));
  void live;
  for (const c of fromClaude) {
    // The desk's own entry covers these (with arguments, /mcp still goes to Claude Code).
    if (DESK.has(c.name) || out.has(c.name)) continue;
    const route: SlashCommandDTO["route"] = TERMINAL_ONLY.has(c.name) && !TERMINAL_ONLY_WITHOUT_ARGS.has(c.name) ? "terminal" : "send";
    out.set(c.name, { name: c.name, description: c.description, argumentHint: c.argumentHint, source: sourceOf(c.name, c.builtin), route });
  }
  const order = { desk: 1, builtin: 0, custom: 2, plugin: 3, mcp: 4 } as const;
  return [...out.values()].sort((a, b) => order[a.source] - order[b.source] || a.name.localeCompare(b.name));
}

export interface Routed {
  name: string;
  args: string;
  /** send: to Claude Code as text. desk: the desk does it. terminal: only a terminal can. */
  route: "send" | "desk" | "terminal";
}

/** What to do with a line that starts with `/`. */
export function routeCommand(text: string): Routed {
  const m = /^\/(\S+)\s*([\s\S]*)$/.exec(text.trim());
  if (!m) return { name: "", args: text, route: "send" };
  const name = ALIASES[m[1]!] ?? m[1]!;
  const args = m[2]!.trim();
  if (DESK.has(name) && !(DESK_ONLY_WITHOUT_ARGS.has(name) && args)) return { name, args, route: "desk" };
  if (TERMINAL_ONLY.has(name) && !(TERMINAL_ONLY_WITHOUT_ARGS.has(name) && args)) return { name, args, route: "terminal" };
  return { name, args, route: "send" };
}
