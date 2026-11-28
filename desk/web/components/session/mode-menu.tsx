"use client";
/**
 * The session's permission mode, switchable at any time, as Shift+Tab is in Claude Code.
 * Mid-turn the switch reaches the session at its next step; between turns, when it next runs.
 */
import * as React from "react";
import { toast } from "sonner";
import { Check, ChevronDown } from "lucide-react";
import type { SessionCardDTO } from "@server/types";
import { api, useDeskMutation, type PermissionMode } from "@/lib/api";
import { modeChoices, modeLabel, normalizeMode } from "@/lib/modes";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

export function ModeMenu({ card }: { card: SessionCardDTO }) {
  const [open, setOpen] = React.useState(false);
  const running = card.state === "working" || card.state === "starting" || card.state === "blocked" || card.state === "asking";
  const set = useDeskMutation((m: PermissionMode) => api.setMode(card.id, m), {
    onSuccess: (_o, m) => toast(running ? `${modeLabel(m)} from its next step.` : `${modeLabel(m)} when it next runs.`),
    onError: (e) => toast.error(e.message),
  });
  if (!card.permissionMode) return null;
  const chosen = normalizeMode(card.permissionMode);
  const live = card.liveMode && normalizeMode(card.liveMode);
  const label = modeLabel(chosen);
  const note = card.modeSwitching
    ? `Switches to ${label} at its next step.`
    : live && live !== chosen && running
      ? `Claude Code is running it in ${modeLabel(live)}.`
      : running
        ? "A switch reaches it at its next step."
        : "A switch applies when it next runs.";

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`Permission mode: ${label}`}
          className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-lg border border-border bg-white px-3 text-sm font-medium hover:bg-desk-fill"
        >
          <span className="font-normal text-desk-quiet">Mode</span>
          {label}
          {card.modeSwitching && <span className="size-1.5 rounded-full bg-amber-500" aria-label="switching" />}
          <ChevronDown className="size-3.5 text-desk-quiet" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" role="menu" aria-label="Permission mode" className="w-[300px] rounded-[10px] p-1.5">
        {modeChoices(chosen).map((m) => {
          const on = m.id === chosen;
          return (
            <button
              key={m.id}
              type="button"
              role="menuitemradio"
              aria-checked={on}
              disabled={set.isPending}
              onClick={() => {
                setOpen(false);
                if (!on) set.mutate(m.id);
              }}
              className="flex w-full cursor-pointer items-start gap-2.5 rounded-md px-2.5 py-2 text-left hover:bg-desk-fill"
            >
              <Check className={cn("mt-0.5 size-4 flex-none", on ? "opacity-100" : "opacity-0")} />
              <span className="min-w-0">
                <span className="block text-sm font-medium">{m.label}</span>
                <span className="block text-xs leading-[1.35] text-desk-quiet">{m.hint}</span>
              </span>
            </button>
          );
        })}
        <p className="m-0 mt-1 border-t border-desk-line px-2.5 pt-2 pb-1 text-xs text-desk-quiet">{note}</p>
      </PopoverContent>
    </Popover>
  );
}
