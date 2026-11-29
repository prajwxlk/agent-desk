/**
 * Owns the single Native engine process.
 *
 * The engine allows one writer per database file, so this is the only place
 * in the desk that starts `mcp-stdio`. Calls go through a queue one at a time,
 * and the process is restarted with backoff if it exits unexpectedly.
 */
import { EventEmitter } from "node:events";
import { mkdirSync, existsSync } from "node:fs";
import { dirname } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

export type EngineSurface = "executor" | "legacy" | "lean";

export interface EngineOptions {
  binary: string;
  dbPath: string;
  surface: EngineSurface;
  log?: (line: string) => void;
  /** Per-call timeout in ms. */
  callTimeoutMs?: number;
  /** How long a call waits for a restarting engine before failing. */
  readyTimeoutMs?: number;
}

/** What the desk needs from an engine. Tests swap in a fake. */
export interface EngineClient {
  start(): Promise<void>;
  stop(): Promise<void>;
  /**
   * Call one executor operation and return its structured result. `runKey`
   * sends the call under another run than the engine's own (a desk session's run).
   */
  exec<T = any>(executor: string, operation: string, args: Record<string, unknown>, opts?: ExecOptions): Promise<T>;
  /** The run this engine process got from `bootstrap`. */
  readonly runKey?: string;
  /** Call a tool by its advertised name. */
  call<T = any>(tool: string, args: Record<string, unknown> | (() => Record<string, unknown>)): Promise<T>;
  readonly surface: EngineSurface;
  readonly ready: boolean;
}

export interface ExecOptions {
  /** Run key for this call: a key minted for a desk session, or `new:<agent_key>` to mint one. */
  runKey?: string;
}

export class EngineError extends Error {
  constructor(
    message: string,
    readonly tool: string,
    readonly detail?: unknown,
  ) {
    super(message);
    this.name = "EngineError";
  }
}

export class NativeEngine extends EventEmitter implements EngineClient {
  private client?: Client;
  private transport?: StdioClientTransport;
  private queue: Promise<unknown> = Promise.resolve();
  private stopping = false;
  private restartDelayMs = 500;
  private readyPromise?: Promise<void>;
  private _ready = false;
  private stderrTail: string[] = [];
  private restarting = false;
  runKey?: string;
  engineInfo?: unknown;

  constructor(private readonly opts: EngineOptions) {
    super();
  }

  get surface(): EngineSurface {
    return this.opts.surface;
  }

  get ready(): boolean {
    return this._ready;
  }

  private log(line: string) {
    this.opts.log?.(line);
  }

  async start(): Promise<void> {
    this.stopping = false;
    this.readyPromise = this.connect();
    return this.readyPromise;
  }

  private async connect(): Promise<void> {
    if (!existsSync(this.opts.binary)) {
      throw new Error(`Native engine binary not found at ${this.opts.binary}. Run npm run desk:setup.`);
    }
    mkdirSync(dirname(this.opts.dbPath), { recursive: true });
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
    env.NATIVE_CE_MCP_SURFACE = this.opts.surface;

    const transport = new StdioClientTransport({
      command: this.opts.binary,
      args: [this.opts.dbPath],
      env,
      stderr: "pipe",
    });
    transport.stderr?.on("data", (chunk: Buffer) => {
      for (const line of chunk.toString("utf8").split("\n")) {
        if (!line.trim()) continue;
        this.stderrTail.push(line);
        if (this.stderrTail.length > 50) this.stderrTail.shift();
      }
    });
    const client = new Client({ name: "agent-desk", version: "0.1.0" }, { capabilities: {} });
    // Until bootstrap succeeds this transport is not "the" engine, so its exit
    // does not start a restart loop; a failed start is closed here instead.
    transport.onclose = () => this.onClosed(transport);
    let boot: any;
    try {
      await client.connect(transport);
      if (this.opts.surface !== "legacy") {
        // One run per engine process: every later call carries this run_key so
        // the desk's writes stay grouped and inspectable in Native.
        boot = unwrapToolResult<any>(
          "bootstrap",
          await client.callTool({ name: "bootstrap", arguments: { format: "json" } }, undefined, { timeout: 60_000 }),
        );
      }
    } catch (e) {
      // Never leave a half-started engine holding the database.
      await client.close().catch(() => undefined);
      throw e;
    }
    this.client = client;
    this.transport = transport;
    this.runKey = boot?.run?.run_key;
    this.engineInfo = boot?.engine;
    this.restarting = false;
    this._ready = true;
    this.restartDelayMs = 500;
    this.log(`engine started (pid ${transport.pid ?? "?"}, surface ${this.opts.surface})`);
    this.emit("ready");
  }

