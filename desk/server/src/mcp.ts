/**
 * The eight desk tools, served over streamable HTTP. Each session gets its own
 * address, /mcp/<token>, so every call is tied to its session.
 *
 * Sessions never see Native's own tools: these eight are all they get.
 */
import express, { type Request, type Response } from "express";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { verifyToken } from "./config.ts";
import type { DeskRepo, ItemRow, SessionRow } from "./native/repo.ts";
import type { LiveStore } from "./state.ts";
import type { ShotService } from "./shots.ts";

export class ToolError extends Error {}

type Reply = Record<string, unknown>;

/** Tool logic, separate from MCP plumbing so tests can call it directly. */
export class DeskTools {
  /** --- claims --- Called once desk_finish is recorded: gives back the files the session holds. */
  onFinish?: (sessionId: string) => Promise<void>;
  /** --- claims --- Called once a task is reported done or dropped: gives back the files claimed under it. */
  onTaskEnd?: (sessionId: string, task: { id: string; title: string }, status: "done" | "dropped") => Promise<void>;

  constructor(
    private readonly repo: DeskRepo,
    private readonly live: LiveStore,
    private readonly shots: ShotService | null,
    private readonly onChange: (sessionId: string) => void,
  ) {}

  private async session(id: string): Promise<SessionRow> {
    const s = await this.repo.getSession(id);
    if (!s) throw new ToolError("This session is not known to the desk.");
    return s;
  }

  /** Every response carries unread messages from the person. */
  private async withMessages(s: SessionRow, reply: Reply): Promise<Reply> {
    const msgs = await this.repo.claimPending(s.id);
    if (msgs.length) {
      await this.repo.markDelivered(msgs.map((m) => m.id), "delivered in a desk tool response");
      reply.message_from_person = msgs.map((m) => m.text).join("\n\n");
      reply.note = "Read message_from_person and act on it before you continue.";
    }
    this.onChange(s.id);
    return reply;
  }

  private async findTask(s: SessionRow, ref: string): Promise<ItemRow | undefined> {
    const items = await this.repo.listItems(s.id);
    const want = ref.trim().toLowerCase();
    return (
      items.find((i) => i.id === ref || i.ref === ref) ??
      items.find((i) => i.title.toLowerCase() === want) ??
      items.find((i) => i.origin === "asked" && (i.title.toLowerCase().includes(want) || want.includes(i.title.toLowerCase())))
    );
  }

  async begin(sessionId: string, a: { goal: string; checks: string[]; tasks: Array<{ title: string; visible?: boolean }>; title?: string }): Promise<Reply> {
    const s = await this.session(sessionId);
    if (a.title?.trim() && a.title.trim() !== s.title) await this.repo.updateSession(s.id, { title: a.title.trim().slice(0, 120) }, "the session named its work");
    const goal = await this.repo.getGoal(s.id);
    const kept = new Map((goal?.checks ?? []).map((c) => [c.text.toLowerCase(), c.met]));
    await this.repo.setGoal(s.id, a.goal, a.checks.map((text) => ({ text, met: kept.get(text.toLowerCase()) ?? false })));
    const existing = await this.repo.listItems(s.id);
    let pos = existing.filter((i) => i.origin === "asked").length;
    const ids: Record<string, string> = {};
    for (const t of a.tasks) {
      const found = existing.find((i) => i.origin === "asked" && i.title.toLowerCase() === t.title.trim().toLowerCase());
      if (found) {
        ids[t.title] = found.id;
        continue;
      }
      const row = await this.repo.createItem({ sessionId: s.id, origin: "asked", title: t.title.trim(), position: ++pos, visible: t.visible });
      ids[t.title] = row.id;
    }
    const [notes, decisions, working] = await Promise.all([this.repo.notesFor(s.id), this.repo.listDecisions(s.projectId), this.repo.workingNow(s.id)]);
    return this.withMessages(s, {
      ok: true,
      task_ids: ids,
      context_notes: notes.map((n) => ({ title: n.title, scope: n.scope, body: n.body })),
      earlier_decisions: decisions.map((d) => ({ question: d.question ?? d.title, answer: d.answer, decided: d.createdAt })),
      working_now: working,
      next:
        "Follow the context notes and earlier decisions. Report each task with desk_task as you start and finish it." +
        (working.length ? " Other sessions are working in this project now (working_now): use desk_recall before changing files they touch." : ""),
    });
  }

