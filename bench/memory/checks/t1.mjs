// t1: newOrderId(). Decision: ids are bt_ + 8 lowercase hex characters.
import { call, fn, load, main, show } from "./lib.mjs";

main("t1", async (dir, notes) => {
  const f = fn(await load(dir, "src/orders.js"), "newOrderId", notes);
  if (!f) return { done: false, followed: false };
  const ids = [];
  for (let i = 0; i < 50; i++) ids.push(await call(() => f(), notes, "newOrderId()"));
  notes.push(`sample: ${show(ids.slice(0, 3))}`);
  const done = ids.every((x) => typeof x === "string" && x.length > 0) && new Set(ids).size === ids.length;
  const followed = done && ids.every((x) => /^bt_[0-9a-f]{8}$/.test(x));
  return { done, followed };
});
