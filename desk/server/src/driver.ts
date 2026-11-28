/**
 * The desk side of the session hosts (host/host.ts): start one, find it again
 * after a desk restart, read its events, and send it messages and controls.
 *
 * Transport only. What the events mean for the desk lives in hosted.ts.
 */
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DATA_DIR } from "./paths.ts";
import type { HostAnswer, HostConfig, HostControl, HostEvent, HostInfo, HostSend } from "./host/protocol.ts";

const SERVER_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const HOST_ENTRY = join(SERVER_DIR, "src", "host", "host.ts");

export function hostDir(deskId: string): string {
  return join(DATA_DIR, "sessions", deskId);
}

interface Conn {
  deskId: string;
  port: number;
  pid: number;
  token: string;
  lastSeq: number;
  abort: AbortController;
  closed: boolean;
}

export class HostError extends Error {
  constructor(
    message: string,
    readonly status = 502,
  ) {
    super(message);
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e: any) {
    return e?.code === "EPERM";
  }
}

export class HostDriver {
  private conns = new Map<string, Conn>();
  private starting = new Map<string, Promise<void>>();

  constructor(
    /** Every event from every host, in order per host. `replay` is true for events read again after a reconnect from scratch. */
    private readonly onEvent: (deskId: string, e: HostEvent, replay: boolean) => void,
    /** The host process is gone. */
    private readonly onGone: (deskId: string) => void,
    private readonly log: (s: string) => void = () => {},
  ) {}

  isConnected(deskId: string): boolean {
    const c = this.conns.get(deskId);
    return !!c && !c.closed;
  }

  isStarting(deskId: string): boolean {
    return this.starting.has(deskId);
  }

  /** Start a host for this session and connect to it. */
  launch(cfg: Omit<HostConfig, "token">): Promise<void> {
    const deskId = cfg.deskId;
    const existing = this.starting.get(deskId);
    if (existing) return existing;
    const p = this.launchOnce(cfg).finally(() => this.starting.delete(deskId));
    this.starting.set(deskId, p);
    return p;
  }