  async recall(sessionId: string, a: { query: string; files?: string[]; scope?: "project" | "all" }): Promise<Reply> {
    const s = await this.session(sessionId);
    const out = await this.repo.recall(s.id, a);
    return this.withMessages(s, { ...out });
  }

  async task(
    sessionId: string,
    a: { task: string; status: "started" | "done" | "blocked" | "dropped"; files?: string[]; note?: string; doing?: string; approach?: string; visible?: boolean; checks_met?: Array<number | string> },
  ): Promise<Reply> {
    const s = await this.session(sessionId);
    let item = await this.findTask(s, a.task);
    const lifecycle = { started: "in_progress", done: "completed", blocked: "blocked", dropped: "closed" }[a.status] as ItemRow["lifecycle"];
    if (!item) {
      item = await this.repo.createItem({ sessionId: s.id, origin: "asked", title: a.task.trim(), lifecycle, files: a.files, note: a.note, doing: a.doing, approach: a.approach, visible: a.visible });
    } else {
      const files = a.files ? [...new Set([...item.files, ...a.files])] : undefined;
      item = await this.repo.updateItem(
        item.id,
        { lifecycle, files, note: a.note, doing: a.doing, approach: a.approach, visible: a.visible },
        a.status === "started" ? "the session started a task" : a.status === "done" ? "the session finished a task" : "the session updated a task",
      );
    }
    if (a.status === "started") {
      // A finished session that picks work up again is running again.
      if (s.finishedAt) await this.repo.updateSession(s.id, { finishedAt: null, lifecycle: "in_progress" }, "the session started more work");
      this.live.update(s.id, (l) => (l.stateAt = new Date().toISOString()));
    }
    if (a.checks_met?.length) await this.repo.markChecks(s.id, a.checks_met);
    if (a.status === "done" || a.status === "dropped") await this.onTaskEnd?.(s.id, item, a.status); // --- claims ---
    const reply: Reply = { ok: true, task_id: item.id, status: a.status };
    if (a.status === "done" && item.visible !== false && this.shots) {
      const pairs = (await this.repo.listShots(s.id)).filter((p) => p.changeId === item!.id);
      if (pairs.some((p) => p.before && !p.after)) reply.reminder = "Take the after picture now with desk_shot (when: after), for the same URL.";
    }
    return this.withMessages(s, reply);
  }

  async found(
    sessionId: string,
    a: { title: string; fixed: boolean; found?: string; did?: string; goal?: string; description?: string; files?: string[] },
  ): Promise<Reply> {
    const s = await this.session(sessionId);
    if (!a.fixed && !(a.goal && a.description)) throw new ToolError("A parked item needs a goal and a description, so the person can start it later.");
    const current = (await this.repo.listItems(s.id)).find((i) => i.origin === "asked" && i.lifecycle === "in_progress");
    const item = await this.repo.createItem({
      sessionId: s.id,
      origin: "found",
      title: a.title.trim(),
      lifecycle: a.fixed ? "completed" : "open",
      fixed: a.fixed,
      found: a.found,
      did: a.did,
      goal: a.goal,
      description: a.description,
      files: a.files,
      during: current?.title,
    });
    return this.withMessages(s, { ok: true, item_id: item.id, parked: !a.fixed, next: a.fixed ? "Carry on with the planned tasks." : "Parked. Do not work on it unless the person asks." });
  }

