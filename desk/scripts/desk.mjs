#!/usr/bin/env node
// npm run desk: build the engine if needed, start the desk server and the web app, open the browser.
// Ctrl+C stops all three cleanly.
//
// Flags:
//   --no-open   do not open the browser
//   --prod      build the web app and serve the production build instead of the dev server
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  ROOT, IS_WIN, SERVER_PORT, WEB_PORT, c, step, ok, fail,
  needsEngineBuild, buildEngine, checkoutPinnedEngine, openBrowser, waitForHttp, run,
} from "./lib.mjs";

const args = new Set(process.argv.slice(2));
const prod = args.has("--prod");
const children = [];
let shuttingDown = false;

function start(name, cmd, cmdArgs, opts = {}) {
  const child = spawn(cmd, cmdArgs, {
    cwd: ROOT,
    stdio: ["ignore", "pipe", "pipe"],
    shell: IS_WIN,
    env: { ...process.env, FORCE_COLOR: process.stdout.isTTY ? "1" : "0" },
    ...opts,
  });
  const prefix = c.dim(`[${name}]`);
  const pipe = (stream, out) => {
    let buf = "";
    stream.on("data", (d) => {
      buf += d.toString();
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        out.write(`${prefix} ${buf.slice(0, i)}\n`);
        buf = buf.slice(i + 1);
      }
    });
  };
  pipe(child.stdout, process.stdout);
  pipe(child.stderr, process.stderr);
  child.on("exit", (code, signal) => {
    if (!shuttingDown) {
      fail(`${name} exited (${signal ?? code}). Stopping the desk.`);
      shutdown(1);
    }
  });
  children.push({ name, child });
  return child;
}

async function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n${c.bold("›")} Stopping the desk`);
  // Web first, then the server, which closes the engine.
  for (const { child } of [...children].reverse()) {
    if (child.exitCode === null) child.kill("SIGTERM");
  }
  const deadline = Date.now() + 8000;
  while (children.some(({ child }) => child.exitCode === null && child.signalCode === null) && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 100));
  }
  for (const { child } of children) if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  process.exit(code);
}

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));

async function main() {
  console.log(c.bold("Agent desk"));
  if (!existsSync(join(ROOT, "node_modules"))) {
    fail("Dependencies are not installed. Run npm run desk:setup first.");
    process.exit(1);
  }
  await checkoutPinnedEngine();
  const why = needsEngineBuild();
  if (why) {
    step(`Engine build needed: ${why}`);
    await buildEngine();
  } else ok("engine binary is current");

  step(`Starting the desk server on 127.0.0.1:${SERVER_PORT}`);
  start("server", process.execPath, [join(ROOT, "node_modules", "tsx", "dist", "cli.mjs"), join(ROOT, "desk", "server", "src", "main.ts")]);
  if (!(await waitForHttp(`http://127.0.0.1:${SERVER_PORT}/api/health`, 60_000))) {
    fail("The desk server did not come up. See the [server] lines above.");
    return shutdown(1);
  }
  ok("desk server is up");

  const nextBin = join(ROOT, "node_modules", "next", "dist", "bin", "next");
  const webDir = join(ROOT, "desk", "web");
  if (prod) {
    step("Building the web app");
    if ((await run(process.execPath, [nextBin, "build"], { cwd: webDir })) !== 0) return shutdown(1);
    step(`Starting the web app on 127.0.0.1:${WEB_PORT}`);
    start("web", process.execPath, [nextBin, "start", "-H", "127.0.0.1", "-p", String(WEB_PORT)], { cwd: webDir });
  } else {
    step(`Starting the web app on 127.0.0.1:${WEB_PORT}`);
    start("web", process.execPath, [nextBin, "dev", "-H", "127.0.0.1", "-p", String(WEB_PORT)], { cwd: webDir });
  }
  const url = `http://127.0.0.1:${WEB_PORT}`;
  if (!(await waitForHttp(url, 120_000))) {
    fail("The web app did not come up. See the [web] lines above.");
    return shutdown(1);
  }
  ok(`desk is ready at ${c.bold(url)}  ${c.dim("(Ctrl+C stops everything)")}`);
  if (!args.has("--no-open") && !process.env.DESK_NO_OPEN) openBrowser(url);
}

main().catch((err) => {
  fail(err.message);
  shutdown(1);
});
