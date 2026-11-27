import { useEffect, useState } from "react";
import type { SessionCardDTO } from "@server/types";

export function ago(iso: string | undefined, now = Date.now()): string {
  if (!iso) return "";
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (s < 45) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  return d === 1 ? "yesterday" : `${d} days ago`;
}

/** Re-render every 30 s so relative times stay true. */
export function useNow(ms = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

export const placeLabel = (p: SessionCardDTO["place"]) => ({ here: "Local", worktree: "Worktree", cloud: "Cloud" })[p] ?? p;

export function pct(done: number, total: number): string {
  if (!total) return "0%";
  return `${Math.round((done / total) * 100)}%`;
}

export function plural(n: number, one: string, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}

/** Colour means state and nothing else. */
export type Tone = "needs" | "working" | "finished" | "neutral";

export function toneFor(column: SessionCardDTO["column"]): Tone {
  return column === "needs" ? "needs" : column === "running" ? "working" : column === "review" ? "finished" : "neutral";
}

export const toneClasses: Record<Tone, { pill: string; ink: string }> = {
  needs: { pill: "bg-needs text-needs-ink", ink: "text-needs-ink" },
  working: { pill: "bg-working text-working-ink", ink: "text-working-ink" },
  finished: { pill: "bg-finished text-finished-ink", ink: "text-finished-ink" },
  neutral: { pill: "bg-desk-fill text-desk-mid", ink: "text-desk-quiet" },
};
