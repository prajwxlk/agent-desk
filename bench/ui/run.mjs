#!/usr/bin/env node
/**
 * UI benchmark, desk side: how many steps, screens and how much time each flow
 * takes in the desk with five sessions in different states.
 *
 *   node bench/ui/run.mjs [--rounds 3] [--dev] [--skip-build] [--no-cli] [--keep]
 *
 * It starts its own desk (server on 4361, web app on 4360) on a throwaway data
 * folder outside the repo (default: <main checkout>/../agent-desk-bench/ui, or
 * BENCH_UI_DIR), with the fake `claude` from desk/server/test for both the CLI
 * and the session hosts, so no real Claude Code session runs. It puts five
 * sessions into the states the flows need, drives each flow from Home with
 * Playwright at 1280x800 as a person would (real mouse and keyboard events),
 * counts every hover, click, key press and screen, times it, and writes
 * bench/ui/results.json and bench/ui/shots/.
 *
 * The Claude Code side is not measured here: it is counted from `claude --help`
 * and the docs, in bench/ui/cli-flows.mjs. The only real `claude` this script
 * runs is `claude agents --json` (no session starts), to time one CLI call.
 */
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, openSync } from "node:fs";
import { dirname, join, resolve, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { CLI_FLOWS, CLI_SOURCES, KLM, klmSeconds } from "./cli-flows.mjs";

// ---------------------------------------------------------------- settings

const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const opt = (f, d) => (argv.includes(f) ? argv[argv.indexOf(f) + 1] : d);
const ROUNDS = Number(opt("--rounds", "3"));

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..", "..");
const mainCheckout = (() => {
  const r = spawnSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: ROOT, encoding: "utf8" });
  return r.status === 0 ? dirname(r.stdout.trim()) : ROOT;
})();
const BENCH = resolve(process.env.BENCH_UI_DIR ?? join(mainCheckout, "..", "agent-desk-bench", "ui"));
const SERVER_PORT = 4361;
const WEB_PORT = 4360;
const API = `http://127.0.0.1:${SERVER_PORT}/api`;
const HOME = `http://127.0.0.1:${WEB_PORT}/`;
const FAKE = join(ROOT, "desk", "server", "test", "fake-claude.mjs");
const ENGINE = process.env.DESK_ENGINE_BIN ?? join(mainCheckout, "vendor", "native", "target", "debug", "mcp-stdio");
const SHOTS = join(HERE, "shots");
const VIEWPORT = { width: 1280, height: 800 };

// Never touch a live desk's data.
for (const live of [join(mainCheckout, "data"), join(ROOT, "data")]) {
  const rel = relative(live, BENCH);
  if (!rel || (!rel.startsWith("..") && !rel.startsWith("/"))) throw new Error(`Refusing to use ${BENCH}: it is inside ${live}.`);
}
if (!existsSync(ENGINE)) throw new Error(`No Native engine at ${ENGINE}. Set DESK_ENGINE_BIN.`);

const dirs = {
  data: join(BENCH, "data"),
  projects: join(BENCH, "projects"),
  fake: join(BENCH, "fake-claude"),
  claudeConfig: join(BENCH, "claude-config"),
  logs: join(BENCH, "logs"),
};
const env = {
  ...process.env,
  DESK_SERVER_PORT: String(SERVER_PORT),
  DESK_WEB_PORT: String(WEB_PORT),
  DESK_DATA_DIR: dirs.data,
  DESK_PROJECTS_DIR: dirs.projects,
  DESK_ENGINE_BIN: ENGINE,
  // Both the CLI the desk runs and the binary session hosts run are the fake: no real session can start.
  DESK_CLAUDE_BIN: FAKE,
  DESK_SESSION_CLAUDE_BIN: FAKE,
  CLAUDE_CONFIG_DIR: dirs.claudeConfig,
  FAKE_CLAUDE_DIR: dirs.fake,
  FAKE_CLAUDE_STEP_MS: "150",
  DESK_HOST_IDLE_MINUTES: "15",
  DESK_NO_OPEN: "1",
  NEXT_TELEMETRY_DISABLED: "1",
};
delete env.DESK_NO_AUTOSTART;
delete env.DESK_POLL_MS; // the desk's default poll interval (2 s), as a person runs it

