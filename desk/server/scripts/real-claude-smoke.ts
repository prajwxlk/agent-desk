/**
 * Smoke test with real Claude Code: does a session wired the way the desk wires
 * background sessions (--settings hooks, --mcp-config desk tools,
 * --append-system-prompt-file rules) actually report to the desk?
 *
 * Uses `claude -p` (print mode), so it runs where background sessions cannot,
 * for example in a folder Claude Code has not trusted. Runs a throwaway desk on
 * port 4381 with its own data folder. Costs a few cents on Haiku.
 *
 *   node node_modules/tsx/dist/cli.mjs desk/server/scripts/real-claude-smoke.ts [model]
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";

const tmp = mkdtempSync(join(tmpdir(), "desk-smoke-"));
process.env.DESK_DATA_DIR = join(tmp, "data");
process.env.DESK_PROJECTS_DIR = join(tmp, "projects");
process.env.DESK_SERVER_PORT = "4381";
process.env.DESK_NO_AUTOSTART = "1";
const model = process.argv[2] ?? "haiku";

const { startDeskServer } = await import("../src/main.ts");
const { createProject } = await import("../src/projects.ts");

const desk = await startDeskServer({ watch: false });
const hooksSeen: Record<string, number> = {};
desk.live.on("activity", (_id: string, a: any) => (hooksSeen[`PostToolUse ${a.line.split(" ")[0]}`] = (hooksSeen[`PostToolUse ${a.line.split(" ")[0]}`] ?? 0) + 1));
try {
  const project = await createProject(desk.repo, { mode: "new", name: "Smoke test" });
  const task = "Add one line to README.md that says what this project is (a smoke test for the Agent desk), and create hello.txt containing the word hi.";
  const session = await desk.repo.createSession({
    projectId: project.id,
    title: "Smoke test with real Claude Code",
    task,
    place: "here",
    cwd: project.path,
    claudeSessionId: randomUUID(),
  });
  const w = desk.actions.wiringFor(session);
  const args = [
    "-p",
    "--session-id", session.claudeSessionId!,
    "--settings", w.settingsPath,
    "--mcp-config", JSON.stringify(w.mcpConfig),
    "--append-system-prompt-file", w.rulesPath,
    "--permission-mode", "acceptEdits",
    "--model", model,
    "--max-budget-usd", "0.50",
    "--output-format", "json",
    task,
  ];
  console.log(`running: claude ${args.map((a) => (a.includes(" ") ? JSON.stringify(a) : a)).join(" ").slice(0, 400)}…`);
  const started = Date.now();
  const out = await new Promise<{ code: number; stdout: string; stderr: string }>((res) => {
    const child = spawn(process.env.DESK_CLAUDE_BIN || "claude", args, { cwd: project.path, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    const t = setTimeout(() => child.kill("SIGTERM"), 300_000);
    child.on("exit", (code) => {
      clearTimeout(t);
      res({ code: code ?? -1, stdout, stderr });
    });
  });
  console.log(`claude exited ${out.code} after ${Math.round((Date.now() - started) / 1000)} s`);
  if (out.stderr.trim()) console.log("stderr:", out.stderr.trim().slice(0, 1500));
  try {
    const r = JSON.parse(out.stdout);
    console.log(`result: ${String(r.result ?? "").slice(0, 600)}`);
    console.log(`cost: $${r.total_cost_usd ?? r.cost_usd ?? "?"}, turns: ${r.num_turns ?? "?"}`);
  } catch {
    console.log("stdout:", out.stdout.slice(0, 1500));
  }
  const page = await desk.view.page(session.id);
  console.log("\n--- what reached the desk");
  console.log("state:", page?.card.state, "| column:", page?.card.column);
  console.log("goal:", page?.goal?.sentence, JSON.stringify(page?.goal?.checks));
  for (const c of page?.changes ?? []) console.log("change:", c.status, "|", c.title, "|", c.files.join(", "));
  for (const c of [...(page?.found ?? []), ...(page?.suggested ?? [])]) console.log(`${c.origin}:`, c.title);
  console.log("finished:", JSON.stringify(page?.finished));
  console.log("files changed (reported or seen by hooks):", page?.filesChanged);
  console.log("hooks seen:", JSON.stringify(hooksSeen));
  const live = desk.live.peek(session.id);
  console.log("live:", JSON.stringify({ cli: live?.cli, notification: live?.notification, stoppedIdle: live?.stoppedIdle, ended: live?.ended, gateBlocks: live?.gateBlocks }));
} finally {
  await desk.shutdown();
}
