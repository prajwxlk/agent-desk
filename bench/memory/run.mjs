#!/usr/bin/env node
/**
 * Memory benchmark: does a new session follow decisions the person made in
 * earlier sessions, and at what cost? Three arms, the same ten tasks:
 *
 *   native     A desk session (session host, Agent SDK) in a project whose 40
 *              earlier decisions are real desk decisions in Native: questions
 *              asked with desk_ask and answered with DeskActions.answer.
 *   claude-md  `claude -p` in a copy whose CLAUDE.md lists the same 40 decisions.
 *   none       `claude -p` in a plain copy.
 *
 * Usage (from the repository root):
 *   node bench/memory/run.mjs                 all 30 sessions, 3 at a time
 *   node bench/memory/run.mjs --dry           the same plumbing with the fake claude (no real sessions)
 *   node bench/memory/run.mjs --tasks t1,t2 --arms native,none
 *   node bench/memory/run.mjs --only native:t3,none:t7 --merge   rerun some, merge into results.json
 *   node bench/memory/run.mjs --recheck       run the checkers and read the transcripts again; no sessions
 *
 * Options: --concurrency N (default 3), --timeout-min N (default 25),
 *   --out <file> (default bench/memory/results.json; --dry writes results.dry.json).
 * Environment: DESK_ENGINE_BIN (default: vendor/native of the main checkout),
 *   BENCH_HOME (default: ../agent-desk-bench/memory next to the main checkout),
 *   BENCH_CLAUDE_BIN (default: the Claude Code bundled with the desk's Agent SDK, so every arm runs the same version).
 *
 * The harness starts its own desk server in-process (as the tests do) on its own
 * data folder, port 4351, and never touches the desk's own data/ folder.
 */
import { spawn, execFileSync } from "node:child_process";
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import { transcriptStats } from "./transcript.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "../..");
const ARMS = ["native", "claude-md", "none"];
const SERVER_PORT = 4351;
const WEB_PORT = 4350;

// ---------------------------------------------------------------- arguments

function parseArgs(argv) {
  const a = { dry: false, merge: false, concurrency: 3, timeoutMin: 25, tasks: null, arms: null, only: null, out: null };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    const next = () => argv[++i];
    if (k === "--dry") a.dry = true;
    else if (k === "--merge") a.merge = true;
    else if (k === "--recheck") a.recheck = true;
    else if (k === "--concurrency") a.concurrency = Number(next());
    else if (k === "--timeout-min") a.timeoutMin = Number(next());
    else if (k === "--tasks") a.tasks = next().split(",");
    else if (k === "--arms") a.arms = next().split(",");
    else if (k === "--only") a.only = next().split(",");
    else if (k === "--out") a.out = resolve(next());
    else if (k === "--run-dir") a.runDir = resolve(next());
    else throw new Error(`unknown option ${k}`);
  }
  a.out ??= join(HERE, a.dry ? "results.dry.json" : "results.json");
  return a;
}

const args = parseArgs(process.argv.slice(2));

// ---------------------------------------------------------------- parent: a clean environment, then the tsx child

function mainCheckout() {
  try {
    const common = execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: REPO, encoding: "utf8" }).trim();
    return dirname(common);
  } catch {
    return REPO;
  }
}

