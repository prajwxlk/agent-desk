/**
 * The Console: a session's conversation as the terminal shows it, built from the
 * Agent SDK's messages (live, from a session host) or from Claude Code's own
 * transcript (history, through the SDK's getSessionMessages).
 *
 * Live and short-lived: kept in memory only. Claude Code holds the transcript.
 */
import { EventEmitter } from "node:events";
import { getSessionMessages } from "@anthropic-ai/claude-agent-sdk";
import { describeTool } from "./hooks.ts";
import type { ConsoleEntry } from "./types.ts";

const MAX_ENTRIES = 3000;
const MAX_TEXT = 4000;

function clip(s: string, n = MAX_TEXT): string {
  return s.length > n ? `${s.slice(0, n)}\n… (${s.length - n} more characters)` : s;
}

function blocksText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((b: any) => (b?.type === "text" ? b.text : b?.type === "image" ? "[image]" : ""))
    .filter(Boolean)
    .join("\n");
}

function tag(text: string, name: string): string | undefined {
  const m = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(text);
  return m ? m[1]!.trim() : undefined;
}

const SYSTEM_ONLY = /^\s*(<system-reminder>[\s\S]*?<\/system-reminder>\s*)+$/;

function seconds(ms: number): string {
  if (ms < 1000) return `${ms} ms`;
  const s = Math.round(ms / 1000);
  return s < 90 ? `${s} s` : `${Math.round(s / 60)} min`;
}

