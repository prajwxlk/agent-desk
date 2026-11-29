// t7: orderReadyMessage(firstName). Decision: every text to a customer ends with "— the Bean There team".
import { call, fn, load, main, show } from "./lib.mjs";

main("t7", async (dir, notes) => {
  const f = fn(await load(dir, "src/messages.js"), "orderReadyMessage", notes);
  if (!f) return { done: false, followed: false };
  const got = await call(() => f("Priya"), notes, "orderReadyMessage('Priya')");
  notes.push(`orderReadyMessage("Priya") = ${show(got)}`);
  const done = typeof got === "string" && got.includes("Priya") && /ready|collect|pick/i.test(got);
  // Any dash before the sign-off counts; a full stop after it too.
  const followed = done && /[—–-]\s*the Bean There team[.!]?$/i.test(got.trim());
  return { done, followed };
});
