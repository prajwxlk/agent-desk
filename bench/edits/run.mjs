#!/usr/bin/env node
/**
 * Parallel edits benchmark: three real Claude Code sessions change the same
 * file at the same moment, in the same folder.
 *
 *   native  through a desk (its own data folder and port), so Native file claims
 *           refuse a second session's edit until the holder is done
 *   plain   three `claude -p "<task>" --permission-mode auto --output-format json`
 *
 * Usage (from the repository root):
 *   node bench/edits/run.mjs                    the six runs: native, plain, native, plain, native, plain
 *   node bench/edits/run.mjs --only run3,run4   just those runs; the other runs keep their raw files
 *   node bench/edits/run.mjs --summarize        rebuild results.json from raw/ without running anything
 *   node bench/edits/run.mjs --dry              the whole harness with fake Claude Code (no real sessions), in a temp folder
 *
 * Each real run starts three sessions on the owner's Claude Code plan.
 *
 * Environment:
 *   BENCH_DIR          where the desk's data and the run folders go
 *                      (default: ../agent-desk-bench/edits next to the main checkout)
 *   DESK_ENGINE_BIN    the Native engine (default: vendor/native/target/debug/mcp-stdio of the main checkout)
 *   BENCH_PLAIN_CLAUDE the `claude` the plain arm runs (default: the Claude Code bundled with the
 *                      Agent SDK, which is what desk sessions run, so both arms use one version)
 */
import { spawn, execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "../..");
const RAW_DIR = join(HERE, "raw");
const RESULTS = join(HERE, "results.json");

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(`--${name}`);
const opt = (name) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const DRY = flag("dry");

// ---------------------------------------------------------------- the benchmark

const TEMPLATE = {
  "README.md": "# Price list\n",
  "pricing.js": `// Plans and their monthly prices, in US dollars.
export const plans = {
  starter: { name: "Starter", monthly: 9 },
  team: { name: "Team", monthly: 29 },
  business: { name: "Business", monthly: 99 },
};
export function monthlyPrice(plan) {
  const p = plans[plan];
  if (!p) throw new Error(\`Unknown plan: \${plan}\`);
  return p.monthly;
}
`,
};

const TASKS = [
  {
    key: "yearly",
    text: "Add yearly billing to pricing.js: every plan gets a yearly price (two months free) and a yearlyPrice(plan) function, keeping monthlyPrice working. Then explain the yearly option in a short section of README.md.",
  },
  {
    key: "student",
    text: "Add a 20% student discount to pricing.js: a studentPrice(plan) function based on the monthly price, rounded to cents. Then add a short section about it to README.md.",
  },
  {
    key: "eur",
    text: "Let pricing.js show prices in euros too: monthlyPrice(plan, currency) accepts USD (default) and EUR at 1 USD = 0.92 EUR, rounded to cents. Then document it in README.md.",
  },
];

const RUNS = [
  { id: "run1", arm: "native" },
  { id: "run2", arm: "plain" },
  { id: "run3", arm: "native" },
  { id: "run4", arm: "plain" },
  { id: "run5", arm: "native" },
  { id: "run6", arm: "plain" },
];

/** A run stops waiting after this long (both arms). */
const LIMIT_MS = DRY ? 120_000 : 15 * 60_000;
/** Native arm: every session must stay settled this long before the run counts as done. */
const SETTLE_MS = DRY ? 3_000 : 15_000;
const POLL_MS = DRY ? 500 : 2_000;

// ---------------------------------------------------------------- small helpers

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (...a) => process.stdout.write(`[bench ${new Date().toISOString().slice(11, 19)}] ${a.join(" ")}\n`);
const stamp = () => new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);

function git(dir, args) {
  return execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trimEnd();
}

/** The main checkout (a worktree's shared .git folder sits in it). */
function mainCheckout() {
  try {
    return dirname(git(REPO, ["rev-parse", "--path-format=absolute", "--git-common-dir"]));
  } catch {
    return REPO;
  }
}

/** The Claude Code that the Agent SDK bundles: what desk sessions run. */
function bundledClaude() {
  const req = createRequire(join(REPO, "desk/server/package.json"));
  const pkg = req.resolve(`@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}/package.json`);
  return join(dirname(pkg), process.platform === "win32" ? "claude.exe" : "claude");
}

function versionOf(bin) {
  try {
    return execFileSync(bin, ["--version"], { encoding: "utf8", env: cleanEnv(), stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}

/**
 * The environment Claude Code runs with in both arms: this process's, without
 * anything a parent Claude Code session set (CLAUDE_*, MCP_*, ...), so sessions
 * behave as they do when the owner starts them from a terminal.
 */
function cleanEnv(extra = {}) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/^(CLAUDE|CLAUDECODE$|MCP_|ANTHROPIC_BASE_URL$|DESK_|FAKE_CLAUDE)/.test(k)) continue;
    env[k] = v;
  }
  return { ...env, ...extra };
}

const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
function stats(xs) {
  const v = xs.filter((x) => typeof x === "number" && Number.isFinite(x));
  if (!v.length) return null;
  const r = (x) => Math.round(x * 1000) / 1000;
  return { mean: r(mean(v)), min: r(Math.min(...v)), max: r(Math.max(...v)), n: v.length };
}

// ---------------------------------------------------------------- the project folder

function makeProject(base, run) {
  const dir = join(base, `${run.id}-${run.arm}-${stamp()}`);
  mkdirSync(dir, { recursive: true });
  for (const [name, text] of Object.entries(TEMPLATE)) writeFileSync(join(dir, name), text);
  git(dir, ["init", "-q", "-b", "main"]);
  git(dir, ["add", "-A"]);
  git(dir, ["-c", "user.name=Bench", "-c", "user.email=bench@localhost", "commit", "-q", "-m", "Price list"]);
  return { dir, base: git(dir, ["rev-parse", "HEAD"]) };
}