// ---------------------------------------------------------------- small helpers

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (s) => console.log(`[bench-ui] ${s}`);
async function until(what, fn, ms = 60_000, every = 200) {
  const start = Date.now();
  let last;
  while (Date.now() - start < ms) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) {
      last = e;
    }
    await sleep(every);
  }
  throw new Error(`timed out waiting for ${what}${last ? `: ${last.message ?? last}` : ""}`);
}
async function api(path, init) {
  const res = await fetch(`${API}${path}`, { ...init, headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${path}: ${res.status} ${body.error ?? ""}`);
  return body;
}
const post = (path, body = {}) => api(path, { method: "POST", body: JSON.stringify(body) });
const cards = async () => (await api("/sessions")).cards;
const card = async (id) => (await cards()).find((c) => c.id === id);
const sessionPage = (id) => api(`/sessions/${id}`);
async function portFree(port) {
  return new Promise((r) => {
    const s = createServer();
    s.once("error", () => r(false));
    s.listen(port, "127.0.0.1", () => s.close(() => r(true)));
  });
}
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : Math.round((s[s.length / 2 - 1] + s[s.length / 2]) / 2)) : null;
};

// ---------------------------------------------------------------- processes

const children = [];
function start(name, cmd, args, opts = {}) {
  const out = openSync(join(dirs.logs, `${name}.log`), "a");
  const child = spawn(cmd, args, { env, stdio: ["ignore", out, out], ...opts });
  children.push({ name, child });
  child.on("exit", (code) => code && log(`${name} exited with ${code} (see ${join(dirs.logs, `${name}.log`)})`));
  return child;
}
async function stopAll() {
  for (const { child } of children.reverse()) if (child.exitCode === null) child.kill("SIGINT");
  await sleep(1500);
  for (const { child } of children) if (child.exitCode === null) child.kill("SIGKILL");
  // Fake sessions run detached; end any that are left.
  const pids = new Set();
  try {
    for (const a of JSON.parse(readFileSync(join(dirs.fake, "agents.json"), "utf8"))) if (a.runner) pids.add(a.runner);
  } catch {}
  try {
    for (const s of Object.values(JSON.parse(readFileSync(join(dirs.fake, "sdk-sessions.json"), "utf8")))) if (s.pid) pids.add(s.pid);
  } catch {}
  for (const pid of pids) {
    try {
      process.kill(pid, "SIGTERM");
    } catch {}
  }
}

// ---------------------------------------------------------------- the page the before/after pictures are taken of

let pricingFile = "";
const pricingPage = createServer((req, res) => {
  res.setHeader("Content-Type", "text/html");
  res.end(pricingFile && existsSync(pricingFile) ? readFileSync(pricingFile, "utf8") : "<p>no page</p>");
});
// The fake session appends a line to index.html; the open .edit block shows it, so after differs from before.
const PRICING_HTML = `<!doctype html><html><head><meta charset="utf-8"><title>Pricing</title><style>
body{font:18px/1.5 system-ui,sans-serif;margin:0;padding:56px;background:#fafafa;color:#171717}
h1{font-size:44px;margin:0 0 8px}p.lead{color:#525252;margin:0 0 32px}
.plans{display:flex;gap:24px}.plan{background:#fff;border:1px solid #e5e5e5;border-radius:14px;padding:28px;width:260px}
.plan b{display:block;font-size:22px}.price{font-size:36px;font-weight:700;margin:12px 0}
.edit{margin-top:36px;font-size:26px;font-weight:600;color:#1e40af;background:#dbeafe;border-radius:14px;padding:0 28px;white-space:pre-line}
</style></head><body><h1>Pricing</h1><p class="lead">Simple plans for every team.</p>
<div class="plans"><div class="plan"><b>Starter</b><div class="price">$0</div>For trying it out.</div>
<div class="plan"><b>Team</b><div class="price">$12</div>Per person, per month.</div>
<div class="plan"><b>Business</b><div class="price">$29</div>SSO and audit logs.</div></div>
<div class="edit">`;
const SHOP_HTML = `<!doctype html><html><body><header>Shop</header><main>Products</main><footer>Links</footer></body></html>\n`;

// ---------------------------------------------------------------- one person's actions, counted

class Person {
  constructor(page) {
    this.page = page;
    this.reset();
  }
  reset() {
    this.counts = { hovers: 0, clicks: 0, keys: 0, typedChars: 0 };
    this.screens = [];
    this.actions = [];
  }
  screen(name) {
    this.screens.push(name);
  }
  async hover(locator, what) {
    await locator.hover();
    this.counts.hovers++;
    this.actions.push(`hover ${what}`);
  }
  async click(locator, what) {
    await locator.click();
    this.counts.clicks++;
    this.actions.push(`click ${what}`);
  }
  async key(k, what) {
    await this.page.keyboard.press(k);
    this.counts.keys++;
    this.actions.push(`key ${k}${what ? ` (${what})` : ""}`);
  }
  /** The KLM operators these actions stand for: M before each target, P to point, BB to click, K per key. */
  klmOps() {
    const ops = [];
    for (const a of this.actions) {
      if (a.startsWith("hover")) ops.push("M", "P");
      else if (a.startsWith("click")) ops.push("M", "P", "B", "B");
      else if (a.startsWith("key")) ops.push("M", "K");
    }
    return ops;
  }
}

async function homeLoaded(page) {
  await page.goto(HOME, { waitUntil: "domcontentloaded" });
  await page.getByRole("heading", { name: "Sessions", level: 1 }).waitFor();
  await page.getByRole("region", { name: "Running" }).getByRole("link").first().waitFor();
}
const region = (page, name) => page.getByRole("region", { name });
// By the card's title line exactly: a clash line names the other session too.
const cardLink = (page, col, title) => region(page, col).getByRole("link").filter({ has: page.getByText(title, { exact: true }) }).first();
const toast = (page, text) => page.locator("[data-sonner-toast]").filter({ hasText: text }).first();

// ---------------------------------------------------------------- setup: five sessions in the states the flows need

let projects;
async function makeProjects() {
  const mk = async (name) => post("/projects", { mode: "new", name });
  projects = {
    docs: await mk("Docs site"),
    api: await mk("API server"),
    pricing: await mk("Pricing page"),
    shop: await mk("Shop front"),
  };
  pricingFile = join(projects.pricing.path, "index.html");
}

async function setupRound(pageUrl) {
  writeFileSync(pricingFile, PRICING_HTML);
  writeFileSync(join(projects.shop.path, "index.html"), SHOP_HTML);
  const startSession = async (task, projectId, runtime) => (await post("/sessions", { task, projectId, place: "here", runtime })).id;
  const s = {};
  // Finished, with a before and after pair (background runtime: only that fake acts out pictures).
  s.review = await startSession(`Restyle the pricing page. [scenario:shots:${pageUrl}]`, projects.pricing.id, "bg");
  await until("the pricing session in Ready to review with both pictures", async () => {
    const c = await card(s.review);
    return c?.column === "review" && c.preview.shots.captured >= 1;
  }, 90_000);
  // Two sessions on one file: the first holds it in Native, the second is refused and waits.
  s.holder = await startSession("Restyle the header. [scenario:edit:index.html]", projects.shop.id, "bg");
  await until("the header session to hold index.html", async () => (await sessionPage(s.holder)).files?.held.some((f) => f.path === "index.html"));
  s.waiter = await startSession("Fix the footer links. [scenario:edit:index.html]", projects.shop.id, "bg");
  await until("the footer session's clash", async () => (await card(s.waiter))?.clash);
  // A question and a permission prompt (session host runtime, the desk's default).
  s.question = await startSession("Write the README intro. [scenario:ask]", projects.docs.id, "host");
  await until("the README session's question", async () => {
    const c = await card(s.question);
    return c?.column === "needs" && c.question;
  });
  s.permission = await startSession("Speed up the build. [scenario:permission]", projects.api.id, "host");
  await until("the build session's permission prompt", async () => {
    const c = await card(s.permission);
    return c?.column === "needs" && c.blocked?.permission;
  });
  // All five at once, in the expected columns.
  const want = { review: "review", holder: "running", waiter: "running", question: "needs", permission: "needs" };
  await until("all five sessions in place", async () => {
    for (const [k, col] of Object.entries(want)) if ((await card(s[k]))?.column !== col) return false;
    return true;
  });
  const all = await cards();
  const titles = Object.fromEntries(Object.entries(s).map(([k, id]) => [k, all.find((c) => c.id === id).title]));
  return { ids: s, titles, cards: all.filter((c) => Object.values(s).includes(c.id)) };
}

async function teardownRound(ids) {
  for (const id of Object.values(ids)) {
    await post(`/sessions/${id}/stop`).catch(() => {});
    await post(`/sessions/${id}/close`).catch(() => {});
  }
  await until("Home to be empty", async () => (await cards()).length === 0, 30_000).catch(() => log("some sessions stayed on Home"));
}

// ---------------------------------------------------------------- the six flows

async function flows(page, set, round, saveShots) {
  const me = new Person(page);
  // The clock leaves out what a person does not wait for: screenshots and reading evidence for the results.
  const clock = { t0: 0, off: 0, start() { this.t0 = Date.now(); this.off = 0; }, ms() { return Date.now() - this.t0 - this.off; } };
  const untimed = async (fn) => {
    const s = Date.now();
    try {
      return await fn();
    } finally {
      clock.off += Date.now() - s;
    }
  };
  const shot = (name) =>
    untimed(async () => {
      if (!saveShots) return;
      // Let open and fade animations finish so the picture shows what a person sees.
      await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== "running"), null, { timeout: 5000 }).catch(() => {});
      await page.screenshot({ path: join(SHOTS, name) });
    });
  const out = [];
  const record = (id, name, path, ms, evidence, shots) => {
    out.push({ id, name, path, ms, counts: { ...me.counts }, steps: me.counts.hovers + me.counts.clicks + me.counts.keys, screens: [...me.screens], actions: [...me.actions], klmOps: me.klmOps(), evidence, shots });
  };
  const t = set.titles;

  // 1. See which sessions need you and why.
  me.reset();
  clock.start();
  await page.goto(HOME, { waitUntil: "domcontentloaded" });
  me.screen("Home");
  const needs = region(page, "Needs you");
  await needs.getByText(/^Question: /).waitFor();
  await needs.getByText(/^Permission: /).waitFor();
  let ms = clock.ms();
  const needsCards = await needs.getByRole("link").allInnerTexts();
  await shot("01-needs-you.png");
  record(1, "See which sessions need you and why", "Open Home. The Needs you column lists each session with the reason on the card.", ms, {
    needsYou: needsCards.map((x) => x.split("\n").filter(Boolean)),
    toOpen: "Timed as a reload of Home. With Home already open there is nothing to do: it updates live. To open it: the tab `npm run desk` opens, or a bookmark.",
  }, ["01-needs-you.png"]);

  // 2. See what each running session is doing right now.
  me.reset();
  clock.start();
  await page.goto(HOME, { waitUntil: "domcontentloaded" });
  me.screen("Home");
  const running = region(page, "Running");
  await cardLink(page, "Running", t.holder).getByText(/^Now: /).waitFor();
  await cardLink(page, "Running", t.waiter).getByText(/^Now: /).waitFor();
  ms = clock.ms();
  const first = await running.getByRole("link").allInnerTexts();
  await shot("02-running.png");
  record(2, "See what each running session is doing right now", "Open Home. The Running column shows each session's live activity line; a clash shows under it.", ms, {
    running: first.map((x) => x.split("\n").filter(Boolean)),
    note: "The Now line is the task the session last reported (desk_task 'doing'); the session page also shows Claude Code's latest activity line live.",
  }, ["02-running.png"]);

  // 2b. The same, one level deeper: hover a running card for its preview (Now, Changes, Before and after).
  me.reset();
  await homeLoaded(page);
  me.screen("Home");
  clock.start();
  await me.hover(cardLink(page, "Running", t.holder), `the "${t.holder}" card`);
  const preview = page.getByRole("dialog", { name: `${t.holder}, preview` });
  await preview.getByText("Working now").waitFor();
  me.screen("Hover preview");
  ms = clock.ms();
  const nowRow = await preview.getByRole("navigation", { name: "Session details" }).innerText();
  await shot("02b-running-preview.png");
  record("2b", "Detail for one running session", "Hover its card on Home: the preview shows goal, what it is doing now, changes and pictures.", ms, { preview: nowRow.split("\n").filter(Boolean) }, ["02b-running-preview.png"]);
  await page.mouse.move(5, 795);

  // 3. Answer a session's question.
  me.reset();
  await homeLoaded(page);
  me.screen("Home");
  clock.start();
  await me.hover(cardLink(page, "Needs you", t.question), `the "${t.question}" card`);
  const qPanel = page.getByRole("dialog", { name: `${t.question}, preview` });
  await qPanel.getByText("Formal or friendly tone for the README?").waitFor();
  me.screen("Hover preview with the question and its options");
  await shot("03-answer-question.png");
  await me.click(qPanel.getByRole("button", { name: /^Friendly/ }), 'the "Friendly" option');
  await toast(page, "Answered: Friendly").waitFor();
  ms = clock.ms();
  await until("the README session to leave Needs you", async () => (await card(set.ids.question))?.column !== "needs");
  record(3, "Answer a session's question", "On Home, hover the card under Needs you and click an option in its preview.", ms, {
    confirmed: "toast 'Answered: Friendly…'; the card left Needs you",
    column: (await card(set.ids.question))?.column,
  }, ["03-answer-question.png"]);
  await page.mouse.move(5, 795);

  // 4. Answer a permission request.
  me.reset();
  await homeLoaded(page);
  me.screen("Home");
  clock.start();
  await me.click(cardLink(page, "Needs you", t.permission), `the "${t.permission}" card`);
  await page.getByRole("heading", { name: "Run this command?" }).waitFor();
  me.screen("Session page with the permission card");
  const [permText, permButtons] = await untimed(() => Promise.all([page.locator("pre").first().innerText(), page.locator("section[aria-labelledby=q] button").allInnerTexts()]));
  await shot("04-permission.png");
  await me.click(page.getByRole("button", { name: "Allow", exact: true }), '"Allow"');
  await toast(page, "Allowed").waitFor();
  ms = clock.ms();
  await until("the build session to leave Needs you", async () => (await card(set.ids.permission))?.column !== "needs");
  record(4, "Answer a permission request", "On Home, click the card under Needs you; on its page, click Allow.", ms, {
    command: permText,
    choices: permButtons,
    confirmed: "toast 'Allowed. The session carries on.'; the card left Needs you",
  }, ["04-permission.png"]);

  // 5. Review a finished session's change: what changed, which files, before and after.
  me.reset();
  await homeLoaded(page);
  me.screen("Home");
  clock.start();
  await me.click(cardLink(page, "Ready to review", t.review), `the "${t.review}" card`);
  await page.getByText("Ready to merge?").waitFor();
  await page.getByRole("region", { name: "Before and after" }).locator("img").first().waitFor();
  me.screen("Session page: summary, changes, before and after thumbnails");
  const summary = await untimed(() => page.locator("main").innerText());
  await shot("05-review.png");
  await me.click(page.getByRole("button", { name: /See the before and after in detail/ }), '"See the before and after in detail"');
  const ba = page.getByRole("dialog", { name: "Before and after" });
  await ba.waitFor();
  await until("both pictures to load", () => ba.locator("img").evaluateAll((imgs) => imgs.length >= 2 && imgs.every((i) => i.complete && i.naturalWidth > 0)));
  me.screen("Before and after dialog");
  await shot("05-before-after.png");
  await me.key("Escape", "close the dialog");
  await ba.waitFor({ state: "hidden" });
  await me.click(page.getByRole("button", { name: /files? changed/ }).first(), '"1 file changed"');
  const ch = page.getByRole("dialog", { name: "Changes" });
  await ch.waitFor();
  me.screen("Changes dialog");
  await me.click(ch.getByText("Files", { exact: true }), '"Files"');
  await ch.getByText("index.html", { exact: true }).waitFor();
  ms = clock.ms();
  const changes = await ch.innerText();
  await shot("05-files.png");
  record(5, "Review a finished session's change", "Click its card under Ready to review; open the before and after; open the files changed list.", ms, {
    sessionPage: summary.split("\n").filter(Boolean).slice(0, 40),
    changesDialog: changes.split("\n").filter(Boolean),
    note: "The desk lists files, not line diffs; the Changes dialog says to review line by line in Claude Code.",
  }, ["05-review.png", "05-before-after.png", "05-files.png"]);
  await me.page.keyboard.press("Escape");

  // 6. Hand a file from one session to another (Let it edit).
  me.reset();
  await homeLoaded(page);
  me.screen("Home");
  clock.start();
  const waiterCard = cardLink(page, "Running", t.waiter);
  await waiterCard.getByText(`Waiting for index.html · ${t.holder} is editing it`).waitFor();
  await me.click(waiterCard, `the "${t.waiter}" card`);
  const letEdit = page.getByRole("button", { name: "Let it edit" });
  await letEdit.waitFor();
  me.screen("Session page with Files: waiting for index.html");
  await shot("06-let-it-edit.png");
  await me.click(letEdit, '"Let it edit"');
  await toast(page, "Handed over index.html").waitFor();
  ms = clock.ms();
  const files = page.getByRole("region", { name: "Files" });
  await files.getByText("Editing").waitFor({ timeout: 30_000 });
  await shot("06-handed-over.png");
  const holderNow = (await sessionPage(set.ids.holder)).files?.held.some((f) => f.path === "index.html");
  const waiterNow = (await sessionPage(set.ids.waiter)).files?.held.some((f) => f.path === "index.html");
  // The session itself was told and made its edit: the fake notes it in its transcript.
  const waiterClaudeId = (await sessionPage(set.ids.waiter)).card.claudeId;
  const waiterEdited = await until("the footer session to edit index.html", () => {
    const a = JSON.parse(readFileSync(join(dirs.fake, "agents.json"), "utf8")).find((x) => x.sessionId === waiterClaudeId);
    const f = a && join(dirs.fake, `${a.id}.transcript.jsonl`);
    return !!f && existsSync(f) && readFileSync(f, "utf8").includes('"editedAfterFree":"index.html"');
  }, 30_000).catch(() => false);
  record(6, "Hand a file from one session to another", "On Home the waiting session's card says which file and who holds it; click it, then Let it edit.", ms, {
    confirmed: "toast 'Handed over index.html…'; the session's Files list shows index.html, Editing",
    nativeHolderAfter: { [t.holder]: holderNow, [t.waiter]: waiterNow },
    waiterEditedAfterHandOver: waiterEdited,
  }, ["06-let-it-edit.png", "06-handed-over.png"]);

  return out;
}

// ---------------------------------------------------------------- the one real CLI call: how long `claude agents --json` takes

function cliLatency() {
  const runs = [];
  for (let i = 0; i < 7; i++) {
    const t0 = process.hrtime.bigint();
    const r = spawnSync("claude", ["agents", "--json"], { stdio: "ignore", timeout: 30_000 });
    if (r.status !== 0) return { error: `exit ${r.status}` };
    runs.push(Number((process.hrtime.bigint() - t0) / 1_000_000n));
  }
  const version = spawnSync("claude", ["--version"], { encoding: "utf8" }).stdout.trim();
  return { command: "claude agents --json", version, runsMs: runs, medianMs: median(runs), note: "Output discarded (it lists the owner's own sessions); only the time is kept." };
}

// ---------------------------------------------------------------- main

async function main() {
  for (const p of [SERVER_PORT, WEB_PORT]) if (!(await portFree(p))) throw new Error(`Port ${p} is in use. Is a bench desk already running?`);
  for (const d of [dirs.data, dirs.projects, dirs.fake, dirs.claudeConfig]) rmSync(d, { recursive: true, force: true });
  for (const d of Object.values(dirs)) mkdirSync(d, { recursive: true });
  mkdirSync(SHOTS, { recursive: true });
  log(`bench folder ${BENCH}`);

  await new Promise((r) => pricingPage.listen(0, "127.0.0.1", r));
  const pageUrl = `http://127.0.0.1:${pricingPage.address().port}/`;

  log("starting the desk server");
  start("server", process.execPath, [join(ROOT, "node_modules", "tsx", "dist", "cli.mjs"), join(ROOT, "desk", "server", "src", "main.ts")], { cwd: ROOT });
  await until("the desk server", async () => (await fetch(`${API}/health`)).ok, 60_000, 500);
  const health = await api("/health");

  const web = join(ROOT, "desk", "web");
  const nextBin = join(ROOT, "node_modules", "next", "dist", "bin", "next");
  if (has("--dev")) {
    log("starting the web app (next dev)");
    start("web", process.execPath, [nextBin, "dev", "-H", "127.0.0.1", "-p", String(WEB_PORT)], { cwd: web });
  } else {
    if (!has("--skip-build")) {
      log("building the web app (next build), about a minute");
      const b = spawnSync(process.execPath, [nextBin, "build"], { cwd: web, env, stdio: ["ignore", openSync(join(dirs.logs, "web-build.log"), "w"), openSync(join(dirs.logs, "web-build.log"), "a")] });
      if (b.status !== 0) throw new Error(`next build failed; see ${join(dirs.logs, "web-build.log")}`);
    }
    log("starting the web app (next start)");
    start("web", process.execPath, [nextBin, "start", "-H", "127.0.0.1", "-p", String(WEB_PORT)], { cwd: web });
  }
  await until("the web app", async () => (await fetch(HOME)).ok, 120_000, 500);

  await makeProjects();
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: VIEWPORT });
  const page = await context.newPage();
  // Warm the app once (first page load compiles or caches); not counted.
  await page.goto(HOME, { waitUntil: "networkidle" });

  const rounds = [];
  let setupInfo;
  try {
    for (let r = 1; r <= ROUNDS; r++) {
      log(`round ${r}: putting five sessions in place`);
      const set = await setupRound(pageUrl);
      if (r === 1)
        setupInfo = {
          sessions: [
            { key: "question", title: set.titles.question, runtime: "host", scenario: "ask", state: "Needs you: asks a question (desk_ask)" },
            { key: "permission", title: set.titles.permission, runtime: "host", scenario: "permission", state: "Needs you: waits on a Bash permission prompt" },
            { key: "holder", title: set.titles.holder, runtime: "bg", scenario: "edit:index.html", state: "Running: edits index.html and keeps working (holds the file in Native)" },
            { key: "waiter", title: set.titles.waiter, runtime: "bg", scenario: "edit:index.html", state: "Running: its edit of index.html was refused; works on something else and waits" },
            { key: "review", title: set.titles.review, runtime: "bg", scenario: "shots:<local page>", state: "Ready to review: changed index.html, before and after pictures taken" },
          ],
          home: set.cards.map((c) => ({ title: c.title, column: c.column, stateLine: c.stateLine })),
        };
      log(`round ${r}: driving the flows`);
      const res = await flows(page, set, r, r === 1);
      rounds.push(res);
      for (const f of res) log(`  flow ${f.id}: ${f.steps} steps, ${f.screens.length} screens, ${f.ms} ms`);
      await teardownRound(set.ids);
    }
  } catch (e) {
    await page.screenshot({ path: join(dirs.logs, "failure.png") }).catch(() => {});
    throw e;
  } finally {
    await browser.close();
    if (!has("--keep")) {
      await stopAll();
      pricingPage.close();
    }
  }

  // ---------------------------------------------------------------- results
  const cli = has("--no-cli") ? null : cliLatency();
  const ids = rounds[0].map((f) => f.id);
  const flowsOut = ids.map((id) => {
    const runs = rounds.map((r) => r.find((f) => f.id === id));
    const f = runs[0];
    const times = runs.map((x) => x.ms);
    const stable = runs.every((x) => x.steps === f.steps && x.screens.length === f.screens.length);
    const uiS = median(times) / 1000;
    const cc = CLI_FLOWS.find((c) => String(c.id) === String(id));
    return {
      id,
      name: f.name,
      desk: {
        source: "measured: Playwright drove the real desk UI (fake sessions)",
        path: f.path,
        steps: f.steps,
        counts: f.counts,
        screens: f.screens,
        actions: f.actions,
        sameCountsEveryRound: stable,
        uiTimeMs: { median: median(times), min: Math.min(...times), max: Math.max(...times), runs: times },
        modelledHumanTimeS: {
          value: Math.round((klmSeconds(f.klmOps) + uiS) * 10) / 10,
          ops: f.klmOps.join(" "),
          how: "KLM operators for the counted actions plus the measured median UI time. A model, not a measurement.",
        },
        evidence: f.evidence,
        shots: f.shots.map((s) => `shots/${s}`),
      },
      claudeCode: cc ?? null,
    };
  });
  const results = {
    title: "Agent desk UI benchmark: the desk vs Claude Code's terminal, with five sessions",
    date: new Date().toISOString(),
    desk: {
      commit: spawnSync("git", ["rev-parse", "--short", "HEAD"], { cwd: ROOT, encoding: "utf8" }).stdout.trim(),
      server: health,
      web: has("--dev") ? "next dev" : "next build + next start",
      viewport: VIEWPORT,
      rounds: ROUNDS,
      sessionsAreFake: "desk/server/test/fake-claude.mjs (background runtime) and fake-claude-sdk.mjs through the real Agent SDK (host runtime); no real Claude Code session ran",
      setup: setupInfo,
    },
    claudeCodeSide: {
      source: "counted from the real CLI's --help (Claude Code installed here) and the official docs; not measured with sessions",
      sources: CLI_SOURCES,
      measuredLatency: cli,
    },
    klm: { operatorsS: KLM, reference: "Card, Moran and Newell's Keystroke-Level Model; K for an average 40 wpm typist" },
    flows: flowsOut,
  };
  writeFileSync(join(HERE, "results.json"), JSON.stringify(results, null, 2) + "\n");
  log(`wrote ${join(HERE, "results.json")}`);
  if (has("--keep")) log(`desk left running: ${HOME} (Ctrl+C to stop)`);
}

main().catch(async (e) => {
  console.error(e);
  await stopAll();
  pricingPage.close();
  process.exit(1);
});
