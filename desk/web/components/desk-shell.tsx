"use client";
/**
 * App-wide overlays: Context sheet, New session, New project, Command menu (Ctrl K).
 * Any screen opens them through useDesk().
 */
import * as React from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { FolderOpen, Trash2 } from "lucide-react";
import { api, useContextNotes, useDeskMutation, useDeskStream, useSessions, type PermissionMode } from "@/lib/api";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { FilledButton, OutlineButton } from "@/components/desk-ui";
import { cn } from "@/lib/utils";

type Place = "here" | "worktree" | "cloud";

interface DeskApi {
  openContext: (scope?: { scope: "project" | "session"; id: string; label: string; projectId?: string }) => void;
  openNewSession: (prefill?: { projectId?: string; task?: string }) => void;
  openNewProject: () => void;
  openCommand: () => void;
  connected: boolean;
}

const DeskCtx = React.createContext<DeskApi | null>(null);

export function useDesk(): DeskApi {
  const v = React.useContext(DeskCtx);
  if (!v) throw new Error("useDesk outside DeskShell");
  return v;
}

export function DeskShell({ children }: { children: React.ReactNode }) {
  const connected = useDeskStream();
  const [ctxOpen, setCtxOpen] = React.useState(false);
  const [ctxScope, setCtxScope] = React.useState<{ scope: "project" | "session"; id: string; label: string; projectId?: string } | undefined>();
  const [newOpen, setNewOpen] = React.useState(false);
  const [prefill, setPrefill] = React.useState<{ projectId?: string; task?: string }>({});
  const [projOpen, setProjOpen] = React.useState(false);
  const [cmdOpen, setCmdOpen] = React.useState(false);

  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCmdOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const value: DeskApi = {
    openContext: (scope) => {
      setCtxScope(scope);
      setCtxOpen(true);
    },
    openNewSession: (p) => {
      setPrefill(p ?? {});
      setNewOpen(true);
    },
    openNewProject: () => setProjOpen(true),
    openCommand: () => setCmdOpen(true),
    connected,
  };

  return (
    <DeskCtx.Provider value={value}>
      {children}
      {!connected && (
        <div role="status" className="fixed bottom-6 left-1/2 z-50 -translate-x-1/2 rounded-[10px] bg-[#171717] px-4 py-3 text-sm text-[#fafafa] shadow-lg">
          The desk server is not answering. Is <code className="font-mono">npm run desk</code> still running?
        </div>
      )}
      <ContextSheet open={ctxOpen} onOpenChange={setCtxOpen} scope={ctxScope} />
      <NewSessionDialog open={newOpen} onOpenChange={setNewOpen} prefill={prefill} onNewProject={() => setProjOpen(true)} />
      <NewProjectDialog open={projOpen} onOpenChange={setProjOpen} />
      <CommandMenu open={cmdOpen} onOpenChange={setCmdOpen} desk={value} />
    </DeskCtx.Provider>
  );
}

// ---------------------------------------------------------------- Context sheet

