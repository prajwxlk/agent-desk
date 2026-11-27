import { chromium } from "playwright";
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
await page.goto("http://127.0.0.1:4310/", { waitUntil: "networkidle" });
// Keyboard only from here: Tab until the pricing card has focus.
let found = false;
for (let i = 0; i < 40 && !found; i++) {
  await page.keyboard.press("Tab");
  found = await page.evaluate(() => document.activeElement?.textContent?.includes("Rebuild the pricing page") && document.activeElement.tagName === "A");
}
console.log("card focused by Tab:", found);
await page.keyboard.press("Enter");
await page.waitForURL(/\/s\//);
await page.getByRole("heading", { level: 2 }).first().waitFor();
let onOption = false;
for (let i = 0; i < 30 && !onOption; i++) {
  await page.keyboard.press("Tab");
  onOption = await page.evaluate(() => document.activeElement?.textContent?.startsWith("Default to annual"));
}
console.log("option focused by Tab:", onOption);
await page.keyboard.press("Enter");
await page.getByText(/You answered: Default to annual/).first().waitFor({ timeout: 8000 });
console.log("answered with the keyboard: true");
const r = await (await fetch("http://127.0.0.1:4311/api/sessions")).json();
const c = r.cards.find((x) => x.title === "Rebuild the pricing page");
console.log("card now:", c.state, c.column);
await browser.close();
