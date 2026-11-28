"use client";
/**
 * A short beep when a session needs you or finishes. Made with Web Audio, no
 * sound file. On by default; the choice is remembered in this browser. With
 * several desk tabs open, only one beeps (the one holding a Web Lock).
 */
import { useSyncExternalStore } from "react";

const KEY = "desk.sound";
const listeners = new Set<() => void>();

export function soundOn(): boolean {
  try {
    return localStorage.getItem(KEY) !== "off";
  } catch {
    return true;
  }
}

export function setSound(on: boolean) {
  try {
    localStorage.setItem(KEY, on ? "on" : "off");
  } catch {}
  for (const fn of listeners) fn();
  if (on) void beep("done");
}

export function useSound(): boolean {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      const onStorage = (e: StorageEvent) => e.key === KEY && fn();
      window.addEventListener("storage", onStorage);
      return () => {
        listeners.delete(fn);
        window.removeEventListener("storage", onStorage);
      };
    },
    soundOn,
    () => true,
  );
}

let ctx: AudioContext | null = null;
function audio(): AudioContext | null {
  if (typeof window === "undefined") return null;
  try {
    ctx ??= new (window.AudioContext || (window as any).webkitAudioContext)();
    return ctx;
  } catch {
    return null;
  }
}

/** Browsers only start audio after a click or key press: unlock it on the first one. */
export function unlockAudioOnFirstGesture() {
  if (typeof window === "undefined") return;
  const unlock = () => {
    void audio()?.resume().catch(() => {});
    window.removeEventListener("pointerdown", unlock);
    window.removeEventListener("keydown", unlock);
  };
  window.addEventListener("pointerdown", unlock);
  window.addEventListener("keydown", unlock);
}

let leader = false;
/** One tab beeps: the first to take the lock, until it closes. */
export function electSoundLeader() {
  const locks = (navigator as any).locks;
  if (!locks?.request) {
    leader = true;
    return;
  }
  void locks.request("agent-desk-sound", () => {
    leader = true;
    return new Promise(() => {});
  });
}

function tone(c: AudioContext, freq: number, start: number, length: number, volume: number) {
  const osc = c.createOscillator();
  const gain = c.createGain();
  osc.type = "sine";
  osc.frequency.value = freq;
  gain.gain.setValueAtTime(0, start);
  gain.gain.linearRampToValueAtTime(volume, start + 0.01);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + length);
  osc.connect(gain).connect(c.destination);
  osc.start(start);
  osc.stop(start + length + 0.02);
}

/** "needs": two quick rising tones. "done": one soft tone. */
export async function beep(kind: "needs" | "done") {
  if (!soundOn() || !leader) return;
  const c = audio();
  if (!c) return;
  if (c.state === "suspended") await c.resume().catch(() => {});
  if (c.state !== "running") return;
  const t = c.currentTime + 0.02;
  if (kind === "needs") {
    tone(c, 880, t, 0.12, 0.18);
    tone(c, 1175, t + 0.15, 0.16, 0.18);
  } else tone(c, 660, t, 0.25, 0.14);
}
