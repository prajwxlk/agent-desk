// Usage: node .pr-media/capture-prompts.mjs <baseUrl> <outDir> <heldSessionId> <strandedSessionId>
import { chromium } from "playwright";
const [base, out, held, stranded] = process.argv.slice(2);
const browser = await chromium.launch();
for (const [name, id] of [["permission-card", held], ["stranded-card", stranded]]) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.goto(`${base}/s/${id}`, { waitUntil: "networkidle" });
  await page.getByRole("heading", { name: /Run this command/ }).waitFor();
  await page.waitForTimeout(400);
  await page.locator("section[aria-labelledby=q]").screenshot({ path: `${out}/${name}.png` });
  await page.close();
}
await browser.close();
