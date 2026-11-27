"use client";
import * as React from "react";
import { Check, ArrowRight } from "lucide-react";
import type { ItemDTO, QuestionDTO, ShotPairDTO } from "@server/types";
import { cn } from "@/lib/utils";

// ---------------------------------------------------------------- status dot

export type DotKind = "done" | "wait" | "run" | "todo";

export function dotKind(status: ItemDTO["status"]): DotKind {
  if (status === "done" || status === "fixed") return "done";
  if (status === "waiting") return "wait";
  if (status === "running") return "run";
  return "todo";
}

export function StatusDot({ kind }: { kind: DotKind }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "flex size-4 flex-none items-center justify-center rounded-full border-[1.5px]",
        kind === "done" && "border-[#171717] bg-[#171717]",
        kind === "wait" && "border-needs-dot bg-needs",
        kind === "run" && "border-[#171717] bg-white",
        kind === "todo" && "border-desk-input bg-white",
      )}
    >
      {kind === "done" && <Check className="size-[9px] text-white" strokeWidth={4} />}
    </span>
  );
}

export function ProgressBar({ done, total }: { done: number; total: number }) {
  const w = total ? `${Math.round((done / total) * 100)}%` : "0%";
  return (
    <span aria-hidden="true" className="block h-1 rounded-[2px] bg-desk-pressed">
      <span className="block h-1 rounded-[2px] bg-[#171717]" style={{ width: w }} />
    </span>
  );
}

// ---------------------------------------------------------------- shot frames

/** Grey drawings that stand in for screenshots in the sample data, as in the design boards. */
function SampleDrawing({ kind, big }: { kind: string; big?: boolean }) {
  const bar = (w: string, dark?: boolean) => (
    <span className={cn("block rounded-[2px]", big ? "h-2.5" : "h-1", dark ? "bg-desk-strong" : "bg-desk-input")} style={{ width: w }} />
  );
  const card = (bold?: boolean) => (
    <span className={cn("flex-1 rounded-md bg-white", bold ? "border-2 border-[#171717]" : "border border-desk-input")} />
  );
  switch (kind) {
    case "paragraphs":
      return (
        <span className={cn("flex h-full flex-col justify-center", big ? "gap-3" : "gap-[5px]")}>
          {bar("34%", true)}
          {bar("92%")}
          {bar("78%")}
          {bar("30%", true)}
          {bar("88%")}
          {bar("60%")}
        </span>
      );
    case "toggle":
      return (
        <span className={cn("flex h-full flex-col", big ? "gap-[13px]" : "gap-1.5")}>
          <span className={cn("flex w-[36%] flex-none self-center rounded-full border border-desk-strong bg-white p-px", big ? "h-[22px]" : "h-2.5")}>
            <span className="flex-1 rounded-full bg-[#171717]" />
            <span className="flex-1" />
          </span>
          <span className={cn("flex flex-1", big ? "gap-[13px]" : "gap-1.5")}>
            {card()}
            {card(true)}
            {card()}
          </span>
        </span>
      );
    case "phone-squeezed":
    case "phone-stacked":
      return (
        <span className="flex h-full justify-center">
          <span className={cn("flex w-[30%] rounded-lg border border-desk-strong bg-white p-2.5", kind === "phone-stacked" ? "flex-col gap-3" : "gap-0.5")}>
            {card()}
            {card(true)}
            {card()}
          </span>
        </span>
      );
    default:
      return (
        <span className={cn("flex h-full", big ? "gap-[13px]" : "gap-1.5")}>
          {card()}
          {card(true)}
          {card()}
        </span>
      );
  }
}

export function ShotFrame({
  pair,
  side,
  big,
  missingText,
  className,
}: {
  pair: ShotPairDTO;
  side: "before" | "after";
  big?: boolean;
  missingText?: string;
  className?: string;
}) {
  const real = pair[side];
  const sample = pair.sample?.[side];
  const h = big ? "h-[300px]" : "h-24";
  if (real)
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={real.url}
        alt={`${pair.label}, ${side}`}
        className={cn(h, "fr w-full rounded-lg border border-border bg-desk-fill object-cover object-top", className)}
      />
    );
  if (sample)
    return (
      <span aria-hidden={!big} role={big ? "img" : undefined} aria-label={big ? `${pair.label}, ${side} (sample)` : undefined} className={cn(h, "fr block rounded-lg border border-border bg-desk-fill", big ? "p-8" : "p-2.5", className)}>
        <SampleDrawing kind={sample} big={big} />
      </span>
    );
  return (
    <span className={cn(h, "fr flex items-center justify-center rounded-lg border border-dashed border-desk-strong text-center text-desk-mid", big ? "p-8 text-sm" : "p-2.5 text-xs leading-[1.4]", className)}>
      {missingText ?? "Appears when this task is done"}
    </span>
  );
}

/** 40 by 26 thumbnail for the Home hover card. */
export function MiniThumb({ pair, side }: { pair: ShotPairDTO; side: "before" | "after" }) {
  const real = pair[side];
  const sample = pair.sample?.[side];
  if (real)
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={real.url} alt="" aria-hidden="true" className="h-[26px] w-10 flex-none rounded border border-border object-cover object-top" />;
  if (!sample) return <span aria-hidden="true" className="h-[26px] w-10 flex-none rounded border border-dashed border-desk-strong" />;
  return (
    <span aria-hidden="true" className="flex h-[26px] w-10 flex-none flex-col justify-center gap-0.5 rounded border border-border bg-desk-fill p-1">
      {sample === "paragraphs" ? (
        <>
          <span className="h-0.5 w-[40%] bg-desk-strong" />
          <span className="h-0.5 w-[90%] bg-desk-input" />
          <span className="h-0.5 w-[70%] bg-desk-input" />
        </>
      ) : (
        <span className="flex h-full gap-0.5">
          <span className="flex-1 rounded-[1px] border border-desk-input bg-white" />
          <span className="flex-1 rounded-[1px] border border-[#171717] bg-white" />
          <span className="flex-1 rounded-[1px] border border-desk-input bg-white" />
        </span>
      )}
    </span>
  );
}