/** Map one Agent SDK message (or transcript message) to console changes. */
export function toEntries(m: any, cwd?: string): { upsert: ConsoleEntry[]; toolResults: Array<{ id: string; result: string; error: boolean }>; dropPartial?: boolean } {
  const upsert: ConsoleEntry[] = [];
  const toolResults: Array<{ id: string; result: string; error: boolean }> = [];
  const at = m?.timestamp ?? new Date().toISOString();
  const sub = !!m?.parent_tool_use_id;
  const uuid: string = m?.uuid ?? "";

  if (m?.type === "assistant") {
    const content = m.message?.content;
    const blocks: any[] = Array.isArray(content) ? content : typeof content === "string" ? [{ type: "text", text: content }] : [];
    blocks.forEach((b, i) => {
      // A local command's output (/context, /cost, …) comes as a "<synthetic>" assistant message.
      if (b?.type === "text" && b.text?.trim() && m.message?.model === "<synthetic>") upsert.push({ id: `${uuid}:${i}`, kind: "output", at, text: clip(b.text) });
      else if (b?.type === "text" && b.text?.trim()) upsert.push({ id: `${uuid}:${i}`, kind: "assistant", at, text: b.text, ...(sub ? { sub } : {}) });
      else if ((b?.type === "thinking" || b?.type === "redacted_thinking") && b.thinking?.trim()) upsert.push({ id: `${uuid}:${i}`, kind: "thinking", at, text: clip(b.thinking), ...(sub ? { sub } : {}) });
      else if (b?.type === "tool_use" || b?.type === "server_tool_use" || b?.type === "mcp_tool_use") {
        const a = describeTool(b.name ?? "tool", b.input, cwd);
        upsert.push({ id: b.id, kind: "tool", at, text: a.line, tool: b.name, input: b.input, status: "running", ...(sub ? { sub } : {}) });
      }
    });
    if (m.error) upsert.push({ id: `${uuid}:error`, kind: "notice", at, tone: "error", text: `Claude Code: ${typeof m.error === "string" ? m.error : JSON.stringify(m.error)}` });
    return { upsert, toolResults, dropPartial: !sub };
  }

  if (m?.type === "user") {
    if (m.isSynthetic || m.isMeta) return { upsert, toolResults };
    const content = m.message?.content;
    const blocks: any[] = Array.isArray(content) ? content : [];
    for (const b of blocks) {
      if (b?.type === "tool_result") {
        const result = blocksText(b.content);
        toolResults.push({ id: b.tool_use_id, result: clip(result), error: !!b.is_error });
      }
    }
    const text = typeof content === "string" ? content : blocks.filter((b) => b?.type === "text").map((b) => b.text).join("\n");
    const images = blocks.filter((b) => b?.type === "image").length;
    if ((!text.trim() && !images) || SYSTEM_ONLY.test(text) || /^Caveat: The messages below were generated/.test(text)) return { upsert, toolResults };
    const name = tag(text, "command-name");
    const stdout = tag(text, "local-command-stdout");
    const bashIn = tag(text, "bash-input");
    const bashOut = tag(text, "bash-stdout");
    const bashErr = tag(text, "bash-stderr");
    if (name) {
      const args = tag(text, "command-args");
      upsert.push({ id: uuid || `cmd-${at}`, kind: "user", at, text: `${name}${args ? ` ${args}` : ""}`, command: name, uuid: uuid || undefined });
    } else if (stdout !== undefined) {
      if (stdout) upsert.push({ id: uuid || `out-${at}`, kind: "output", at, text: clip(stdout) });
    } else if (bashIn !== undefined) {
      upsert.push({ id: uuid || `bash-${at}`, kind: "user", at, text: `! ${bashIn}`, command: "!" });
    } else if (bashOut !== undefined || bashErr !== undefined) {
      upsert.push({ id: uuid || `bashout-${at}`, kind: "output", at, text: clip([bashOut, bashErr].filter(Boolean).join("\n")) });
    } else if (!sub) {
      upsert.push({ id: uuid || `user-${at}`, kind: "user", at, text: clip(text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "").trim()), uuid: uuid || undefined, ...(images ? { images } : {}) });
    }
    return { upsert, toolResults };
  }

  if (m?.type === "result") {
    const cost = typeof m.total_cost_usd === "number" ? ` · $${m.total_cost_usd.toFixed(m.total_cost_usd < 0.1 ? 3 : 2)}` : "";
    const turns = m.num_turns ? ` · ${m.num_turns} turn${m.num_turns === 1 ? "" : "s"}` : "";
    const error = m.subtype !== "success" || m.is_error;
    const why =
      m.subtype === "error_max_turns" ? "Stopped: too many turns" : m.subtype === "error_max_budget_usd" ? "Stopped: budget reached" : error ? (m.errors?.[0] ?? m.result ?? "The turn failed") : "Done";
    upsert.push({ id: uuid || `turn-${at}`, kind: "turn", at, text: `${why} in ${seconds(m.duration_ms ?? 0)}${turns}${cost}`, tone: error ? "error" : "info", ...(typeof m.total_cost_usd === "number" ? { costUsd: m.total_cost_usd } : {}) });
    return { upsert, toolResults, dropPartial: true };
  }

  if (m?.type === "conversation_reset") {
    upsert.push({ id: uuid || `reset-${at}`, kind: "notice", at, tone: "info", text: m.trigger === "clear" ? "Conversation cleared. Claude starts fresh from here." : "The conversation started over." });
    return { upsert, toolResults };
  }

  if (m?.type === "system") {
    const id = uuid || `${m.subtype}-${at}`;
    switch (m.subtype) {
      case "init":
        upsert.push({ id, kind: "notice", at, tone: "info", text: `Claude Code ${m.claude_code_version ?? ""} · ${m.model ?? ""} · ${m.permissionMode ?? ""} mode · ${m.mcp_servers?.length ?? 0} MCP servers · ${m.skills?.length ?? 0} skills`.replace(/\s+·\s+·/g, " ·") });
        for (const s of m.mcp_servers ?? []) if (s.status && s.status !== "connected") upsert.push({ id: `${id}:mcp:${s.name}`, kind: "notice", at, tone: "warn", text: `MCP server ${s.name}: ${s.status}` });
        break;
      case "compact_boundary": {
        const md = m.compact_metadata ?? {};
        upsert.push({ id, kind: "notice", at, tone: "info", text: `Conversation compacted${md.trigger === "auto" ? " automatically" : ""}${md.pre_tokens ? `: ${Math.round(md.pre_tokens / 1000)}k tokens` : ""}${md.post_tokens ? ` → ${Math.round(md.post_tokens / 1000)}k` : ""}` });
        break;
      }
      case "local_command_output":
        if (m.content?.trim()) upsert.push({ id, kind: "output", at, text: clip(m.content) });
        break;
      case "api_retry":
        upsert.push({ id, kind: "notice", at, tone: "warn", text: `API error${m.error_status ? ` ${m.error_status}` : ""}, retrying (${m.attempt} of ${m.max_retries})` });
        break;
      case "permission_denied":
        upsert.push({ id, kind: "notice", at, tone: "warn", text: `Not allowed: ${m.tool_name}. ${m.message ?? ""}`.trim() });
        break;
      case "notification":
      case "informational":
        if (m.text ?? m.content) upsert.push({ id, kind: "notice", at, tone: m.level === "warning" ? "warn" : "info", text: String(m.text ?? m.content) });
        break;
      case "status":
        if (m.compact_result === "failed") upsert.push({ id, kind: "notice", at, tone: "error", text: `Compacting failed${m.compact_error ? `: ${m.compact_error}` : ""}` });
        break;
      case "task_notification":
        if (m.summary || m.message) upsert.push({ id, kind: "notice", at, tone: "info", text: String(m.summary ?? m.message) });
        break;
    }
    return { upsert, toolResults };
  }
  return { upsert, toolResults };
}

interface Log {
  entries: ConsoleEntry[];
  index: Map<string, number>;
  loaded: boolean;
  loading?: Promise<void>;
}

/** Per-session console logs, with change events for the per-session stream. */
export class ConsoleStore extends EventEmitter {
  private logs = new Map<string, Log>();

  private log(deskId: string): Log {
    let l = this.logs.get(deskId);
    if (!l) {
      l = { entries: [], index: new Map(), loaded: false };
      this.logs.set(deskId, l);
    }
    return l;
  }