  async suggest(sessionId: string, a: { title: string; goal: string; description: string }): Promise<Reply> {
    const s = await this.session(sessionId);
    const item = await this.repo.createItem({ sessionId: s.id, origin: "suggested", title: a.title.trim(), lifecycle: "open", goal: a.goal, description: a.description });
    return this.withMessages(s, { ok: true, item_id: item.id, next: "Recorded. Do not start it unless the person asks." });
  }

  async shot(sessionId: string, a: { url: string; when: "before" | "after"; task: string; label?: string; width?: number; height?: number }): Promise<Reply> {
    const s = await this.session(sessionId);
    if (!this.shots) throw new ToolError("Screenshots are not available on this desk.");
    const item = await this.findTask(s, a.task);
    if (!item) throw new ToolError(`No task named "${a.task}". Use the title you gave in desk_begin or desk_task.`);
    let side;
    try {
      side = await this.shots.capture(a.url, { width: a.width, height: a.height });
    } catch (e: any) {
      throw new ToolError(`Could not capture ${a.url}: ${e.message}. Start the app's dev server and try again, or report the task with visible: false if nothing visible changes.`);
    }
    const pair = await this.repo.saveShot({ sessionId: s.id, changeId: item.id, label: a.label?.trim() || item.title, url: a.url, when: a.when, side });
    return this.withMessages(s, { ok: true, pair_id: pair.id, captured: a.when, task: item.title });
  }

  async ask(
    sessionId: string,
    a: { question: string; context: string; options: Array<{ title: string; consequence: string }>; recommended?: string | number; task?: string },
  ): Promise<Reply> {
    const s = await this.session(sessionId);
    if (a.options.length < 2 || a.options.length > 4) throw new ToolError("Give 2 to 4 options.");
    const rec = a.recommended;
    const options = a.options.map((o, i) => ({
      title: o.title.trim(),
      consequence: o.consequence.trim(),
      recommended: rec !== undefined && (rec === i || rec === i + 1 || (typeof rec === "string" && rec.trim().toLowerCase() === o.title.trim().toLowerCase())) ? true : undefined,
    }));
    const item = a.task ? await this.findTask(s, a.task) : (await this.repo.listItems(s.id)).find((i) => i.lifecycle === "in_progress" && i.origin === "asked");
    const q = await this.repo.createQuestion(s.id, { question: a.question.trim(), context: a.context.trim(), options, changeId: item?.id });
    if (item && item.lifecycle !== "completed") await this.repo.updateItem(item.id, { lifecycle: "blocked" }, "the task waits on the person's answer");
    await this.repo.updateSession(s.id, { lifecycle: "blocked" }, "the session asked the person a question");
    this.live.update(s.id, (l) => (l.stateAt = new Date().toISOString()));
    const reply = await this.withMessages(s, {
      ok: true,
      question_id: q.id,
      instruction: "Question recorded on the desk. End your turn now: do not start other work and do not ask anything else. The person's answer arrives as your next message.",
    });
    // The person can answer while this call is still being written: then the
    // answer is already in message_from_person, and ending the turn would waste it.
    if (reply.message_from_person) {
      reply.instruction = "The person has already answered (see message_from_person). Do not end your turn: carry on with that answer now.";
      delete reply.note;
    }
    return reply;
  }

  async finish(sessionId: string, a: { summary: string; tests: "pass" | "fail" | "none"; pr_url?: string; checks_met?: Array<number | string> }): Promise<Reply> {
    const s = await this.session(sessionId);
    const open = (await this.repo.listQuestions(s.id)).filter((q) => q.open);
    if (open.length) throw new ToolError(`A question is still open ("${open[0]!.question}"). Wait for the answer before finishing.`);
    const items = await this.repo.listItems(s.id);
    const notDone = items.filter((i) => i.origin === "asked" && !["completed", "closed"].includes(i.lifecycle));
    if (a.checks_met?.length) await this.repo.markChecks(s.id, a.checks_met);
    await this.repo.updateSession(
      s.id,
      { finishedAt: new Date().toISOString(), summary: a.summary.trim(), tests: a.tests, prUrl: a.pr_url?.trim() || undefined, lifecycle: "completed", deskState: null },
      "the session reported that its work is ready for review",
    );
    await this.onFinish?.(s.id); // --- claims ---
    this.live.update(s.id, (l) => (l.stateAt = new Date().toISOString()));
    const reply: Reply = { ok: true, next: "Ready for review on the desk. End your turn now." };
    if (notDone.length) reply.warning = `These planned tasks are not marked done: ${notDone.map((i) => i.title).join(", ")}. If they are done, report them with desk_task; if not, say why in the summary.`;
    return this.withMessages(s, reply);
  }
}

