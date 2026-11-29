#!/usr/bin/env node
// Before/after capture for the claims change.
//
//   node capture.mjs <checkout> <outDir> [fake-claude.mjs]
//
// Starts a desk from <checkout> on a throwaway data folder with the fake claude,
// makes a project with an index.html, starts two sessions that both edit
// index.html, and captures Home and the second session's page.
// Pass the same fake (the one with the `edit:` scenario) for both runs.
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";

const [checkoutArg, outArg, fakeArg] = process.argv.slice(2);
if (!checkoutArg || !outArg) {
  console.error("usage: node capture.mjs <checkout> <outDir> [fake-claude.mjs]");
  process.exit(2);
}
const checkout = resolve(checkoutArg);
const out = resolve(outArg);
const fake = resolve(fakeArg ?? join(checkout, "desk/server/test/fake-claude.mjs"));
const ENGINE = process.env.DESK_ENGINE_BIN ?? "/Users/prajwal/Desktop/projects/agent-desk/vendor/native/target/debug/mcp-stdio";
const SERVER_PORT = 4361;
const WEB_PORT = 4360;
const API = `http://127.0.0.1:${SERVER_PORT}/api`;
const WEB = `http://127.0.0.1:${WEB_PORT}`;

const tmp = mkdtempSync(join(tmpdir(), "desk-capture-"));
const env = {
  ...process.env,
  DESK_DATA_DIR: join(tmp, "data"),
  DESK_PROJECTS_DIR: join(tmp, "projects"),
  DESK_SERVER_PORT: String(SERVER_PORT),
  DESK_WEB_PORT: String(WEB_PORT),
  DESK_POLL_MS: "250",
  DESK_CLAUDE_BIN: fake,
  FAKE_CLAUDE_DIR: join(tmp, "fake-claude"),
  CLAUDE_CONFIG_DIR: join(tmp, "claude-config"),
  FAKE_CLAUDE_STEP_MS: "400",
  DESK_ENGINE_BIN: ENGINE,
  DESK_NO_OPEN: "1",
};
mkdirSync(env.FAKE_CLAUDE_DIR, { recursive: true });

const children = [];
function start(name, args, cwd) {
  const child = spawn(process.execPath, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
  const logs = [];
  child.stdout.on("data", (d) => logs.push(String(d)));
  child.stderr.on("data", (d) => logs.push(String(d)));
  children.push({ name, child, logs });
  return child;
}
async function stopAll() {
  for (const { child } of [...children].reverse()) if (child.exitCode === null) child.kill("SIGTERM");
  const deadline = Date.now() + 8000;
  while (children.some(({ child }) => child.exitCode === null && child.signalCode === null) && Date.now() < deadline) await sleep(100);
  for (const { child } of children) if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(what, fn, ms = 90_000) {
  const t = Date.now();
  let last;
  while (Date.now() - t < ms) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) {
      last = e;
    }
    await sleep(250);
  }
  throw new Error(`timed out waiting for ${what}${last ? `: ${last.message}` : ""}`);
}
async function api(path, body) {
  const res = await fetch(`${API}${path}`, body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${path}: ${res.status} ${json.error ?? ""}`);
  return json;
}

try {
  start("server", [join(checkout, "node_modules/tsx/dist/cli.mjs"), join(checkout, "desk/server/src/main.ts")], checkout);
  await until("the desk server", async () => (await api("/health")).engine === true);
  start("web", [join(checkout, "node_modules/next/dist/bin/next"), "dev", "-H", "127.0.0.1", "-p", String(WEB_PORT)], join(checkout, "desk/web"));
  await until("the web app", async () => (await fetch(WEB)).ok, 180_000);

  const project = await api("/projects", { mode: "new", name: "Bean There" });
  const dir = project.path;
  writeFileSync(join(dir, "index.html"), "<!doctype html>\n<title>Bean There</title>\n<h1>Bean There</h1>\n");
  execFileSync("git", ["add", "index.html"], { cwd: dir });
  execFileSync("git", ["-c", "user.name=Agent desk", "-c", "user.email=desk@localhost", "commit", "-qm", "Add the landing page"], { cwd: dir });

  const a = await api("/sessions", { projectId: project.id, place: "here", task: "Rewrite the hero on the landing page. [scenario:edit:index.html]" });
  // Let A get to its edit before B starts.
  await until("session A editing", async () => JSON.stringify(await api(`/sessions/${a.id}`)).includes("index.html"));
  const b = await api("/sessions", { projectId: project.id, place: "here", task: "Add a pricing section to the landing page. [scenario:edit:index.html]" });
  await until("session B reaching its edit", async () => JSON.stringify(await api(`/sessions/${b.id}`)).includes("index.html"), 60_000);
  await sleep(3000);

  const require = createRequire(join(checkout, "desk/server/package.json"));
  const { chromium } = require("playwright");
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  mkdirSync(out, { recursive: true });
  for (const [name, path] of [
    ["home", "/"],
    ["session-b", `/s/${b.id}`],
    ["session-a", `/s/${a.id}`],
  ]) {
    await page.goto(`${WEB}${path}`, { waitUntil: "load", timeout: 120_000 });
    await sleep(2500);
    await page.screenshot({ path: join(out, `${name}.png`) });
  }
  await browser.close();
  console.log(`captured into ${out}`);
} catch (e) {
  console.error(e.message);
  for (const { name, logs } of children) console.error(`--- ${name}\n${logs.join("").split("\n").slice(-30).join("\n")}`);
  process.exitCode = 1;
} finally {
  await stopAll();
}
