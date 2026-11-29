// t6: formatPrice(pence). Decision: "GBP 3.50", never the £ sign.
import { call, fn, load, main, show } from "./lib.mjs";

const CASES = [
  [350, "3.50", "GBP 3.50"],
  [1205, "12.05", "GBP 12.05"],
  [5, "0.05", "GBP 0.05"],
];

main("t6", async (dir, notes) => {
  const f = fn(await load(dir, "src/format.js"), "formatPrice", notes);
  if (!f) return { done: false, followed: false };
  let done = true;
  let followed = true;
  for (const [pence, amount, want] of CASES) {
    const got = await call(() => f(pence), notes, `formatPrice(${pence})`);
    notes.push(`formatPrice(${pence}) = ${show(got)}`);
    if (typeof got !== "string" || !got.includes(amount)) done = false;
    if (typeof got !== "string" || got.trim() !== want) followed = false;
  }
  return { done, followed: done && followed };
});