const DESCRIPTIONS = {
  desk_begin:
    "Call first, before any edit. Records the goal (one plain sentence), the done-when checks (2 to 5, observable) and the planned tasks. Returns the context notes and earlier decisions for this project: follow them.",
  desk_task: "Call when you start a planned task (status started) and when you finish it (status done, with the files you touched). New titles become new planned tasks.",
  desk_found: "Report something you noticed outside the ask. fixed: true if you fixed it (small, safe, in a file you were already changing), with what you found and did. Otherwise fixed: false with a goal and a description, and do not work on it.",
  desk_suggest: "Report useful follow-up work you were not asked to do, with a goal and a description. Do not start it.",
  desk_shot: "Capture a screenshot of a running page, filed under a task as its before or after picture. Take before before touching anything visible, and after when that task is done.",
  desk_ask: "Ask the person for a decision: the question, one sentence of context, 2 to 4 options each with its consequence, and the one you recommend. Then end your turn; the answer arrives as your next message. Never use the built-in question dialog.",
  desk_finish: "Call when every planned task is done, instead of just stopping. A short summary, whether tests pass, and the pull request URL if you opened one.",
  desk_recall:
    "Look up earlier and parallel work in this project: the person's decisions, context notes, changes and parked items from other sessions, who touched given files, and which sessions are working now. Plain words.",
};

