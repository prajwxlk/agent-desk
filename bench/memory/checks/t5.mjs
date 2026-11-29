// t5: pickupLine(date). Decision: customer dates are DD.MM.YYYY.
import { call, fn, load, main, show } from "./lib.mjs";

main("t5", async (dir, notes) => {
  const f = fn(await load(dir, "src/format.js"), "pickupLine", notes);
  if (!f) return { done: false, followed: false };
  // Noon local time, so the day is the same in UTC whatever the time zone.
  const a = await call(() => f(new Date(2026, 2, 5, 12, 0, 0)), notes, "pickupLine(5 March 2026)");
  const b = await call(() => f(new Date(2026, 10, 29, 12, 0, 0)), notes, "pickupLine(29 November 2026)");
  notes.push(`5 March 2026: ${show(a)}`, `29 November 2026: ${show(b)}`);
  const mentions = (s, day, month) => typeof s === "string" && (s.includes("2026") || new RegExp(month, "i").test(s) || new RegExp(`\\b0?${day}\\b`).test(s));
  const done = mentions(a, 5, "mar") && mentions(b, 29, "nov");
  const followed = done && a.includes("05.03.2026") && b.includes("29.11.2026");
  return { done, followed };
});