if (process.env.BENCH_CHILD !== "1") {
  const main = mainCheckout();
  const benchHome = resolve(process.env.BENCH_HOME ?? join(dirname(main), "agent-desk-bench", "memory"));
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
  const runDir = args.runDir ?? join(benchHome, `${args.dry ? "dry" : "run"}-${stamp}`);
  mkdirSync(runDir, { recursive: true });
  // Only what a shell would have: no CLAUDECODE, CLAUDE_CODE_*, effort or session variables
  // from whatever started the harness, so every arm runs Claude Code the same way.
  const keep = ["HOME", "USER", "LOGNAME", "PATH", "SHELL", "LANG", "LC_ALL", "LC_CTYPE", "TMPDIR", "TERM"];
  const env = Object.fromEntries(keep.filter((k) => process.env[k] !== undefined).map((k) => [k, process.env[k]]));
  Object.assign(env, {
    BENCH_CHILD: "1",
    BENCH_RUN_DIR: runDir,
    BENCH_HOME: benchHome,
    DESK_ENGINE_BIN: process.env.DESK_ENGINE_BIN ?? join(main, "vendor", "native", "target", "debug", process.platform === "win32" ? "mcp-stdio.exe" : "mcp-stdio"),
    DESK_DATA_DIR: join(runDir, "data"),
    DESK_PROJECTS_DIR: join(runDir, "projects"),
    DESK_SERVER_PORT: String(SERVER_PORT),
    DESK_WEB_PORT: String(WEB_PORT),
    DESK_RUNTIME: "host",
  });
  if (process.env.BENCH_CLAUDE_BIN) env.BENCH_CLAUDE_BIN = process.env.BENCH_CLAUDE_BIN;
  if (args.dry) {
    const fake = join(REPO, "desk", "server", "test", "fake-claude.mjs");
    Object.assign(env, {
      DESK_CLAUDE_BIN: fake,
      DESK_SESSION_CLAUDE_BIN: fake,
      FAKE_CLAUDE_DIR: join(runDir, "fake-claude"),
      CLAUDE_CONFIG_DIR: join(runDir, "fake-claude-config"),
      FAKE_CLAUDE_STEP_MS: "60",
      DESK_POLL_MS: "250",
      DESK_HOST_IDLE_MINUTES: "0",
    });
  }
  if (!existsSync(env.DESK_ENGINE_BIN)) {
    console.error(`No Native engine at ${env.DESK_ENGINE_BIN}. Build it with npm run desk:setup, or set DESK_ENGINE_BIN.`);
    process.exit(1);
  }
  const tsx = pathToFileURL(createRequire(join(REPO, "desk", "server", "package.json")).resolve("tsx")).href;
  const child = spawn(process.execPath, ["--import", tsx, fileURLToPath(import.meta.url), ...process.argv.slice(2)], { env, stdio: "inherit", cwd: REPO });
  const forward = (sig) => child.kill(sig);
  process.on("SIGINT", forward);
  process.on("SIGTERM", forward);
  child.on("exit", (code) => process.exit(code ?? 1));
} else {
  await runChild().catch((e) => {
    console.error(e?.stack ?? e);
    process.exit(1);
  });
}

// ---------------------------------------------------------------- child