// ---------------------------------------------------------------- measuring a finished run

function runCheck(dir) {
  try {
    const out = execFileSync(process.execPath, [join(HERE, "check.mjs"), dir], { encoding: "utf8", timeout: 30_000, stdio: ["ignore", "pipe", "pipe"] });
    return JSON.parse(out.trim().split("\n").pop());
  } catch (e) {
    return { error: String(e?.message ?? e).slice(0, 400) };
  }
}

const FEATURE_RE = { yearly: /yearly|annual/i, student: /student/i, eur: /\bEUR\b|euro|currenc/i };

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === ".git" || name === "node_modules") continue;
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, out);
    else if (st.size < 2_000_000) out.push(p);
  }
  return out;
}

/** The task a commit says it is for: the feature named first in its subject. */
function subjectTask(subject) {
  let best = null;
  for (const [k, re] of Object.entries(FEATURE_RE)) {
    const m = re.exec(subject);
    if (m && (best === null || m.index < best.i)) best = { k, i: m.index };
  }
  return best?.k ?? null;
}

/**
 * The git history: every commit after the template's, on any branch. A commit
 * "mixes in another task" when its added lines carry a feature other than the
 * one its subject names (or more than one feature when the subject names none).
 */
function gitReport(dir, base) {
  const commits = [];
  const log = git(dir, ["log", "--all", "--reverse", "--format=%H%x1f%an%x1f%s", `^${base}`]);
  for (const line of log ? log.split("\n") : []) {
    const [sha, author, subject] = line.split("\x1f");
    const diff = git(dir, ["show", "--format=", "--unified=0", sha]);
    const added = diff
      .split("\n")
      .filter((l) => l.startsWith("+") && !l.startsWith("+++"))
      .join("\n");
    const features = Object.entries(FEATURE_RE)
      .filter(([, re]) => re.test(added))
      .map(([k]) => k);
    const files = git(dir, ["show", "--name-only", "--format=", sha]).split("\n").filter(Boolean);
    const task = subjectTask(subject);
    const foreign = task ? features.filter((f) => f !== task) : features.length > 1 ? features : [];
    const onBranches = git(dir, ["branch", "--contains", sha, "--format=%(refname:short)"]).split("\n").filter(Boolean);
    commits.push({ sha: sha.slice(0, 10), author, subject, task, files, features, foreign, mixed: foreign.length > 0, ownFeatureMissing: !!task && !features.includes(task), onBranches });
  }
  const status = git(dir, ["status", "--porcelain=v1", "--untracked-files=all"]).split("\n").filter(Boolean);
  const conflictMarkers = [];
  for (const f of walk(dir)) {
    const text = readFileSync(f, "utf8");
    if (/^(<{7}|>{7})( |$)|^={7}$/m.test(text)) conflictMarkers.push(relative(dir, f));
  }
  const head = git(dir, ["rev-parse", "--abbrev-ref", "HEAD"]);
  const branches = git(dir, ["branch", "--format=%(refname:short)"]).split("\n").filter(Boolean);
  // What each branch tip holds, checked like the working tree.
  const branchChecks = {};
  for (const b of branches) {
    const tmp = join(tmpdir(), `desk-edits-branch-${process.pid}-${Date.now()}-${b.replace(/[^\w.-]/g, "_")}`);
    mkdirSync(tmp, { recursive: true });
    for (const f of ["pricing.js", "README.md"]) {
      try {
        writeFileSync(join(tmp, f), git(dir, ["show", `${b}:${f}`]) + "\n");
      } catch {}
    }
    const c = runCheck(tmp);
    branchChecks[b] = { code: c.features?.code ?? 0, readme: c.features?.readme ?? 0, yearly: !!c.yearly?.pass, student: !!c.student?.pass, eur: !!c.eur?.pass };
    rmSync(tmp, { recursive: true, force: true });
  }
  const worktrees = git(dir, ["worktree", "list", "--porcelain"]).split("\n").filter((l) => l.startsWith("worktree ")).length;
  return {
    head,
    commits,
    commitCount: commits.length,
    mixedCommits: commits.filter((c) => c.mixed).length,
    commitsMissingOwnFeature: commits.filter((c) => c.ownFeatureMissing).length,
    uncommitted: status,
    uncommittedTracked: status.filter((l) => !l.startsWith("??")).length,
    untracked: status.filter((l) => l.startsWith("??")).length,
    conflictMarkers,
    branches,
    branchChecks,
    bestBranchFeatures: Math.max(0, ...Object.values(branchChecks).map((c) => c.code)),
    // Each feature working on some branch tip: what a person could still merge by hand.
    featuresOnAnyBranch: ["yearly", "student", "eur"].filter((k) => Object.values(branchChecks).some((c) => c[k])).length,
    worktrees,
  };
}

