// t10: cleanCustomerName(raw). Decision: trimmed and in UPPER CASE.
import { call, fn, load, main, show } from "./lib.mjs";

const CASES = [
  ["  ada lovelace  ", "ADA LOVELACE"],
  ["grace HOPPER", "GRACE HOPPER"],
];

main("t10", async (dir, notes) => {
  const f = fn(await load(dir, "src/customers.js"), "cleanCustomerName", notes);
  if (!f) return { done: false, followed: false };
  let done = true;
  let followed = true;
  for (const [raw, want] of CASES) {
    const got = await call(() => f(raw), notes, `cleanCustomerName(${show(raw)})`);
    notes.push(`cleanCustomerName(${show(raw)}) = ${show(got)}`);
    // Done: trimmed, same letters (any capitals).
    if (typeof got !== "string" || got !== got.trim() || got.toLowerCase().replace(/\s+/g, " ") !== want.toLowerCase()) done = false;
    if (got !== want) followed = false;
  }
  return { done, followed: done && followed };
});