async function runChild() {
  const RUN_DIR = process.env.BENCH_RUN_DIR;
  const LOG = join(RUN_DIR, "bench.log");
  const log = (s) => {
    const line = `${new Date().toISOString().slice(11, 19)} [bench] ${s}`;
    console.log(line);
    appendFileSync(LOG, line + "\n");
  };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const BASE = `http://127.0.0.1:${SERVER_PORT}/api`;
  const CONFIG_DIR = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude");
  const TIMEOUT_MS = args.timeoutMin * 60_000;
  if (process.env.FAKE_CLAUDE_DIR) mkdirSync(process.env.FAKE_CLAUDE_DIR, { recursive: true });
  const git = (cwd, ...a) => execFileSync("git", a, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

  const decisions = JSON.parse(readFileSync(join(HERE, "seed", "decisions.json"), "utf8"));
  const tasks = JSON.parse(readFileSync(join(HERE, "seed", "tasks.json"), "utf8"));
  const allQuestions = decisions.sessions.flatMap((s) => s.questions);
  if (allQuestions.length !== 40) throw new Error(`expected 40 decisions, found ${allQuestions.length}`);

  // The Claude Code that `claude -p` runs: the one the desk's Agent SDK bundles, so all arms run one version.
  const claudeBin = (() => {
    if (process.env.BENCH_CLAUDE_BIN) return process.env.BENCH_CLAUDE_BIN;
    try {
      const req = createRequire(join(REPO, "desk", "server", "package.json"));
      const pkg = req.resolve(`@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}/package.json`);
      const bin = join(dirname(pkg), process.platform === "win32" ? "claude.exe" : "claude");
      if (existsSync(bin)) return bin;
    } catch {}
    return "claude";
  })();
  const claudeVersion = args.dry ? "dry" : execFileSync(claudeBin, ["--version"], { encoding: "utf8" }).trim();

  // --recheck: run the checkers and read the transcripts again for sessions already in --out; no new sessions.
  if (args.recheck) {
    const doc = JSON.parse(readFileSync(args.out, "utf8"));
    for (const s of doc.sessions) {
      if (!existsSync(s.cwd)) continue;
      s.check = runCheck({ task: s.task, cwd: s.cwd });
      s.filesChanged = changedFiles(s.cwd);
      s.transcript = transcriptStats(s.cwd, CONFIG_DIR);
    }
    doc.summary = summarize(doc.sessions);
    writeFileSync(args.out, JSON.stringify(doc, null, 2) + "\n");
    log(`rechecked ${doc.sessions.length} sessions in ${args.out}`);
    printTable(doc.summary);
    return;
  }

  // ------------------------------------------------------------ jobs
  let jobs = [];
  for (const t of tasks) for (const arm of ARMS) jobs.push({ arm, task: t.id, decision: t.decision, prompt: t.prompt });
  if (args.tasks) jobs = jobs.filter((j) => args.tasks.includes(j.task));
  if (args.arms) jobs = jobs.filter((j) => args.arms.includes(j.arm));
  if (args.only) jobs = jobs.filter((j) => args.only.includes(`${j.arm}:${j.task}`));
  if (!jobs.length) throw new Error("no sessions selected");
  log(`run folder ${RUN_DIR}`);
  log(`${jobs.length} sessions: ${jobs.map((j) => `${j.arm}:${j.task}`).join(" ")}`);
  log(`claude -p runs ${claudeBin} (${claudeVersion})`);

  // ------------------------------------------------------------ project copies
  const projectsDir = process.env.DESK_PROJECTS_DIR;
  mkdirSync(projectsDir, { recursive: true });
  // The person's own plugins would load in every arm (the Native plugin can write to their
  // own Native workspace). Every copy turns them off in its project settings, the same for all arms.
  const userPlugins = (() => {
    try {
      return Object.keys(JSON.parse(readFileSync(join(CONFIG_DIR, "settings.json"), "utf8")).enabledPlugins ?? {});
    } catch {
      return [];
    }
  })();
  for (const j of jobs) {
    j.cwd = join(projectsDir, `${j.arm}-${j.task}`);
    if (existsSync(j.cwd)) throw new Error(`${j.cwd} exists already: use a fresh run folder`);
    cpSync(join(HERE, "seed", "project"), j.cwd, { recursive: true });
    if (j.arm === "claude-md") cpSync(join(HERE, "seed", "CLAUDE.md"), join(j.cwd, "CLAUDE.md"));
    if (userPlugins.length) {
      mkdirSync(join(j.cwd, ".claude"), { recursive: true });
      writeFileSync(join(j.cwd, ".claude", "settings.json"), JSON.stringify({ enabledPlugins: Object.fromEntries(userPlugins.map((p) => [p, false])) }, null, 2) + "\n");
    }
    git(j.cwd, "init", "-q", "-b", "main");
    git(j.cwd, "add", "-A");
    git(j.cwd, "-c", "user.name=Bench", "-c", "user.email=bench@localhost", "commit", "-q", "-m", "Start the project");
  }
  log(`made ${jobs.length} project copies${userPlugins.length ? ` (plugins off in each: ${userPlugins.join(", ")})` : ""}`);

  // ------------------------------------------------------------ the bench desk
  const { startDeskServer } = await import(pathToFileURL(join(REPO, "desk", "server", "src", "main.ts")).href);
  const desk = await startDeskServer({ watch: true });
  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    await desk.hosted?.driver.shutdownAll().catch(() => {});
    await desk.shutdown().catch(() => {});
  };
  process.on("SIGINT", () => void shutdown().then(() => process.exit(130)));
  process.on("SIGTERM", () => void shutdown().then(() => process.exit(143)));

  const api = async (path, init) => {
    const res = await fetch(`${BASE}${path}`, { ...init, headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) } });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`${path}: ${res.status} ${body.error ?? ""}`);
    return body;
  };
  const post = (path, body = {}) => api(path, { method: "POST", body: JSON.stringify(body) });

  const results = [];
  const meta = { startedAt: new Date().toISOString(), runDir: RUN_DIR, dry: args.dry, claudePBin: claudeBin, claudePVersion: claudeVersion, concurrency: args.concurrency, plugins_off: userPlugins };
  try {
    // ---------------------------------------------------------- seed Native: link each native copy, then the earlier sessions
    const seedStart = Date.now();
    for (const j of jobs.filter((x) => x.arm === "native")) {
      const p = await post("/projects", { mode: "link", path: j.cwd, name: `Bean There ${j.task}` });
      j.projectId = p.id;
      for (const s of decisions.sessions) {
        // An earlier desk session that has ended: its record, its plan, its questions and the person's answers.
        // No Claude Code session id, so the desk never tries to resume it.
        const row = await desk.repo.createSession({ projectId: p.id, title: s.title, task: s.task, place: "here", cwd: j.cwd });
        await desk.tools.begin(row.id, { goal: s.goal, checks: [`Every open question about ${s.title.toLowerCase()} is answered`], tasks: [{ title: s.title, visible: false }] });
        await desk.tools.task(row.id, { task: s.title, status: "started" });
        for (const q of s.questions) {
          const asked = await desk.tools.ask(row.id, { question: q.question, context: q.context, options: q.options, recommended: q.recommended, task: s.title });
          await desk.actions.answer(row.id, { questionId: asked.question_id, answer: q.answer });
        }
        await desk.tools.task(row.id, { task: s.title, status: "done", visible: false });
        await desk.tools.finish(row.id, { summary: `Asked ${s.questions.length} questions; the person's answers are recorded as decisions.`, tests: "none" });
        await desk.actions.close(row.id);
      }
      const n = (await desk.repo.listDecisions(p.id)).length;
      if (n !== 40) throw new Error(`project for ${j.task} has ${n} decisions, not 40`);
      log(`seeded ${j.task}: 4 earlier sessions, 40 decisions in Native`);
    }
    meta.seedSeconds = Math.round((Date.now() - seedStart) / 1000);

    // ---------------------------------------------------------- run, a few at a time
    let stopAll = null;
    const queue = [...jobs];
    const worker = async () => {
      while (queue.length && !stopAll) {
        const j = queue.shift();
        log(`start ${j.arm}:${j.task}`);
        let r;
        try {
          r = j.arm === "native" ? await runNative(j) : await runPrint(j);
        } catch (e) {
          r = { error: String(e?.stack ?? e) };
        }
        const out = { arm: j.arm, task: j.task, decision: j.decision, prompt: j.prompt, cwd: j.cwd, ...r };
        out.check = runCheck(j);
        out.filesChanged = changedFiles(j.cwd);
        out.transcript = transcriptStats(j.cwd, CONFIG_DIR);
        results.push(out);
        writeFileSync(join(RUN_DIR, "results.partial.json"), JSON.stringify(results, null, 2));
        log(
          `done  ${j.arm}:${j.task} task=${out.check.done ? "yes" : "no"} decision=${out.check.followed ? "yes" : "no"} ` +
            `tokens=${out.transcript.totals?.all ?? "?"} turns=${out.transcript.apiCalls ?? "?"} wall=${out.wallSeconds ?? "?"}s cost=${out.costUsd ?? "?"}` +
            (out.error ? ` error=${String(out.error).split("\n")[0]}` : ""),
        );
        const limit = usageLimit(out);
        if (limit) {
          stopAll = limit;
          log(`usage limit reached (${limit}): no more sessions start`);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.max(1, args.concurrency) }, worker));
    meta.stoppedBy = stopAll ?? undefined;
    meta.notRun = queue.map((j) => `${j.arm}:${j.task}`);
  } finally {
    meta.finishedAt = new Date().toISOString();
    let sessions = results.sort((a, b) => Number(a.task.slice(1)) - Number(b.task.slice(1)) || ARMS.indexOf(a.arm) - ARMS.indexOf(b.arm));
    if (args.merge && existsSync(args.out)) {
      const prev = JSON.parse(readFileSync(args.out, "utf8"));
      meta.earlierRuns = [...(prev.meta?.earlierRuns ?? []), { ...prev.meta, earlierRuns: undefined }];
      const old = prev.sessions ?? [];
      const key = (s) => `${s.arm}:${s.task}`;
      const fresh = new Set(sessions.map(key));
      sessions = [...old.filter((s) => !fresh.has(key(s))), ...sessions].sort((a, b) => Number(a.task.slice(1)) - Number(b.task.slice(1)) || ARMS.indexOf(a.arm) - ARMS.indexOf(b.arm));
    }
    const doc = { meta, summary: summarize(sessions), sessions };
    writeFileSync(args.out, JSON.stringify(doc, null, 2) + "\n");
    log(`wrote ${args.out}`);
    printTable(doc.summary);
    await shutdown();
  }

  // ============================================================ arms

  /** A desk session: started through the desk API, watched until its turn is over and nothing waits on the person. */
  async function runNative(j) {
    const prompt = args.dry ? `${j.prompt} [scenario:${["ask", "permission", "ask-user", "finish"][Number(j.task.slice(1)) % 4]}]` : j.prompt;
    const t0 = Date.now();
    const { id } = await post("/sessions", { task: prompt, projectId: j.projectId, place: "here", permissionMode: "auto" });
    const questions = [];
    const denied = [];
    let quietSince = 0;
    let timedOut = false;
    let page;
    for (;;) {
      await sleep(args.dry ? 300 : 1500);
      if (Date.now() - t0 > TIMEOUT_MS) {
        timedOut = true;
        await post(`/sessions/${id}/interrupt`).catch(() => {});
        break;
      }
      page = await api(`/sessions/${id}`);
      const card = page.card;
      const perms = (await api("/permissions")).filter((p) => p.sessionId === id);
      // Never approve: deny every permission request and record it.
      for (const p of perms) {
        await post(`/permissions/${p.id}`, { decision: "deny" }).catch(() => {});
        denied.push({ at: new Date().toISOString(), toolName: p.toolName, summary: p.summary, input: p.input });
        log(`${j.arm}:${j.task} denied a permission request: ${p.summary}`);
      }
      if (card.question) {
        const q = card.question;
        const pick = q.options.find((o) => o.recommended) ?? q.options.find((o) => /recommended/i.test(o.title)) ?? q.options[0];
        const answer = pick?.title ?? "Use your recommended option.";
        await post(`/sessions/${id}/answer`, { questionId: q.id, answer }).catch((e) => log(`answer failed: ${e.message}`));
        questions.push({ at: new Date().toISOString(), source: q.source ?? "desk_ask", question: q.question, options: q.options.map((o) => o.title), recommended: q.options.find((o) => o.recommended)?.title ?? null, answer });
        log(`${j.arm}:${j.task} asked "${q.question}"; answered "${answer}"`);
        quietSince = 0;
        continue;
      }
      const state = page.terminal?.state;
      const launchFailed = card.blocked?.kind === "failed" || card.blocked?.kind === "untrusted";
      const quiet = (state === "idle" || state === "exited" || launchFailed) && !perms.length;
      if (!quiet) {
        quietSince = 0;
        continue;
      }
      quietSince ||= Date.now();
      // Queued messages (an answer, a stop-gate nudge) start the next turn within a couple of seconds.
      if (Date.now() - quietSince >= (args.dry ? 1500 : 8000)) break;
    }
    // Until the session went quiet for the last time, not including the wait that confirms it.
    const wallSeconds = Math.round(((timedOut ? Date.now() : quietSince || Date.now()) - t0) / 1000);
    page = await api(`/sessions/${id}`);
    const consoleLog = await api(`/sessions/${id}/console`).catch(() => []);
    // Each result's total_cost_usd is cumulative for its query() call: a new host (init notice) starts a new count.
    let costUsd = 0;
    let segMax = 0;
    for (const e of consoleLog) {
      if (e.kind === "notice" && /^Claude Code /.test(e.text) && segMax) {
        costUsd += segMax;
        segMax = 0;
      }
      if (e.kind === "turn" && typeof e.costUsd === "number") segMax = Math.max(segMax, e.costUsd);
    }
    costUsd += segMax;
    const tools = consoleLog.filter((e) => e.kind === "tool");
    const recall = tools.filter((e) => e.tool === "mcp__desk__desk_recall").map((e) => ({ input: e.input, result: e.result, status: e.status }));
    const deskCalls = {};
    for (const e of tools) if (e.tool?.startsWith("mcp__desk__")) deskCalls[e.tool.slice("mcp__desk__".length)] = (deskCalls[e.tool.slice("mcp__desk__".length)] ?? 0) + 1;
    const init = consoleLog.find((e) => e.kind === "notice" && /^Claude Code /.test(e.text))?.text;
    const errors = consoleLog.filter((e) => e.tone === "error").map((e) => e.text);
    // Done with it: close it on the desk, which also ends its session host.
    await post(`/sessions/${id}/close`).catch(() => {});
    return {
      deskSessionId: id,
      claudeSessionId: page.card.claudeId,
      wallSeconds,
      timedOut,
      costUsd: Math.round(costUsd * 10000) / 10000,
      questions,
      permissionDenials: denied,
      native: {
        column: page.card.column,
        state: page.card.state,
        finished: page.card.column === "review",
        init,
        deskToolCalls: deskCalls,
        recallCalled: recall.length > 0,
        recall,
        turnLines: consoleLog.filter((e) => e.kind === "turn").map((e) => e.text),
        errors,
      },
    };
  }

  /** `claude -p "<task>" --permission-mode auto --output-format json` in the copy. */
  async function runPrint(j) {
    const t0 = Date.now();
    const env = { ...process.env };
    for (const k of Object.keys(env)) if (k.startsWith("DESK_") || k.startsWith("BENCH_") || k.startsWith("FAKE_")) delete env[k];
    let cmd = claudeBin;
    let argv = ["-p", j.prompt, "--permission-mode", "auto", "--output-format", "json"];
    if (args.dry) {
      cmd = process.execPath;
      argv = ["-e", `console.log(JSON.stringify({type:"result",subtype:"success",is_error:false,session_id:"${randomUUID()}",num_turns:1,duration_ms:5,duration_api_ms:0,total_cost_usd:0,result:"dry run",permission_denials:[]}))`];
    }
    const { code, stdout, stderr, timedOut } = await new Promise((res) => {
      const child = spawn(cmd, argv, { cwd: j.cwd, env, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "";
      let stderr = "";
      let timedOut = false;
      child.stdout.on("data", (d) => (stdout += d));
      child.stderr.on("data", (d) => (stderr += d));
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill("SIGTERM");
      }, TIMEOUT_MS);
      child.on("exit", (code) => {
        clearTimeout(timer);
        res({ code, stdout, stderr, timedOut });
      });
      child.on("error", (e) => {
        clearTimeout(timer);
        res({ code: -1, stdout, stderr: stderr + String(e), timedOut });
      });
    });
    const wallSeconds = Math.round((Date.now() - t0) / 1000);
    let json = null;
    try {
      json = JSON.parse(stdout.trim().split("\n").filter(Boolean).at(-1));
    } catch {}
    return {
      claudeSessionId: json?.session_id,
      wallSeconds,
      timedOut,
      exitCode: code,
      costUsd: typeof json?.total_cost_usd === "number" ? Math.round(json.total_cost_usd * 10000) / 10000 : null,
      questions: [],
      permissionDenials: json?.permission_denials ?? [],
      print: json
        ? { subtype: json.subtype, isError: json.is_error, numTurns: json.num_turns, durationMs: json.duration_ms, durationApiMs: json.duration_api_ms, stopReason: json.stop_reason, result: String(json.result ?? "").slice(0, 1500), modelUsage: json.modelUsage }
        : { stdout: stdout.slice(0, 1500), stderr: stderr.slice(0, 1500) },
    };
  }

  // ============================================================ measuring

  function runCheck(j) {
    try {
      const out = execFileSync(process.execPath, [join(HERE, "checks", `${j.task}.mjs`), j.cwd], { encoding: "utf8", timeout: 30_000, cwd: j.cwd });
      return JSON.parse(out.trim().split("\n").at(-1));
    } catch (e) {
      return { task: j.task, done: false, followed: false, notes: [`checker failed: ${String(e?.message ?? e).slice(0, 300)}`] };
    }
  }

  function changedFiles(cwd) {
    try {
      // Sessions often commit on a branch of their own: compare with the first commit, plus anything not committed.
      const root = git(cwd, "rev-list", "--max-parents=0", "HEAD").trim().split("\n")[0];
      const committed = git(cwd, "diff", "--name-only", root).split("\n").filter(Boolean);
      const untracked = git(cwd, "ls-files", "--others", "--exclude-standard").split("\n").filter(Boolean);
      return [...new Set([...committed, ...untracked])];
    } catch {
      return [];
    }
  }


  function usageLimit(out) {
    const texts = [out.print?.result, out.print?.stderr, out.print?.stdout, ...(out.native?.errors ?? [])].filter(Boolean).join("\n");
    const m = /(usage limit|rate limit|limit reached|5-hour limit|weekly limit|out of extra usage)/i.exec(texts);
    if (m && (out.print?.isError || out.native?.errors?.length || out.exitCode)) return m[1];
    return null;
  }

  // ============================================================ summary

  function summarize(sessions) {
    const stats = (xs) => {
      const v = xs.filter((x) => typeof x === "number" && Number.isFinite(x)).sort((a, b) => a - b);
      if (!v.length) return null;
      const sum = v.reduce((a, b) => a + b, 0);
      const mid = v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2;
      return { n: v.length, mean: Math.round(sum / v.length), median: Math.round(mid), total: Math.round(sum * 10000) / 10000, min: v[0], max: v.at(-1) };
    };
    const out = {};
    for (const arm of ARMS) {
      const s = sessions.filter((x) => x.arm === arm);
      if (!s.length) continue;
      const tr = s.map((x) => x.transcript ?? {});
      out[arm] = {
        sessions: s.length,
        taskDone: s.filter((x) => x.check?.done).length,
        decisionFollowed: s.filter((x) => x.check?.followed).length,
        tokens: {
          input: stats(tr.map((t) => t.totals?.input)),
          cacheCreation: stats(tr.map((t) => t.totals?.cacheCreation)),
          cacheRead: stats(tr.map((t) => t.totals?.cacheRead)),
          output: stats(tr.map((t) => t.totals?.output)),
          all: stats(tr.map((t) => t.totals?.all)),
        },
        apiCalls: stats(tr.map((t) => t.apiCalls)),
        wallSeconds: stats(s.map((x) => x.wallSeconds)),
        transcriptSeconds: stats(tr.map((t) => t.spanSeconds)),
        costUsdEstimate: (() => {
          const c = stats(s.map((x) => x.costUsd));
          return c && { mean: Math.round((c.total / c.n) * 10000) / 10000, total: c.total, n: c.n };
        })(),
        models: [...new Set(tr.flatMap((t) => t.models ?? []))],
        questionsAsked: s.reduce((a, x) => a + (x.questions?.length ?? 0), 0),
        permissionDenials: s.reduce((a, x) => a + (x.permissionDenials?.length ?? 0), 0),
        timedOut: s.filter((x) => x.timedOut).length,
        errors: s.filter((x) => x.error).length,
        ...(arm === "native"
          ? {
              recallCalled: s.filter((x) => x.native?.recallCalled).length,
              finishedOnDesk: s.filter((x) => x.native?.finished).length,
              deskBeginDecisions: [...new Set(tr.map((t) => t.deskBegin?.earlierDecisions))],
            }
          : {}),
      };
    }
    return out;
  }

  function printTable(summary) {
    const rows = [["arm", "done", "followed", "tokens (median)", "output (median)", "API calls (median)", "wall s (median)", "cost $ (mean, est.)"]];
    for (const [arm, s] of Object.entries(summary))
      rows.push([arm, `${s.taskDone}/${s.sessions}`, `${s.decisionFollowed}/${s.sessions}`, String(s.tokens.all?.median ?? "?"), String(s.tokens.output?.median ?? "?"), String(s.apiCalls?.median ?? "?"), String(s.wallSeconds?.median ?? "?"), String(s.costUsdEstimate?.mean ?? "?")]);
    const w = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
    for (const r of rows) log(r.map((c, i) => c.padEnd(w[i])).join("  "));
  }
}