function ContextSheet({
  open,
  onOpenChange,
  scope,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  scope?: { scope: "project" | "session"; id: string; label: string; projectId?: string };
}) {
  const notes = useContextNotes();
  const sessions = useSessions();
  const [text, setText] = React.useState("");
  const [who, setWho] = React.useState<string>("all");
  React.useEffect(() => {
    if (open) setWho(scope ? `${scope.scope}:${scope.id}` : "all");
  }, [open, scope]);
  const add = useDeskMutation((b: { body: string; scope: string; scopeId?: string }) => api.addNote(b), {
    onSuccess: () => {
      setText("");
      onOpenChange(false);
      toast("Note added. Agents read it on their next step.");
    },
    onError: (e) => toast.error(e.message),
  });
  const remove = useDeskMutation((id: string) => api.removeNote(id), { onError: (e) => toast.error(e.message) });
  const projects = sessions.data?.projects ?? [];
  const list = notes.data ?? [];
  const shown = scope
    ? list.filter((n) => n.scope === "all" || n.scopeId === scope.id || (n.scope === "project" && n.scopeId === scope.projectId))
    : list;

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" showCloseButton={false} className="w-[420px] gap-4 p-6 sm:max-w-[420px]">
        <div className="flex items-start justify-between gap-3">
          <div>
            <SheetTitle className="text-lg font-semibold">Context</SheetTitle>
            <SheetDescription className="mt-1 text-sm text-desk-quiet">Notes every agent reads before it starts.</SheetDescription>
          </div>
          <SheetClose asChild>
            <OutlineButton className="h-8 px-2.5 text-[13px] font-normal">Close</OutlineButton>
          </SheetClose>
        </div>
        <ul className="desk-scroll -mx-1 flex min-h-0 flex-1 flex-col gap-2 overflow-auto px-1 text-sm">
          {shown.map((n) => (
            <li key={n.id} className="group flex items-start justify-between gap-2 rounded-[10px] border border-border px-3 py-2.5">
              <span className="min-w-0">
                <span className="block">{n.title}</span>
                {n.body && n.body !== n.title && <span className="mt-0.5 line-clamp-2 block text-[13px] text-desk-quiet">{n.body}</span>}
              </span>
              <span className="flex flex-none items-center gap-1.5">
                <span className="text-xs text-desk-quiet">{n.scopeName}</span>
                <button
                  type="button"
                  aria-label={`Remove the note ${n.title}`}
                  onClick={() => remove.mutate(n.id)}
                  className="cursor-pointer rounded p-1 text-desk-quiet opacity-0 group-hover:opacity-100 hover:bg-desk-fill focus-visible:opacity-100"
                >
                  <Trash2 className="size-3.5" />
                </button>
              </span>
            </li>
          ))}
          {notes.isSuccess && !shown.length && <li className="px-1 py-3 text-[13px] text-desk-mid">No notes yet. Add one below and every session reads it.</li>}
        </ul>
        <form
          className="mt-auto flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const [s, id] = who.split(":");
            if (!text.trim()) return toast.error("Write the note first.");
            add.mutate({ body: text, scope: s!, scopeId: id });
          }}
        >
          <label htmlFor="ctx-note" className="text-sm font-medium">
            Add a note
          </label>
          <textarea
            id="ctx-note"
            rows={4}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Paste a note, link or decision"
            className="resize-none rounded-lg border border-desk-input px-3 py-2 text-sm outline-none placeholder:text-desk-quiet focus-visible:border-desk-strong focus-visible:ring-[3px] focus-visible:ring-ring/40"
          />
          <div className="flex items-center gap-2">
            <label htmlFor="ctx-who" className="sr-only">
              Who reads it
            </label>
            <select
              id="ctx-who"
              value={who}
              onChange={(e) => setWho(e.target.value)}
              className="h-9 min-w-0 flex-1 rounded-lg border border-desk-input bg-white px-2 text-sm"
            >
              <option value="all">Every session</option>
              {projects.map((p) => (
                <option key={p.id} value={`project:${p.id}`}>
                  Sessions in {p.name}
                </option>
              ))}
              {scope?.scope === "session" && <option value={`session:${scope.id}`}>This session only</option>}
            </select>
            <FilledButton type="submit" disabled={add.isPending}>
              Add note
            </FilledButton>
          </div>
        </form>
      </SheetContent>
    </Sheet>
  );
}

// ---------------------------------------------------------------- New session

type Choice<T extends string> = { id: T; label: string; hint: string };

const MODES: Array<Choice<Place>> = [
  { id: "here", label: "Here", hint: "Your current folder" },
  { id: "worktree", label: "New worktree", hint: "An isolated copy of the repo" },
  { id: "cloud", label: "Cloud", hint: "Keeps running when this computer is off" },
];

/** How each `claude --permission-mode` reads in New session. */
const PERMISSION_LABELS: Record<PermissionMode, Omit<Choice<PermissionMode>, "id">> = {
  acceptEdits: { label: "Ask for commands", hint: "Edits run; shell commands wait for you" },
  auto: { label: "Auto", hint: "Claude Code approves safe steps itself" },
  plan: { label: "Plan first", hint: "Proposes a plan before changing anything" },
  bypassPermissions: { label: "Skip all checks", hint: "Nothing waits for you" },
  dontAsk: { label: "Don't ask", hint: "Anything not pre-approved is refused" },
  default: { label: "Ask for everything", hint: "Edits and commands wait for you" },
  manual: { label: "Ask for everything", hint: "Edits and commands wait for you" },
};