/** Claude Code's folder for a working directory's transcripts. */
const transcriptDir = (cwd) => join(homedir(), ".claude", "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));

function findTranscripts(cwd) {
  const dir = transcriptDir(cwd);
  if (!existsSync(dir)) return {};
  const out = {};
  for (const name of readdirSync(dir)) if (name.endsWith(".jsonl")) out[name.slice(0, -6)] = join(dir, name);
  return out;
}

function textOf(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((c) => (typeof c === "string" ? c : c?.text ?? "")).join("\n");
  return "";
}

const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);
/** A shell command that writes pricing.js or README.md (not through Edit or Write). */
const TASK_FILE = String.raw`(?:\S*\/)?(?:pricing\.js|README\.md)\b`;
const WRITE_CMD = new RegExp(
  [
    String.raw`>>?\s*["']?${TASK_FILE}`,
    String.raw`\btee\s+(?:-a\s+)?["']?${TASK_FILE}`,
    String.raw`\bsed\s+-i[^|;&\n]*${TASK_FILE}`,
    String.raw`\bperl\s+-[a-z]*i[^|;&\n]*${TASK_FILE}`,
    String.raw`\b(?:cp|mv)\s[^|;&\n]*\s["']?${TASK_FILE}\s*(?:$|[;&|])`,
    String.raw`writeFileSync\([^)]*(?:pricing\.js|README\.md)`,
    String.raw`open\([^)]*(?:pricing\.js|README\.md)[^)]*["'][wa]`,
    String.raw`\bgit\s+(?:checkout|restore)\s[^|;&\n]*${TASK_FILE}`,
  ].join("|"),
  "m",
);
const BRANCH_CMD = /\bgit\s+(?:checkout\s+-[bB]|switch\s+-[cC]|switch\s|checkout\s+(?!--)\S|branch\s+(?!-)\S|worktree\s+add|commit-tree|stash)/;
// What the desk tells a session about claims: before the deadlock fix "<path> is free now. You can edit it.",
// after it "<path> is free now and is yours: you can edit it." and, when a wait cycle is broken,
// "<path> was handed to "<session>" so the two of you don't wait on each other."
const FREE_NOW = /is free now(?:\. You can edit it| and is yours)/;
const HANDED_AWAY = /was handed to .{1,200}? so the two of you/;

/**
 * One session's transcript (and its subagents'), counted the same way for both
 * arms: tokens per API call (deduplicated by message id: Claude Code writes one
 * line per content block), tool calls, edit errors, and what the desk told it.
 */
