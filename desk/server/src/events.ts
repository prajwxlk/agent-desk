/** One server-sent event stream for the UI: state changes, the activity line, new records. */
import type { Response } from "express";
import type { StreamEvent } from "./types.ts";

export class EventHub {
  private clients = new Set<Response>();
  private pending = new Map<string, StreamEvent>();
  private timer?: NodeJS.Timeout;

  attach(res: Response) {
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.write(`retry: 2000\n\n`);
    this.clients.add(res);
    const ping = setInterval(() => res.write(`: ping\n\n`), 15_000);
    res.on("close", () => {
      clearInterval(ping);
      this.clients.delete(res);
    });
  }

  /** Send now (activity lines, toasts). */
  send(ev: StreamEvent) {
    const data = `data: ${JSON.stringify(ev)}\n\n`;
    for (const c of this.clients) c.write(data);
  }

  /** Coalesce bursts of record changes into one event per key every 150 ms. */
  changed(ev: StreamEvent) {
    this.pending.set(`${ev.type}:${ev.sessionId ?? ""}`, ev);
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      const evs = [...this.pending.values()];
      this.pending.clear();
      for (const e of evs) this.send(e);
    }, 150);
  }

  get size() {
    return this.clients.size;
  }

  close() {
    for (const c of this.clients) c.end();
    this.clients.clear();
  }
}