/** Ask for commands and Auto, plus the desk's default mode when it is neither. */
function permissionChoices(deskDefault: PermissionMode): Array<Choice<PermissionMode>> {
  const ids: PermissionMode[] = ["acceptEdits", "auto"];
  if (!ids.includes(deskDefault)) ids.push(deskDefault);
  return ids.map((id) => ({ id, ...PERMISSION_LABELS[id] }));
}

function ChoicePicker<T extends string>({ label, value, onChange, choices }: { label: string; value: T; onChange: (v: T) => void; choices: Array<Choice<T>> }) {
  return (
    <div role="radiogroup" aria-label={label} className={cn("grid gap-2", choices.length === 2 ? "grid-cols-2" : "grid-cols-3")}>
      {choices.map((m) => {
        const on = value === m.id;
        return (
          <button
            key={m.id}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => onChange(m.id)}
            onKeyDown={(e) => {
              const i = choices.findIndex((x) => x.id === value);
              if (e.key === "ArrowRight" || e.key === "ArrowDown") (e.preventDefault(), onChange(choices[(i + 1) % choices.length]!.id));
              if (e.key === "ArrowLeft" || e.key === "ArrowUp") (e.preventDefault(), onChange(choices[(i + choices.length - 1) % choices.length]!.id));
            }}
            tabIndex={on ? 0 : -1}
            className={cn(
              "cursor-pointer rounded-lg border px-3 py-2.5 text-left",
              on ? "border-[#171717] bg-[#171717] text-[#fafafa]" : "border-border bg-white text-foreground hover:bg-desk-fill",
            )}
          >
            <span className="block text-sm font-medium">{m.label}</span>
            <span className={cn("mt-0.5 block text-xs leading-[1.35]", on ? "text-desk-input" : "text-desk-quiet")}>{m.hint}</span>
          </button>
        );
      })}
    </div>
  );
}

export function PlacePicker({ value, onChange, modes = MODES }: { value: Place; onChange: (p: Place) => void; modes?: typeof MODES }) {
  return <ChoicePicker label="Run in" value={value} onChange={onChange} choices={modes} />;
}

