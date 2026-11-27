#!/usr/bin/env node
// npm run desk:seed: write the sample sessions from the design into Native.
//
//   npm run desk:seed                      sample data, pricing session waiting on your answer
//   npm run desk:seed -- --reset           archive the old samples first
//   npm run desk:seed -- --pricing working show "Rebuild the pricing page" working (or: finished)
//
// If the desk server is running, it does the writing (one writer per database).
import { join } from "node:path";
import { ROOT, SERVER_PORT, c, step, ok, fail, run } from "./lib.mjs";

const args = process.argv.slice(2);
const reset = args.includes("--reset");
const pi = args.indexOf("--pricing");
const pricingState = pi >= 0 ? args[pi + 1] : "asking";
if (!["asking", "working", "finished"].includes(pricingState)) {
  fail("--pricing takes asking, working or finished");
  process.exit(1);
}

step("Writing the sample sessions into Native");
let viaServer = false;
try {
  const health = await fetch(`http://127.0.0.1:${SERVER_PORT}/api/health`);
  viaServer = health.ok;
} catch {}

if (viaServer) {
  const res = await fetch(`http://127.0.0.1:${SERVER_PORT}/api/dev/seed`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ reset, pricingState }),
  });
  const out = await res.json();
  if (!res.ok) {
    fail(out.error ?? res.statusText);
    process.exit(1);
  }
  for (const line of out.log ?? []) console.log(`  ${line}`);
  ok("seeded through the running desk server");
} else {
  const tsx = join(ROOT, "node_modules", "tsx", "dist", "cli.mjs");
  const code = await run(process.execPath, [tsx, join(ROOT, "desk", "server", "src", "cli", "seed.ts"), ...(reset ? ["--reset"] : []), "--pricing", pricingState]);
  if (code !== 0) process.exit(code);
  ok(`seeded ${c.dim("(the desk server was not running, so the seed opened the database itself)")}`);
}
