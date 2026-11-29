/** REST endpoints and one server-sent event stream for the UI. */
import express, { type NextFunction, type Request, type Response } from "express";
import { createReadStream, existsSync } from "node:fs";
import { join, normalize } from "node:path";
import type { DeskActions } from "./actions.ts";
import { ActionError } from "./actions.ts";
import type { EventHub } from "./events.ts";
import type { DeskRepo } from "./native/repo.ts";
import { createProject } from "./projects.ts";
import { pickFolder } from "./folder-picker.ts";
import { seedSampleData, type PricingState } from "./seed.ts";
import { SHOTS_DIR, WEB_PORT } from "./paths.ts";
import type { DeskView } from "./state.ts";
import { toNoteDTO } from "./state.ts";
import type { PermissionBroker } from "./permissions.ts";
import { PERMISSION_MODES, type PermissionMode } from "./config.ts";

const wrap =
  (fn: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction) =>
    fn(req, res).catch(next);

/**
 * Only this machine's browser, through the web app on 127.0.0.1:4310, may call the API.
 * Blocks other websites (Origin) and DNS-rebinding (Host).
 */
export function localOnly(req: Request, res: Response, next: NextFunction) {
  const host = (req.headers.host ?? "").replace(/:\d+$/, "");
  if (host && !["127.0.0.1", "localhost", "[::1]"].includes(host)) return res.status(403).json({ error: "The desk only answers on 127.0.0.1." });
  const origin = req.headers.origin;
  if (origin && req.method !== "GET") {
    const ok = [`http://127.0.0.1:${WEB_PORT}`, `http://localhost:${WEB_PORT}`];
    if (!ok.includes(origin)) return res.status(403).json({ error: "Requests from other sites are refused." });
  }
  next();
}

