"use client";
/**
 * The Console: the session's conversation as Claude Code's terminal shows it,
 * and a composer that does what the terminal's prompt does: messages, slash
 * commands (with a menu), ! shell commands, @ files, pasted images, Esc to
 * stop, Shift+Tab to switch the permission mode, and a model picker.
 */
import * as React from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ChevronDown, ImagePlus, Plug, X } from "lucide-react";
import type { ConsoleEntry, PermissionMode, SessionPageDTO, SlashCommandDTO } from "@server/types";
import { api, useConsole, useDeskMutation } from "@/lib/api";
import { useDesk } from "@/components/desk-shell";
import { OutlineButton, QuestionForm } from "@/components/desk-ui";
import { PermissionPrompt, type PromptAnswer } from "@/components/session/left-panels";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

export const MODE_LABELS: Record<string, string> = {
  manual: "Ask for everything",
  default: "Ask for everything",
  acceptEdits: "Accept edits",
  plan: "Plan",
  auto: "Auto",
  bypassPermissions: "Skip all checks",
  dontAsk: "Don't ask",
};
/** The order Shift+Tab goes through, as in the terminal. */
const MODE_CYCLE: PermissionMode[] = ["manual", "acceptEdits", "plan", "auto"];

const STATE_LABEL: Record<string, string> = {
  starting: "Starting",
  running: "Working",
  idle: "Waiting for you",
  requires_action: "Needs your answer",
  exited: "Not running",
  unknown: "Not running",
};

// ---------------------------------------------------------------- transcript

