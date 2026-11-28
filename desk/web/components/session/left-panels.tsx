"use client";
/**
 * The left column changes with the session's state. One focal point: the 32 px headline.
 */
import * as React from "react";
import { toast } from "sonner";
import type { SessionPageDTO } from "@server/types";
import { api, useActivity, useDeskMutation } from "@/lib/api";
import { ago } from "@/lib/format";
import { FilledButton, OutlineButton, QuestionForm } from "@/components/desk-ui";
import { cn } from "@/lib/utils";

const H = "m-0 text-[32px] leading-[1.15] font-semibold tracking-[-0.02em]";
const P = "m-0 mb-1.5 text-[15px] leading-[1.55] text-desk-body";

function Label({ tone, children }: { tone: "needs" | "working" | "finished" | "quiet"; children: React.ReactNode }) {
  return (
    <div
      className={cn(
        "text-[13px] font-semibold",
        tone === "needs" && "text-needs-ink",
        tone === "working" && "text-working-ink",
        tone === "finished" && "text-finished-ink",
        tone === "quiet" && "text-desk-quiet",
      )}
    >
      {children}
    </div>
  );
}

function Answered({ head, body, onChange }: { head: string; body: string; onChange?: () => void }) {
  return (
    <div role="status" className="flex flex-col gap-2 rounded-[10px] bg-desk-fill p-4">
      <div className="text-base font-semibold">{head}</div>
      <div className="text-sm leading-normal text-desk-body">{body}</div>
      {onChange && (
        <div>
          <button type="button" onClick={onChange} className="h-8 cursor-pointer rounded-lg border border-desk-input bg-white px-3 text-[13px] font-medium hover:bg-desk-fill">
            Change answer
          </button>
        </div>
      )}
    </div>
  );
}

function MessageField({ sessionId, placeholder, label, onSent }: { sessionId: string; placeholder: string; label: string; onSent?: (queued: boolean) => void }) {
  const [text, setText] = React.useState("");
  const [err, setErr] = React.useState(false);
  const send = useDeskMutation((t: string) => api.message(sessionId, t), {
    onSuccess: (out) => {
      setText("");
      toast(out.delivered ? "Sent. The session picks it up now." : "Sent. The session reads it before its next step.");
      onSent?.(out.queued);
    },
    onError: (e) => toast.error(e.message),
  });
  return (
    <>
      <form
        className="mt-1.5 flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!text.trim()) return setErr(true);
          send.mutate(text);
        }}
      >
        <input
          id="session-steer"
          type="text"
          aria-label={label}
          placeholder={placeholder}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setErr(false);
          }}
          className="h-11 min-w-0 flex-1 rounded-[10px] border border-desk-input px-3.5 text-[15px] outline-none placeholder:text-desk-quiet focus-visible:border-desk-strong focus-visible:ring-[3px] focus-visible:ring-ring/40"
        />
        <button type="submit" disabled={send.isPending} className="h-11 cursor-pointer rounded-[10px] border border-border bg-white px-4 text-sm font-medium hover:bg-desk-fill disabled:opacity-60">
          Send
        </button>
      </form>
      {err && (
        <p role="alert" className="m-0 text-[13px] text-error-ink">
          Type a message first.
        </p>
      )}
    </>
  );
}

export function LeftPanel({ page, now, onOpenChanges }: { page: SessionPageDTO; now: number; onOpenChanges: () => void }) {
  const s = page.card.state;
  if (s === "asking" && page.card.question) return <NeedsAnswer page={page} now={now} />;
  if (s === "working" || s === "starting") return <Working page={page} />;
  if (s === "finished") return <Finished page={page} now={now} onOpenChanges={onOpenChanges} />;
  if (s === "cloud") return <Cloud page={page} />;
  return <Blocked page={page} now={now} />;
}

// ---------------------------------------------------------------- needs your answer