export function apiRouter(deps: {
  repo: DeskRepo;
  view: DeskView;
  actions: DeskActions;
  hub: EventHub;
  permissions: PermissionBroker;
  /** Permission mode a new session gets unless New session picks another. */
  permissionMode: PermissionMode;
  engineReady: () => boolean;
  version: () => Record<string, unknown>;
  backup: () => Promise<unknown>;
  /** --- claims --- Hand a file the session waits for over to it. */
  letEdit?: (sessionId: string, fileId: string) => Promise<unknown>;
}) {
  const { repo, view, actions, hub } = deps;
  const r = express.Router();
  r.use(localOnly);
  r.use(express.json({ limit: "1mb" }));

  r.get("/health", (_req, res) => res.json({ ok: true, engine: deps.engineReady(), ...deps.version() }));

  // ---------------------------------------------------------------- sessions
  r.get("/sessions", wrap(async (_req, res) => {
    const [cards, projects] = await Promise.all([view.cards(), view.projects()]);
    res.json({ cards, projects, permissionMode: deps.permissionMode });
  }));

  r.get("/sessions/:id", wrap(async (req, res) => {
    const page = await view.page(String(req.params.id));
    if (!page) return res.status(404).json({ error: "No such session." });
    res.json(page);
  }));

  r.post("/sessions", wrap(async (req, res) => {
    const { task, projectId, place, permissionMode } = req.body ?? {};
    if (!["here", "worktree", "cloud"].includes(place)) throw new ActionError("Choose where it runs.");
    if (permissionMode !== undefined && !PERMISSION_MODES.includes(permissionMode)) throw new ActionError("Choose a permission mode.");
    const s = await actions.startSession({ task, projectId, place, permissionMode });
    hub.changed({ type: "sessions" });
    res.status(201).json({ id: s.id });
  }));

  const post = (path: string, fn: (id: string, body: any) => Promise<unknown>) =>
    r.post(path, wrap(async (req, res) => {
      const id = String(req.params.id);
      const out = await fn(id, req.body ?? {});
      hub.changed({ type: "session", sessionId: id });
      hub.changed({ type: "sessions" });
      res.json(out ?? { ok: true });
    }));

  post("/sessions/:id/answer", (id, b) => actions.answer(id, { questionId: b.questionId, answer: b.answer }));
  post("/sessions/:id/message", (id, b) => actions.message(id, b.text));
  post("/sessions/:id/change", (id, b) => actions.askForChange(id, b.text));
  post("/sessions/:id/merge", (id) => actions.merge(id));
  post("/sessions/:id/stop", (id) => actions.stop(id));
  post("/sessions/:id/close", (id) => actions.close(id));
  post("/sessions/:id/retry", (id) => actions.retry(id));
  post("/sessions/:id/mode", (id, b) => actions.setMode(id, b.permissionMode));
  // --- claims ---
  post("/sessions/:id/let-edit", (id, b) => {
    if (typeof b.fileId !== "string" || !b.fileId) throw new ActionError("Say which file.");
    if (!deps.letEdit) throw new ActionError("File claims are not available on this desk.");
    return deps.letEdit(id, b.fileId);
  });
  post("/sessions/:id/stranded", (id, b) => {
    if (!["allow", "deny"].includes(b.decision)) throw new ActionError("Allow or deny.");
    return actions.answerStranded(id, { behavior: b.decision, message: b.message });
  });

  // ---------------------------------------------------------------- items, shots, permissions
  r.post("/items/:id/start", wrap(async (req, res) => {
    const where = req.body?.where;
    if (!["here", "worktree", "cloud"].includes(where)) throw new ActionError("Choose where it runs.");
    const out = await actions.startItem(String(req.params.id), where);
    hub.changed({ type: "sessions" });
    hub.changed({ type: "session", sessionId: out.sessionId });
    res.json(out);
  }));

  r.post("/shots/:id/review", wrap(async (req, res) => {
    const reviewed = req.body?.reviewed;
    if (!["looks-right", "change-asked"].includes(reviewed)) throw new ActionError("Say whether it looks right.");
    await repo.reviewShot(String(req.params.id), reviewed);
    hub.changed({ type: "sessions" });
    res.json({ ok: true });
  }));

  r.get("/shots/:file", (req, res) => {
    const file = normalize(String(req.params.file)).replace(/^(\.\.[/\\])+/, "");
    if (file.includes("/") || file.includes("\\") || !/\.(png|jpe?g|webp)$/i.test(file)) return res.status(400).end();
    const full = join(SHOTS_DIR, file);
    if (!existsSync(full)) return res.status(404).end();
    res.setHeader("Content-Type", file.endsWith(".png") ? "image/png" : file.endsWith(".webp") ? "image/webp" : "image/jpeg");
    res.setHeader("Cache-Control", "private, max-age=31536000, immutable");
    const stream = createReadStream(full);
    stream.on("error", () => {
      if (!res.headersSent) res.status(404);
      res.end();
    });
    stream.pipe(res);
  });

  r.get("/permissions", (_req, res) => res.json(deps.permissions.pending()));
  r.post("/permissions/:id", wrap(async (req, res) => {
    const { decision, message, option, input } = req.body ?? {};
    if (!["allow", "deny"].includes(decision)) throw new ActionError("Allow or deny.");
    const ok = deps.permissions.decide(String(req.params.id), { behavior: decision, message, option: typeof option === "number" ? option : undefined, input });
    if (!ok) throw new ActionError("That request was already answered or timed out.", 409);
    hub.changed({ type: "sessions" });
    res.json({ ok: true });
  }));

  // ---------------------------------------------------------------- context and projects
  r.get("/context", wrap(async (_req, res) => {
    const [notes, projects, sessions] = await Promise.all([repo.listNotes(), repo.listProjects(), repo.listSessions()]);
    const names = { projects: new Map(projects.map((p) => [p.id, p.name])), sessions: new Map(sessions.map((s) => [s.id, s.title])) };
    res.json(notes.map((n) => toNoteDTO(n, names)));
  }));

  r.post("/context", wrap(async (req, res) => {
    const { body, scope = "all", scopeId } = req.body ?? {};
    let { title } = req.body ?? {};
    const text = String(body ?? "").trim();
    if (!text) throw new ActionError("Write the note first.");
    if (!["all", "project", "session"].includes(scope)) throw new ActionError("Choose who reads the note.");
    title = String(title ?? "").trim() || text.split("\n")[0]!.replace(/^#+\s*/, "").slice(0, 80);
    const note = await repo.createNote({
      title,
      body: text,
      scope,
      projectId: scope === "project" ? scopeId : undefined,
      sessionId: scope === "session" ? scopeId : undefined,
    });
    hub.changed({ type: "notes" });
    res.status(201).json({ id: note.id });
  }));

  r.delete("/context/:id", wrap(async (req, res) => {
    await repo.archiveNote(String(req.params.id));
    hub.changed({ type: "notes" });
    res.json({ ok: true });
  }));

  r.get("/projects", wrap(async (_req, res) => res.json(await view.projects())));
  r.post("/projects", wrap(async (req, res) => {
    const p = await createProject(repo, req.body ?? {});
    hub.changed({ type: "projects" });
    res.status(201).json(p);
  }));
  r.post("/pick-folder", wrap(async (_req, res) => res.json(await pickFolder())));

  // ---------------------------------------------------------------- stream, backup and dev
  r.get("/stream", (_req, res) => hub.attach(res));

  r.post("/backup", wrap(async (_req, res) => res.json(await deps.backup())));

  r.post("/dev/seed", wrap(async (req, res) => {
    const lines: string[] = [];
    if (req.body?.reset) lines.push(`archived ${await repo.archiveSamples()} sample records`);
    const out = await seedSampleData(repo, { pricingState: req.body?.pricingState as PricingState, log: (s) => lines.push(s) });
    hub.changed({ type: "sessions" });
    hub.changed({ type: "notes" });
    res.json({ ...out, log: lines });
  }));

  r.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    const status = err instanceof ActionError ? err.status : 500;
    if (status >= 500) console.error("[api]", err);
    res.status(status).json({ error: err.message ?? String(err) });
  });
  return r;
}
