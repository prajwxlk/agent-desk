/**
 * Tokens, API calls and timing from Claude Code's own transcripts
 * (<config dir>/projects/<cwd with non-alphanumerics as dashes>/<session id>.jsonl),
 * counted the same way for every arm.
 *
 * Each benchmark copy is a folder only one session ever ran in, so every transcript
 * in its project folder belongs to that session (a resumed copy writes a second
 * file; message ids dedupe). Subagent transcripts (<session id>/subagents/*.jsonl)
 * are added to the totals and also reported on their own.
 *
 * Claude Code writes one line per content block of a response, each with the same
 * message id and usage, so usage is counted once per message id. One message id is
 * one API call. Calls that never reach the transcript (the auto mode classifier,
 * title generation) are not counted here; Claude Code's cost estimate includes them.
 *
 *   node bench/memory/transcript.mjs <project folder> [config dir]   prints the stats
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

function read(files) {
  const msgs = new Map();
  const toolNames = new Map();
  const toolResults = new Map();
  const toolInputs = new Map();
  let first = null;
  let last = null;
  for (const f of files) {
    for (const line of readFileSync(f, "utf8").split("\n")) {
      if (!line.trim()) continue;
      let d;
      try {
        d = JSON.parse(line);
      } catch {
        continue;
      }
      if ((d.type === "user" || d.type === "assistant") && d.timestamp) {
        if (!first || d.timestamp < first) first = d.timestamp;
        if (!last || d.timestamp > last) last = d.timestamp;
      }
      if (d.type === "assistant" && d.message && d.message.model !== "<synthetic>") {
        const m = d.message;
        msgs.set(m.id ?? d.uuid, { usage: m.usage ?? {}, model: m.model });
        for (const b of Array.isArray(m.content) ? m.content : [])
          if (b?.type === "tool_use") {
            toolNames.set(b.id, b.name);
            toolInputs.set(b.id, b.input);
          }
      }
      if (d.type === "user" && Array.isArray(d.message?.content))
        for (const b of d.message.content)
          if (b?.type === "tool_result") {
            const text = typeof b.content === "string" ? b.content : Array.isArray(b.content) ? b.content.map((c) => c?.text ?? "").join("") : "";
            toolResults.set(b.tool_use_id, text);
          }
    }
  }
  const totals = { input: 0, cacheCreation: 0, cacheRead: 0, output: 0 };
  const models = new Set();
  for (const m of msgs.values()) {
    totals.input += m.usage.input_tokens ?? 0;
    totals.cacheCreation += m.usage.cache_creation_input_tokens ?? 0;
    totals.cacheRead += m.usage.cache_read_input_tokens ?? 0;
    totals.output += m.usage.output_tokens ?? 0;
    if (m.model) models.add(m.model);
  }
  totals.all = totals.input + totals.cacheCreation + totals.cacheRead + totals.output;
  const tools = {};
  for (const name of toolNames.values()) tools[name] = (tools[name] ?? 0) + 1;
  return { apiCalls: msgs.size, totals, models: [...models], first, last, tools, toolNames, toolResults, toolInputs };
}

export function transcriptStats(cwd, configDir = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude")) {
  const dir = join(configDir, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));
  if (!existsSync(dir)) return { found: false, dir };
  const main = readdirSync(dir)
    .filter((f) => f.endsWith(".jsonl"))
    .map((f) => join(dir, f));
  const subs = [];
  for (const f of main) {
    const sd = join(dir, basename(f, ".jsonl"), "subagents");
    if (existsSync(sd)) for (const s of readdirSync(sd)) if (s.endsWith(".jsonl")) subs.push(join(sd, s));
  }
  const m = read(main);
  const s = subs.length ? read(subs) : null;
  const resultsOf = (name) => [...m.toolNames].filter(([, n]) => n === name).map(([id]) => ({ input: m.toolInputs.get(id), result: m.toolResults.get(id) ?? "" }));
  const begin = resultsOf("mcp__desk__desk_begin");
  let beginDecisions = null;
  try {
    beginDecisions = begin.length ? (JSON.parse(begin[0].result).earlier_decisions?.length ?? null) : null;
  } catch {}
  const totals = s ? Object.fromEntries(Object.keys(m.totals).map((k) => [k, m.totals[k] + s.totals[k]])) : m.totals;
  return {
    found: true,
    dir,
    files: main.map((f) => basename(f)),
    apiCalls: m.apiCalls + (s?.apiCalls ?? 0),
    mainApiCalls: m.apiCalls,
    totals,
    main: m.totals,
    subagents: s ? { files: subs.length, apiCalls: s.apiCalls, totals: s.totals } : null,
    models: [...new Set([...m.models, ...(s?.models ?? [])])],
    firstAt: m.first,
    lastAt: m.last,
    spanSeconds: m.first && m.last ? Math.round((Date.parse(m.last) - Date.parse(m.first)) / 1000) : null,
    tools: m.tools,
    deskBegin: begin.length ? { calls: begin.length, earlierDecisions: beginDecisions, resultChars: begin[0].result.length } : null,
    deskRecall: resultsOf("mcp__desk__desk_recall"),
    bashCommands: resultsOf("Bash").map((r) => String(r.input?.command ?? "").slice(0, 300)),
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const out = transcriptStats(process.argv[2], process.argv[3]);
  console.log(JSON.stringify(out, null, 2));
}
