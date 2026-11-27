// Shared helpers for the npm run desk* scripts. Node only, so they run on macOS, Linux and Windows.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
export const ENGINE_DIR = join(ROOT, "vendor", "native");
export const DATA_DIR = join(ROOT, "data");
export const DB_PATH = join(DATA_DIR, "native.db");
export const PIN_FILE = join(ROOT, "desk", "engine.json");
export const BUILT_STAMP = join(ENGINE_DIR, "target", ".desk-built-commit");
export const IS_WIN = process.platform === "win32";
export const SERVER_PORT = Number(process.env.DESK_SERVER_PORT ?? 4311);
export const WEB_PORT = Number(process.env.DESK_WEB_PORT ?? 4310);

export function enginePin() {
  return JSON.parse(readFileSync(PIN_FILE, "utf8"));
}

export function engineBinary() {
  return join(ENGINE_DIR, "target", "debug", IS_WIN ? "mcp-stdio.exe" : "mcp-stdio");
}

const useColor = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code) => (s) => (useColor ? `\x1b[${code}m${s}\x1b[0m` : s);
export const c = { dim: paint(2), bold: paint(1), green: paint(32), red: paint(31), yellow: paint(33), blue: paint(34) };

export function step(msg) {
  console.log(`${c.bold("›")} ${msg}`);
}
export function ok(msg) {
  console.log(`  ${c.green("ok")} ${msg}`);
}
export function warn(msg) {
  console.log(`  ${c.yellow("warn")} ${msg}`);
}
export function fail(msg) {
  console.error(`  ${c.red("fail")} ${msg}`);
}

/** Run a command and capture its output. Never throws. */
export function capture(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: "utf8", shell: IS_WIN, ...opts });
  return { code: r.status ?? (r.error ? -1 : 0), out: (r.stdout ?? "").trim(), err: (r.stderr ?? "").trim(), error: r.error };
}

/** Run a command with inherited stdio. Resolves with the exit code. */
export function run(cmd, args, opts = {}) {
  return new Promise((resolveRun) => {
    const child = spawn(cmd, args, { stdio: "inherit", shell: IS_WIN, ...opts });
    child.on("exit", (code) => resolveRun(code ?? 1));
    child.on("error", () => resolveRun(1));
  });
}

export function gitHead(dir) {
  const r = capture("git", ["-C", dir, "rev-parse", "HEAD"]);
  return r.code === 0 ? r.out : null;
}

export function needsEngineBuild() {
  const pin = enginePin();
  if (!existsSync(engineBinary())) return "the engine binary is missing";
  const head = gitHead(ENGINE_DIR);
  if (head !== pin.commit) return `the engine checkout is at ${head?.slice(0, 12)} but desk/engine.json pins ${pin.commit.slice(0, 12)}`;
  const built = existsSync(BUILT_STAMP) ? readFileSync(BUILT_STAMP, "utf8").trim() : null;
  if (built !== pin.commit) return "the engine binary was built from a different commit";
  return null;
}

export async function buildEngine() {
  const pin = enginePin();
  step(`Building the Native engine at ${pin.commit.slice(0, 12)} (cargo build --locked --bin mcp-stdio)`);
  const code = await run("cargo", ["build", "--locked", "--bin", "mcp-stdio"], { cwd: ENGINE_DIR });
  if (code !== 0) throw new Error("cargo build failed");
  mkdirSync(dirname(BUILT_STAMP), { recursive: true });
  writeFileSync(BUILT_STAMP, pin.commit + "\n");
  ok(`built ${engineBinary()}`);
}

export async function checkoutPinnedEngine() {
  const pin = enginePin();
  if (!existsSync(join(ENGINE_DIR, ".git"))) {
    step(`Cloning the Native engine into vendor/native`);
    mkdirSync(dirname(ENGINE_DIR), { recursive: true });
    if ((await run("git", ["clone", pin.repo, ENGINE_DIR])) !== 0) throw new Error("git clone failed");
  }
  if (gitHead(ENGINE_DIR) !== pin.commit) {
    step(`Checking out the pinned engine commit ${pin.commit.slice(0, 12)}`);
    if (capture("git", ["-C", ENGINE_DIR, "cat-file", "-e", `${pin.commit}^{commit}`]).code !== 0) {
      if ((await run("git", ["-C", ENGINE_DIR, "fetch", "origin"])) !== 0) throw new Error("git fetch failed");
    }
    if ((await run("git", ["-C", ENGINE_DIR, "checkout", "--detach", pin.commit])) !== 0) throw new Error("git checkout failed");
  }
  ok(`engine source at ${pin.commit}`);
}

export function openBrowser(url) {
  const cmd = process.platform === "darwin" ? "open" : IS_WIN ? "cmd" : "xdg-open";
  const args = IS_WIN ? ["/c", "start", "", url] : [url];
  try {
    const child = spawn(cmd, args, { stdio: "ignore", detached: true });
    child.on("error", () => console.log(`  Open ${url} in your browser.`));
    child.unref();
  } catch {
    console.log(`  Open ${url} in your browser.`);
  }
}

export async function waitForHttp(url, timeoutMs = 60_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.status < 500) return true;
    } catch {}
    await new Promise((r) => setTimeout(r, 300));
  }
  return false;
}