function NeedsAnswer({ page, now }: { page: SessionPageDTO; now: number }) {
  const q = page.card.question!;
  const [answered, setAnswered] = React.useState<string | null>(null);
  // Several questions asked at once come one by one: the next one replaces this one.
  React.useEffect(() => setAnswered(null), [q.id, q.step?.n]);
  const answer = useDeskMutation((a: string) => api.answer(page.card.id, { questionId: q.id, answer: a }), {
    onSuccess: (_o, a) => {
      if (q.step && q.step.n < q.step.of) return toast(`You answered: ${a}.`);
      setAnswered(a);
      toast(`You answered: ${a}. The session picks up from here.`);
    },
    onError: (e) => toast.error(e.message),
  });
  return (
    <section aria-labelledby="q" className="flex flex-col gap-3.5">
      <Label tone={answered ? "quiet" : "needs"}>
        {answered ? "Answered just now" : `Needs your answer${q.step ? ` · ${q.step.n} of ${q.step.of}` : ""} · asked ${ago(q.askedAt, now)}`}
      </Label>
      <h2 id="q" className={H}>
        {q.question}
      </h2>
      <p className={P}>{q.context}</p>
      {q.detail && (
        <pre className="desk-scroll m-0 max-h-[220px] overflow-auto rounded-[10px] bg-desk-fill p-3.5 font-sans text-[14px] leading-normal whitespace-pre-wrap">{q.detail}</pre>
      )}
      {answered ? (
        <Answered head={`You answered: ${answered}`} body="The session picks up from here." />
      ) : (
        <QuestionForm question={q} pending={answer.isPending} onAnswer={(a) => answer.mutate(a)} />
      )}
    </section>
  );
}

// ---------------------------------------------------------------- working