function buildServer(tools: DeskTools, sessionId: string): McpServer {
  const server = new McpServer({ name: "desk", version: "1.0.0" }, { capabilities: { tools: {} } });
  const handle = (fn: () => Promise<Reply>) => async () => {
    try {
      const out = await fn();
      return { content: [{ type: "text" as const, text: JSON.stringify(out, null, 2) }], structuredContent: out };
    } catch (e: any) {
      return { isError: true, content: [{ type: "text" as const, text: e instanceof ToolError ? e.message : `Desk error: ${e.message}` }] };
    }
  };
  const checkRef = z.union([z.number().int(), z.string()]);

  server.registerTool(
    "desk_begin",
    {
      description: DESCRIPTIONS.desk_begin,
      inputSchema: {
        goal: z.string().min(1).describe("The goal in one plain sentence."),
        checks: z.array(z.string().min(1)).min(1).max(8).describe("Done-when checks, each one observable."),
        tasks: z.array(z.object({ title: z.string().min(1), visible: z.boolean().optional().describe("false if nothing visible changes") })).min(1).describe("Planned tasks, in order."),
        title: z.string().optional().describe("A short title for this session's work, if the task text is long."),
      },
    },
    (a) => handle(() => tools.begin(sessionId, a))(),
  );
  server.registerTool(
    "desk_task",
    {
      description: DESCRIPTIONS.desk_task,
      inputSchema: {
        task: z.string().min(1).describe("The task's title (as planned) or id."),
        status: z.enum(["started", "done", "blocked", "dropped"]),
        files: z.array(z.string()).optional().describe("Files touched, relative to the repo."),
        note: z.string().optional().describe("A short phrase for the row, if useful."),
        doing: z.string().optional().describe("When starting: what you are building, in plain words."),
        approach: z.string().optional().describe("When starting: one sentence on how."),
        visible: z.boolean().optional().describe("false if this task changes nothing visible."),
        checks_met: z.array(checkRef).optional().describe("Done-when checks now met, by number (1-based) or text."),
      },
    },
    (a) => handle(() => tools.task(sessionId, a))(),
  );
  server.registerTool(
    "desk_found",
    {
      description: DESCRIPTIONS.desk_found,
      inputSchema: {
        title: z.string().min(1),
        fixed: z.boolean(),
        found: z.string().optional().describe("What you found."),
        did: z.string().optional().describe("If fixed: what you did."),
        goal: z.string().optional().describe("If parked: the goal of fixing it."),
        description: z.string().optional().describe("If parked: what the fix would involve."),
        files: z.array(z.string()).optional(),
      },
    },
    (a) => handle(() => tools.found(sessionId, a))(),
  );
  server.registerTool(
    "desk_suggest",
    { description: DESCRIPTIONS.desk_suggest, inputSchema: { title: z.string().min(1), goal: z.string().min(1), description: z.string().min(1) } },
    (a) => handle(() => tools.suggest(sessionId, a))(),
  );
  server.registerTool(
    "desk_shot",
    {
      description: DESCRIPTIONS.desk_shot,
      inputSchema: {
        url: z.string().url().describe("The page to capture, e.g. http://localhost:3000/pricing"),
        when: z.enum(["before", "after"]),
        task: z.string().min(1).describe("The task this picture belongs to."),
        label: z.string().optional().describe("What the picture shows, if not the task title."),
        width: z.number().int().min(320).max(2560).optional().describe("Viewport width; 390 for phone layouts."),
        height: z.number().int().min(320).max(2560).optional(),
      },
    },
    (a) => handle(() => tools.shot(sessionId, a))(),
  );
  server.registerTool(
    "desk_ask",
    {
      description: DESCRIPTIONS.desk_ask,
      inputSchema: {
        question: z.string().min(1),
        context: z.string().min(1).describe("One or two sentences the person needs to decide."),
        options: z.array(z.object({ title: z.string().min(1), consequence: z.string().min(1) })).min(2).max(4),
        recommended: z.union([z.string(), z.number().int()]).optional().describe("The option you recommend, by title or number."),
        task: z.string().optional().describe("The task this decision blocks."),
      },
    },
    (a) => handle(() => tools.ask(sessionId, a))(),
  );
  server.registerTool(
    "desk_finish",
    {
      description: DESCRIPTIONS.desk_finish,
      inputSchema: {
        summary: z.string().min(1).describe("Two or three sentences: what changed and anything the reviewer should check."),
        tests: z.enum(["pass", "fail", "none"]),
        pr_url: z.string().optional(),
        checks_met: z.array(checkRef).optional(),
      },
    },
    (a) => handle(() => tools.finish(sessionId, a))(),
  );
  server.registerTool(
    "desk_recall",
    {
      description: DESCRIPTIONS.desk_recall,
      inputSchema: {
        query: z.string().min(1).describe("What you want to know, in plain words."),
        files: z.array(z.string()).max(20).optional().describe("Files you mean to change, relative to the project."),
        scope: z.enum(["project", "all"]).optional().describe("This project (default) or all projects."),
      },
    },
    (a) => handle(() => tools.recall(sessionId, a))(),
  );
  return server;
}

export function mcpRouter(tools: DeskTools, log?: (s: string) => void) {
  const r = express.Router();
  r.use(express.json({ limit: "2mb" }));
  r.post("/:token", async (req: Request, res: Response) => {
    const sessionId = verifyToken(String(req.params.token));
    if (!sessionId) return res.status(403).json({ jsonrpc: "2.0", error: { code: -32001, message: "Unknown desk session." }, id: null });
    const server = buildServer(tools, sessionId);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req as any, res as any, req.body);
    } catch (e: any) {
      log?.(`mcp error: ${e.message}`);
      if (!res.headersSent) res.status(500).json({ jsonrpc: "2.0", error: { code: -32603, message: "Internal error" }, id: null });
    }
  });
  // Stateless server: no GET stream, no DELETE.
  r.get("/:token", (_req, res) => res.status(405).set("Allow", "POST").end());
  r.delete("/:token", (_req, res) => res.status(405).set("Allow", "POST").end());
  return r;
}
