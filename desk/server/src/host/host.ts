/**
 * A session host: one detached process that runs one Claude Code session
 * through the Agent SDK in streaming-input mode.
 *
 * The desk server starts it (driver.ts) and talks to it over HTTP on 127.0.0.1
 * with a bearer token. It outlives desk server restarts, so a running turn is not
 * cut short when the desk restarts, and holds questions and permission prompts
 * until the person answers them on the desk.
 *
 *   node --import tsx desk/server/src/host/host.ts data/sessions/<deskId>/host-config.json
 *
 * This file and driver.ts are the only places that run sessions through the SDK.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { query, type PermissionResult, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import type { HostAnswer, HostConfig, HostControl, HostEvent, HostInfo, HostRequest, HostSend, HostState } from "./protocol.ts";

const configPath = process.argv[2];
if (!configPath) {
  console.error("usage: host.ts <host-config.json>");
  process.exit(2);
}
const cfg: HostConfig = JSON.parse(readFileSync(configPath, "utf8"));
const infoPath = join(dirname(configPath), "host.json");
const log = (s: string) => console.log(`${new Date().toISOString()} ${s}`);
process.on("uncaughtException", (e) => log(`uncaught: ${e?.stack ?? e}`));
process.on("unhandledRejection", (e: any) => log(`unhandled: ${e?.stack ?? e}`));

// ---------------------------------------------------------------- event log

const MAX_EVENTS = 4000;
const events: HostEvent[] = [];
let seq = 0;
const listeners = new Set<(e: HostEvent) => void>();

type Draft = HostEvent extends infer E ? (E extends HostEvent ? Omit<E, "seq" | "at"> : never) : never;

/** Record an event and hand it to connected desks. Live-only events (partial text) are not kept. */
function emit(e: Draft, liveOnly = false) {
  const ev = { ...e, seq: liveOnly ? 0 : ++seq, at: new Date().toISOString() } as HostEvent;
  if (!liveOnly) {
    events.push(ev);
    if (events.length > MAX_EVENTS) events.splice(0, events.length - MAX_EVENTS);
  }
  for (const fn of listeners) fn(ev);
}

// ---------------------------------------------------------------- input

/** The session's prompt: an open stream of user messages, as a terminal keeps one open. */
class Inbox implements AsyncIterable<SDKUserMessage> {
  private queue: SDKUserMessage[] = [];
  private waiting?: (v: IteratorResult<SDKUserMessage>) => void;
  private closed = false;

  push(m: SDKUserMessage) {
    if (this.closed) return;
    const w = this.waiting;
    if (w) {
      this.waiting = undefined;
      w({ value: m, done: false });
    } else this.queue.push(m);
  }

  close() {
    this.closed = true;
    const w = this.waiting;
    this.waiting = undefined;
    w?.({ value: undefined, done: true });
  }

  [Symbol.asyncIterator](): AsyncIterator<SDKUserMessage> {
    return {
      next: () => {
        if (this.queue.length) return Promise.resolve({ value: this.queue.shift()!, done: false });
        if (this.closed) return Promise.resolve({ value: undefined, done: true });
        return new Promise((r) => (this.waiting = r));
      },
    };
  }
}

const inbox = new Inbox();
let sessionId = cfg.claudeSessionId;

function userMessage(send: HostSend): SDKUserMessage {
  const images = (send.images ?? []).map((i) => ({ type: "image", source: { type: "base64", media_type: i.mediaType, data: i.data } }));
  const content = images.length ? [...(send.text ? [{ type: "text", text: send.text }] : []), ...images] : send.text;
  return { type: "user", message: { role: "user", content }, parent_tool_use_id: null, session_id: sessionId } as unknown as SDKUserMessage;
}

// ---------------------------------------------------------------- state

let state: HostState = "starting";
let running = false;
let closing = false;
let lastActive = Date.now();

const pending = new Map<string, { request: HostRequest; resolve: (r: HostAnswer) => void }>();

function recompute(error?: string) {
  const next: HostState = closing ? "exited" : pending.size ? "requires_action" : running ? "running" : state === "starting" ? "starting" : "idle";
  lastActive = Date.now();
  if (next === state && !error) return;
  state = next;
  emit({ kind: "state", state, sessionId, error });
}

/** Claude Code's terminal calls "manual" what the SDK calls "default". */
function sdkMode(m: string | undefined) {
  return (m === "manual" ? "default" : m) as "default" | "acceptEdits" | "bypassPermissions" | "plan" | "dontAsk" | "auto" | undefined;
}

// ---------------------------------------------------------------- the session