function NewSessionDialog({
  open,
  onOpenChange,
  prefill,
  onNewProject,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  prefill: { projectId?: string; task?: string };
  onNewProject: () => void;
}) {
  const router = useRouter();
  const sessions = useSessions();
  const projects = (sessions.data?.projects ?? []).filter((p) => !p.path.endsWith("(sample)"));
  const samples = (sessions.data?.projects ?? []).filter((p) => p.path.endsWith("(sample)"));
  const [task, setTask] = React.useState("");
  const [projectId, setProjectId] = React.useState("");
  const [place, setPlace] = React.useState<Place>("worktree");
  const deskDefault = sessions.data?.permissionMode ?? "acceptEdits";
  const [permissionMode, setPermissionMode] = React.useState<PermissionMode>(deskDefault);
  React.useEffect(() => {
    if (!open) return;
    setTask(prefill.task ?? "");
    setProjectId(prefill.projectId ?? projects[0]?.id ?? "");
    setPermissionMode(deskDefault);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const start = useDeskMutation((b: { task: string; projectId: string; place: Place; permissionMode?: PermissionMode }) => api.start(b), {
    onSuccess: (out, b) => {
      onOpenChange(false);
      const where = { here: "here, in your current folder", worktree: "in a new worktree", cloud: "in the cloud" }[b.place];
      toast(`Session started ${where}.`);
      router.push(`/s/${out.id}`);
    },
    onError: (e) => toast.error(e.message),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent showCloseButton={false} className="w-[540px] max-w-[calc(100%-2rem)] gap-4 rounded-[14px] p-6 sm:max-w-[540px]">
        <div>
          <DialogTitle className="text-lg font-semibold">New session</DialogTitle>
          <DialogDescription className="mt-1 text-sm text-desk-quiet">Describe the task, where it runs and what it may do without asking.</DialogDescription>
        </div>
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!task.trim()) return toast.error("Describe the task first.");
            if (!projectId) return toast.error("Add a project first.");
            start.mutate({ task, projectId, place, permissionMode: place === "cloud" ? undefined : permissionMode });
          }}
        >
          <div className="flex flex-col gap-1.5">
            <label htmlFor="ns-task" className="text-sm font-medium">
              Task
            </label>
            <textarea
              id="ns-task"
              rows={3}
              autoFocus
              value={task}
              onChange={(e) => setTask(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) (e.currentTarget.form as HTMLFormElement).requestSubmit();
              }}
              placeholder="What should it do?"
              className="resize-none rounded-lg border border-desk-input px-3 py-2 text-sm outline-none placeholder:text-desk-quiet focus-visible:border-desk-strong focus-visible:ring-[3px] focus-visible:ring-ring/40"
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <label htmlFor="ns-project" className="text-sm font-medium">
              Project
            </label>
            <div className="flex gap-2">
              <select
                id="ns-project"
                value={projectId}
                onChange={(e) => setProjectId(e.target.value)}
                className="h-9 min-w-0 flex-1 rounded-lg border border-desk-input bg-white px-2 text-sm"
              >
                {!projects.length && <option value="">No projects yet</option>}
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
                {samples.length > 0 && (
                  <optgroup label="Samples (cannot run)">
                    {samples.map((p) => (
                      <option key={p.id} value={p.id} disabled>
                        {p.name}
                      </option>
                    ))}
                  </optgroup>
                )}
              </select>
              <OutlineButton onClick={onNewProject}>New project</OutlineButton>
            </div>
          </div>
          <div className="flex flex-col gap-1.5">
            <div className="text-sm font-medium">Run in</div>
            <PlacePicker value={place} onChange={setPlace} />
          </div>
          {place !== "cloud" && (
            <div className="flex flex-col gap-1.5">
              <div className="text-sm font-medium">Permissions</div>
              <ChoicePicker label="Permissions" value={permissionMode} onChange={setPermissionMode} choices={permissionChoices(deskDefault)} />
            </div>
          )}
          <div className="flex justify-end gap-2">
            <DialogClose asChild>
              <OutlineButton>Cancel</OutlineButton>
            </DialogClose>
            <FilledButton type="submit" disabled={start.isPending}>
              {start.isPending ? "Starting…" : "Start session"}
            </FilledButton>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------- New project

function NewProjectDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const [mode, setMode] = React.useState<"new" | "clone" | "link">("new");
  const [name, setName] = React.useState("");
  const [url, setUrl] = React.useState("");
  const [path, setPath] = React.useState("");
  const add = useDeskMutation((b: { name?: string; mode: "new" | "clone" | "link"; url?: string; path?: string }) => api.addProject(b), {
    onSuccess: (p) => {
      onOpenChange(false);
      setName("");
      setUrl("");
      setPath("");
      toast(`Project ${p.name} added.`);
    },
    onError: (e) => toast.error(e.message),
  });
  const pick = useDeskMutation(() => api.pickFolder(), {
    onSuccess: (r) => r.path && setPath(r.path),
    onError: (e) => toast.error(e.message),
  });
  const folderName = path.trim().replace(/[/\\]+$/, "").split(/[/\\]/).pop();
  const input = "h-9 rounded-lg border border-desk-input px-3 text-sm outline-none placeholder:text-desk-quiet focus-visible:border-desk-strong focus-visible:ring-[3px] focus-visible:ring-ring/40";
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent showCloseButton={false} className="w-[540px] max-w-[calc(100%-2rem)] gap-4 rounded-[14px] p-6 sm:max-w-[540px]">
        <div>
          <DialogTitle className="text-lg font-semibold">New project</DialogTitle>
          <DialogDescription className="mt-1 text-sm text-desk-quiet">Sessions run in a project&apos;s folder. Each project is its own git repo.</DialogDescription>
        </div>
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            add.mutate({ mode, name: name || undefined, url: url || undefined, path: path || undefined });
          }}
        >
          <div role="radiogroup" aria-label="How" className="grid grid-cols-3 gap-2">
            {(
              [
                ["new", "Start fresh", "A new repo in projects/"],
                ["clone", "Clone", "From a git URL into projects/"],
                ["link", "Link a folder", "An existing repo elsewhere"],
              ] as const
            ).map(([id, label, hint]) => (
              <button
                key={id}
                type="button"
                role="radio"
                aria-checked={mode === id}
                onClick={() => setMode(id)}
                className={cn(
                  "cursor-pointer rounded-lg border px-3 py-2.5 text-left",
                  mode === id ? "border-[#171717] bg-[#171717] text-[#fafafa]" : "border-border bg-white hover:bg-desk-fill",
                )}
              >
                <span className="block text-sm font-medium">{label}</span>
                <span className={cn("mt-0.5 block text-xs leading-[1.35]", mode === id ? "text-desk-input" : "text-desk-quiet")}>{hint}</span>
              </button>
            ))}
          </div>
          {mode === "clone" && (
            <div className="flex flex-col gap-1.5">
              <label htmlFor="np-url" className="text-sm font-medium">
                Repository URL
              </label>
              <input id="np-url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://github.com/you/repo.git" className={input} />
            </div>
          )}
          {mode === "link" && (
            <div className="flex flex-col gap-1.5">
              <label htmlFor="np-path" className="text-sm font-medium">
                Folder
              </label>
              <div className="flex gap-2">
                <input id="np-path" value={path} onChange={(e) => setPath(e.target.value)} placeholder="Choose a folder, or type its path" className={cn(input, "min-w-0 flex-1")} />
                <OutlineButton onClick={() => pick.mutate(undefined)} disabled={pick.isPending}>
                  <FolderOpen className="size-4" aria-hidden />
                  {pick.isPending ? "Choosing…" : "Choose…"}
                </OutlineButton>
              </div>
            </div>
          )}
          <div className="flex flex-col gap-1.5">
            <label htmlFor="np-name" className="text-sm font-medium">
              Name {mode !== "new" && <span className="font-normal text-desk-quiet">(optional)</span>}
            </label>
            <input id="np-name" value={name} onChange={(e) => setName(e.target.value)} placeholder={(mode === "link" && folderName) || "Portfolio site"} className={input} />
          </div>
          <div className="flex justify-end gap-2">
            <DialogClose asChild>
              <OutlineButton>Cancel</OutlineButton>
            </DialogClose>
            <FilledButton type="submit" disabled={add.isPending}>
              {add.isPending ? "Adding…" : "Add project"}
            </FilledButton>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------- Command menu

