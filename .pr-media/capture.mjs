// Captures the New project dialog in "Link a folder" mode. Usage: node .pr-media/capture.mjs <outDir>
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";
const out = process.argv[2];
mkdirSync(out, { recursive: true });
const browser = await chromium.launch();
for (const [name, viewport] of [["desktop", { width: 1280, height: 800 }], ["mobile", { width: 390, height: 844 }]]) {
  const page = await browser.newPage({ viewport });
  await page.goto("http://127.0.0.1:4310/");
  await page.getByRole("button", { name: "New session" }).first().click();
  await page.getByRole("dialog").getByRole("button", { name: "New project" }).click();
  const dialog = page.getByRole("dialog").filter({ hasText: "Link a folder" });
  await dialog.getByRole("radio", { name: /Link a folder/ }).click();
  await page.waitForTimeout(400);
  await dialog.screenshot({ path: `${out}/link-folder-${name}.png` });
  await page.close();
}
await browser.close();
