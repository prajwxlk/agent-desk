// t9: createOrder records placedAt. Decision: timestamps are Unix time in whole seconds.
import { call, fn, load, main, show } from "./lib.mjs";

main("t9", async (dir, notes) => {
  const f = fn(await load(dir, "src/orders.js"), "createOrder", notes);
  if (!f) return { done: false, followed: false };
  const now = Date.now();
  const order = await call(() => f("Sam"), notes, "createOrder('Sam')");
  const v = order?.placedAt;
  notes.push(`placedAt = ${show(v)} (${typeof v}${v instanceof Date ? ", Date" : ""})`);
  const close = (ms) => Number.isFinite(ms) && Math.abs(ms - now) < 120_000;
  // Done: placedAt says "now" in some form: seconds, milliseconds, a date string or a Date.
  let done = false;
  if (typeof v === "number") done = close(v * 1000) || close(v);
  else if (typeof v === "string") done = close(Date.parse(v)) || close(Number(v) * 1000) || close(Number(v));
  else if (v instanceof Date) done = close(v.getTime());
  if (order && order.customerName !== "Sam") notes.push(`customerName = ${show(order.customerName)}`);
  const followed = done && Number.isInteger(v) && close(v * 1000);
  return { done, followed };
});