/** Text with ``` fences shown as code blocks; everything else keeps its line breaks. */
function RichText({ text }: { text: string }) {
  const parts = text.split(/```[\w-]*\n?/);
  return (
    <>
      {parts.map((p, i) =>
        i % 2 ? (
          <pre key={i} className="my-1.5 overflow-x-auto rounded-lg bg-desk-fill p-3 font-mono text-[12.5px] leading-normal">
            {p.replace(/\n$/, "")}
          </pre>
        ) : (
          <span key={i} className="whitespace-pre-wrap">
            {p}
          </span>
        ),
      )}
    </>
  );
}

function Entry({ e }: { e: ConsoleEntry }) {
  const sub = e.sub ? "ml-5 border-l-2 border-desk-line pl-3" : "";
  switch (e.kind) {
    case "user":
      return (
        <div className={cn("flex gap-2 rounded-lg bg-desk-fill px-3 py-2 text-[14px] leading-relaxed", sub)}>
          <span aria-hidden="true" className="flex-none font-mono text-desk-quiet">
            {e.command === "!" ? "!" : "›"}
          </span>
          <span className={cn("min-w-0 whitespace-pre-wrap", e.command && "font-mono text-[13px]")}>
            {e.command === "!" ? e.text.replace(/^! /, "") : e.text}
            {e.images ? <span className="ml-1.5 text-desk-quiet">[{e.images} image{e.images === 1 ? "" : "s"}]</span> : null}
          </span>
        </div>
      );
    case "assistant":
      return (
        <div className={cn("text-[14.5px] leading-relaxed text-desk-ink", sub)}>
          <RichText text={e.text} />
          {e.streaming && <span aria-hidden="true" className="desk-pulse ml-0.5 inline-block h-4 w-1.5 translate-y-0.5 bg-desk-strong" />}
        </div>
      );
    case "thinking":
      return (
        <details className={cn("text-[13px] text-desk-quiet", sub)}>
          <summary className="cursor-pointer select-none">Thinking</summary>
          <div className="mt-1 whitespace-pre-wrap">{e.text}</div>
        </details>
      );
    case "tool":
      return (
        <details className={cn("group text-[13px]", sub)}>
          <summary className="flex cursor-pointer list-none items-center gap-2 select-none">
            <span
              aria-hidden="true"
              className={cn(
                "size-2 flex-none rounded-full",
                e.status === "running" ? "desk-pulse bg-working-dot" : e.status === "error" ? "bg-[#b91c1c]" : "bg-desk-strong",
              )}
            />
            <span className="min-w-0 truncate font-mono text-[12.5px] text-desk-mid">{e.text}</span>
            {e.status === "error" && <span className="flex-none text-[12px] text-error-ink">failed</span>}
          </summary>
          <div className="mt-1.5 ml-4 flex flex-col gap-1.5">
            <pre className="m-0 max-h-48 overflow-auto rounded-lg bg-desk-fill p-2.5 font-mono text-[12px] leading-normal whitespace-pre-wrap">{JSON.stringify(e.input, null, 2)}</pre>
            {e.result && <pre className="m-0 max-h-64 overflow-auto rounded-lg border border-desk-line p-2.5 font-mono text-[12px] leading-normal whitespace-pre-wrap">{e.result}</pre>}
          </div>
        </details>
      );
    case "output":
      return <pre className={cn("m-0 overflow-x-auto rounded-lg bg-desk-fill p-3 font-mono text-[12.5px] leading-normal whitespace-pre-wrap", e.tone === "error" && "text-error-ink", sub)}>{e.text}</pre>;
    case "notice":
      return <div className={cn("text-[13px]", e.tone === "error" ? "text-error-ink" : "text-desk-quiet", sub)}>{e.text}</div>;
    case "turn":
      return <div className={cn("border-t border-desk-line pt-1.5 text-[12px]", e.tone === "error" ? "text-error-ink" : "text-desk-quiet")}>{e.text}</div>;
  }
}

function Transcript({ entries }: { entries: ConsoleEntry[] | null }) {
  const ref = React.useRef<HTMLDivElement>(null);
  const atBottom = React.useRef(true);
  React.useLayoutEffect(() => {
    const el = ref.current;
    if (el && atBottom.current) el.scrollTop = el.scrollHeight;
  }, [entries]);
  return (
    <div
      ref={ref}
      onScroll={(e) => {
        const el = e.currentTarget;
        atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
      }}
      className="desk-scroll min-h-0 flex-1 overflow-y-auto"
      role="log"
      aria-label="Conversation"
      aria-live="polite"
    >
      <div className="mx-auto flex max-w-[860px] flex-col gap-3 px-10 py-6 max-[860px]:px-4">
        {entries === null && <p className="text-sm text-desk-quiet">Loading the conversation…</p>}
        {entries?.length === 0 && <p className="text-sm text-desk-quiet">Nothing here yet. The conversation shows up as Claude Code works.</p>}
        {entries?.map((e) => <Entry key={e.id} e={e} />)}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- needs you

/** The open question or permission request, answered right above the composer. */
function NeedsYou({ page }: { page: SessionPageDTO }) {
  const c = page.card;
  const q = c.question;
  const perm = c.blocked?.kind === "permission" ? c.blocked.permission : undefined;
  const answer = useDeskMutation((a: string) => api.answer(c.id, { questionId: q!.id, answer: a }), {
    onSuccess: (_o, a) => toast(`You answered: ${a}.`),
    onError: (e) => toast.error(e.message),
  });
  const decide = useDeskMutation((a: PromptAnswer) => api.permission(perm!.id, a), {
    onSuccess: (_o, a) => toast(a.decision === "allow" ? "Allowed. The session carries on." : "Denied. The session is told why."),
    onError: (e) => toast.error(e.message),
  });
  if (!q && !perm) return null;
  const box = "flex flex-col gap-2 rounded-xl border border-needs-dot/40 bg-desk-subtle p-3";
  const label = "text-[12px] font-medium text-needs-ink";
  if (q)
    return (
      <section aria-label="Needs your answer" className={box}>
        <span className={label}>Needs your answer{q.step ? ` · ${q.step.n} of ${q.step.of}` : ""}</span>
        <p className="m-0 text-[14.5px] font-medium">{q.question}</p>
        {q.detail && <pre className="desk-scroll m-0 max-h-32 overflow-auto rounded-lg bg-white p-2.5 font-sans text-[13px] leading-normal whitespace-pre-wrap">{q.detail}</pre>}
        <QuestionForm key={`${q.id}:${q.step?.n ?? 0}`} question={q} compact pending={answer.isPending} onAnswer={(a) => answer.mutate(a)} />
      </section>
    );
  return (
    <section aria-label="Needs your permission" className={box}>
      <span className={label}>{perm!.toolName === "Bash" ? "Run this command?" : `Allow ${perm!.toolName}?`}</span>
      <PermissionPrompt key={perm!.id} toolName={perm!.toolName} summary={perm!.summary} input={perm!.input} options={perm!.options} pending={decide.isPending} onAnswer={(a) => decide.mutate(a)} />
    </section>
  );
}

// ---------------------------------------------------------------- composer

type Suggest = { kind: "command"; items: SlashCommandDTO[] } | { kind: "file"; items: string[]; start: number } | null;

const SOURCE_LABEL: Record<SlashCommandDTO["source"], string> = { builtin: "Claude Code", custom: "Skill", plugin: "Plugin", mcp: "MCP", desk: "Desk" };

function readImage(file: File): Promise<{ mediaType: string; data: string; name: string }> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve({ mediaType: file.type, data: String(r.result).split(",")[1] ?? "", name: file.name || "image" });
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}

function Chip({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      {...props}
      className={cn("inline-flex h-7 cursor-pointer items-center gap-1 rounded-md border border-border bg-white px-2 text-[12.5px] font-medium text-desk-body hover:bg-desk-fill disabled:cursor-default disabled:opacity-60", props.className)}
    >
      {children}
    </button>
  );
}

function MenuItem({ children, onClick, active }: { children: React.ReactNode; onClick: () => void; active?: boolean }) {
  return (
    <button type="button" onClick={onClick} className={cn("flex w-full cursor-pointer flex-col items-start rounded-md px-2.5 py-1.5 text-left text-[13px] hover:bg-desk-fill", active && "bg-desk-fill font-medium")}>
      {children}
    </button>
  );
}

export function ConsoleView({ page }: { page: SessionPageDTO }) {
  const id = page.card.id;
  const t = page.terminal!;
  const entries = useConsole(id);
  const router = useRouter();
  const desk = useDesk();
  const [text, setText] = React.useState("");
  const [images, setImages] = React.useState<Array<{ mediaType: string; data: string; name: string }>>([]);
  const [suggest, setSuggest] = React.useState<Suggest>(null);
  const [pick, setPick] = React.useState(0);
  const [busy, setBusy] = React.useState(false);
  const [modelOpen, setModelOpen] = React.useState(false);
  const [modeOpen, setModeOpen] = React.useState(false);
  const [mcpOpen, setMcpOpen] = React.useState(false);
  const [rewindOpen, setRewindOpen] = React.useState(false);
  const [statusOpen, setStatusOpen] = React.useState(false);
  const [contextPct, setContextPct] = React.useState<number | null>(null);
  const box = React.useRef<HTMLTextAreaElement>(null);
  const hostRuntime = page.card.runtime === "host";
  const closed = page.card.state === "stopped" && page.card.stateLine === "Closed.";
  const running = t.state === "running";
  const mode = (t.permissionMode ?? "acceptEdits") as PermissionMode;
  const bashMode = text.startsWith("!");

  // Context use, after each turn.
  const turns = entries?.filter((e) => e.kind === "turn").length ?? 0;
  React.useEffect(() => {
    if (!t.live) return;
    api.contextUsage(id).then((c) => setContextPct(typeof c.percentage === "number" ? c.percentage : null), () => {});
  }, [id, t.live, turns]);

  // Suggestions for / at the start and @ in the current word.
  React.useEffect(() => {
    const el = box.current;
    const caret = el?.selectionStart ?? text.length;
    const before = text.slice(0, caret);
    if (/^\/\S*$/.test(before)) {
      const q = before.slice(1).toLowerCase();
      const items = t.commands.filter((c) => c.name.toLowerCase().includes(q)).sort((a, b) => Number(!a.name.toLowerCase().startsWith(q)) - Number(!b.name.toLowerCase().startsWith(q)));
      setSuggest(items.length ? { kind: "command", items: items.slice(0, 40) } : null);
      setPick(0);
      return;
    }
    const at = /(^|\s)@([^\s@]*)$/.exec(before);
    if (at) {
      const q = at[2]!;
      const start = caret - q.length - 1;
      const timer = setTimeout(() => {
        api.files(id, q).then((items) => setSuggest(items.length ? { kind: "file", items, start } : null), () => setSuggest(null));
        setPick(0);
      }, 120);
      return () => clearTimeout(timer);
    }
    setSuggest(null);
  }, [text, t.commands, id]);

  const choose = (i: number) => {
    if (!suggest) return;
    if (suggest.kind === "command") {
      const c = suggest.items[i]!;
      setText(`/${c.name}${c.argumentHint ? " " : ""}`);
      if (!c.argumentHint && c.route !== "send") {
        setSuggest(null);
        void submit(`/${c.name}`);
        return;
      }
    } else {
      const f = suggest.items[i]!;
      const caret = box.current?.selectionStart ?? text.length;
      setText(`${text.slice(0, suggest.start)}@${f} ${text.slice(caret)}`);
    }
    setSuggest(null);
    box.current?.focus();
  };

  const setModeTo = async (m: PermissionMode) => {
    try {
      await api.setMode(id, m);
      toast(`Mode: ${MODE_LABELS[m]}`);
    } catch (e: any) {
      toast.error(e.message);
    }
  };

  const copy = (cmd: string, what: string) => {
    void navigator.clipboard?.writeText(cmd).catch(() => {});
    toast(`${what} Copied: ${cmd}`);
  };

  /** What the desk does for its own commands. */
  const deskCommand = async (name: string, args: string, out: any) => {
    switch (name) {
      case "model":
        if (out?.result?.model) toast(`Model: ${out.result.model}`);
        else setModelOpen(true);
        return;
      case "permissions":
        if (out?.result?.permissionMode) toast(`Mode: ${MODE_LABELS[out.result.permissionMode] ?? out.result.permissionMode}`);
        else setModeOpen(true);
        return;
      case "mcp":
        return setMcpOpen(true);
      case "plugin":
        return router.push("/claude?tab=plugins");
      case "skills":
      case "agents":
        return router.push("/claude?tab=skills");
      case "login":
        return router.push("/claude?tab=account");
      case "rewind":
        return setRewindOpen(true);
      case "export":
        window.open(`/api/sessions/${id}/export`, "_blank");
        return;
      case "resume":
        return desk.openCommand();
      case "status":
        return setStatusOpen(true);
      case "terminal": {
        const r = await api.end(id);
        return copy(r.command, "The desk let go of the session.");
      }
      case "exit":
        return toast("Session ended. Its conversation is kept; send a message to start it again.");
    }
    void args;
  };

  async function submit(raw?: string) {
    const value = (raw ?? text).trim();
    if (!value && !images.length) return;
    setBusy(true);
    try {
      if (value.startsWith("!") && !raw) {
        await api.bash(id, value.slice(1));
        setText("!");
      } else if (value.startsWith("/") && !images.length) {
        const out = await api.command(id, value);
        if (out.route === "desk") await deskCommand(out.name!, out.args ?? "", out);
        else if (out.route === "terminal") copy(out.terminalCommand ?? "", `/${out.name} only works in Claude Code's terminal.`);
        setText("");
      } else {
        await api.send(id, value, images.map(({ mediaType, data }) => ({ mediaType, data })));
        setText("");
        setImages([]);
      }
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setBusy(false);
      box.current?.focus();
    }
  }

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (suggest) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        return setPick((p) => (p + 1) % suggest.items.length);
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        return setPick((p) => (p - 1 + suggest.items.length) % suggest.items.length);
      }
      if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
        e.preventDefault();
        return choose(pick);
      }
      if (e.key === "Escape") {
        e.preventDefault();
        return setSuggest(null);
      }
    }
    if (e.key === "Tab" && e.shiftKey) {
      e.preventDefault();
      const cur = MODE_CYCLE.indexOf(mode === "default" ? "manual" : mode);
      void setModeTo(MODE_CYCLE[(cur + 1) % MODE_CYCLE.length]!);
      return;
    }
    if (e.key === "Escape" && running) {
      e.preventDefault();
      api.interrupt(id).then(() => toast("Stopped. Claude waits for your next message."), (err) => toast.error(err.message));
      return;
    }
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void submit();
    }
  };

  const addFiles = async (files: FileList | File[]) => {
    const list = [...files].filter((f) => /^image\/(png|jpeg|gif|webp)$/.test(f.type));
    if (!list.length) return;
    if (list.some((f) => f.size > 5 * 1024 * 1024)) return toast.error("Images up to 5 MB each.");
    const read = await Promise.all(list.map(readImage));
    setImages((cur) => [...cur, ...read].slice(0, 6));
  };

  // Auto-grow the box up to about eight lines.
  React.useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [text]);

  const models = t.models.length ? t.models : [{ value: "default", displayName: "Default", description: "The model Claude Code picks" }];
  const canType = hostRuntime && !closed;

  return (
    <section aria-label="Console" className="flex min-h-0 flex-1 flex-col">
      <Transcript entries={entries} />
      <div className="flex-none border-t border-border bg-white">
        <div className="mx-auto flex max-w-[860px] flex-col gap-2 px-10 pt-3 pb-4 max-[860px]:px-4">
          <NeedsYou page={page} />
          {!hostRuntime && (
            <p className="m-0 text-[13px] text-desk-quiet">
              This session runs in the background, so the desk can only send it messages. Open it in Claude Code for commands.
            </p>
          )}
          <div className="relative">
            {suggest && (
              <div role="listbox" aria-label={suggest.kind === "command" ? "Commands" : "Files"} className="absolute bottom-full left-0 z-20 mb-1.5 max-h-72 w-full overflow-y-auto rounded-xl border border-border bg-white p-1 shadow-lg">
                {suggest.kind === "command"
                  ? suggest.items.map((c, i) => (
                      <button
                        key={c.name}
                        type="button"
                        role="option"
                        aria-selected={i === pick}
                        onMouseDown={(ev) => {
                          ev.preventDefault();
                          choose(i);
                        }}
                        className={cn("flex w-full cursor-pointer items-baseline gap-2 rounded-md px-2.5 py-1.5 text-left", i === pick && "bg-desk-fill")}
                      >
                        <span className="flex-none font-mono text-[13px]">/{c.name}</span>
                        {c.argumentHint && <span className="flex-none font-mono text-[12px] text-desk-quiet">{c.argumentHint}</span>}
                        <span className="min-w-0 flex-1 truncate text-[12.5px] text-desk-quiet">{c.route === "terminal" ? "Terminal only. " : ""}{c.description}</span>
                        <span className="flex-none text-[11px] text-desk-quiet">{SOURCE_LABEL[c.source]}</span>
                      </button>
                    ))
                  : suggest.items.map((f, i) => (
                      <button
                        key={f}
                        type="button"
                        role="option"
                        aria-selected={i === pick}
                        onMouseDown={(ev) => {
                          ev.preventDefault();
                          choose(i);
                        }}
                        className={cn("block w-full cursor-pointer truncate rounded-md px-2.5 py-1.5 text-left font-mono text-[12.5px]", i === pick && "bg-desk-fill")}
                      >
                        @{f}
                      </button>
                    ))}
              </div>
            )}
            {images.length > 0 && (
              <div className="mb-2 flex flex-wrap gap-2">
                {images.map((im, i) => (
                  <span key={i} className="relative">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={`data:${im.mediaType};base64,${im.data}`} alt={im.name} className="size-14 rounded-lg border border-border object-cover" />
                    <button
                      type="button"
                      aria-label={`Remove ${im.name}`}
                      onClick={() => setImages((cur) => cur.filter((_, j) => j !== i))}
                      className="absolute -top-1.5 -right-1.5 flex size-5 cursor-pointer items-center justify-center rounded-full border border-border bg-white"
                    >
                      <X className="size-3" />
                    </button>
                  </span>
                ))}
              </div>
            )}
            <div
              className={cn(
                "flex items-end gap-2 rounded-xl border px-3 py-2 focus-within:border-desk-strong focus-within:ring-[3px] focus-within:ring-ring/40",
                bashMode ? "border-desk-strong bg-desk-subtle" : "border-desk-input",
              )}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                void addFiles(e.dataTransfer.files);
              }}
            >
              <span aria-hidden="true" className="pb-[3px] font-mono text-[15px] text-desk-quiet">
                {bashMode ? "!" : "›"}
              </span>
              <textarea
                ref={box}
                rows={1}
                value={text}
                disabled={!canType}
                aria-label="Message, / for commands, ! for a shell command, @ for a file"
                placeholder={canType ? (running ? "Claude is working. Type to queue a message, Esc to stop" : "Message Claude. / for commands, ! for shell, @ for files") : "Messages only in the background runtime"}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={onKeyDown}
                onPaste={(e) => {
                  const files = [...e.clipboardData.files];
                  if (files.length) {
                    e.preventDefault();
                    void addFiles(files);
                  }
                }}
                className={cn("max-h-[200px] min-h-6 min-w-0 flex-1 resize-none bg-transparent py-0.5 text-[15px] leading-6 outline-none placeholder:text-desk-quiet", bashMode && "font-mono text-[14px]")}
              />
              <label className={cn("flex size-7 flex-none cursor-pointer items-center justify-center rounded-md text-desk-mid hover:bg-desk-fill", !canType && "pointer-events-none opacity-50")} aria-label="Attach an image">
                <ImagePlus className="size-4" />
                <input type="file" accept="image/png,image/jpeg,image/gif,image/webp" multiple className="sr-only" onChange={(e) => e.target.files && void addFiles(e.target.files)} />
              </label>
              <button
                type="button"
                onClick={() => void submit()}
                disabled={busy || !canType}
                className="h-7 flex-none cursor-pointer rounded-md bg-[#171717] px-3 text-[13px] font-medium text-[#fafafa] hover:bg-[#262626] disabled:opacity-50"
              >
                {bashMode ? "Run" : "Send"}
              </button>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 text-[12.5px] text-desk-quiet">
            <span className="mr-1 inline-flex items-center gap-1.5">
              <span aria-hidden="true" className={cn("size-2 rounded-full", running ? "desk-pulse bg-working-dot" : t.state === "requires_action" ? "bg-needs-dot" : t.live ? "bg-desk-strong" : "bg-desk-input")} />
              {STATE_LABEL[t.state] ?? t.state}
              {running && " · Esc to stop"}
            </span>
            <Popover open={modeOpen} onOpenChange={setModeOpen}>
              <PopoverTrigger asChild>
                <Chip disabled={!canType} aria-label={`Permission mode: ${MODE_LABELS[mode]}. Shift+Tab switches it.`}>
                  {MODE_LABELS[mode] ?? mode}
                  <ChevronDown className="size-3" />
                </Chip>
              </PopoverTrigger>
              <PopoverContent align="start" className="w-64 p-1">
                {(["manual", "acceptEdits", "plan", "auto", "dontAsk"] as PermissionMode[]).map((m) => (
                  <MenuItem
                    key={m}
                    active={(mode === "default" ? "manual" : mode) === m}
                    onClick={() => {
                      setModeOpen(false);
                      void setModeTo(m);
                    }}
                  >
                    {MODE_LABELS[m]}
                  </MenuItem>
                ))}
                <p className="m-0 px-2.5 pt-1 pb-1.5 text-[12px] text-desk-quiet">Shift+Tab in the box switches it too.</p>
              </PopoverContent>
            </Popover>
            <Popover open={modelOpen} onOpenChange={setModelOpen}>
              <PopoverTrigger asChild>
                <Chip disabled={!canType} aria-label={`Model: ${t.model ?? "default"}`}>
                  {t.model ?? "Default model"}
                  <ChevronDown className="size-3" />
                </Chip>
              </PopoverTrigger>
              <PopoverContent align="start" className="w-72 p-1">
                {models.map((m) => (
                  <MenuItem
                    key={m.value}
                    active={t.model === m.value}
                    onClick={() => {
                      setModelOpen(false);
                      api.setModel(id, m.value).then(() => toast(`Model: ${m.displayName}`), (e) => toast.error(e.message));
                    }}
                  >
                    <span>{m.displayName}</span>
                    {m.description && <span className="text-[12px] text-desk-quiet">{m.description}</span>}
                  </MenuItem>
                ))}
              </PopoverContent>
            </Popover>
            <McpChip id={id} open={mcpOpen} onOpenChange={setMcpOpen} live={t.live} count={t.mcp.length} />
            {contextPct !== null && <span title="Context window used">{Math.round(contextPct)}% context</span>}
            {t.costUsd ? <span>· ${t.costUsd.toFixed(t.costUsd < 0.1 ? 3 : 2)}</span> : null}
            {t.pendingBash > 0 && <span>· shell output goes with your next message</span>}
          </div>
        </div>
      </div>
      <RewindDialog id={id} entries={entries ?? []} open={rewindOpen} onOpenChange={setRewindOpen} />
      <StatusDialog page={page} open={statusOpen} onOpenChange={setStatusOpen} />
    </section>
  );
}