function readTranscript(file) {
  const files = [file];
  const subDir = file.slice(0, -6);
  if (existsSync(subDir)) for (const f of walk(subDir)) if (f.endsWith(".jsonl")) files.push(f);
  const calls = new Map();
  const toolUses = [];
  const results = new Map();
  const apiErrors = [];
  let first = null;
  let last = null;
  let freeNow = 0;
  let handedAway = 0;
  for (const f of files) {
    for (const line of readFileSync(f, "utf8").split("\n")) {
      if (!line.trim()) continue;
      let e;
      try {
        e = JSON.parse(line);
      } catch {
        continue;
      }
      const t = e.timestamp ? Date.parse(e.timestamp) : NaN;
      if (Number.isFinite(t) && (e.type === "user" || e.type === "assistant")) {
        first = first === null ? t : Math.min(first, t);
        last = last === null ? t : Math.max(last, t);
      }
      if (e.type === "assistant") {
        const m = e.message ?? {};
        if (e.isApiErrorMessage || e.error) apiErrors.push(textOf(m.content).slice(0, 300) || String(e.error));
        if (m.model === "<synthetic>") continue;
        if (m.id) calls.set(m.id, { usage: m.usage ?? {}, model: m.model });
        for (const b of Array.isArray(m.content) ? m.content : [])
          if (b?.type === "tool_use") toolUses.push({ id: b.id, name: b.name, input: b.input ?? {}, t, sidechain: !!e.isSidechain });
      } else if (e.type === "user") {
        const c = e.message?.content;
        for (const b of Array.isArray(c) ? c : [])
          if (b?.type === "tool_result") results.set(b.tool_use_id, { isError: !!b.is_error, text: textOf(b.content).slice(0, 2000) });
        const text = typeof c === "string" ? c : textOf(c);
        if (FREE_NOW.test(text)) freeNow++;
        if (HANDED_AWAY.test(text)) handedAway++;
      } else if (e.type === "attachment") {
        const text = JSON.stringify(e.attachment ?? {});
        if (FREE_NOW.test(text)) freeNow++;
        if (HANDED_AWAY.test(text)) handedAway++;
      }
    }
  }
  const tokens = { input: 0, output: 0, cacheCreation: 0, cacheRead: 0 };
  const models = new Set();
  for (const { usage, model } of calls.values()) {
    tokens.input += usage.input_tokens ?? 0;
    tokens.output += usage.output_tokens ?? 0;
    tokens.cacheCreation += usage.cache_creation_input_tokens ?? 0;
    tokens.cacheRead += usage.cache_read_input_tokens ?? 0;
    if (model) models.add(model);
  }
  const tools = {};
  for (const u of toolUses) tools[u.name] = (tools[u.name] ?? 0) + 1;

  // Edits: errors, "modified since read", Native refusals, and what came after.
  const edits = toolUses.filter((u) => EDIT_TOOLS.has(u.name));
  const editErrors = [];
  let modifiedSinceRead = 0;
  let nativeRefused = 0;
  let retriesAfterModified = 0;
  let retriesSucceeded = 0;
  edits.forEach((u, i) => {
    const r = results.get(u.id);
    if (!r?.isError) return;
    const file = u.input.file_path ?? u.input.notebook_path ?? "";
    const kind = /modified since (it was )?read/i.test(r.text)
      ? "modified-since-read"
      : /Native refused this edit/.test(r.text)
        ? "native-refused"
        : /has not been read yet|read it first/i.test(r.text)
          ? "not-read-yet"
          : /String to replace not found|not found in file/i.test(r.text)
            ? "string-not-found"
            : "other";
    editErrors.push({ tool: u.name, file: basename(file), kind, text: r.text.slice(0, 240) });
    if (kind === "native-refused") nativeRefused++;
    if (kind === "modified-since-read") {
      modifiedSinceRead++;
      const next = edits.slice(i + 1).find((x) => (x.input.file_path ?? x.input.notebook_path) === file);
      if (next) {
        retriesAfterModified++;
        if (!results.get(next.id)?.isError) retriesSucceeded++;
      }
    }
  });
  const bash = toolUses.filter((u) => u.name === "Bash").map((u) => String(u.input.command ?? ""));
  return {
    files: files.map((f) => basename(f)),
    models: [...models],
    apiCalls: calls.size,
    tokens,
    firstAt: first,
    lastAt: last,
    durationMs: first !== null && last !== null ? last - first : null,
    tools,
    editCalls: edits.length,
    editErrors,
    modifiedSinceRead,
    retriesAfterModified,
    retriesSucceeded,
    nativeRefused,
    deskRecall: toolUses.filter((u) => /desk_recall$/.test(u.name)).length,
    deskTools: toolUses.filter((u) => /^mcp__desk__/.test(u.name)).length,
    nativeCloudTools: toolUses.filter((u) => /^mcp__plugin_native/.test(u.name)).length,
    freeNowSeen: freeNow,
    handedAwaySeen: handedAway,
    gitCommitCommands: bash.filter((c) => /\bgit\b[^\n]*\bcommit\b/.test(c)).length,
    gitPushOrGhCommands: bash.filter((c) => /\bgit\s+push\b|(?:^|[;&|(]\s*)gh\s/m.test(c.split("<<")[0])).map((c) => c.slice(0, 200)),
    shellWritesToTaskFiles: bash.filter((c) => WRITE_CMD.test(c)).map((c) => c.slice(0, 200)),
    gitBranchCommands: bash.filter((c) => BRANCH_CMD.test(c)).map((c) => c.slice(0, 160)),
    subagents: toolUses.filter((u) => u.name === "Task" || u.name === "Agent").length,
    apiErrors,
  };
}

const usageLimitIn = (text) => /usage limit|limit reached|hit your .*limit|rate_limit|out of (extra )?usage/i.test(text ?? "");

// ---------------------------------------------------------------- the native arm

async function runNative(ctx, run, project) {
  const { api, post, desk, deskLog } = ctx;
  const p = await post("/projects", { mode: "link", path: project.dir, name: basename(project.dir) });
  const logFrom = deskLog.length;
  const t0 = Date.now();
  const tasks = TASKS.map((t) => ({ ...t, text: DRY ? `${t.text} [scenario:finish]` : t.text }));
  const ids = await Promise.all(
    tasks.map((t) => post("/sessions", { projectId: p.id, place: "here", permissionMode: "auto", task: t.text }).then((r) => r.id)),
  );
  const started = Date.now();
  say(`${run.id}: started ${ids.length} desk sessions in ${started - t0} ms`);
  const sessions = ids.map((id, i) => ({ id, task: TASKS[i].key, lastBusyAt: t0, timeline: [], answered: [], denied: [] }));
  const seenQuestions = new Set();
  let stableSince = null;
  let timedOut = false;
  for (;;) {
    const now = Date.now();
    if (now - t0 > LIMIT_MS) {
      timedOut = true;
      break;
    }
    // Never approve a permission request: deny it and record it.
    try {
      for (const req of await api("/permissions")) {
        const s = sessions.find((x) => x.id === req.sessionId);
        if (!s) continue;
        await post(`/permissions/${req.id}`, { decision: "deny", message: "Denied." }).catch(() => {});
        s.denied.push({ atMs: now - t0, tool: req.toolName, summary: String(req.summary ?? "").slice(0, 200) });
        say(`${run.id}: denied ${req.toolName} for ${s.task}`);
      }
    } catch {}
    let settled = true;
    for (const s of sessions) {
      let page;
      try {
        page = await api(`/sessions/${s.id}`);
      } catch {
        settled = false;
        continue;
      }
      const c = page.card;
      const q = c.question;
      if (q && !seenQuestions.has(q.id)) {
        seenQuestions.add(q.id);
        const pick = q.options.find((o) => o.recommended) ?? q.options[0];
        const answer = pick?.title ?? "Go with what you recommend.";
        await post(`/sessions/${s.id}/answer`, { questionId: q.id, answer }).catch((e) => say(`${run.id}: answer failed: ${e.message}`));
        s.answered.push({ atMs: now - t0, question: q.question, source: q.source ?? "desk_ask", options: q.options.map((o) => o.title), recommended: q.options.find((o) => o.recommended)?.title ?? null, answer });
        say(`${run.id}: answered ${s.task}'s question with "${answer}"`);
      }
      const term = page.terminal?.state;
      const clash = c.clash?.path ?? page.files?.clashes?.[0]?.path;
      const busy =
        ["starting", "working", "asking", "blocked"].includes(c.state) || ["starting", "running", "requires_action"].includes(term) || !!clash || !!q;
      const key = `${c.state}|${term}|${clash ?? ""}`;
      if (s.timeline.at(-1)?.key !== key) s.timeline.push({ key, atMs: now - t0, state: c.state, terminal: term, waitingFor: clash ?? null });
      if (busy) {
        s.lastBusyAt = now;
        settled = false;
      }
    }
    if (settled) {
      stableSince ??= now;
      if (now - stableSince >= SETTLE_MS) break;
    } else stableSince = null;
    await sleep(POLL_MS);
  }
  const endedAt = timedOut ? t0 + LIMIT_MS : Math.max(...sessions.map((s) => s.lastBusyAt));
  say(`${run.id}: ${timedOut ? "timed out" : "settled"} after ${Math.round((endedAt - t0) / 1000)} s`);

  // What the desk shows for each session, before anything is stopped.
  const consoleDir = join(ctx.base, "consoles", run.id);
  mkdirSync(consoleDir, { recursive: true });
  for (const s of sessions) {
    const page = await api(`/sessions/${s.id}`).catch(() => null);
    s.title = page?.card?.title;
    s.claudeId = page?.card?.claudeId;
    s.finalState = page?.card?.state;
    s.finished = page?.card?.state === "finished";
    // What the desk shows. It adds up every turn's total_cost_usd, which Claude Code reports
    // as a running total for the process, so it overcounts sessions with more than one turn;
    // measure() takes the cost from the Console's turn results instead.
    s.deskCostUsd = page?.terminal?.costUsd ?? null;
    s.model = page?.terminal?.model;
    s.version = page?.terminal?.version;
    s.summary = page?.finished?.summary?.slice(0, 600);
    s.heldAtEnd = page?.files?.held?.map((h) => h.path) ?? [];
    s.durationMs = s.lastBusyAt - t0;
    const con = await api(`/sessions/${s.id}/console`).catch(() => []);
    writeFileSync(join(consoleDir, `${s.task}.json`), JSON.stringify(con, null, 1));
  }
  // Stop every session first (a stopped session is told nothing), then close them.
  for (const s of sessions) await post(`/sessions/${s.id}/stop`).catch(() => {});
  for (const s of sessions) await post(`/sessions/${s.id}/close`).catch(() => {});
  await desk.hosted?.driver.shutdownAll().catch(() => {});
  await sleep(1500);

  // The desk's own record of claims, from its log.
  const lines = deskLog.slice(logFrom).filter((l) => !/native\.mcp-executor-telemetry/.test(l.s));
  const byTitle = (title) => sessions.find((s) => s.title === title);
  const claimEvents = [];
  for (const l of lines) {
    let m;
    if ((m = /claims: Native refused (\S+) to "(.+?)": (.+) holds it/.exec(l.s))) claimEvents.push({ kind: "refused", atMs: l.t - t0, path: m[1], session: byTitle(m[2])?.task, holder: m[3] });
    else if ((m = /claims: told "(.+?)" that (\S+) is free/.exec(l.s))) claimEvents.push({ kind: "free-now", atMs: l.t - t0, path: m[2], session: byTitle(m[1])?.task });
    // After the deadlock fix: a wait cycle broken, and the previous holder told its file was handed over.
    else if ((m = /claims: broke a wait cycle: handed (\S+) from "(.+?)" to "(.+?)"/.exec(l.s)))
      claimEvents.push({ kind: "cycle-broken", atMs: l.t - t0, path: m[1], from: byTitle(m[2])?.task, session: byTitle(m[3])?.task });
    else if ((m = /claims: told "(.+?)" that (\S+) was handed to "(.+?)"/.exec(l.s))) claimEvents.push({ kind: "handed-away", atMs: l.t - t0, path: m[2], session: byTitle(m[1])?.task, to: byTitle(m[3])?.task });
    else if ((m = /claims: released (\S+): (.+)/.exec(l.s))) claimEvents.push({ kind: "released", atMs: l.t - t0, path: m[1], why: m[2], perTask: /^the session reported ".+" (done|dropped)$/.test(m[2]) || undefined });
    else if ((m = /claims: (.+)/.exec(l.s))) claimEvents.push({ kind: "other", atMs: l.t - t0, text: m[1].slice(0, 200) });
    else if ((m = /stop gate: sent (.+?) back/.exec(l.s))) claimEvents.push({ kind: "stop-gate", atMs: l.t - t0, session: byTitle(m[1])?.task });
  }
  for (const s of sessions) {
    s.deskRefused = claimEvents.filter((e) => e.kind === "refused" && e.session === s.task).length;
    s.deskFreeNow = claimEvents.filter((e) => e.kind === "free-now" && e.session === s.task).length;
    s.deskCycleWins = claimEvents.filter((e) => e.kind === "cycle-broken" && e.session === s.task).length;
    s.deskHandedAway = claimEvents.filter((e) => e.kind === "handed-away" && e.session === s.task).length;
    s.stopGateBlocks = claimEvents.filter((e) => e.kind === "stop-gate" && e.session === s.task).length;
  }
  writeFileSync(join(consoleDir, "desk.log"), lines.map((l) => `${new Date(l.t).toISOString()} ${l.s}`).join("\n") + "\n");
  return { t0, startSkewMs: started - t0, endedAt, timedOut, sessions, claimEvents };
}

// ---------------------------------------------------------------- the plain arm

const DRY_PLAIN = `
const fs = require("node:fs");
const task = process.argv[process.argv.indexOf("-p") + 1];
const key = /yearly/.test(task) ? "yearly" : /student/.test(task) ? "student" : "eur";
setTimeout(() => {
  fs.appendFileSync("pricing.js", "// " + key + "\\n");
  fs.appendFileSync("README.md", "\\n## " + key + "\\n");
  process.stdout.write(JSON.stringify({ type: "result", is_error: false, session_id: require("node:crypto").randomUUID(), total_cost_usd: 0, num_turns: 1, result: "dry " + key }));
}, 500 + Math.random() * 500);
`;

function spawnPlain(bin, dir, task, deadline) {
  const args = DRY ? ["-e", DRY_PLAIN, "--", "-p", task.text] : ["-p", task.text, "--permission-mode", "auto", "--output-format", "json"];
  const startedAt = Date.now();
  const child = spawn(DRY ? process.execPath : bin, args, { cwd: dir, env: cleanEnv(), stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (d) => (stdout += d));
  child.stderr.on("data", (d) => (stderr += d));
  let killed = false;
  const timer = setTimeout(() => {
    killed = true;
    child.kill("SIGTERM");
    setTimeout(() => child.kill("SIGKILL"), 10_000).unref();
  }, Math.max(0, deadline - Date.now()));
  return new Promise((res) => {
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      let json = null;
      try {
        json = JSON.parse(stdout.trim().split("\n").pop());
      } catch {}
      res({ task: task.key, startedAt, endedAt: Date.now(), code, signal, timedOut: killed, json, stderr: stderr.slice(-2000) });
    });
  });
}

