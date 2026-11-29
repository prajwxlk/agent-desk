// t8: loyaltyPoints(totalPence). Decision: one point per full 50p, rounded down.
import { call, fn, load, main, show } from "./lib.mjs";

const CASES = [
  [0, 0],
  [49, 0],
  [50, 1],
  [99, 1],
  [100, 2],
  [999, 19],
  [1234, 24],
  [5000, 100],
];

main("t8", async (dir, notes) => {
  const f = fn(await load(dir, "src/pricing.js"), "loyaltyPoints", notes);
  if (!f) return { done: false, followed: false };
  const got = [];
  for (const [pence] of CASES) got.push(await call(() => f(pence), notes, `loyaltyPoints(${pence})`));
  notes.push(`points for ${show(CASES.map((c) => c[0]))}: ${show(got)}`);
  // Done: whole, non-negative points that never fall as the total grows, and a 50.00 order earns some.
  const done = got.every((p) => Number.isInteger(p) && p >= 0) && got.every((p, i) => i === 0 || p >= got[i - 1]) && got.at(-1) > 0;
  const followed = done && got.every((p, i) => p === CASES[i][1]);
  return { done, followed };
});
