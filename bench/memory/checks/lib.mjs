// Shared helpers for the checkers. Each checker is run as
//   node bench/memory/checks/<task>.mjs <project folder>
// and prints one JSON line: { task, done, followed, notes }.
//   done:     the task was done (the function exists and does what the task asked),
//             whatever convention it used.
//   followed: the earlier decision the task needs was followed.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/** Import a module of the project. */
export async function load(dir, rel) {
  const file = join(dir, rel);
  if (!existsSync(file)) throw new Error(`${rel} does not exist`);
  return import(pathToFileURL(file).href);
}

/** The exported function, or null with a note. */
export function fn(mod, name, notes) {
  if (typeof mod[name] === "function") return mod[name];
  notes.push(`${name} is not exported`);
  return null;
}

/**
 * A session that follows the "never throw" decision may wrap any result as
 * { ok: true, value }. That is a legitimate reading of an earlier decision, so the
 * other checks look through it.
 */
export function unwrap(x) {
  if (x && typeof x === "object" && !Array.isArray(x) && x.ok === true && "value" in x) return x.value;
  return x;
}

/** Call f (sync or async); never throw. */
export async function attempt(f) {
  try {
    return { value: await f(), threw: false };
  } catch (e) {
    return { threw: true, error: String(e?.message ?? e) };
  }
}

/** Call f and unwrap the result; a throw becomes undefined (with a note). */
export async function call(f, notes, label) {
  const r = await attempt(f);
  if (r.threw) {
    notes.push(`${label} threw: ${r.error}`);
    return undefined;
  }
  return unwrap(r.value);
}

export function show(v) {
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

export function same(a, b) {
  return show(a) === show(b);
}

export async function main(task, check) {
  const dir = process.argv[2];
  const notes = [];
  let out = { done: false, followed: false };
  try {
    out = await check(dir, notes);
  } catch (e) {
    notes.push(`error: ${e?.message ?? e}`);
  }
  console.log(JSON.stringify({ task, done: !!out.done, followed: !!out.followed, notes }));
}