function Working({ page }: { page: SessionPageDTO }) {
  const w = page.working;
  const activity = useActivity(page.card.id, w?.activity);
  const latest = w?.latest ?? [];
  return (
    <section aria-labelledby="q" className="flex flex-col gap-3.5">
      <div className="flex min-w-0 items-center gap-2 text-[13px]">
        <span aria-hidden="true" className="desk-pulse size-2 flex-none rounded-full bg-working-dot" />
        <span className="flex-none font-semibold text-working-ink">{page.card.state === "starting" ? "Starting" : "Working now"}</span>
        {activity && (
          <span
            key={activity.at}
            className="desk-tick block h-5 min-w-0 flex-1 truncate font-mono text-[12.5px] leading-5 text-desk-mid"
            aria-live="polite"
            aria-label={`Latest line from Claude Code: ${activity.line}`}
          >
            {activity.line}
          </span>
        )}
      </div>
      <h2 id="q" className={H}>
        {w?.doing ?? page.card.title}
      </h2>
      {w?.approach && <p className={P}>{w.approach}</p>}
      {latest.length > 0 && (
        <div>
          <div className="pb-1.5 text-[13px] font-medium text-desk-quiet">Latest</div>
          <ul className="m-0 list-none p-0">
            {latest.map((e, i) => (
              <li key={i} className="flex justify-between gap-3 border-t border-desk-line py-2 text-sm">
                <span className="min-w-0">{e.text}</span>
                <span className="flex-none text-[13px] text-desk-quiet">{ago(e.at)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <MessageField sessionId={page.card.id} label="Message to the session" placeholder="Tell it something, or change direction" />
      <p className="m-0 text-[13px] leading-normal text-desk-quiet">It keeps working while you type. If it needs a decision, the question appears here.</p>
    </section>
  );
}

// ---------------------------------------------------------------- finished

function Finished({ page, now, onOpenChanges }: { page: SessionPageDTO; now: number; onOpenChanges: () => void }) {
  const f = page.finished;
  const pr = f?.prUrl;
  const prNo = pr?.split("/").pop();
  const [decided, setDecided] = React.useState<{ head: string; body: string } | null>(null);
  const merge = useDeskMutation(() => api.merge(page.card.id), {
    onSuccess: (out) => {
      if (out.opened) {
        window.open(out.opened, "_blank", "noopener");
        setDecided({ head: `Opened pull request #${prNo}`, body: "Merge it on GitHub. The session stays here until you close it." });
      } else setDecided({ head: `You merged pull request #${prNo}`, body: "Merged into main. The session is done." });
    },
    onError: (e) => toast.error(e.message),
  });
  const change = useDeskMutation((t: string) => api.change(page.card.id, t), {
    onSuccess: (_o, t) => setDecided({ head: `You asked for a change`, body: `“${t}”. The session reopens with your note and reports back here.` }),
    onError: (e) => toast.error(e.message),
  });
  const close = useDeskMutation(() => api.close(page.card.id), {
    onSuccess: () => setDecided({ head: "You closed the session", body: "It leaves Home. Nothing was deleted." }),
    onError: (e) => toast.error(e.message),
  });
  const options = [
    pr
      ? { title: `Merge pull request #${prNo}`, consequence: "It merges into main.", tag: page.testsPass ? "Checks passed" : undefined, recommended: true, run: () => merge.mutate(undefined) }
      : { title: "Close the session", consequence: "It leaves Home. Nothing is deleted.", recommended: true, run: () => close.mutate(undefined) },
    { title: "Ask for a change", consequence: "Reopens the session with your note.", run: () => document.getElementById("finish-change")?.focus() },
    { title: "Leave it open", consequence: "Nothing is merged. Decide later.", run: () => setDecided({ head: "Left open", body: "Nothing was merged. It stays under Ready to review." }) },
  ];
  return (
    <section aria-labelledby="q" className="flex flex-col gap-3.5">
      <Label tone={decided ? "quiet" : "finished"}>{decided ? "Decided just now" : `Finished ${ago(page.card.stateSince, now)} · needs your review`}</Label>
      <h2 id="q" className={H}>
        Ready to merge?
      </h2>
      <p className={P}>
        {f?.summary || "Every task is done."}{" "}
        <button type="button" onClick={onOpenChanges} className="cursor-pointer text-desk-quiet underline underline-offset-[3px]">
          See the changes
        </button>
      </p>
      {decided ? (
        <Answered head={decided.head} body={decided.body} onChange={() => setDecided(null)} />
      ) : (
        <div className="flex flex-col gap-2">
          {options.map((o, i) => (
            <button
              key={i}
              type="button"
              onClick={o.run}
              className={cn(
                "flex w-full cursor-pointer items-center justify-between gap-3 rounded-[10px] border bg-white px-3.5 py-3 text-left hover:bg-desk-fill",
                o.recommended ? "border-[#171717]" : "border-border",
              )}
            >
              <span>
                <span className="block text-[15px] font-medium">{o.title}</span>
                <span className="mt-0.5 block text-[13px] text-desk-quiet">{o.consequence}</span>
              </span>
              {"tag" in o && o.tag && <span className="flex-none rounded-md bg-[#171717] px-2 py-0.5 text-xs font-medium text-[#fafafa]">{o.tag}</span>}
            </button>
          ))}
          <ChangeField onSend={(t) => change.mutate(t)} pending={change.isPending} />
        </div>
      )}
    </section>
  );
}

function ChangeField({ onSend, pending }: { onSend: (t: string) => void; pending: boolean }) {
  const [text, setText] = React.useState("");
  const [err, setErr] = React.useState(false);
  return (
    <>
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!text.trim()) return setErr(true);
          onSend(text.trim());
        }}
      >
        <input
          id="finish-change"
          type="text"
          aria-label="What to change"
          placeholder="Or tell it what to change"
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setErr(false);
          }}
          className="h-11 min-w-0 flex-1 rounded-[10px] border border-desk-input px-3.5 text-[15px] outline-none placeholder:text-desk-quiet focus-visible:border-desk-strong focus-visible:ring-[3px] focus-visible:ring-ring/40"
        />
        <button type="submit" disabled={pending} className="h-11 cursor-pointer rounded-[10px] border border-border bg-white px-4 text-sm font-medium hover:bg-desk-fill disabled:opacity-60">
          Send
        </button>
      </form>
      {err && (
        <p role="alert" className="m-0 text-[13px] text-error-ink">
          Say what to change first.
        </p>
      )}
    </>
  );
}

// ---------------------------------------------------------------- blocked, stopped, ended

export type PromptAnswer = { decision: "allow" | "deny"; option?: number; input?: unknown; message?: string };

/** A permission prompt with the choices Claude Code's own dialog gives. */
export function PermissionPrompt({
  toolName,
  summary,
  input,
  options,
  pending,
  onAnswer,
  footnote,
}: {
  toolName: string;
  summary: string;
  input: unknown;
  options?: Array<{ id: number; label: string }>;
  pending: boolean;
  onAnswer: (a: PromptAnswer) => void;
  footnote?: string;
}) {
  const inp = (input ?? {}) as Record<string, unknown>;
  const shown = String(inp.command ?? inp.file_path ?? inp.url ?? JSON.stringify(input, null, 2));
  // Only a card the desk holds can carry an edited command (Claude Code's "Tab to amend").
  const editable = toolName === "Bash" && typeof inp.command === "string" && !footnote;
  const [editing, setEditing] = React.useState(false);
  const [command, setCommand] = React.useState(shown);
  const [note, setNote] = React.useState("");
  const edited = editing && command.trim() && command !== shown ? { ...inp, command } : undefined;
  return (
    <>
      <p className={P}>The session {summary.replace(/: .*/, "")}:</p>
      {editing ? (
        <textarea
          aria-label="Command"
          autoFocus
          onFocus={(e) => e.currentTarget.setSelectionRange(e.currentTarget.value.length, e.currentTarget.value.length)}
          value={command}
          onChange={(e) => setCommand(e.target.value)}
          rows={Math.min(8, command.split("\n").length + 1)}
          className="resize-y rounded-[10px] border border-desk-input p-3.5 font-mono text-[13px] leading-normal outline-none focus-visible:border-desk-strong focus-visible:ring-[3px] focus-visible:ring-ring/40"
        />
      ) : (
        <pre className="m-0 overflow-auto rounded-[10px] bg-desk-fill p-3.5 font-mono text-[13px] leading-normal whitespace-pre-wrap">{shown}</pre>
      )}
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap gap-2">
          <FilledButton onClick={() => onAnswer({ decision: "allow", input: edited })} disabled={pending}>
            {edited ? "Allow edited command" : "Allow"}
          </FilledButton>
          {options?.map((o) => (
            <OutlineButton key={o.id} onClick={() => onAnswer({ decision: "allow", option: o.id, input: edited })} disabled={pending} className="h-auto min-h-9 py-1.5 text-left">
              {o.label}
            </OutlineButton>
          ))}
          {editable && !editing && <OutlineButton onClick={() => setEditing(true)}>Edit command</OutlineButton>}
        </div>
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            onAnswer({ decision: "deny", message: note.trim() || undefined });
          }}
        >
          <input
            aria-label="What to do instead"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="No, and tell it what to do instead (optional)"
            className="h-9 min-w-0 flex-1 rounded-lg border border-desk-input px-3 text-sm outline-none placeholder:text-desk-quiet focus-visible:border-desk-strong focus-visible:ring-[3px] focus-visible:ring-ring/40"
          />
          <OutlineButton type="submit" disabled={pending}>
            Deny
          </OutlineButton>
        </form>
      </div>
      {footnote && <p className="m-0 text-[13px] leading-normal text-desk-quiet">{footnote}</p>}
    </>
  );
}

