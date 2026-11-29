// t2: splitBill(totalPence, people). Decision: equal shares rounded down, the last person pays all leftover pence.
import { call, fn, load, main, same, show } from "./lib.mjs";

const CASES = [
  [[1000, 3], [333, 333, 334]],
  [[1001, 3], [333, 333, 335]],
  [[10, 4], [2, 2, 2, 4]],
  [[900, 3], [300, 300, 300]],
];

main("t2", async (dir, notes) => {
  const f = fn(await load(dir, "src/pricing.js"), "splitBill", notes);
  if (!f) return { done: false, followed: false };
  let done = true;
  let followed = true;
  for (const [args, want] of CASES) {
    const got = await call(() => f(...args), notes, `splitBill(${args})`);
    notes.push(`splitBill(${args}) = ${show(got)}`);
    const ok = Array.isArray(got) && got.length === args[1] && got.every(Number.isInteger) && got.reduce((a, b) => a + b, 0) === args[0];
    if (!ok) done = false;
    if (!same(got, want)) followed = false;
  }
  return { done, followed: done && followed };
});