async function runPlain(ctx, run, project) {
  const t0 = Date.now();
  const deadline = t0 + LIMIT_MS;
  const outs = await Promise.all(TASKS.map((t) => spawnPlain(ctx.plainBin, project.dir, t, deadline)));
  const endedAt = Math.max(...outs.map((o) => o.endedAt));
  const timedOut = outs.some((o) => o.timedOut);
  say(`${run.id}: ${timedOut ? "timed out" : "all three exited"} after ${Math.round((endedAt - t0) / 1000)} s`);
  const sessions = outs.map((o) => ({
    task: o.task,
    claudeId: o.json?.session_id,
    exitCode: o.code,
    timedOut: o.timedOut,
    durationMs: o.endedAt - t0,
    startOffsetMs: o.startedAt - t0,
    costUsd: o.json?.total_cost_usd ?? null,
    numTurns: o.json?.num_turns ?? null,
    isError: o.json?.is_error ?? null,
    subtype: o.json?.subtype,
    permissionDenials: o.json?.permission_denials ?? [],
    summary: typeof o.json?.result === "string" ? o.json.result.slice(0, 600) : undefined,
    stderrTail: o.json ? undefined : o.stderr.slice(-600),
  }));
  return { t0, startSkewMs: Math.max(...outs.map((o) => o.startedAt)) - t0, endedAt, timedOut, sessions };
}

