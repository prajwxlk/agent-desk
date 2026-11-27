/**
 * M0: create one example record per concept, read them back over query_sql,
 * restart the engine and read them again. Prints what docs/native-mapping.md quotes.
 *
 *   tsx src/cli/m0-sample.ts <scratch.db>
 */
import { NativeEngine } from "../engine.ts";
import { engineBinary } from "../paths.ts";

const db = process.argv[2]!;
const mk = () => new NativeEngine({ binary: engineBinary(), dbPath: db, surface: "executor", log: (l) => console.error("[engine]", l) });
let engine = mk();
await engine.start();

const reason = "Agent desk M0: example record for docs/native-mapping.md";
async function create(args: Record<string, unknown>) {
  const r = await engine.exec("records_write", "create_record", { reason, sources: [], confirm: true, ...args });
  return r;
}
const out: Record<string, any> = {};
try {
  const desk = await create({ type: "Collection", kind: "folder", name: "Agent desk (M0 example)", home_id: "native:root", persistence: "enduring" });
  console.log("create receipt keys:", Object.keys(desk), JSON.stringify(desk).slice(0, 600));
  const deskId = desk.id ?? desk.record?.id;
  const project = await create({
    type: "Collection", kind: "folder", name: "RankHive", home_id: deskId,
    facets: { "desk.role": "project", "desk.path": "/Users/me/agent-desk/projects/rankhive" },
  });
  const projectId = project.id ?? project.record?.id;
  const session = await create({
    type: "WorkItem", kind: "epic", name: "Rebuild the pricing page", home_id: projectId, lifecycle: "in_progress",
    facets: { "desk.role": "session", "desk.place": "worktree", "desk.claude_session_id": "1f0e2c9a-6d0b-4c11-9f39-2a77c1d4e8b5", "desk.short_id": "7c5dcf5d", "desk.cwd": "/Users/me/agent-desk/projects/rankhive" },
  });
  const sessionId = session.id ?? session.record?.id;
  const goal = await create({
    type: "Outcome", kind: "milestone", name: "Make the three plans comparable at a glance", home_id: projectId,
    body: "Make the three plans comparable at a glance, so a visitor can pick one without scrolling.\n\n- [x] Plans sit side by side and share the same rows\n- [x] The recommended plan is marked\n- [ ] The toggle works and remembers the choice\n- [ ] The page reads well at phone width\n",
    links: [{ target_id: sessionId, relationship: "relates_to", note: "goal of this session" }],
    facets: { "desk.role": "goal" },
  });
  const task = await create({
    type: "WorkItem", kind: "task", name: "Plan cards side by side", home_id: projectId, lifecycle: "completed",
    links: [{ target_id: sessionId, relationship: "part_of" }],
    facets: { "desk.origin": "asked", "desk.files": "[\"src/pricing/PlanCard.tsx\",\"src/pricing/plans.ts\",\"src/pricing/Pricing.tsx\"]", "desk.position": 1, "desk.visible": "true" },
  });
  const taskId = task.id ?? task.record?.id;
  const parked = await create({
    type: "WorkItem", kind: "task", name: "Old plan names in the FAQ", home_id: projectId, lifecycle: "open",
    body: "Three answers still say Basic and Premium. It would update the wording and check the links to the pricing page.",
    summary: "Make the FAQ use the current plan names.",
    links: [{ target_id: sessionId, relationship: "part_of" }],
    facets: { "desk.origin": "found", "desk.fixed": "false" },
  });
  const question = await create({
    type: "Annotation", kind: "comment", name: "Show annual prices by default?", lifecycle: "open",
    body: "**Show annual prices by default?**\n\nThe page opens on monthly prices today. Opening on annual shows the lower number first, but some visitors may feel misled when they switch.\n\n1. Default to annual (recommended): Shows the lower number first.\n2. Keep monthly: No change for returning visitors.\n3. Show me both first: It captures both versions for you to compare.\n",
    links: [{ target_id: sessionId, relationship: "part_of" }],
    facets: { "desk.role": "question", "desk.question": JSON.stringify({ question: "Show annual prices by default?", options: [{ title: "Default to annual", consequence: "Shows the lower number first.", recommended: true }] }) },
  });
  const questionId = question.id ?? question.record?.id;
  const decision = await create({
    type: "Resolution", kind: "decision", name: "Show annual prices by default", home_id: projectId,
    body: "Asked: Show annual prices by default?\n\nAnswer: Default to annual.",
    links: [
      { target_id: questionId, relationship: "relates_to", note: "answers this question" },
      { target_id: sessionId, relationship: "relates_to" },
    ],
    facets: { "desk.role": "answer" },
  });
  const shot = await create({
    type: "Document", kind: "before-after", name: "Plan cards", home_id: projectId,
    links: [{ target_id: taskId, relationship: "part_of" }],
    facets: {
      "desk.before_path": "data/shots/2f6c.png", "desk.before_sha256": "2f6c0d…", "desk.before_at": "2026-11-28T09:12:00Z",
      "desk.after_path": "data/shots/9ab1.png", "desk.after_sha256": "9ab1e4…", "desk.after_at": "2026-11-28T09:31:00Z",
      "desk.url": "http://localhost:3000/pricing",
    },
  });
  const note = await create({
    type: "Document", kind: "note", name: "Pricing notes", home_id: projectId,
    body: "Prices are unchanged in this release. Pro is $19 a month.",
    facets: { "desk.role": "context", "desk.scope": "project" },
  });
  Object.assign(out, { deskId, projectId, sessionId, goal, task, parked, questionId, decision, shot, note });

  // Resolve the question as the answer would.
  const resolved = await engine.exec("records_write", "update_record", {
    id: questionId, reason, lifecycle: "resolved", summary: "Default to annual",
  });
  console.log("resolve receipt:", JSON.stringify(resolved).slice(0, 400));

  const q = async () =>
    engine.exec("sql_read", "query_sql", {
      sql: "SELECT r.id, r.type, r.kind, r.name, r.lifecycle, r.home_id, (SELECT group_concat(f.key || '=' || f.value, ' | ') FROM facet_values f WHERE f.record_id = r.id) AS facets FROM records r WHERE r.id IN (?1,?2,?3,?4) OR r.home_id = ?2 ORDER BY r.type, r.kind, r.id",
      parameters: [deskId, projectId, sessionId, questionId],
    });
  const before = await q();
  console.log("rows before restart:", before.rows?.length ?? JSON.stringify(before).slice(0, 300));
  await engine.stop();
  engine = mk();
  await engine.start();
  const after = await q();
  console.log("rows after restart:", after.rows?.length);
  console.log(JSON.stringify(after.columns ?? Object.keys(after)));
  for (const row of after.rows ?? []) console.log(JSON.stringify(row));
  const links = await engine.exec("sql_read", "query_sql", {
    sql: "SELECT source_id, relationship, target_id FROM links WHERE source_id IN (SELECT id FROM records WHERE home_id = ?1) OR target_id = ?2 ORDER BY relationship, source_id",
    parameters: [projectId, sessionId],
  });
  for (const row of links.rows ?? []) console.log("link", JSON.stringify(row));
} catch (e: any) {
  console.error("ERROR", e.message, JSON.stringify(e.detail).slice(0, 3000));
} finally {
  await engine.stop();
}
