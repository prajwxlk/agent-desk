"use client";
/**
 * The web app's only way out: the desk server, through the /api rewrite.
 * Reads are cached with TanStack Query; /api/stream says what changed.
 */
import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import type {
  ActivityDTO, NoteDTO, PermissionDTO, PermissionMode, ProjectDTO, SessionCardDTO, SessionPageDTO, StreamEvent,
} from "@server/types";

export type { ActivityDTO, NoteDTO, PermissionMode, ProjectDTO, SessionCardDTO, SessionPageDTO };

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
  });
  const text = await res.text();
  const body = text ? JSON.parse(text) : {};
  if (!res.ok) throw new ApiError(body.error ?? `${res.status} ${res.statusText}`, res.status);
  return body as T;
}

export const api = {
  sessions: () => call<{ cards: SessionCardDTO[]; projects: ProjectDTO[]; permissionMode: PermissionMode }>("/sessions"),
  session: (id: string) => call<SessionPageDTO>(`/sessions/${id}`),
  context: () => call<NoteDTO[]>("/context"),
  projects: () => call<ProjectDTO[]>("/projects"),
  permissions: () => call<Array<PermissionDTO & { sessionId: string }>>("/permissions"),
  start: (b: { task: string; projectId: string; place: string; permissionMode?: PermissionMode }) => call<{ id: string }>("/sessions", { method: "POST", body: JSON.stringify(b) }),
  answer: (id: string, b: { questionId?: string; answer: string }) => call(`/sessions/${id}/answer`, { method: "POST", body: JSON.stringify(b) }),
  message: (id: string, text: string) => call<{ delivered: boolean; queued: boolean }>(`/sessions/${id}/message`, { method: "POST", body: JSON.stringify({ text }) }),
  change: (id: string, text: string) => call(`/sessions/${id}/change`, { method: "POST", body: JSON.stringify({ text }) }),
  merge: (id: string) => call<{ opened?: string; merged?: boolean }>(`/sessions/${id}/merge`, { method: "POST" }),
  stop: (id: string) => call(`/sessions/${id}/stop`, { method: "POST" }),
  close: (id: string) => call(`/sessions/${id}/close`, { method: "POST" }),
  retry: (id: string) => call(`/sessions/${id}/retry`, { method: "POST" }),
  startItem: (id: string, where: string) => call<{ sessionId: string; sample?: boolean }>(`/items/${id}/start`, { method: "POST", body: JSON.stringify({ where }) }),
  reviewShot: (id: string, reviewed: "looks-right" | "change-asked") => call(`/shots/${id}/review`, { method: "POST", body: JSON.stringify({ reviewed }) }),
  addNote: (b: { body: string; title?: string; scope: string; scopeId?: string }) => call<{ id: string }>("/context", { method: "POST", body: JSON.stringify(b) }),
  removeNote: (id: string) => call(`/context/${id}`, { method: "DELETE" }),
  addProject: (b: { name?: string; mode: "new" | "clone" | "link"; url?: string; path?: string }) => call<ProjectDTO>("/projects", { method: "POST", body: JSON.stringify(b) }),
  pickFolder: () => call<{ path?: string }>("/pick-folder", { method: "POST" }),
  permission: (id: string, b: { decision: "allow" | "deny"; option?: number; input?: unknown; message?: string }) =>
    call(`/permissions/${id}`, { method: "POST", body: JSON.stringify(b) }),
  answerStranded: (id: string, b: { decision: "allow" | "deny"; message?: string }) => call(`/sessions/${id}/stranded`, { method: "POST", body: JSON.stringify(b) }),
  setMode: (id: string, permissionMode: PermissionMode) => call<{ permissionMode: PermissionMode }>(`/sessions/${id}/mode`, { method: "POST", body: JSON.stringify({ permissionMode }) }),
  // --- claims ---
  letEdit: (id: string, fileId: string) => call<{ ok: true; path: string }>(`/sessions/${id}/let-edit`, { method: "POST", body: JSON.stringify({ fileId }) }),
};

export const keys = {
  sessions: ["sessions"] as const,
  session: (id: string) => ["session", id] as const,
  context: ["context"] as const,
  projects: ["projects"] as const,
};

export function useSessions() {
  return useQuery({ queryKey: keys.sessions, queryFn: api.sessions, refetchInterval: 15_000 });
}

export function useSession(id: string) {
  return useQuery({ queryKey: keys.session(id), queryFn: () => api.session(id), refetchInterval: 15_000, retry: (n, e: any) => e?.status !== 404 && n < 2 });
}

export function useContextNotes() {
  return useQuery({ queryKey: keys.context, queryFn: api.context });
}

/** Refresh whatever the desk says changed. */
export function invalidateAll(qc: QueryClient) {
  void qc.invalidateQueries({ queryKey: keys.sessions });
  void qc.invalidateQueries({ queryKey: ["session"] });
}

/** A mutation that refreshes sessions afterwards. */
export function useDeskMutation<TVars, TOut>(fn: (v: TVars) => Promise<TOut>, opts: { onSuccess?: (out: TOut, v: TVars) => void; onError?: (e: Error) => void } = {}) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: (out, v) => {
      invalidateAll(qc);
      opts.onSuccess?.(out, v);
    },
    onError: (e: Error) => opts.onError?.(e),
  });
}

/** Live activity lines per session, from the stream; not stored anywhere. */
const activityListeners = new Set<(sessionId: string, a: ActivityDTO) => void>();

export function useActivity(sessionId: string | undefined, initial: ActivityDTO | null | undefined): ActivityDTO | null {
  const [latest, setLatest] = useState<ActivityDTO | null>(initial ?? null);
  const seen = useRef(initial?.at);
  useEffect(() => {
    if (initial && initial.at !== seen.current) {
      seen.current = initial.at;
      setLatest(initial);
    }
  }, [initial]);
  useEffect(() => {
    if (!sessionId) return;
    const fn = (id: string, a: ActivityDTO) => id === sessionId && setLatest(a);
    activityListeners.add(fn);
    return () => void activityListeners.delete(fn);
  }, [sessionId]);
  return latest;
}

/** One EventSource for the whole app. */
export function useDeskStream() {
  const qc = useQueryClient();
  const [connected, setConnected] = useState(true);
  useEffect(() => {
    let es: EventSource | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const open = () => {
      es = new EventSource("/api/stream");
      es.onopen = () => {
        setConnected(true);
        invalidateAll(qc);
      };
      es.onerror = () => {
        setConnected(false);
        es?.close();
        timer = setTimeout(open, 2000);
      };
      es.onmessage = (m) => {
        let ev: StreamEvent;
        try {
          ev = JSON.parse(m.data);
        } catch {
          return;
        }
        if (ev.type === "activity" && ev.sessionId && ev.activity) {
          for (const fn of activityListeners) fn(ev.sessionId, ev.activity);
          return;
        }
        if (ev.type === "sessions") void qc.invalidateQueries({ queryKey: keys.sessions });
        if (ev.type === "session" && ev.sessionId) void qc.invalidateQueries({ queryKey: keys.session(ev.sessionId) });
        if (ev.type === "notes") {
          void qc.invalidateQueries({ queryKey: keys.context });
          void qc.invalidateQueries({ queryKey: ["session"] });
        }
        if (ev.type === "projects") void qc.invalidateQueries({ queryKey: keys.sessions });
      };
    };
    open();
    return () => {
      if (timer) clearTimeout(timer);
      es?.close();
    };
  }, [qc]);
  return connected;
}
