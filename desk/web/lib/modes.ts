/** Claude Code's permission modes, named as Claude Code names them. */
import type { PermissionMode } from "@/lib/api";

export const MODE_LABELS: Record<PermissionMode, { label: string; hint: string }> = {
  manual: { label: "Manual", hint: "Asks before edits and shell commands" },
  default: { label: "Manual", hint: "Asks before edits and shell commands" },
  acceptEdits: { label: "Accept edits", hint: "Edits run; shell commands ask first" },
  auto: { label: "Auto", hint: "Claude Code approves safe steps itself" },
  plan: { label: "Plan", hint: "Plans first and changes nothing until you approve" },
  bypassPermissions: { label: "Bypass permissions", hint: "Nothing asks" },
  dontAsk: { label: "Don't ask", hint: "Refuses anything not pre-approved" },
};

/** Claude Code reports Manual as "default". */
export function normalizeMode(m: PermissionMode): PermissionMode {
  return m === "default" ? "manual" : m;
}

export function modeLabel(m: PermissionMode): string {
  return MODE_LABELS[normalizeMode(m)]?.label ?? m;
}

/** Manual, Accept edits and Auto, plus `current` when it is another mode (set in desk.config.json). */
export function modeChoices(current: PermissionMode): Array<{ id: PermissionMode; label: string; hint: string }> {
  const ids: PermissionMode[] = ["manual", "acceptEdits", "auto"];
  const c = normalizeMode(current);
  if (!ids.includes(c)) ids.push(c);
  return ids.map((id) => ({ id, ...MODE_LABELS[id] }));
}
