"use client";
/**
 * Opens on hover, focus and click; closes with Escape. Keyboard users press Tab
 * from the trigger to move into the panel, and Shift+Tab to come back.
 * Built on Radix Popover so the content is focusable (a HoverCard's is not).
 */
import * as React from "react";
import { Popover as P } from "radix-ui";
import { cn } from "@/lib/utils";

const TABBABLE = 'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

function tabbables(root: HTMLElement | null): HTMLElement[] {
  if (!root) return [];
  return Array.from(root.querySelectorAll<HTMLElement>(TABBABLE)).filter((el) => !el.hasAttribute("disabled") && el.offsetParent !== null);
}

function focusAfter(el: HTMLElement) {
  const all = tabbables(document.body).filter((x) => !x.closest("[data-hover-panel]"));
  const i = all.indexOf(el);
  all[i + 1]?.focus();
}

export interface HoverPanelProps {
  trigger: React.ReactElement;
  children: React.ReactNode;
  side?: "top" | "bottom" | "left" | "right";
  align?: "start" | "center" | "end";
  sideOffset?: number;
  className?: string;
  /** Open when the trigger is clicked (rows). Cards navigate on click instead. */
  openOnClick?: boolean;
  openDelay?: number;
  closeDelay?: number;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  label?: string;
}

export function HoverPanel({
  trigger,
  children,
  side = "bottom",
  align = "end",
  sideOffset = 4,
  className,
  openOnClick = true,
  openDelay = 250,
  closeDelay = 150,
  open: controlled,
  onOpenChange,
  label,
}: HoverPanelProps) {
  const [uncontrolled, setUncontrolled] = React.useState(false);
  const open = controlled ?? uncontrolled;
  const setOpen = React.useCallback(
    (v: boolean) => {
      setUncontrolled(v);
      onOpenChange?.(v);
    },
    [onOpenChange],
  );
  const timer = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const triggerRef = React.useRef<HTMLElement | null>(null);
  const contentRef = React.useRef<HTMLDivElement | null>(null);

  const schedule = (v: boolean, ms: number) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setOpen(v), ms);
  };
  React.useEffect(() => () => clearTimeout(timer.current), []);

  const onTriggerKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Tab" && !e.shiftKey && open) {
      const first = tabbables(contentRef.current)[0];
      if (first) {
        e.preventDefault();
        first.focus();
      }
    }
    if (e.key === "Escape" && open) {
      e.preventDefault();
      setOpen(false);
    }
  };

  const onContentKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== "Tab") return;
    const list = tabbables(contentRef.current);
    if (!list.length) return;
    const first = list[0]!;
    const last = list[list.length - 1]!;
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      triggerRef.current?.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      const t = triggerRef.current;
      setOpen(false);
      if (t) focusAfter(t);
    }
  };

  const triggerProps = {
    ref: (el: HTMLElement | null) => {
      triggerRef.current = el;
    },
    onPointerEnter: (e: React.PointerEvent) => e.pointerType === "mouse" && schedule(true, openDelay),
    onPointerLeave: (e: React.PointerEvent) => e.pointerType === "mouse" && schedule(false, closeDelay),
    onFocus: () => {
      clearTimeout(timer.current);
      setOpen(true);
    },
    onBlur: (e: React.FocusEvent) => {
      const next = e.relatedTarget as Node | null;
      if (next && contentRef.current?.contains(next)) return;
      schedule(false, closeDelay);
    },
    onKeyDown: onTriggerKeyDown,
    ...(openOnClick
      ? {
          onClick: (e: React.MouseEvent) => {
            e.preventDefault();
            clearTimeout(timer.current);
            setOpen(true);
          },
        }
      : {}),
    "aria-expanded": open,
    "aria-haspopup": "dialog" as const,
  };

  return (
    <P.Root open={open} onOpenChange={setOpen} modal={false}>
      <P.Anchor asChild>{React.cloneElement(trigger, triggerProps as any)}</P.Anchor>
      <P.Portal>
        <P.Content
          ref={contentRef}
          data-hover-panel=""
          role="dialog"
          aria-label={label}
          side={side}
          align={align}
          sideOffset={sideOffset}
          collisionPadding={16}
          onOpenAutoFocus={(e) => e.preventDefault()}
          onCloseAutoFocus={(e) => e.preventDefault()}
          onPointerEnter={() => clearTimeout(timer.current)}
          onPointerLeave={(e) => e.pointerType === "mouse" && schedule(false, closeDelay)}
          onKeyDown={onContentKeyDown}
          onEscapeKeyDown={() => triggerRef.current?.focus()}
          onFocusOutside={(e) => {
            if (triggerRef.current?.contains(e.target as Node)) e.preventDefault();
          }}
          onInteractOutside={(e) => {
            if (triggerRef.current?.contains(e.target as Node)) e.preventDefault();
          }}
          className={cn(
            "z-50 rounded-[12px] border border-desk-input bg-white text-foreground shadow-[0_16px_40px_rgba(0,0,0,.16)] outline-none data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0",
            className,
          )}
        >
          {children}
        </P.Content>
      </P.Portal>
    </P.Root>
  );
}