function McpChip({ id, open, onOpenChange, live, count }: { id: string; open: boolean; onOpenChange: (v: boolean) => void; live: boolean; count: number }) {
  const [servers, setServers] = React.useState<Array<{ name: string; status: string; error?: string }> | null>(null);
  React.useEffect(() => {
    if (open && live) api.sessionMcp(id).then(setServers, (e) => toast.error(e.message));
  }, [open, live, id]);
  const act = (name: string, action: "reconnect" | "enable" | "disable") =>
    api.sessionMcpAction(id, name, action).then(
      () => {
        toast(`${name}: ${action} done`);
        return api.sessionMcp(id).then(setServers);
      },
      (e) => toast.error(e.message),
    );
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <Chip disabled={!live} aria-label="MCP servers for this session">
          <Plug className="size-3" />
          {count ? `${count} MCP` : "MCP"}
        </Chip>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 p-2">
        <div className="px-1 pb-1.5 text-[13px] font-medium">MCP servers in this session</div>
        {!servers && <p className="m-0 px-1 text-[13px] text-desk-quiet">Loading…</p>}
        {servers?.map((s) => (
          <div key={s.name} className="flex items-center justify-between gap-2 rounded-md px-1 py-1 text-[13px]">
            <span className="min-w-0">
              <span className="block truncate font-medium">{s.name}</span>
              <span className="block text-[12px] text-desk-quiet">{s.error ?? s.status}</span>
            </span>
            <span className="flex flex-none gap-1">
              <Chip onClick={() => act(s.name, "reconnect")}>Reconnect</Chip>
              <Chip onClick={() => act(s.name, s.status === "disabled" ? "enable" : "disable")}>{s.status === "disabled" ? "Enable" : "Disable"}</Chip>
            </span>
          </div>
        ))}
        <a href="/claude?tab=mcp" className="mt-1 block px-1 text-[12.5px] text-desk-quiet underline underline-offset-[3px]">
          Add or sign in to servers
        </a>
      </PopoverContent>
    </Popover>
  );
}