function CommandMenu({ open, onOpenChange, desk }: { open: boolean; onOpenChange: (v: boolean) => void; desk: DeskApi }) {
  const router = useRouter();
  const sessions = useSessions();
  const cards = sessions.data?.cards ?? [];
  const run = (fn: () => void) => {
    onOpenChange(false);
    setTimeout(fn, 0);
  };
  const groups: Array<[string, typeof cards]> = [
    ["Needs you", cards.filter((c) => c.column === "needs")],
    ["Running", cards.filter((c) => c.column === "running")],
    ["Ready to review", cards.filter((c) => c.column === "review")],
  ];
  return (
    <CommandDialog open={open} onOpenChange={onOpenChange} title="Command menu" description="Search sessions or run a command" showCloseButton={false} className="top-[120px] w-[560px] translate-y-0 rounded-[14px] sm:max-w-[560px]">
      <CommandInput placeholder="Type a command or search" />
      <CommandList>
        <CommandEmpty>Nothing matches.</CommandEmpty>
        <CommandGroup heading="Actions">
          <CommandItem onSelect={() => run(() => desk.openNewSession())}>New session</CommandItem>
          <CommandItem onSelect={() => run(() => desk.openContext())}>Add a note to context</CommandItem>
          <CommandItem onSelect={() => run(() => desk.openNewProject())}>New project</CommandItem>
          <CommandItem onSelect={() => run(() => router.push("/"))}>All sessions</CommandItem>
        </CommandGroup>
        {groups.map(([label, list]) =>
          list.length ? (
            <CommandGroup key={label} heading={label}>
              {list.map((c) => (
                <CommandItem key={c.id} value={`${c.title} ${c.project.name} ${c.ref}`} onSelect={() => run(() => router.push(`/s/${c.id}`))}>
                  <span className="min-w-0 flex-1 truncate">{c.title}</span>
                  <span className="text-xs text-desk-quiet">{c.project.name}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          ) : null,
        )}
      </CommandList>
    </CommandDialog>
  );
}