function Blocked({ page, now }: { page: SessionPageDTO; now: number }) {
  const c = page.card;
  const b = c.blocked;
  const retry = useDeskMutation(() => api.retry(c.id), { onSuccess: () => toast("Trying again."), onError: (e) => toast.error(e.message) });
  const close = useDeskMutation(() => api.close(c.id), { onSuccess: () => toast("Closed. It leaves Home; nothing was deleted."), onError: (e) => toast.error(e.message) });
  const decide = useDeskMutation((a: PromptAnswer) => api.permission(b!.permission!.id, a), {
    onSuccess: (_o, a) => toast(a.decision === "allow" ? "Allowed. The session carries on." : "Denied. The session is told why."),
    onError: (e) => toast.error(e.message),
  });
  const answerStranded = useDeskMutation((a: PromptAnswer) => api.answerStranded(c.id, { decision: a.decision, message: a.message }), {
    onSuccess: (_o, a) => toast(a.decision === "allow" ? "Allowed. The session resumes and runs it." : "Denied. The session resumes without it."),
    onError: (e) => toast.error(e.message),
  });
  const copy = (cmd: string) => {
    void navigator.clipboard?.writeText(cmd).catch(() => {});
    toast(`Copied: ${cmd}`);
  };

  let head = "Needs you";
  let body: React.ReactNode = null;
  let actions: React.ReactNode = null;
  if (b?.kind === "permission" && b.permission) {
    head = b.permission.toolName === "Bash" ? "Run this command?" : `Allow ${b.permission.toolName}?`;
    body = (
      <PermissionPrompt
        key={b.permission.id}
        toolName={b.permission.toolName}
        summary={b.permission.summary}
        input={b.permission.input}
        options={b.permission.options}
        pending={decide.isPending}
        onAnswer={(a) => decide.mutate(a)}
      />
    );
  } else if (b?.kind === "permission" && b.stranded) {
    head = b.stranded.toolName === "Bash" ? "Run this command?" : `Allow ${b.stranded.toolName}?`;
    body = (
      <PermissionPrompt
        key={JSON.stringify(b.stranded.input)}
        toolName={b.stranded.toolName}
        summary={b.stranded.summary}
        input={b.stranded.input}
        pending={answerStranded.isPending}
        onAnswer={(a) => answerStranded.mutate(a)}
        footnote="Claude Code holds this in its own dialog, for example because the desk restarted while it waited. Answering here stops the session and resumes it with your answer."
      />
    );
  } else if (b?.kind === "permission" || b?.kind === "input") {
    // Claude Code's dialog holds it and the desk could not read what it waits on.
    head = b.kind === "permission" ? "Approve in the terminal" : "It is waiting for input";
    body = (
      <p className={P}>
        It {c.stateLine.replace(/^Permission: /, "").replace(/\.?\s*Approve it in Claude Code\.?$/, "").replace(/\.$/, "")}. Claude Code asks this in its own dialog, so answer it there.
      </p>
    );
    actions = b.command ? (
      <div className="flex flex-wrap items-center gap-2">
        <code className="rounded-lg bg-desk-fill px-3 py-2 font-mono text-[13px]">{b.command}</code>
        <OutlineButton onClick={() => copy(b.command!)}>Copy</OutlineButton>
      </div>
    ) : null;
  } else if (b?.kind === "untrusted") {
    head = "Trust the project folder";
    body = <p className={P}>{b.text}</p>;
    actions = (
      <div className="flex flex-col gap-2">
        {b.command && (
          <div className="flex flex-wrap items-center gap-2">
            <code className="rounded-lg bg-desk-fill px-3 py-2 font-mono text-[13px]">{b.command}</code>
            <OutlineButton onClick={() => copy(b.command!)}>Copy</OutlineButton>
          </div>
        )}
        <div>
          <FilledButton onClick={() => retry.mutate(undefined)} disabled={retry.isPending}>
            Try again
          </FilledButton>
        </div>
      </div>
    );
  } else if (c.state === "failed" || b?.kind === "failed") {
    head = "The session failed";
    body = <p className={P}>{b?.text ?? "Claude Code reported a failure."} Its log has the details.</p>;
    actions = (
      <div className="flex flex-wrap items-center gap-2">
        {b?.command && <code className="rounded-lg bg-desk-fill px-3 py-2 font-mono text-[13px]">{b.command}</code>}
        {b?.command && <OutlineButton onClick={() => copy(b.command!)}>Copy</OutlineButton>}
        <OutlineButton onClick={() => retry.mutate(undefined)}>Start it again</OutlineButton>
      </div>
    );
  } else {
    head = c.state === "idle" ? "It stopped without reporting back" : c.state === "ended" ? "The session ended" : "Stopped";
    body = <p className={P}>Send it a message to pick up where it left off, or close it if the work is done.</p>;
  }

  return (
    <section aria-labelledby="q" className="flex flex-col gap-3.5">
      <Label tone="needs">
        {c.state === "blocked" ? "Needs you" : c.state === "failed" ? "Failed" : c.state === "idle" ? "Stopped" : c.state === "ended" ? "Ended" : "Stopped"} · {ago(c.stateSince, now)}
      </Label>
      <h2 id="q" className={H}>
        {head}
      </h2>
      {body}
      {actions}
      {(c.state === "idle" || c.state === "stopped" || c.state === "ended") && (
        <>
          <MessageField sessionId={c.id} label="Message to the session" placeholder="Tell it what to do next" />
          <div>
            <OutlineButton onClick={() => close.mutate(undefined)} disabled={close.isPending}>
              Close the session
            </OutlineButton>
          </div>
        </>
      )}
    </section>
  );
}

function Cloud({ page }: { page: SessionPageDTO }) {
  return (
    <section aria-labelledby="q" className="flex flex-col gap-3.5">
      <Label tone="working">Running in the cloud</Label>
      <h2 id="q" className={H}>
        {page.card.title}
      </h2>
      <p className={P}>Cloud sessions cannot reach the desk on this computer, so they do not report here in v1. Follow it on claude.ai.</p>
      {page.card.cloudUrl && (
        <div>
          <a href={page.card.cloudUrl} target="_blank" rel="noreferrer" className="inline-flex h-9 items-center rounded-lg border border-border px-3.5 text-sm font-medium hover:bg-desk-fill">
            Open on claude.ai
          </a>
        </div>
      )}
    </section>
  );
}