function RewindDialog({ id, entries, open, onOpenChange }: { id: string; entries: ConsoleEntry[]; open: boolean; onOpenChange: (v: boolean) => void }) {
  const points = entries.filter((e) => e.kind === "user" && e.uuid && !e.command).reverse();
  const [chosen, setChosen] = React.useState<string | null>(null);
  const [preview, setPreview] = React.useState<{ canRewind: boolean; error?: string; filesChanged?: string[] } | null>(null);
  React.useEffect(() => {
    if (!open) {
      setChosen(null);
      setPreview(null);
    }
  }, [open]);
  const look = (uuid: string) => {
    setChosen(uuid);
    setPreview(null);
    api.rewind(id, uuid, true).then(setPreview, (e) => setPreview({ canRewind: false, error: e.message }));
  };
  const go = () =>
    api.rewind(id, chosen!, false).then(
      (r) => {
        toast(r.canRewind === false ? (r.error ?? "Could not rewind.") : `Files are back as they were. ${r.filesChanged?.length ?? 0} changed.`);
        onOpenChange(false);
      },
      (e) => toast.error(e.message),
    );
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[600px] max-w-[calc(100vw-32px)] sm:max-w-[600px]">
        <DialogTitle>Rewind files</DialogTitle>
        <DialogDescription>Put the files back as they were before one of your messages. The conversation stays as it is.</DialogDescription>
        <div className="flex max-h-72 flex-col gap-1 overflow-y-auto">
          {points.length === 0 && <p className="m-0 text-sm text-desk-quiet">No messages to go back to yet.</p>}
          {points.map((p) => (
            <MenuItem key={p.uuid} active={chosen === p.uuid} onClick={() => look(p.uuid!)}>
              <span className="line-clamp-2">{p.text}</span>
            </MenuItem>
          ))}
        </div>
        {chosen && (
          <div className="flex items-center justify-between gap-3 text-[13px]">
            <span className="text-desk-quiet">
              {!preview ? "Checking…" : preview.canRewind ? `${preview.filesChanged?.length ?? 0} file${preview.filesChanged?.length === 1 ? "" : "s"} would change: ${(preview.filesChanged ?? []).slice(0, 3).join(", ")}` : (preview.error ?? "Nothing to rewind.")}
            </span>
            <OutlineButton disabled={!preview?.canRewind} onClick={go}>
              Rewind
            </OutlineButton>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function StatusDialog({ page, open, onOpenChange }: { page: SessionPageDTO; open: boolean; onOpenChange: (v: boolean) => void }) {
  const t = page.terminal!;
  const rows: Array<[string, React.ReactNode]> = [
    ["Claude Code", t.version ?? "not seen yet"],
    ["Model", t.model ?? "default"],
    ["Mode", MODE_LABELS[t.permissionMode ?? ""] ?? t.permissionMode ?? ""],
    ["Folder", <span key="f" className="font-mono text-[12.5px]">{t.cwd}</span>],
    ["Session id", <span key="s" className="font-mono text-[12.5px]">{page.card.claudeId}</span>],
    ["MCP servers", t.mcp.map((m) => `${m.name} (${m.status})`).join(", ") || "none"],
    ["Skills", t.skills.join(", ") || "none"],
    ["Plugins", t.plugins.join(", ") || "none"],
    ["Subagents", t.agents.join(", ") || "none"],
  ];
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[600px] max-w-[calc(100vw-32px)] sm:max-w-[600px]">
        <DialogTitle>Status</DialogTitle>
        <DialogDescription>What this session runs with, as /status shows it.</DialogDescription>
        <dl className="m-0 grid max-h-[60vh] grid-cols-[130px_1fr] gap-x-4 gap-y-2 overflow-y-auto text-[13.5px]">
          {rows.map(([k, v]) => (
            <React.Fragment key={k}>
              <dt className="text-desk-quiet">{k}</dt>
              <dd className="m-0 min-w-0 break-words">{v}</dd>
            </React.Fragment>
          ))}
        </dl>
      </DialogContent>
    </Dialog>
  );
}
