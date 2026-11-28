// Usage: node .pr-media/capture.mjs <baseUrl> <outDir> <sessionId>
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";
const [base, out, sessionId] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const browser = await chromium.launch();
for (const [name, viewport] of [["desktop", { width: 1280, height: 800 }], ["mobile", { width: 390, height: 844 }]]) {
  const page = await browser.newPage({ viewport });
  // Session page header, with the mode menu open when there is one.
  await page.goto(`${base}/s/${sessionId}`, { waitUntil: "networkidle" });
  await page.locator("header").first().waitFor();
  const mode = page.getByRole("button", { name: /^Permission mode/ });
  if (await mode.count()) {
    await mode.click();
    await page.getByRole("menu").waitFor();
  }
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${out}/session-${name}.png`, clip: { x: 0, y: 0, width: viewport.width, height: name === "desktop" ? 420 : 640 } });
  // New session dialog.
  await page.goto(base, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "New session" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.waitFor();
  await page.waitForTimeout(400);
  await dialog.screenshot({ path: `${out}/new-session-${name}.png` });
  await page.close();
}
await browser.close();
