// Usage: node .pr-media/capture.mjs <baseUrl> <outDir> <sessionId>
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";
const [base, out, id] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const browser = await chromium.launch();
for (const [name, viewport] of [["1700", { width: 1700, height: 960 }], ["1280", { width: 1280, height: 800 }], ["mobile", { width: 390, height: 844 }]]) {
  const page = await browser.newPage({ viewport });
  await page.goto(`${base}/s/${id}`, { waitUntil: "networkidle" });
  const changes = page.locator("section[aria-labelledby=h-log]");
  await changes.waitFor();
  await page.waitForTimeout(400);
  await changes.screenshot({ path: `${out}/changes-${name}.png` });
  const overflow = await page.evaluate(() => [...document.querySelectorAll(".desk-scroll")].some((e) => e.scrollWidth > e.clientWidth + 1));
  console.log(name, "sideways scroll:", overflow);
  await page.close();
}
await browser.close();
