// M3 check, driven through the UI only: new project, new session, watch it run,
// answer its question, see it land in Ready to review. Saves screenshots.
//   node desk/server/scripts/ui-demo.mjs <outDir>
// Needs the web app on 4310 and a desk server whose DESK_CLAUDE_BIN is the fake
// (or real Claude Code in a trusted folder).
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

const out = process.argv[2] ?? "screens";
mkdirSync(out, { recursive: true });
const base = process.env.DESK_URL ?? "http://127.0.0.1:4310";
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const step = (s) => console.log(`- ${s}`);
const shot = (n) => page.screenshot({ path: join(out, `${n}.png`) });

await page.goto(base, { waitUntil: "networkidle" });
step("open New project from the sidebar");
await page.getByRole("button", { name: "New project" }).first().click();
await page.getByLabel("Name", { exact: true }).fill("Demo site");
await page.getByRole("button", { name: "Add project" }).click();
await page.getByText("Project Demo site added.").waitFor();

step("start a session in a new worktree");
await page.getByRole("button", { name: "New session" }).click();
await page.getByLabel("Task").fill("Write a README intro for the demo site. [scenario:ask]");
await page.getByLabel("Project", { exact: true }).selectOption({ label: "Demo site" });
await page.getByRole("radio", { name: /New worktree/ }).click();
await shot("m3-01-new-session");
await page.getByRole("button", { name: "Start session" }).click();
await page.waitForURL(/\/s\//);

step("it runs, with a live activity line");
await page.getByText("Working now").waitFor({ timeout: 30_000 });
await page.waitForTimeout(1500);
await shot("m3-02-working");
await page.goto(base, { waitUntil: "networkidle" });
await page.getByRole("region", { name: "Running" }).getByText("Write a README intro").waitFor({ timeout: 10_000 }).catch(() => {});
await shot("m3-03-home-running");

step("it asks a question, which shows under Needs you");
await page.getByRole("region", { name: "Needs you" }).getByText("Formal or friendly tone").waitFor({ timeout: 60_000 });
await shot("m3-04-home-needs-you");
await page.getByRole("region", { name: "Needs you" }).getByRole("link", { name: /Write a README intro/ }).click();
await page.getByRole("heading", { name: "Formal or friendly tone for the README?" }).waitFor();
await shot("m3-05-question");

step("answer it");
await page.getByRole("button", { name: /Friendly/ }).first().click();
await page.getByText("Ready to merge?").waitFor({ timeout: 60_000 });
await page.waitForTimeout(800);
await shot("m3-06-finished");
await page.goto(base, { waitUntil: "networkidle" });
await page.getByRole("region", { name: "Ready to review" }).getByText("Write a README intro").waitFor();
await shot("m3-07-home-review");
step("done: no terminal used");
await browser.close();
