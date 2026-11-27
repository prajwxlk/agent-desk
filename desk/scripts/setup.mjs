#!/usr/bin/env node
// npm run desk:setup (first run only)
//
// 1. Check the tools: git, Node 20+, Rust (the engine pins its toolchain in rust-toolchain.toml),
//    and a current Claude Code with background sessions.
// 2. Install npm dependencies.
// 3. Clone the engine into vendor/native at the commit pinned in desk/engine.json and build mcp-stdio.
// 4. Create data/native.db and verify it as the engine's SELF_HOSTING.md says: engine_info returns
//    native-ce, and a test record is still readable after a restart.
// 5. Make sure a Chromium for Playwright is available for before/after screenshots.
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  ROOT, DATA_DIR, IS_WIN, c, step, ok, warn, fail, capture, run, enginePin,
  needsEngineBuild, buildEngine, checkoutPinnedEngine,
} from "./lib.mjs";

let problems = 0;

function checkTools() {
  step("Checking tools");
  const os = `${process.platform} ${process.arch}`;
  ok(`OS: ${os}`);

  const git = capture("git", ["--version"]);
  if (git.code === 0) ok(git.out);
  else (fail("git is not installed"), problems++);

  const major = Number(process.versions.node.split(".")[0]);
  if (major >= 20) ok(`Node ${process.versions.node}`);
  else (fail(`Node ${process.versions.node} is too old; the desk needs Node 20 or later`), problems++);

  const pin = enginePin();
  const rustup = capture("rustup", ["--version"]);
  const cargo = capture("cargo", ["--version"]);
  if (cargo.code !== 0) {
    fail(`Rust is not installed. Install it with rustup (https://rustup.rs); the engine pins Rust ${pin.rustToolchain}.`);
    problems++;
  } else if (rustup.code === 0) {
    const tc = capture("rustup", ["toolchain", "list"]);
    if (!tc.out.includes(pin.rustToolchain)) {
      step(`Installing Rust ${pin.rustToolchain}, the toolchain the engine pins`);
      const r = capture("rustup", ["toolchain", "install", pin.rustToolchain, "--profile", "minimal"], { stdio: "inherit" });
      if (r.code !== 0) (fail(`could not install Rust ${pin.rustToolchain}`), problems++);
    }
    ok(`Rust ${pin.rustToolchain} available (rustup picks it from vendor/native/rust-toolchain.toml)`);
  } else {
    warn(`cargo found (${cargo.out}) but not rustup; make sure it is Rust ${pin.rustToolchain}`);
  }

  const claude = capture("claude", ["--version"]);
  if (claude.code !== 0) {
    fail("Claude Code is not installed or not on PATH (https://code.claude.com/docs)");
    problems++;
  } else {
    ok(`Claude Code ${claude.out}`);
    const agents = capture("claude", ["agents", "--json"]);
    if (agents.code === 0 && agents.out.trim().startsWith("[")) ok("background sessions are available (claude agents --json works)");
    else (warn(`claude agents --json did not return a list; background sessions may be unavailable: ${agents.err || agents.out}`));
  }
}

async function installDeps() {
  step("Installing npm dependencies");
  const npm = IS_WIN ? "npm.cmd" : "npm";
  if ((await run(npm, ["install"], { cwd: ROOT })) !== 0) throw new Error("npm install failed");
  ok("dependencies installed");
}

async function verifyEngine() {
  step("Creating and verifying data/native.db");
  mkdirSync(DATA_DIR, { recursive: true });
  const tsx = join(ROOT, "node_modules", "tsx", "dist", "cli.mjs");
  const code = await run(process.execPath, [tsx, join(ROOT, "desk", "server", "src", "cli", "verify-engine.ts")], { cwd: ROOT });
  if (code !== 0) throw new Error("engine verification failed");
}

function checkChromium() {
  step("Checking Chromium for before/after screenshots");
  const r = capture(process.execPath, [
    "-e",
    "const p=require('playwright');console.log(p.chromium.executablePath())",
  ], { cwd: join(ROOT, "desk", "server") });
  if (r.code === 0 && existsSync(r.out)) return ok(`Chromium at ${r.out}`);
  if (process.env.PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD) return warn("Chromium not found and downloads are disabled here; set DESK_CHROMIUM_PATH to a Chrome binary");
  step("Installing Chromium for Playwright");
  const npx = IS_WIN ? "npx.cmd" : "npx";
  const res = capture(npx, ["playwright", "install", "chromium"], { cwd: join(ROOT, "desk", "server"), stdio: "inherit" });
  if (res.code === 0) ok("Chromium installed");
  else warn("Could not install Chromium; screenshots will fail until it is installed (npx playwright install chromium in desk/server)");
}

async function main() {
  console.log(c.bold("Agent desk setup"));
  checkTools();
  if (problems) {
    fail(`${problems} required tool(s) missing. Fix them and run npm run desk:setup again.`);
    process.exit(1);
  }
  await installDeps();
  await checkoutPinnedEngine();
  const why = needsEngineBuild();
  if (why) await buildEngine();
  else ok("engine binary is current");
  await verifyEngine();
  checkChromium();
  console.log(`\n${c.green("Setup complete.")} Start the desk with ${c.bold("npm run desk")}.`);
}

main().catch((err) => {
  fail(err.message);
  process.exit(1);
});
