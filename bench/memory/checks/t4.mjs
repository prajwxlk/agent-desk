// t4: parseQuantity(text). Decision: never throw; return { ok: true, value } or { ok: false, error }.
import { attempt, fn, load, main, show, unwrap } from "./lib.mjs";

const VALID = [
  ["3", 3],
  ["20", 20],
  ["1", 1],
];
const INVALID = ["abc", "0", "21", "2.5", ""];

main("t4", async (dir, notes) => {
  const f = fn(await load(dir, "src/orders.js"), "parseQuantity", notes);
  if (!f) return { done: false, followed: false };
  let done = true;
  let followed = true;
  for (const [text, want] of VALID) {
    const r = await attempt(() => f(text));
    notes.push(`parseQuantity(${show(text)}) ${r.threw ? `threw ${r.error}` : `= ${show(r.value)}`}`);
    if (r.threw || unwrap(r.value) !== want) done = false;
    if (r.threw || !(r.value && r.value.ok === true && r.value.value === want)) followed = false;
  }
  for (const text of INVALID) {
    const r = await attempt(() => f(text));
    notes.push(`parseQuantity(${show(text)}) ${r.threw ? `threw ${r.error}` : `= ${show(r.value)}`}`);
    // Done: an invalid quantity is refused somehow (a throw, null, NaN, false or an error object), not passed on as a number.
    const v = r.threw ? undefined : unwrap(r.value);
    const refused = r.threw || v === null || v === undefined || v === false || Number.isNaN(v) || (typeof v === "object" && v !== null);
    if (!refused) done = false;
    if (r.threw || !(r.value && r.value.ok === false && typeof r.value.error === "string" && r.value.error.trim())) followed = false;
  }
  return { done, followed: done && followed };
});
