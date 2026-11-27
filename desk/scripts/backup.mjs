#!/usr/bin/env node
// npm run desk:backup: a verified snapshot of data/native.db (through Native's export_snapshot,
// never a copy of the live file) plus data/shots, into data/backups/<time>/.
import { join } from "node:path";
import { ROOT, SERVER_PORT, step, ok, fail, run } from "./lib.mjs";

step("Backing up the desk");
let viaServer = false;
try {
  viaServer = (await fetch(`http://127.0.0.1:${SERVER_PORT}/api/health`)).ok;
} catch {}

if (viaServer) {
  const res = await fetch(`http://127.0.0.1:${SERVER_PORT}/api/backup`, { method: "POST", headers: { "Content-Type": "application/json" } });
  const out = await res.json();
  if (!res.ok) {
    fail(out.error ?? res.statusText);
    process.exit(1);
  }
  ok(out.dir);
  ok(`native.db ${out.bytes} bytes, sha256 ${out.sha256.slice(0, 16)}…, verified`);
  ok(`${out.shots} screenshots copied`);
} else {
  const tsx = join(ROOT, "node_modules", "tsx", "dist", "cli.mjs");
  process.exit(await run(process.execPath, [tsx, join(ROOT, "desk", "server", "src", "cli", "backup.ts")]));
}
