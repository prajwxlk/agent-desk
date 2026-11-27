/**
 * Permission requests answered in the UI. The PermissionRequest hook waits here
 * until the person allows or denies, or until the timeout hands the prompt back
 * to Claude Code's own dialog.
 */
import { randomUUID } from "node:crypto";
import type { PermissionDTO } from "./types.ts";
import type { LiveStore } from "./state.ts";

export type PermissionDecision = { behavior: "allow" | "deny"; message?: string };

interface Pending {
  dto: PermissionDTO;
  sessionId: string;
  resolve: (d: PermissionDecision | null) => void;
  timer: NodeJS.Timeout;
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

  request(sessionId: string, toolName: string, input: unknown, timeoutMs: number): Promise<PermissionDecision | null> {
    const id = randomUUID();
    const dto: PermissionDTO = { id, toolName, summary: summarizePermission(toolName, input), input, askedAt: new Date().toISOString() };
    return new Promise((resolve) => {
      const finish = (d: PermissionDecision | null) => {
        const p = this.reqs.get(id);
        if (!p) return;
        clearTimeout(p.timer);
        this.reqs.delete(id);
        this.live.update(sessionId, (l) => {
          if (l.permission?.id === id) l.permission = undefined;
          l.stateAt = new Date().toISOString();
        });
        this.onChange(sessionId);
        resolve(d);
      };
      const timer = setTimeout(() => finish(null), timeoutMs);
      this.reqs.set(id, { dto, sessionId, resolve: finish, timer });
      this.live.update(sessionId, (l) => {
        l.permission = dto;
        l.stateAt = dto.askedAt;
      });
      this.onChange(sessionId);
    });
  }

  decide(id: string, behavior: "allow" | "deny", message?: string): boolean {
    const p = this.reqs.get(id);
    if (!p) return false;
    p.resolve({ behavior, message: behavior === "deny" ? message || "The person denied this in the Agent desk." : undefined });
    return true;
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