function canUseTool(toolName: string, input: Record<string, unknown>, opts: any): Promise<PermissionResult> {
  return new Promise((resolve) => {
    const id = randomUUID();
    const request: HostRequest = {
      id,
      toolName,
      input,
      suggestions: opts?.suggestions ?? [],
      title: opts?.title,
      description: opts?.description,
      decisionReason: opts?.decisionReason,
      toolUseId: opts?.toolUseID,
      askedAt: new Date().toISOString(),
    };
    const done = (a: HostAnswer) => {
      if (!pending.delete(id)) return;
      emit({ kind: "request_done", id });
      recompute();
      resolve(
        a.behavior === "allow"
          ? ({ behavior: "allow", updatedInput: a.updatedInput ?? input, ...(a.updatedPermissions?.length ? { updatedPermissions: a.updatedPermissions } : {}), toolUseID: opts?.toolUseID } as PermissionResult)
          : ({ behavior: "deny", message: a.message, ...(a.interrupt ? { interrupt: true } : {}), toolUseID: opts?.toolUseID } as PermissionResult),
      );
    };
    pending.set(id, { request, resolve: done });
    opts?.signal?.addEventListener?.("abort", () => done({ behavior: "deny", message: "Cancelled." }));
    emit({ kind: "request", request });
    recompute();
  });
}

const mode = sdkMode(cfg.permissionMode);
const q = query({
  prompt: inbox,
  options: {
    cwd: cfg.cwd,
    ...(cfg.resume ? { resume: cfg.claudeSessionId } : { sessionId: cfg.claudeSessionId }),
    settings: cfg.settingsPath,
    settingSources: ["user", "project", "local"],
    mcpServers: cfg.mcpServers as any,
    systemPrompt: { type: "preset", preset: "claude_code", append: cfg.appendSystemPrompt },
    ...(mode ? { permissionMode: mode } : {}),
    ...(mode === "bypassPermissions" ? { allowDangerouslySkipPermissions: true } : {}),
    ...(cfg.model ? { model: cfg.model } : {}),
    ...(cfg.additionalDirectories?.length ? { additionalDirectories: cfg.additionalDirectories } : {}),
    canUseTool,
    // Echo each user message back with its id: the Console shows it, and /rewind goes back to it.
    extraArgs: { "replay-user-messages": null },
    includePartialMessages: true,
    enableFileCheckpointing: true,
    // The desk tools' address carries the session token: keep it off the command line when
    // the bundled Claude Code (new enough to read it from stdin) runs.
    ...(cfg.claudeBin ? { pathToClaudeCodeExecutable: cfg.claudeBin, mcpServersDelivery: "argv" as const } : { mcpServersDelivery: "initialize" as const }),
    env: { ...process.env, ...(cfg.resumeInterruptedTurn ? { CLAUDE_CODE_RESUME_INTERRUPTED_TURN: "1" } : {}) },
    stderr: (d: string) => process.stderr.write(d),
  },
});

async function refreshMeta() {
  try {
    const [commands, models, account] = await Promise.all([
      q.supportedCommands(),
      q.supportedModels().catch(() => []),
      q.accountInfo().catch(() => undefined),
    ]);
    emit({ kind: "meta", meta: { commands, models, account: account as any } });
  } catch (e: any) {
    log(`could not read commands: ${e?.message ?? e}`);
  }
}

if (cfg.prompt) {
  inbox.push(userMessage(cfg.prompt));
  running = true;
}

void (async () => {
  let error: string | undefined;
  try {
    void q
      .initializationResult()
      .then(() => {
        if (state === "starting") {
          state = "idle";
          recompute();
          if (state === "idle") emit({ kind: "state", state, sessionId });
        }
        return refreshMeta();
      })
      .catch((e) => log(`initialization: ${e?.message ?? e}`));
    for await (const m of q as AsyncIterable<any>) {
      lastActive = Date.now();
      if (m.type === "stream_event") {
        if (!running) {
          running = true;
          recompute();
        }
        emit({ kind: "sdk", message: m }, true);
        continue;
      }
      if (m.type === "system" && m.subtype === "init" && m.session_id) sessionId = m.session_id;
      if (m.type === "conversation_reset" && m.new_conversation_id) sessionId = m.new_conversation_id;
      emit({ kind: "sdk", message: m });
      if (m.type === "system" && m.subtype === "session_state_changed") {
        running = m.state !== "idle";
        recompute();
      } else if (m.type === "assistant" && !running) {
        running = true;
        recompute();
      } else if (m.type === "result") {
        running = false;
        recompute();
      } else if (m.type === "system" && m.subtype === "commands_changed") {
        void refreshMeta();
      }
    }
  } catch (e: any) {
    error = e?.message ?? String(e);
    log(`session ended with an error: ${error}`);
  }
  void shutdown(error);
})();

// ---------------------------------------------------------------- controls