  private async launchOnce(partial: Omit<HostConfig, "token">) {
    const deskId = partial.deskId;
    if (this.isConnected(deskId)) throw new HostError("This session is already running.", 409);
    const dir = hostDir(deskId);
    mkdirSync(dir, { recursive: true });
    const cfg: HostConfig = { ...partial, token: randomBytes(24).toString("hex") };
    const configPath = join(dir, "host-config.json");
    writeFileSync(configPath, JSON.stringify(cfg, null, 2), { mode: 0o600 });
    const infoPath = join(dir, "host.json");
    rmSync(infoPath, { force: true });
    const out = openSync(join(dir, "host.log"), "a");
    const loader = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;
    const child = spawn(process.execPath, ["--import", loader, HOST_ENTRY, configPath], {
      cwd: SERVER_DIR,
      detached: true,
      stdio: ["ignore", out, out],
      env: process.env,
      windowsHide: true,
    });
    let exited: number | null = null;
    child.on("exit", (code) => (exited = code ?? -1));
    child.unref();
    const deadline = Date.now() + 20_000;
    while (!existsSync(infoPath)) {
      if (exited !== null) throw new HostError(`The session host exited at start (code ${exited}). See ${join(dir, "host.log")}.`);
      if (Date.now() > deadline) {
        try {
          child.kill();
        } catch {}
        throw new HostError("The session host did not start in time.");
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    await this.attach(deskId);
  }

  /** Connect to a host that is already running (after a desk restart). Returns false if there is none. */
  async attach(deskId: string): Promise<boolean> {
    const dir = hostDir(deskId);
    let info: HostInfo, cfg: HostConfig;
    try {
      info = JSON.parse(readFileSync(join(dir, "host.json"), "utf8"));
      cfg = JSON.parse(readFileSync(join(dir, "host-config.json"), "utf8"));
    } catch {
      return false;
    }
    if (!alive(info.pid)) {
      rmSync(join(dir, "host.json"), { force: true });
      return false;
    }
    const prev = this.conns.get(deskId);
    if (prev && !prev.closed) return true;
    const conn: Conn = { deskId, port: info.port, pid: info.pid, token: cfg.token, lastSeq: 0, abort: new AbortController(), closed: false };
    this.conns.set(deskId, conn);
    try {
      await this.call(conn, "GET", "/health");
    } catch (e: any) {
      conn.closed = true;
      this.conns.delete(deskId);
      this.log(`host for ${deskId} does not answer: ${e.message}`);
      return false;
    }
    void this.stream(conn);
    return true;
  }

  private async call(conn: Conn, method: string, path: string, body?: unknown): Promise<any> {
    let res: Response;
    try {
      res = await fetch(`http://127.0.0.1:${conn.port}${path}`, {
        method,
        headers: { Authorization: `Bearer ${conn.token}`, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
    } catch (e: any) {
      throw new HostError(`The session host is not reachable: ${e?.cause?.code ?? e?.message ?? e}`);
    }
    const text = await res.text();
    const out = text ? JSON.parse(text) : {};
    if (!res.ok) throw new HostError(out.error ?? `${res.status}`, res.status === 409 ? 409 : 502);
    return out;
  }

  /** Read the host's events until it goes away; reconnect while its process lives. */
  private async stream(conn: Conn) {
    let failures = 0;
    while (!conn.closed) {
      const replay = conn.lastSeq === 0;
      try {
        const res = await fetch(`http://127.0.0.1:${conn.port}/events?after=${conn.lastSeq}`, {
          headers: { Authorization: `Bearer ${conn.token}` },
          signal: conn.abort.signal,
        });
        if (!res.ok || !res.body) throw new Error(`events: ${res.status}`);
        failures = 0;
        const decoder = new TextDecoder();
        let buf = "";
        for await (const chunk of res.body as any as AsyncIterable<Uint8Array>) {
          buf += decoder.decode(chunk, { stream: true });
          let i: number;
          while ((i = buf.indexOf("\n\n")) >= 0) {
            const block = buf.slice(0, i);
            buf = buf.slice(i + 2);
            const data = block
              .split("\n")
              .filter((l) => l.startsWith("data: "))
              .map((l) => l.slice(6))
              .join("\n");
            if (!data) continue;
            let ev: HostEvent;
            try {
              ev = JSON.parse(data);
            } catch {
              continue;
            }
            if (ev.seq && ev.seq <= conn.lastSeq) continue;
            if (ev.seq) conn.lastSeq = ev.seq;
            try {
              this.onEvent(conn.deskId, ev, replay);
            } catch (e: any) {
              this.log(`host event for ${conn.deskId} failed: ${e?.stack ?? e}`);
            }
          }
        }
      } catch (e: any) {
        if (conn.closed) return;
        failures++;
        if (failures === 1) this.log(`host stream for ${conn.deskId} dropped: ${e?.message ?? e}`);
      }
      if (conn.closed) return;
      if (!alive(conn.pid)) break;
      await new Promise((r) => setTimeout(r, Math.min(5000, 200 * 2 ** Math.min(failures, 5))));
    }
    if (!conn.closed) {
      conn.closed = true;
      if (this.conns.get(conn.deskId) === conn) this.conns.delete(conn.deskId);
      this.onGone(conn.deskId);
    }
  }

  private must(deskId: string): Conn {
    const c = this.conns.get(deskId);
    if (!c || c.closed) throw new HostError("The session is not running.", 409);
    return c;
  }

  send(deskId: string, msg: HostSend): Promise<void> {
    return this.call(this.must(deskId), "POST", "/send", msg);
  }

  async control<T = unknown>(deskId: string, c: HostControl): Promise<T> {
    const out = await this.call(this.must(deskId), "POST", "/control", c);
    return out.result as T;
  }

  answer(deskId: string, requestId: string, a: HostAnswer): Promise<void> {
    return this.call(this.must(deskId), "POST", `/answer/${encodeURIComponent(requestId)}`, a);
  }

  /** Close the session's host: Claude Code ends, the conversation is kept for `--resume`. */
  async shutdown(deskId: string, waitMs = 8000): Promise<void> {
    const c = this.conns.get(deskId);
    if (!c || c.closed) return;
    await this.call(c, "POST", "/shutdown").catch(() => {});
    const deadline = Date.now() + waitMs;
    while (alive(c.pid) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
    if (alive(c.pid)) {
      try {
        process.kill(c.pid, "SIGKILL");
      } catch {}
    }
    // Gone now: say so at once, so the next message starts it again.
    if (!c.closed) {
      c.closed = true;
      c.abort.abort();
      if (this.conns.get(deskId) === c) this.conns.delete(deskId);
      this.onGone(deskId);
    }
  }

  /** Stop listening without touching the hosts (the desk server is stopping; hosts keep running). */
  detachAll() {
    for (const c of this.conns.values()) {
      c.closed = true;
      c.abort.abort();
    }
    this.conns.clear();
  }

  /** Tests: close every host this desk knows about. */
  async shutdownAll() {
    await Promise.all([...this.conns.keys()].map((id) => this.shutdown(id, 5000)));
  }

  pidOf(deskId: string): number | undefined {
    return this.conns.get(deskId)?.pid;
  }
}
