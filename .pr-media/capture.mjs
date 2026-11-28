// Before/after screenshots for the PR.
//   node .pr-media/capture.mjs <outDir> <webPort> <serverPort>
// Needs a desk server running with the fake claude on a throwaway data dir.
// Seeds the same data each time: the sample sessions, plus a "Coffee site"
// project whose session asked a question.
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const [out, webPort = "4530", serverPort = "4531"] = process.argv.slice(2);
if (!out) throw new Error("usage: capture.mjs <outDir> <webPort> <serverPort>");
mkdirSync(out, { recursive: true });
const api = `http://127.0.0.1:${serverPort}/api`;
const web = `http://127.0.0.1:${webPort}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const json = async (path, init) => {
  const res = await fetch(api + path, init && { ...init, headers: { "Content-Type": "application/json" }, body: JSON.stringify(init.body) });
  if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text()}`);
  return res.json();
};

for (let i = 0; ; i++) {
  try {
    if ((await fetch(`${api}/health`)).ok) break;
  } catch {}
  if (i > 60) throw new Error("desk server not up");
  await sleep(500);
}

const TASK = "Write a README intro for the coffee site. [scenario:ask]";
if (!(await json("/sessions")).cards.length) await json("/dev/seed", { method: "POST", body: { reset: false, pricingState: "asking" } });
const projects = await json("/projects");
let coffee = projects.find((p) => p.name === "Coffee site");
coffee ??= await json("/projects", { method: "POST", body: { name: "Coffee site", mode: "new" } });
let id = (await json("/sessions")).cards.find((c) => c.title.startsWith("Write a README intro"))?.id;
if (!id) id = (await json("/sessions", { method: "POST", body: { task: TASK, projectId: coffee.id, place: "here" } })).id;
for (let i = 0; ; i++) {
  const page = await json(`/sessions/${id}`);
  if (page.card?.question) break;
  if (i > 60) throw new Error("session never asked");
  await sleep(500);
}

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 });
const page = await ctx.newPage();
const shots = [
  ["home", "/"],
  ["session", `/s/${id}`],
  ["session-console", `/s/${id}?view=console`],
  ["claude-code", "/claude"],
];
for (const [name, path] of shots) {
  await page.goto(web + path, { waitUntil: "networkidle" });
  await sleep(1500);
  await page.screenshot({ path: resolve(out, `${name}.png`) });
  console.log(`${name}.png`);
}
await browser.close();