export function PairThumb({ pair, onOpen }: { pair: ShotPairDTO; onOpen: () => void }) {
  const hasAfter = !!(pair.after || pair.sample?.after);
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={`${pair.label}, before and after. Open in detail.`}
      className="group flex min-w-0 cursor-pointer flex-col gap-2 text-left [&:hover_.fr]:border-desk-strong"
    >
      <span className="truncate text-sm font-medium">{pair.label}</span>
      <span className="flex items-start gap-2">
        <span className="flex min-w-0 flex-1 flex-col gap-[5px]">
          <ShotFrame pair={pair} side="before" missingText="Not captured" />
          <span className="text-xs text-desk-quiet">Before</span>
        </span>
        <span aria-hidden="true" className="mt-[41px] inline-flex flex-none text-desk-quiet">
          <ArrowRight className="size-3.5" />
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-[5px]">
          <ShotFrame pair={pair} side="after" />
          <span className="text-xs text-desk-quiet">{hasAfter ? "After" : "After, not captured yet"}</span>
        </span>
      </span>
    </button>
  );
}

// ---------------------------------------------------------------- question form

export function QuestionForm({
  question,
  onAnswer,
  pending,
  compact,
  placeholder = "Or type your own answer",
  autoFocusFirst,
}: {
  question: Pick<QuestionDTO, "options">;
  onAnswer: (answer: string) => void;
  pending?: boolean;
  compact?: boolean;
  placeholder?: string;
  autoFocusFirst?: boolean;
}) {
  const [custom, setCustom] = React.useState("");
  const [err, setErr] = React.useState(false);
  const send = () => {
    const v = custom.trim();
    if (!v) return setErr(true);
    onAnswer(v);
  };
  return (
    <div className={cn("flex flex-col", compact ? "gap-1.5" : "gap-2")}>
      {question.options.map((o, i) => (
        <button
          key={i}
          type="button"
          disabled={pending}
          autoFocus={autoFocusFirst && i === 0}
          onClick={() => onAnswer(o.title)}
          className={cn(
            "flex w-full cursor-pointer items-center justify-between gap-3 rounded-[10px] border bg-white text-left hover:bg-desk-fill disabled:opacity-60",
            compact ? "gap-2.5 px-3 py-[9px]" : "px-3.5 py-3",
            o.recommended ? "border-[#171717]" : "border-border",
          )}
        >
          <span className="min-w-0">
            <span className={cn("block font-medium", compact ? "text-sm" : "text-[15px]")}>{o.title}</span>
            <span className={cn("block text-desk-quiet", compact ? "mt-px text-xs" : "mt-0.5 text-[13px]")}>{o.consequence}</span>
          </span>
          {(o.recommended || o.tag) && (
            <span className={cn("flex-none rounded-md bg-[#171717] font-medium text-[#fafafa]", compact ? "px-[7px] py-0.5 text-[11px]" : "px-2 py-0.5 text-xs")}>
              {o.tag ?? "Recommended"}
            </span>
          )}
        </button>
      ))}
      <form
        className={cn("flex", compact ? "mt-0.5 gap-1.5" : "gap-2")}
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        <input
          type="text"
          aria-label="Your own answer"
          placeholder={placeholder}
          value={custom}
          disabled={pending}
          onChange={(e) => {
            setCustom(e.target.value);
            setErr(false);
          }}
          className={cn(
            "min-w-0 flex-1 rounded-[10px] border border-desk-input px-3 text-foreground outline-none placeholder:text-desk-quiet focus-visible:border-desk-strong focus-visible:ring-[3px] focus-visible:ring-ring/40",
            compact ? "h-[38px] text-sm" : "h-11 px-3.5 text-[15px]",
          )}
        />
        <button
          type="submit"
          disabled={pending}
          className={cn("cursor-pointer rounded-[10px] border border-border bg-white font-medium hover:bg-desk-fill disabled:opacity-60", compact ? "h-[38px] px-3.5 text-[13px]" : "h-11 px-4 text-sm")}
        >
          Send
        </button>
      </form>
      {err && (
        <p role="alert" className={cn("m-0 text-error-ink", compact ? "text-xs" : "text-[13px]")}>
          Type an answer first.
        </p>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- small buttons

export function QuietLink({ children, onClick, className }: { children: React.ReactNode; onClick?: () => void; className?: string }) {
  return (
    <button type="button" onClick={onClick} className={cn("cursor-pointer text-[13px] text-desk-quiet underline underline-offset-[3px] hover:text-desk-body", className)}>
      {children}
    </button>
  );
}

export function OutlineButton({ children, className, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      {...props}
      className={cn("inline-flex h-9 cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-border bg-white px-3.5 text-sm font-medium text-foreground hover:bg-desk-fill disabled:opacity-60", className)}
    >
      {children}
    </button>
  );
}

export function FilledButton({ children, className, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      {...props}
      className={cn("inline-flex h-9 cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-[#171717] bg-[#171717] px-3.5 text-sm font-medium text-[#fafafa] hover:bg-[#262626] disabled:opacity-60", className)}
    >
      {children}
    </button>
  );
}