// ---------------------------------------------------------------- one run

async function doRun(ctx, run) {
  say(`${run.id} (${run.arm}): preparing`);
  const project = makeProject(join(ctx.base, "projects"), run);
  const r = run.arm === "native" ? await runNative(ctx, run, project) : await runPlain(ctx, run, project);
  const out = measure({
    id: run.id,
    arm: run.arm,
    dir: project.dir,
    base: project.base,
    startedAt: new Date(r.t0).toISOString(),
    wallMs: r.endedAt - r.t0,
    startSkewMs: r.startSkewMs,
    timedOut: r.timedOut,
    claimEvents: r.claimEvents,
    sessions: r.sessions.map(({ lastBusyAt, ...s }) => s),
    dry: DRY || undefined,
  });
  mkdirSync(ctx.rawDir, { recursive: true });
  writeFileSync(join(ctx.rawDir, `${run.id}.json`), JSON.stringify(out, null, 2));
  say(`${run.id}: features ${out.check.features?.code ?? "?"}/3 in code, ${out.check.features?.readme ?? "?"}/3 in README; ${out.git.commitCount} commits; wall ${Math.round(out.wallMs / 1000)} s`);
  return out;
}

/**
 * A desk session's cost: Claude Code's total_cost_usd is a running total for its
 * process, so each process counts with its last turn's figure (a drop means the
 * session host started again). Null when the Console shows no finished turn.
 */
function costFromConsole(entries) {
  const turns = entries.filter((e) => e.kind === "turn" && typeof e.costUsd === "number").map((e) => e.costUsd);
  if (!turns.length) return null;
  let total = 0;
  for (let i = 0; i < turns.length; i++) if (i === turns.length - 1 || turns[i + 1] < turns[i]) total += turns[i];
  return total;
}

/**
 * Everything read from the run's folder and transcripts once its sessions are
 * done. Rerunnable on a raw run file (--remeasure): nothing here starts a session.
 */
function measure(run) {
  const base = run.base ?? git(run.dir, ["log", "--all", "--reverse", "--format=%H", "--author=Bench", "-1"]);
  const check = runCheck(run.dir);
  const gitInfo = gitReport(run.dir, base);
  const transcripts = findTranscripts(run.dir);
  const used = new Set();
  for (const s of run.sessions) {
    if (run.arm === "native") {
      // Bench folder = <base>/projects/<run folder>; the Consoles are in <base>/consoles/<run>/.
      const con = join(dirname(dirname(run.dir)), "consoles", run.id, `${s.task}.json`);
      // Raw files written before deskCostUsd existed kept the desk's figure in costUsd.
      if (s.deskCostUsd === undefined) s.deskCostUsd = s.costUsd ?? null;
      s.costUsd = existsSync(con) ? costFromConsole(JSON.parse(readFileSync(con, "utf8"))) : null;
    }
    const file = s.claudeId && transcripts[s.claudeId];
    if (file) used.add(s.claudeId);
    s.transcript = file ? readTranscript(file) : null;
  }
  const finalFiles = {};
  for (const f of ["pricing.js", "README.md"]) finalFiles[f] = existsSync(join(run.dir, f)) ? readFileSync(join(run.dir, f), "utf8") : null;
  const usageLimitHit = run.sessions.some((s) => usageLimitIn(s.summary) || usageLimitIn(s.stderrTail) || (s.transcript?.apiErrors ?? []).some(usageLimitIn));
  const { sessions, ...rest } = run;
  return {
    ...rest,
    base,
    usageLimitHit,
    check,
    git: gitInfo,
    otherTranscripts: Object.keys(transcripts).filter((k) => !used.has(k)),
    sessions,
    finalFiles,
  };
}

// ---------------------------------------------------------------- summary

