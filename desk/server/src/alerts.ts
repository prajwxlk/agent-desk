/**
 * Sound alerts: tell the web app when a session starts needing the person or
 * finishes, so it can beep. Only transitions count, never the state at startup,
 * and not a change the person just caused themselves.
 */
import type { EventHub } from "./events.ts";
import type { DeskView } from "./state.ts";
import type { Column } from "./types.ts";

const QUIET_MS = 4000;

export class AlertWatcher {
  private columns = new Map<string, Column>();
  private seeded = false;
  private timer?: NodeJS.Timeout;
  private running = false;
  private again = false;
  /** When the person last acted on a session from the desk. */
  private actedAt = new Map<string, number>();

  constructor(
    private readonly view: DeskView,
    private readonly hub: EventHub,
    private readonly log: (s: string) => void = () => {},
  ) {}

  async seed() {
    for (const c of await this.view.cards()) this.columns.set(c.id, c.column);
    this.seeded = true;
  }

  quiet(sessionId: string) {
    this.actedAt.set(sessionId, Date.now());
  }

  /** Something changed: look again shortly (bursts of changes are looked at once). */
  schedule() {
    if (!this.seeded || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.check();
    }, 300);
  }

  async check() {
    if (this.running) {
      this.again = true;
      return;
    }
    this.running = true;
    try {
      const cards = await this.view.cards();
      for (const c of cards) {
        // A session started since the desk began is new work: it counts as running before.
        const prev = this.columns.get(c.id) ?? (c.sample ? c.column : "running");
        this.columns.set(c.id, c.column);
        if (prev === c.column) continue;
        // Needing the person because of what they just did (Stop, Esc) is not news:
        // skip a "needs you" that began after they acted, within a few seconds.
        const actedAt = this.actedAt.get(c.id);
        this.actedAt.delete(c.id);
        if (c.column === "needs" && actedAt && Date.now() - actedAt < QUIET_MS && Date.parse(c.stateSince) >= actedAt - 100) continue;
        if (c.column === "needs") this.hub.send({ type: "alert", sessionId: c.id, alert: { kind: "needs", title: c.title } });
        else if (c.column === "review") this.hub.send({ type: "alert", sessionId: c.id, alert: { kind: "done", title: c.title } });
      }
    } catch (e: any) {
      this.log(`alerts: ${e?.message ?? e}`);
    } finally {
      this.running = false;
      if (this.again) {
        this.again = false;
        this.schedule();
      }
    }
  }

  stop() {
    if (this.timer) clearTimeout(this.timer);
    this.seeded = false;
  }
}
