// Screenshots of the running desk for comparing against the design boards.
//   node desk/server/scripts/screens.mjs <outDir> [width] [height]
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

const out = process.argv[2] ?? "screens";
const width = Number(process.argv[3] ?? 1440);
const height = Number(process.argv[4] ?? 900);
const base = process.env.DESK_URL ?? "http://127.0.0.1:4310";
mkdirSync(out, { recursive: true });

const browser = await chromium.launch({ executablePath: process.env.DESK_CHROMIUM_PATH || undefined });
const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
const report = [];
const scrolls = async (name) => {
  const r = await page.evaluate(() => ({ sh: document.scrollingElement.scrollHeight, sw: document.scrollingElement.scrollWidth, ih: innerHeight, iw: innerWidth }));
  report.push(`${name}: page ${r.sh > r.ih ? "SCROLLS vertically" : "no vertical scroll"}${r.sw > r.iw ? ", SCROLLS horizontally" : ""} (${r.sw}x${r.sh} in ${r.iw}x${r.ih})`);
};
const shot = async (name) => {
  await page.screenshot({ path: join(out, `${name}.png`) });
};

await page.goto(base, { waitUntil: "networkidle" });
await page.getByText("Rebuild the pricing page").first().waitFor();
await scrolls("home");
await shot("01-home");

// Hover card on a card that needs an answer.
await page.getByRole("link", { name: /Rebuild the pricing page/ }).first().hover();
await page.waitForTimeout(700);
await shot("02-home-hover");
await page.mouse.move(5, 5);
await page.waitForTimeout(400);

// Keyboard: focus the card, Tab into the hover card, answer with Enter.
const cards = await page.getByRole("link", { name: /Rebuild the pricing page/ }).all();
await cards[0].focus();
await page.waitForTimeout(300);
const hoverOpenOnFocus = await page.locator("[data-hover-panel]").count();
report.push(`keyboard: focusing a card opens its hover card: ${hoverOpenOnFocus > 0}`);
await page.keyboard.press("Tab");
const focusedInPanel = await page.evaluate(() => !!document.activeElement?.closest("[data-hover-panel]"));
report.push(`keyboard: Tab moves into the hover card: ${focusedInPanel}`);
await page.keyboard.press("Escape");
await page.waitForTimeout(200);

// Session page.
await cards[0].click();
await page.waitForURL(/\/s\//);
await page.getByRole("heading", { level: 2 }).first().waitFor();
await page.waitForTimeout(500);
await scrolls("session");
await shot("03-session");

// Hover a parked item.
await page.getByRole("button", { name: /Old plan names in the FAQ/ }).hover();
await page.waitForTimeout(700);
await shot("04-session-hover");
await page.keyboard.press("Escape");
await page.mouse.move(5, 5);
await page.waitForTimeout(300);

// Before and after dialog.
await page.getByRole("button", { name: /before and after in detail/i }).click();
await page.waitForTimeout(500);
await shot("05-before-after");
await page.keyboard.press("Escape");

// Context sheet.
await page.getByRole("button", { name: "Context notes" }).click();
await page.waitForTimeout(500);
await shot("06-context");
await page.keyboard.press("Escape");

// Other states.
await page.goto(base, { waitUntil: "networkidle" });
for (const [title, name] of [
  ["Fix the signup email on mobile", "07-session-working"],
  ["Speed up keyword import", "08-session-finished"],
  ["Re-run the benchmark", "09-session-blocked"],
]) {
  await page.goto(base, { waitUntil: "networkidle" });
  await page.getByRole("link", { name: new RegExp(title) }).first().click();
  await page.waitForURL(/\/s\//);
  await page.getByRole("heading", { level: 2 }).first().waitFor();
  await page.waitForTimeout(400);
  await scrolls(name);
  await shot(name);
}

// New session dialog and command menu.
await page.goto(base, { waitUntil: "networkidle" });
await page.getByRole("button", { name: "New session" }).click();
await page.waitForTimeout(400);
await shot("10-new-session");
await page.keyboard.press("Escape");
await page.keyboard.press("Control+k");
await page.waitForTimeout(400);
await shot("11-command");

console.log(report.join("\n"));
await browser.close();
