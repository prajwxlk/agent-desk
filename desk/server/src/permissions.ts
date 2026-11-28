/**
 * Permission requests answered in the UI. The PermissionRequest hook waits here
 * until the person allows or denies, or until the timeout hands the prompt back
 * to Claude Code's own dialog.
 */
import { randomUUID } from "node:crypto";
import type { PermissionDTO } from "./types.ts";
import type { LiveStore } from "./state.ts";

export type PermissionDecision = { behavior: "allow" | "deny"; message?: string; updatedPermissions?: unknown[]; updatedInput?: unknown };

/** What the person picked on the card. */
export interface PermissionAnswer {
  behavior: "allow" | "deny";
  /** Deny: what to tell Claude instead. */
  message?: string;
  /** Allow: one of the dialog's "don't ask again" choices. */
  option?: number;
  /** Allow: the tool input as the person edited it (Claude Code's "Tab to amend"). */
  input?: unknown;
}

interface Pending {
  dto: PermissionDTO;
  sessionId: string;
  resolve: (d: PermissionDecision | null) => void;
  timer?: NodeJS.Timeout;
  suggestions: unknown[];
  key?: string;
}

/** How a `permission_suggestions` entry reads in Claude Code's dialog: "Yes, and don't ask again for curl *". */
export function suggestionLabel(u: any): string | null {
  const where = u?.destination === "session" ? " this session" : "";
  if (u?.type === "addRules" && u.behavior === "allow" && Array.isArray(u.rules) && u.rules.length) {
    const rules = u.rules.map((r: any) => (r.ruleContent ? (r.toolName === "Bash" ? r.ruleContent : `${r.toolName}(${r.ruleContent})`) : r.toolName)).join(", ");
    return `Yes, and don't ask again${where} for ${rules}`;
  }
  if (u?.type === "setMode" && u.mode) return `Yes, and switch to ${u.mode === "acceptEdits" ? "Accept edits" : u.mode} mode`;
  if (u?.type === "addDirectories" && Array.isArray(u.directories)) return `Yes, and allow access to ${u.directories.join(", ")}${where}`;
  return null;
}

export function summarizePermission(toolName: string, input: any): string {
  const s = (v: unknown, n = 80) => {
    const t = String(v ?? "").replace(/\s+/g, " ").trim();
    return t.length > n ? t.slice(0, n - 1) + "…" : t;
  };
  switch (toolName) {
    case "Bash":
      return `wants to run a shell command: ${s(input?.command)}`;
    case "Edit":
    case "MultiEdit":
    case "Write":
    case "NotebookEdit":
      return `wants to change ${s(input?.file_path ?? input?.notebook_path)}`;
    case "WebFetch":
      return `wants to fetch ${s(input?.url)}`;
    case "WebSearch":
      return `wants to search the web for ${s(input?.query)}`;
    default:
      return toolName.startsWith("mcp__") ? `wants to use ${toolName.split("__").slice(1).join(" ")}` : `wants to use ${toolName}`;
  }
}

export class PermissionBroker {
  private reqs = new Map<string, Pending>();

  constructor(
    private readonly live: LiveStore,
    private readonly onChange: (sessionId: string) => void = () => {},
  ) {}

  /**
   * Hold a request until the person answers. `timeoutMs` 0 waits for good (a
   * session host holds Claude Code's prompt as long as it takes). `key` lets the
   * caller drop it when Claude Code moves on by itself.
   */
  request(
    sessionId: string,
    toolName: string,
    input: unknown,
    timeoutMs: number,
    suggestions: unknown[] = [],
    extra: { key?: string; askedAt?: string } = {},
  ): Promise<PermissionDecision | null> {
    const id = randomUUID();
    const options = suggestions.map((u, i) => ({ id: i, label: suggestionLabel(u) })).filter((o): o is { id: number; label: string } => !!o.label);
    const dto: PermissionDTO = {
      id,
      toolName,
      summary: summarizePermission(toolName, input),
      input,
      askedAt: extra.askedAt ?? new Date().toISOString(),
      ...(options.length ? { options } : {}),
    };
    return new Promise((resolve) => {
      const finish = (d: PermissionDecision | null) => {
        const p = this.reqs.get(id);
        if (!p) return;
        if (p.timer) clearTimeout(p.timer);
        this.reqs.delete(id);
        // One session can hold several (a resumed copy asks too): show the next one.
        this.live.update(sessionId, (l) => {
          if (l.permission?.id === id) l.permission = this.oldestFor(sessionId)?.dto;
          l.stateAt = new Date().toISOString();
        });
        this.onChange(sessionId);
        resolve(d);
      };
      const timer = timeoutMs > 0 ? setTimeout(() => finish(null), timeoutMs) : undefined;
      this.reqs.set(id, { dto, sessionId, resolve: finish, timer, suggestions, key: extra.key });
      this.live.update(sessionId, (l) => {
        l.permission ??= dto;
        l.stranded = undefined;
        l.stateAt = dto.askedAt;
      });
      this.onChange(sessionId);
    });
  }

  decide(id: string, a: PermissionAnswer): boolean {
    const p = this.reqs.get(id);
    if (!p) return false;
    if (a.behavior === "deny") {
      p.resolve({ behavior: "deny", message: a.message?.trim() ? `The person denied this in the Agent desk and said: ${a.message.trim()}` : "The person denied this in the Agent desk." });
      return true;
    }
    const always = a.option !== undefined ? p.suggestions[a.option] : undefined;
    const edited = a.input !== undefined && JSON.stringify(a.input) !== JSON.stringify(p.dto.input) ? a.input : undefined;
    p.resolve({ behavior: "allow", ...(always ? { updatedPermissions: [always] } : {}), ...(edited ? { updatedInput: edited } : {}) });
    return true;
  }

  /** Claude Code moved on without an answer (the request was cancelled). */
  dropKey(key: string) {
    for (const p of [...this.reqs.values()]) if (p.key === key) p.resolve(null);
  }

  hasKey(key: string): boolean {
    return [...this.reqs.values()].some((p) => p.key === key);
  }

  private oldestFor(sessionId: string): Pending | undefined {
    return [...this.reqs.values()].filter((p) => p.sessionId === sessionId).sort((x, y) => x.dto.askedAt.localeCompare(y.dto.askedAt))[0];
  }

  /** The session's own dialog answered it, or the session moved on. */
  dropFor(sessionId: string) {
    for (const p of [...this.reqs.values()]) if (p.sessionId === sessionId) p.resolve(null);
  }

  pending(): Array<PermissionDTO & { sessionId: string }> {
    return [...this.reqs.values()].map((p) => ({ ...p.dto, sessionId: p.sessionId }));
  }

  cancelAll() {
    for (const p of [...this.reqs.values()]) p.resolve(null);
  }
}