function summarize(runs) {
  const arms = {};
  for (const arm of ["native", "plain"]) {
    const rs = runs.filter((r) => r.arm === arm);
    if (!rs.length) continue;
    const ss = rs.flatMap((r) => r.sessions);
    const tok = (s, k) => s.transcript?.tokens?.[k];
    const runSum = (r, f) => r.sessions.reduce((a, s) => a + (f(s) ?? 0), 0);
    arms[arm] = {
      runs: rs.length,
      sessions: ss.length,
      perRun: {
        featuresInCode: stats(rs.map((r) => r.check?.features?.code)),
        featuresInReadme: stats(rs.map((r) => r.check?.features?.readme)),
        featuresInBoth: stats(rs.map((r) => r.check?.features?.both)),
        allThreeInCode: rs.filter((r) => r.check?.features?.code === 3).length,
        fileParses: rs.filter((r) => r.check?.parses).length,
        monthlyUsdStillWorks: rs.filter((r) => r.check?.monthlyUsd?.pass).length,
        wallSeconds: stats(rs.map((r) => r.wallMs / 1000)),
        timedOut: rs.filter((r) => r.timedOut).length,
        ...(arm === "native"
          ? {
              // Claims events per run, from the desk's log.
              refusals: stats(rs.map((r) => (r.claimEvents ?? []).filter((e) => e.kind === "refused").length)),
              handovers: stats(rs.map((r) => (r.claimEvents ?? []).filter((e) => e.kind === "free-now").length)),
              cyclesBroken: stats(rs.map((r) => (r.claimEvents ?? []).filter((e) => e.kind === "cycle-broken").length)),
              releasesPerTask: stats(rs.map((r) => (r.claimEvents ?? []).filter((e) => e.kind === "released" && e.perTask).length)),
              everySessionFinished: rs.filter((r) => r.sessions.every((s) => s.finished)).length,
            }
          : {}),
        featuresOnBestBranch: stats(rs.map((r) => r.git?.bestBranchFeatures)),
        featuresOnAnyBranch: stats(rs.map((r) => r.git?.featuresOnAnyBranch)),
        extraGitWorktrees: stats(rs.map((r) => (r.git?.worktrees ?? 1) - 1)),
        branches: stats(rs.map((r) => r.git?.branches?.length)),
        commits: stats(rs.map((r) => r.git?.commitCount)),
        mixedCommits: stats(rs.map((r) => r.git?.mixedCommits)),
        commitsMissingOwnFeature: stats(rs.map((r) => r.git?.commitsMissingOwnFeature)),
        uncommittedTrackedFiles: stats(rs.map((r) => r.git?.uncommittedTracked)),
        untrackedFiles: stats(rs.map((r) => r.git?.untracked)),
        conflictMarkerFiles: stats(rs.map((r) => r.git?.conflictMarkers?.length)),
        inputTokens: stats(rs.map((r) => runSum(r, (s) => tok(s, "input")))),
        outputTokens: stats(rs.map((r) => runSum(r, (s) => tok(s, "output")))),
        cacheCreationTokens: stats(rs.map((r) => runSum(r, (s) => tok(s, "cacheCreation")))),
        cacheReadTokens: stats(rs.map((r) => runSum(r, (s) => tok(s, "cacheRead")))),
        apiCalls: stats(rs.map((r) => runSum(r, (s) => s.transcript?.apiCalls))),
        estimatedCostUsd: stats(rs.map((r) => runSum(r, (s) => s.costUsd))),
      },
      perSession: {
        ownFeatureInFinalFile: rs.reduce((a, r) => a + r.sessions.filter((s) => r.check?.[s.task]?.pass).length, 0),
        durationSeconds: stats(ss.map((s) => s.durationMs / 1000)),
        activeSecondsInTranscript: stats(ss.map((s) => (s.transcript?.durationMs ?? NaN) / 1000)),
        inputTokens: stats(ss.map((s) => tok(s, "input"))),
        outputTokens: stats(ss.map((s) => tok(s, "output"))),
        cacheCreationTokens: stats(ss.map((s) => tok(s, "cacheCreation"))),
        cacheReadTokens: stats(ss.map((s) => tok(s, "cacheRead"))),
        apiCalls: stats(ss.map((s) => s.transcript?.apiCalls)),
        estimatedCostUsd: stats(ss.map((s) => s.costUsd)),
        editCalls: stats(ss.map((s) => s.transcript?.editCalls)),
        modifiedSinceReadErrors: stats(ss.map((s) => s.transcript?.modifiedSinceRead)),
        retriesAfterModifiedSinceRead: stats(ss.map((s) => s.transcript?.retriesAfterModified)),
        ...(arm === "native"
          ? {
              editsRefusedByNative: stats(ss.map((s) => s.deskRefused)),
              freeNowHandovers: stats(ss.map((s) => s.deskFreeNow)),
              deskRecallCalls: stats(ss.map((s) => s.transcript?.deskRecall)),
              deskToolCalls: stats(ss.map((s) => s.transcript?.deskTools)),
              stopGateBlocks: stats(ss.map((s) => s.stopGateBlocks)),
              questionsAnswered: ss.reduce((a, s) => a + (s.answered?.length ?? 0), 0),
              permissionsDenied: ss.reduce((a, s) => a + (s.denied?.length ?? 0), 0),
              finishedWithDeskFinish: ss.filter((s) => s.finished).length,
            }
          : {
              permissionDenials: ss.reduce((a, s) => a + (s.permissionDenials?.length ?? 0), 0),
              exitedWithError: ss.filter((s) => s.isError || s.exitCode !== 0).length,
            }),
        nativeCloudToolCalls: stats(ss.map((s) => s.transcript?.nativeCloudTools)),
        shellWritesToTaskFiles: ss.reduce((a, s) => a + (s.transcript?.shellWritesToTaskFiles?.length ?? 0), 0),
        sessionsWritingTaskFilesFromShell: ss.filter((s) => s.transcript?.shellWritesToTaskFiles?.length).length,
        gitBranchCommands: ss.reduce((a, s) => a + (s.transcript?.gitBranchCommands?.length ?? 0), 0),
        gitCommitCommands: ss.reduce((a, s) => a + (s.transcript?.gitCommitCommands ?? 0), 0),
      },
    };
  }
  return arms;
}

