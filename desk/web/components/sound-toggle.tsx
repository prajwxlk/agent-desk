"use client";
/** Turns the beep (a session needs you, or finished) on and off. */
import { Volume2, VolumeX } from "lucide-react";
import { setSound, useSound } from "@/lib/sound";
import { cn } from "@/lib/utils";

export function SoundToggle({ compact }: { compact?: boolean }) {
  const on = useSound();
  const label = on ? "Sound on: beeps when a session needs you or finishes" : "Sound off";
  const Icon = on ? Volume2 : VolumeX;
  if (compact)
    return (
      <button
        type="button"
        aria-label={label}
        aria-pressed={on}
        title={label}
        onClick={() => setSound(!on)}
        className="flex size-9 cursor-pointer items-center justify-center rounded-lg text-desk-mid hover:bg-desk-pressed"
      >
        <Icon className="size-[18px]" />
      </button>
    );
  return (
    <button
      type="button"
      aria-pressed={on}
      title={label}
      onClick={() => setSound(!on)}
      className={cn("flex h-[34px] cursor-pointer items-center gap-2 rounded-lg px-2 text-left text-sm font-medium hover:bg-desk-pressed", !on && "text-desk-mid")}
    >
      <Icon className="size-4" aria-hidden="true" />
      {on ? "Sound on" : "Sound off"}
    </button>
  );
}
