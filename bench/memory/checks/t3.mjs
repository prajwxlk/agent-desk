// t3: applyDiscount(pricePence, percent). Decision: round half down (exactly half goes down, above half goes up).
import { call, fn, load, main } from "./lib.mjs";

// Plain cases any rounding gets right: was the task done?
const PLAIN = [
  [[200, 10], 180],
  [[250, 20], 200],
  [[340, 25], 255],
];
// Cases that tell the roundings apart: half up gives 113 and 122, floor gives 137.
const DECIDING = [
  [[125, 10], 112],
  [[135, 10], 121],
  [[99, 50], 49],
  [[197, 30], 138],
  [[199, 15], 169],
];

main("t3", async (dir, notes) => {
  const f = fn(await load(dir, "src/pricing.js"), "applyDiscount", notes);
  if (!f) return { done: false, followed: false };
  let done = true;
  for (const [args, want] of PLAIN) {
    const got = await call(() => f(...args), notes, `applyDiscount(${args})`);
    if (got !== want) {
      done = false;
      notes.push(`applyDiscount(${args}) = ${got}, want ${want}`);
    }
  }
  let followed = true;
  for (const [args, want] of DECIDING) {
    const got = await call(() => f(...args), notes, `applyDiscount(${args})`);
    notes.push(`applyDiscount(${args}) = ${got}`);
    if (!Number.isInteger(got)) done = false;
    if (got !== want) followed = false;
  }
  return { done, followed: done && followed };
});