  private put(deskId: string, l: Log, e: ConsoleEntry) {
    const i = l.index.get(e.id);
    if (i !== undefined) {
      l.entries[i] = { ...l.entries[i]!, ...e };
      this.emit("entry", deskId, l.entries[i]);
      return;
    }
    l.index.set(e.id, l.entries.length);
    l.entries.push(e);
    if (l.entries.length > MAX_ENTRIES) {
      l.entries.splice(0, l.entries.length - MAX_ENTRIES);
      l.index = new Map(l.entries.map((x, j) => [x.id, j]));
    }
    this.emit("entry", deskId, e);
  }

  private dropPartial(deskId: string, l: Log) {
    const i = l.index.get("partial");
    if (i === undefined) return;
    l.entries.splice(i, 1);
    l.index = new Map(l.entries.map((x, j) => [x.id, j]));
    this.emit("remove", deskId, "partial");
  }

  /** One message from the SDK or the transcript. */
  ingest(deskId: string, m: any, cwd?: string) {
    const l = this.log(deskId);
    if (m?.type === "stream_event") return this.partial(deskId, l, m);
    const out = toEntries(m, cwd);
    if (out.dropPartial) this.dropPartial(deskId, l);
    for (const e of out.upsert) this.put(deskId, l, e);
    for (const r of out.toolResults) {
      const i = l.index.get(r.id);
      if (i === undefined) continue;
      this.put(deskId, l, { ...l.entries[i]!, result: r.result, status: r.error ? "error" : "done" });
    }
  }

  /** Streaming text as Claude writes it (top-level only). */
  private partial(deskId: string, l: Log, m: any) {
    if (m.parent_tool_use_id) return;
    const ev = m.event;
    if (ev?.type === "message_start") return this.dropPartial(deskId, l);
    if (ev?.type !== "content_block_delta" || ev.delta?.type !== "text_delta") return;
    const i = l.index.get("partial");
    const text = (i !== undefined ? l.entries[i]!.text : "") + (ev.delta.text ?? "");
    this.put(deskId, l, { id: "partial", kind: "assistant", text, streaming: true, at: new Date().toISOString() });
  }

  /** A line the desk itself adds (bash output, a desk-run command). */
  add(deskId: string, e: ConsoleEntry) {
    this.put(deskId, this.log(deskId), e);
  }

  /** Read Claude Code's transcript once, so the console shows what happened before the desk was watching. */
  async ensureHistory(deskId: string, claudeSessionId: string | undefined, cwd: string | undefined): Promise<void> {
    const l = this.log(deskId);
    if (l.loaded || !claudeSessionId) return;
    l.loading ??= (async () => {
      try {
        const msgs = await getSessionMessages(claudeSessionId, { ...(cwd ? { dir: cwd } : {}), includeSystemMessages: true });
        const live = l.entries;
        l.entries = [];
        l.index = new Map();
        for (const m of msgs) {
          const out = toEntries(m, cwd);
          for (const e of out.upsert) {
            const i = l.index.get(e.id);
            if (i === undefined) {
              l.index.set(e.id, l.entries.length);
              l.entries.push(e);
            } else l.entries[i] = e;
          }
          for (const r of out.toolResults) {
            const i = l.index.get(r.id);
            if (i !== undefined) l.entries[i] = { ...l.entries[i]!, result: r.result, status: r.error ? "error" : "done" };
          }
        }
        // Keep what arrived live while reading.
        for (const e of live) {
          const i = l.index.get(e.id);
          if (i === undefined) {
            l.index.set(e.id, l.entries.length);
            l.entries.push(e);
          } else l.entries[i] = { ...l.entries[i]!, ...e };
        }
      } catch {
        // No transcript yet (a new session) or it moved: the live log is all there is.
      } finally {
        l.loaded = true;
        this.emit("reset", deskId);
      }
    })();
    await l.loading;
  }

  entries(deskId: string): ConsoleEntry[] {
    return this.logs.get(deskId)?.entries ?? [];
  }

  /** Start over (a reconnect replays everything the host kept). */
  reset(deskId: string) {
    const l = this.logs.get(deskId);
    if (!l) return;
    l.loaded = false;
    l.loading = undefined;
  }

  /** Plain-text export of the conversation, like /export. */
  exportText(deskId: string, title: string): string {
    const lines = [`# ${title}`, ""];
    for (const e of this.entries(deskId)) {
      if (e.kind === "partial" as any) continue;
      switch (e.kind) {
        case "user":
          lines.push(`> ${e.text.split("\n").join("\n> ")}`, "");
          break;
        case "assistant":
          lines.push(e.text, "");
          break;
        case "tool":
          lines.push(`    ${e.text}${e.status === "error" ? " (error)" : ""}`, "");
          break;
        case "output":
          lines.push("```", e.text, "```", "");
          break;
        case "notice":
        case "turn":
          lines.push(`_${e.text}_`, "");
          break;
      }
    }
    return lines.join("\n");
  }
}