  private onClosed(transport: StdioClientTransport) {
    if (this.transport !== transport) return;
    this._ready = false;
    this.client = undefined;
    this.transport = undefined;
    if (this.stopping || this.restarting) return;
    this.restarting = true;
    const delay = this.restartDelayMs;
    this.restartDelayMs = Math.min(this.restartDelayMs * 2, 30_000);
    this.log(`engine exited unexpectedly; restarting in ${delay} ms. Last stderr: ${this.stderrTail.slice(-3).join(" | ")}`);
    this.emit("exit");
    this.readyPromise = new Promise<void>((resolve) => {
      const attempt = () => {
        if (this.stopping) return resolve();
        this.connect().then(resolve, (err) => {
          this.log(`engine restart failed: ${err.message}`);
          setTimeout(attempt, this.restartDelayMs);
          this.restartDelayMs = Math.min(this.restartDelayMs * 2, 30_000);
        });
      };
      setTimeout(attempt, delay);
    });
  }

  async stop(): Promise<void> {
    this.stopping = true;
    await this.queue.catch(() => undefined);
    const client = this.client;
    this.client = undefined;
    this._ready = false;
    await client?.close().catch(() => undefined);
    this.transport = undefined;
  }

  call<T = any>(tool: string, args: Record<string, unknown> | (() => Record<string, unknown>)): Promise<T> {
    const run = async () => {
      if (!this._ready) {
        // Wait a while for a restart, then fail fast rather than hang every caller.
        const ready = this.readyPromise;
        if (!ready) throw new EngineError("Native engine is not running", tool);
        let timer: NodeJS.Timeout | undefined;
        const timedOut = new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new EngineError("Native engine is not running (restarting)", tool)), this.opts.readyTimeoutMs ?? 20_000);
        });
        try {
          await Promise.race([ready, timedOut]);
        } finally {
          clearTimeout(timer);
        }
      }
      const client = this.client;
      if (!client) throw new EngineError("Native engine is not running", tool);
      const result = await client.callTool(
        { name: tool, arguments: typeof args === "function" ? args() : args },
        undefined,
        { timeout: this.opts.callTimeoutMs ?? 60_000 },
      );
      return unwrapToolResult<T>(tool, result);
    };
    const next = this.queue.then(run, run);
    // Keep the queue alive whatever this call does.
    this.queue = next.catch(() => undefined);
    return next;
  }

  exec<T = any>(executor: string, operation: string, args: Record<string, unknown>, opts: ExecOptions = {}): Promise<T> {
    if (this.opts.surface === "legacy") return this.call<T>(operation, args);
    return this.call<T>(executor, () => {
      const envelope: Record<string, unknown> = { operation, arguments: args, format: "json" };
      const runKey = opts.runKey ?? this.runKey;
      if (runKey) envelope.run_key = runKey;
      return envelope;
    });
  }
}

/** Turn an MCP tool result into its structured value, or throw. */
export function unwrapToolResult<T>(tool: string, result: any): T {
  const text = Array.isArray(result?.content)
    ? result.content
        .filter((c: any) => c?.type === "text")
        .map((c: any) => c.text)
        .join("\n")
    : "";
  if (result?.isError) {
    const detail = result.structuredContent ?? text;
    const msg =
      (result.structuredContent && (result.structuredContent.message || result.structuredContent.error?.message)) ||
      text ||
      "engine call failed";
    throw new EngineError(`${tool}: ${typeof msg === "string" ? msg : JSON.stringify(msg)}`, tool, detail);
  }
  if (result?.structuredContent !== undefined) return result.structuredContent as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    return text as unknown as T;
  }
}
