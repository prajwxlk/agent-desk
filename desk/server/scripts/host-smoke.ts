/**
 * Smoke test of a session host with real Claude Code (the one bundled with the
 * Agent SDK): everything the Console does, from the desk's API alone.
 * Runs a throwaway desk on port 4382 with its own data folder. Costs some cents on Haiku.
 *
 *   node node_modules/tsx/dist/cli.mjs desk/server/scripts/host-smoke.ts [model]
 *
 * Checks: the desk tools report a plan; /context and /compact; a permission
 * answered from the desk; AskUserQuestion answered from the desk; Shift+Tab;
 * Esc; a desk restart while a prompt waits (the host keeps it).
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const tmp = mkdtempSync(join(tmpdir(), "desk-host-smoke-"));
process.env.DESK_DATA_DIR = join(tmp, "data");
process.env.DESK_PROJECTS_DIR = join(tmp, "projects");
process.env.DESK_SERVER_PORT = "4382";
process.env.DESK_NO_AUTOSTART = "1";
process.env.DESK_RUNTIME = "host";
process.env.DESK_HOST_IDLE_MINUTES = "5";
delete process.env.DESK_SESSION_CLAUDE_BIN;
const model = process.argv[2] ?? "haiku";

const { startDeskServer } = await import("../src/main.ts");
const { createProject } = await import("../src/projects.ts");
const BASE = "http://127.0.0.1:4382/api";

const results: Array<[string, boolean, string?]> = [];
const check = (name: string, ok: boolean, detail?: string) => {
  results.push([name, ok, detail]);
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function api<T = any>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const res = await fetch(BASE + path, { method: init?.method ?? (init?.body ? "POST" : "GET"), headers: { "Content-Type": "application/json" }, body: init?.body ? JSON.stringify(init.body) : undefined });
  const text = await res.text();
  if (!res.ok) throw new Error(`${path}: ${res.status} ${text}`);
  return text ? JSON.parse(text) : (undefined as T);
}
async function until(what: string, fn: () => Promise<boolean>, ms = 180_000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      if (await fn()) return true;
    } catch {}
    await sleep(1000);
  }
  console.log(`  (timed out waiting for: ${what})`);
  return false;
}
const page = (id: string) => api(`/sessions/${id}`);
const entries = (id: string) => api<any[]>(`/sessions/${id}/console`);
const idle = async (id: string) => (await page(id)).terminal?.state === "idle";

let desk = await startDeskServer({ watch: true });
(desk.actions as any).config.model = model;
let id = "";
try {
  const project = await createProject(desk.repo, { mode: "new", name: "Host smoke" });
  const task = "Add one line to README.md saying this project is a smoke test for the Agent desk. Keep it short.";
  id = (await api("/sessions", { body: { task, projectId: project.id, place: "here", permissionMode: "acceptEdits", runtime: "host" } })).id;

  // 1. A first turn, reported through the desk tools.
  await until("first turn", async () => (await entries(id)).some((e) => e.kind === "turn") && (await idle(id)));
  const p1 = await page(id);
  check("desk tools reached the desk (plan or tasks)", p1.changes.length > 0 || !!p1.goal, `${p1.changes.length} tasks, goal: ${p1.goal ? "yes" : "no"}`);
  const e1 = await entries(id);
  check("console shows the user message, tools and the turn", e1.some((e) => e.kind === "user") && e1.some((e) => e.kind === "tool") && e1.some((e) => e.kind === "turn"));
  check("Claude Code version and model known", !!p1.terminal?.version, `${p1.terminal?.version} ${p1.terminal?.model}`);
  check("slash commands listed", (p1.terminal?.commands ?? []).some((c: any) => c.name === "compact"), `${p1.terminal?.commands?.length} commands`);

  // 2. /context
  const before = (await entries(id)).length;
  await api(`/sessions/${id}/command`, { body: { text: "/context" } });
  const ctxOk = await until("/context output", async () => (await entries(id)).slice(before).some((e) => e.kind === "output" && /token|context/i.test(e.text)), 90_000);
  check("/context shows its output", ctxOk);
  await until("idle", () => idle(id), 60_000);

  // 3. /compact
  const b2 = (await entries(id)).length;
  await api(`/sessions/${id}/command`, { body: { text: "/compact keep it short" } });
  const compactOk = await until("compaction", async () => (await entries(id)).slice(b2).some((e) => e.kind === "notice" && /compact/i.test(e.text)), 150_000);
  check("/compact compacts the conversation", compactOk);
  await until("idle", () => idle(id), 60_000);

  // 4. A permission prompt, answered from the desk.
  await api(`/sessions/${id}/send`, { body: { text: 'Run this exact shell command with Bash: node -e "console.log(6*7)" and tell me the number it prints.' } });
  const asked = await until("permission prompt", async () => !!(await page(id)).card.blocked?.permission, 120_000);
  check("permission prompt reached the desk", asked, (await page(id)).card.blocked?.permission?.summary);

  // 5. Restart the desk while the prompt waits: the host keeps running and keeps the prompt.
  const pid = desk.hosted!.driver.pidOf(id);
  await desk.shutdown();
  desk = await startDeskServer({ watch: true });
  (desk.actions as any).config.model = model;
  check("host survived the desk restart", desk.hosted!.driver.pidOf(id) === pid, `pid ${pid}`);
  const again = await until("prompt again", async () => !!(await page(id)).card.blocked?.permission, 60_000);
  check("the waiting prompt shows again after the restart", again);
  const perm = (await page(id)).card.blocked?.permission;
  if (perm) await api(`/permissions/${perm.id}`, { body: { decision: "allow" } });
  const answered = await until("42", async () => (await entries(id)).some((e) => e.kind === "assistant" && /42/.test(e.text)) && (await idle(id)), 120_000);
  check("allowed from the desk; the command ran", answered);

  // 6. AskUserQuestion, answered from the desk.
  await api(`/sessions/${id}/send`, { body: { text: "Use the AskUserQuestion tool to ask me whether I prefer tea or coffee, with the options Tea and Coffee. Then reply with just my answer." } });
  const q = await until("question", async () => !!(await page(id)).card.question, 120_000);
  const question = (await page(id)).card.question;
  check("a question reached the desk (desk_ask or AskUserQuestion)", q, question?.question);
  if (question) await api(`/sessions/${id}/answer`, { body: { questionId: question.id, answer: "Tea" } });
  const tea = await until("Tea", async () => (await entries(id)).some((e) => e.kind === "assistant" && /tea/i.test(e.text)) && (await idle(id)), 120_000);
  check("the answer reached Claude", tea);

  // 7. Shift+Tab: plan mode and back.
  await api(`/sessions/${id}/mode`, { body: { permissionMode: "plan" } });
  check("mode switched to plan", (await page(id)).terminal?.permissionMode === "plan", (await page(id)).terminal?.permissionMode);
  await api(`/sessions/${id}/mode`, { body: { permissionMode: "acceptEdits" } });

  // 8. Esc.
  await api(`/sessions/${id}/send`, { body: { text: "Write a 2000-word essay about the history of coffee, in the chat." } });
  await until("running", async () => (await page(id)).terminal?.state === "running", 60_000);
  await sleep(3000);
  const t0 = Date.now();
  await api(`/sessions/${id}/interrupt`, { body: {} });
  const stopped = await until("idle after Esc", () => idle(id), 30_000);
  check("Esc stops the turn", stopped, `${Date.now() - t0} ms`);

  const cost = (await page(id)).terminal?.costUsd;
  console.log(`\ncost reported: $${cost?.toFixed?.(3) ?? "?"}`);
} catch (e: any) {
  check("no crash", false, e.stack ?? e.message);
} finally {
  if (id) await desk.hosted?.driver.shutdown(id).catch(() => {});
  await desk.shutdown();
  const failed = results.filter((r) => !r[1]);
  console.log(`\n${results.length - failed.length} of ${results.length} passed. Data in ${tmp}`);
  process.exit(failed.length ? 1 : 0);
}