async function control(c: HostControl): Promise<unknown> {
  switch (c.op) {
    case "interrupt":
      return q.interrupt();
    case "setPermissionMode":
      return q.setPermissionMode(sdkMode(c.mode)!);
    case "setModel":
      return q.setModel(c.model || undefined);
    case "supportedCommands":
      return q.supportedCommands();
    case "supportedModels":
      return q.supportedModels();
    case "mcpStatus":
      return q.mcpServerStatus();
    case "mcpReconnect":
      return q.reconnectMcpServer(c.name);
    case "mcpToggle":
      return q.toggleMcpServer(c.name, c.enabled);
    case "contextUsage":
      return q.getContextUsage();
    case "rewindFiles":
      return q.rewindFiles(c.userMessageId, { dryRun: c.dryRun });
    case "reloadPlugins": {
      const r = await q.reloadPlugins();
      void refreshMeta();
      return r;
    }
    case "reloadSkills": {
      const r = await q.reloadSkills();
      void refreshMeta();
      return r;
    }
    case "accountInfo":
      return q.accountInfo();
    default:
      throw new Error(`Unknown control ${(c as any).op}`);
  }
}

async function shutdown(error?: string) {
  if (closing) return;
  closing = true;
  for (const p of [...pending.values()]) p.resolve({ behavior: "deny", message: "The session host is closing.", interrupt: true });
  if (running) await Promise.race([q.interrupt().catch(() => {}), new Promise((r) => setTimeout(r, 3000))]);
  inbox.close();
  try {
    q.close();
  } catch {}
  recompute(error);
  // Give connected desks a moment to read the last events.
  setTimeout(() => {
    rmSync(infoPath, { force: true });
    server.close();
    process.exit(0);
  }, 1500).unref();
  setTimeout(() => process.exit(0), 5000);
}

process.on("SIGTERM", () => void shutdown());
process.on("SIGINT", () => void shutdown());

if (cfg.idleMinutes > 0) {
  setInterval(() => {
    if (state === "idle" && !pending.size && Date.now() - lastActive > cfg.idleMinutes * 60_000) {
      log(`idle for ${cfg.idleMinutes} min: closing`);
      void shutdown();
    }
  }, 30_000).unref();
}

// ---------------------------------------------------------------- HTTP API

const token = Buffer.from(cfg.token);
function authorized(req: IncomingMessage): boolean {
  const h = String(req.headers.authorization ?? "");
  const got = Buffer.from(h.startsWith("Bearer ") ? h.slice(7) : "");
  return got.length === token.length && timingSafeEqual(got, token);
}

function reply(res: ServerResponse, status: number, body: unknown) {
  const text = JSON.stringify(body ?? {});
  res.writeHead(status, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(text) });
  res.end(text);
}

async function readBody(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const text = Buffer.concat(chunks).toString("utf8");
  return text ? JSON.parse(text) : {};
}

const server = createServer(async (req, res) => {
  try {
    if (!authorized(req)) return reply(res, 403, { error: "Not allowed." });
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const path = url.pathname;

    if (req.method === "GET" && path === "/health")
      return reply(res, 200, { ok: true, pid: process.pid, state, sessionId, seq, pending: [...pending.values()].map((p) => p.request) });

    if (req.method === "GET" && path === "/events") {
      const after = Number(url.searchParams.get("after") ?? 0);
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
      const write = (e: HostEvent) => res.write(`data: ${JSON.stringify(e)}\n\n`);
      for (const e of events) if (e.seq > after) write(e);
      listeners.add(write);
      const beat = setInterval(() => res.write(": beat\n\n"), 15_000);
      req.on("close", () => {
        clearInterval(beat);
        listeners.delete(write);
      });
      return;
    }

    if (req.method !== "POST") return reply(res, 404, { error: "Not found." });
    const body = await readBody(req);

    if (path === "/send") {
      if (closing) return reply(res, 409, { error: "The session is closing." });
      const send = body as HostSend;
      if (!send.text?.trim() && !send.images?.length) return reply(res, 400, { error: "Nothing to send." });
      inbox.push(userMessage(send));
      running = true;
      recompute();
      return reply(res, 200, { ok: true });
    }
    if (path === "/control") {
      const result = await control(body as HostControl);
      return reply(res, 200, { result: result ?? null });
    }
    const m = /^\/answer\/([\w-]+)$/.exec(path);
    if (m) {
      const p = pending.get(m[1]!);
      if (!p) return reply(res, 409, { error: "That was already answered." });
      p.resolve(body as HostAnswer);
      return reply(res, 200, { ok: true });
    }
    if (path === "/shutdown") {
      reply(res, 200, { ok: true });
      void shutdown();
      return;
    }
    return reply(res, 404, { error: "Not found." });
  } catch (e: any) {
    log(`request failed: ${e?.stack ?? e}`);
    if (!res.headersSent) reply(res, 500, { error: e?.message ?? String(e) });
  }
});
server.requestTimeout = 0;
server.headersTimeout = 0;

server.listen(0, "127.0.0.1", () => {
  const addr = server.address();
  const info: HostInfo = { pid: process.pid, port: typeof addr === "object" && addr ? addr.port : 0, startedAt: new Date().toISOString() };
  const tmp = `${infoPath}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(info), { mode: 0o600 });
  renameSync(tmp, infoPath);
  log(`host for ${cfg.deskId} on 127.0.0.1:${info.port}, session ${sessionId}${cfg.resume ? " (resumed)" : ""}`);
});
