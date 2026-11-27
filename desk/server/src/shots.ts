/**
 * Before and after screenshots: captured with Playwright, stored in data/shots/
 * under their content hash, served to the UI by /api/shots/<file>.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Browser } from "playwright";
import { SHOTS_DIR } from "./paths.ts";
import type { ShotSide } from "./native/repo.ts";

export interface ShotService {
  capture(url: string, opts?: { width?: number; height?: number }): Promise<ShotSide>;
  close(): Promise<void>;
}

export class PlaywrightShots implements ShotService {
  private browser?: Promise<Browser>;

  constructor(private readonly dir: string = SHOTS_DIR) {}

  private async getBrowser(): Promise<Browser> {
    if (!this.browser) {
      this.browser = (async () => {
        const { chromium } = await import("playwright");
        const executablePath = process.env.DESK_CHROMIUM_PATH || undefined;
        return chromium.launch({ executablePath, args: ["--no-sandbox"] });
      })();
      this.browser.catch(() => (this.browser = undefined));
    }
    return this.browser;
  }

  async capture(url: string, opts: { width?: number; height?: number } = {}): Promise<ShotSide> {
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      throw new Error("that is not a URL");
    }
    if (!["http:", "https:", "file:"].includes(u.protocol)) throw new Error("only http, https and file URLs can be captured");
    const browser = await this.getBrowser();
    const width = opts.width ?? 1280;
    const height = opts.height ?? (width <= 500 ? 844 : 800);
    const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
    try {
      const page = await ctx.newPage();
      const res = await page.goto(url, { waitUntil: "load", timeout: 30_000 });
      if (res && res.status() >= 400) throw new Error(`the page answered ${res.status()}`);
      await page.waitForLoadState("networkidle", { timeout: 5_000 }).catch(() => {});
      const png = await page.screenshot({ type: "png" });
      const sha256 = createHash("sha256").update(png).digest("hex");
      mkdirSync(this.dir, { recursive: true });
      const file = `${sha256.slice(0, 20)}.png`;
      const full = join(this.dir, file);
      if (!existsSync(full)) writeFileSync(full, png);
      return { path: `data/shots/${file}`, sha256, at: new Date().toISOString() };
    } catch (e: any) {
      if (/ERR_CONNECTION_REFUSED|ECONNREFUSED/.test(String(e?.message))) throw new Error("nothing is answering at that address; is the dev server running?");
      throw e;
    } finally {
      await ctx.close().catch(() => {});
    }
  }

  async close() {
    const b = await this.browser?.catch(() => undefined);
    this.browser = undefined;
    await b?.close().catch(() => {});
  }
}