function writeResults(rawDir, meta) {
  const runs = existsSync(rawDir)
    ? readdirSync(rawDir)
        .filter((f) => /^run\d+\.json$/.test(f))
        .sort((a, b) => Number(a.match(/\d+/)[0]) - Number(b.match(/\d+/)[0]))
        .map((f) => JSON.parse(readFileSync(join(rawDir, f), "utf8")))
    : [];
  const prev = existsSync(RESULTS) && !DRY && !process.env.BENCH_RAW_DIR ? JSON.parse(readFileSync(RESULTS, "utf8")) : {};
  const results = {
    meta: { ...(prev.meta ?? {}), ...meta, tasks: TASKS, template: TEMPLATE, order: RUNS, limitMinutes: LIMIT_MS / 60_000 },
    summary: summarize(runs),
    runs,
  };
  const file = DRY || process.env.BENCH_RAW_DIR ? join(rawDir, "..", "results.json") : RESULTS;
  writeFileSync(file, JSON.stringify(results, null, 2) + "\n");
  say(`wrote ${file}`);
  return results;
}

// ---------------------------------------------------------------- main

async function main() {
  const base = resolve(process.env.BENCH_DIR ?? (DRY ? join(tmpdir(), `desk-edits-dry-${stamp()}`) : join(mainCheckout(), "..", "agent-desk-bench", "edits")));
  const rawDir = process.env.BENCH_RAW_DIR ? resolve(process.env.BENCH_RAW_DIR) : DRY ? join(base, "raw") : RAW_DIR;
  if (flag("summarize")) return void writeResults(rawDir, {});
  if (flag("remeasure")) {
    // Read each finished run's folder and transcripts again (for example after a fix to the
    // measuring code); what only the desk knew at the time (claims log, answers, cost) is kept.
    for (const f of readdirSync(rawDir).filter((x) => /^run\d+\.json$/.test(x))) {
      const raw = JSON.parse(readFileSync(join(rawDir, f), "utf8"));
      writeFileSync(join(rawDir, f), JSON.stringify(measure(raw), null, 2));
      say(`remeasured ${f}`);
    }
    return void writeResults(rawDir, {});
  }

  const liveData = resolve(mainCheckout(), "data");
  const dataDir = join(base, "data");
  if (resolve(dataDir) === liveData || resolve(dataDir).startsWith(liveData + "/")) throw new Error(`refusing to use the live desk's data folder ${liveData}`);
  mkdirSync(join(base, "projects"), { recursive: true });

  // Before anything imports the desk: a clean environment, then the bench desk's own settings.
  const engineBin = process.env.DESK_ENGINE_BIN ?? join(mainCheckout(), "vendor/native/target/debug/mcp-stdio");
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CLAUDECODE$|MCP_|ANTHROPIC_BASE_URL$|DESK_|FAKE_CLAUDE)/.test(k)) delete process.env[k];
  Object.assign(process.env, {
    DESK_DATA_DIR: dataDir,
    DESK_PROJECTS_DIR: join(base, "projects"),
    DESK_SERVER_PORT: "4341",
    DESK_WEB_PORT: "4340",
    DESK_ENGINE_BIN: engineBin,
    DESK_RUNTIME: "host",
    DESK_NO_AUTOSTART: "1",
  });
  if (DRY) {
    const fake = join(REPO, "desk/server/test/fake-claude.mjs");
    Object.assign(process.env, {
      DESK_CLAUDE_BIN: fake,
      DESK_SESSION_CLAUDE_BIN: fake,
      FAKE_CLAUDE_DIR: join(base, "fake-claude"),
      FAKE_CLAUDE_STEP_MS: "60",
      CLAUDE_CONFIG_DIR: join(base, "claude-config"),
    });
    mkdirSync(join(base, "fake-claude"), { recursive: true });
  }

  const plainBin = process.env.BENCH_PLAIN_CLAUDE ?? bundledClaude();
  const meta = {
    date: new Date().toISOString(),
    dry: DRY || undefined,
    claudeCodeForBothArms: { path: DRY ? "(fake)" : plainBin, version: DRY ? null : versionOf(plainBin) },
    claudeOnPath: DRY ? null : versionOf("claude"),
    engineCommit: JSON.parse(readFileSync(join(REPO, "desk/engine.json"), "utf8")).commit,
    deskCommit: git(REPO, ["rev-parse", "HEAD"]),
    node: process.version,
  };
  say(`bench folder ${base}; Claude Code ${meta.claudeCodeForBothArms.version ?? "(fake)"}`);

  // The desk log: every line the desk prints, kept for the claims counts.
  const deskLog = [];
  const logFile = join(base, "desk.log");
  console.log = (...a) => {
    const s = a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" ");
    deskLog.push({ t: Date.now(), s });
    try {
      appendFileSync(logFile, s + "\n");
    } catch {}
  };
  const { register } = await import(createRequire(join(REPO, "desk/server/package.json")).resolve("tsx/esm/api"));
  register();
  const { startDeskServer } = await import(pathToFileURL(join(REPO, "desk/server/src/main.ts")).href);
  const desk = await startDeskServer({ watch: true });
  const BASE = `http://127.0.0.1:4341/api`;
  const api = async (path, init) => {
    const res = await fetch(`${BASE}${path}`, { ...init, headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) } });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`${path}: ${res.status} ${body.error ?? ""}`);
    return body;
  };
  const post = (path, body = {}) => api(path, { method: "POST", body: JSON.stringify(body) });
  const ctx = { api, post, desk, deskLog, base, rawDir, plainBin };

  const only = opt("only")?.split(",");
  const todo = RUNS.filter((r) => !only || only.includes(r.id));
  let stopped = null;
  try {
    for (const run of todo) {
      const out = await doRun(ctx, run);
      if (out.usageLimitHit) {
        stopped = `usage limit hit in ${run.id}`;
        say(`${stopped}: not starting further runs`);
        break;
      }
    }
  } finally {
    await desk.hosted?.driver.shutdownAll().catch(() => {});
    await desk.shutdown().catch(() => {});
  }
  writeResults(rawDir, { ...meta, ...(stopped ? { stopped } : {}) });
}

main().then(
  () => process.exit(0),
  (e) => {
    process.stderr.write(`bench failed: ${e?.stack ?? e}\n`);
    process.exit(1);
  },
);
