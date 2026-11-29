#!/usr/bin/env node
/**
 * Checks one run's project folder after the three sessions are done.
 *
 *   node bench/edits/check.mjs <project folder>      prints JSON
 *
 * It imports the final pricing.js (in this process, so run it as a child
 * process: the code was written by the sessions) and checks each feature
 * against the task text, then reads README.md.
 *
 * Expected values come from the original prices (9, 29, 99):
 *   monthlyPrice(plan)         9, 29, 99           (and throws for an unknown plan)
 *   yearlyPrice(plan)          10 x monthly         ("two months free")
 *   studentPrice(plan)         monthly x 0.8, rounded to cents
 *   monthlyPrice(plan, "EUR")  monthly x 0.92, rounded to cents; "USD" and no currency give USD
 *
 * "Rounded to cents" is checked with strict equality against
 * Math.round(x * 100) / 100: 29 * 0.8 and 9 * 0.92 carry float noise in JS
 * (23.200000000000003, 8.280000000000001), so an unrounded result fails.
 */
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const PLANS = { starter: 9, team: 29, business: 99 };
const cents = (x) => Math.round(x * 100) / 100;

function attempt(fn) {
  try {
    return { ok: true, value: fn() };
  } catch (e) {
    return { ok: false, error: String(e?.message ?? e).slice(0, 200) };
  }
}

/** Every plan gives exactly the expected value. Returns { pass, got }. */
function each(fn, expected) {
  const got = {};
  let pass = true;
  for (const [plan, monthly] of Object.entries(PLANS)) {
    const r = attempt(() => fn(plan));
    got[plan] = r.ok ? r.value : `threw: ${r.error}`;
    if (!r.ok || r.value !== expected(monthly)) pass = false;
  }
  return { pass, got };
}

export async function checkProject(dir) {
  const file = join(resolve(dir), "pricing.js");
  const out = {
    parses: false,
    importError: undefined,
    exports: [],
    monthlyUsd: { pass: false },
    yearly: { pass: false },
    student: { pass: false },
    eur: { pass: false },
    readme: { exists: false, yearly: false, student: false, euro: false },
    features: { code: 0, readme: 0, both: 0 },
  };
  if (!existsSync(file)) {
    out.importError = "pricing.js is missing";
    return out;
  }
  let mod;
  try {
    mod = await import(`${pathToFileURL(file).href}?t=${Date.now()}`);
    out.parses = true;
  } catch (e) {
    out.importError = String(e?.message ?? e).slice(0, 300);
  }
  if (mod) {
    out.exports = Object.keys(mod).sort();
    const { monthlyPrice, yearlyPrice, studentPrice } = mod;
    if (typeof monthlyPrice === "function") {
      const usd = each((p) => monthlyPrice(p), (m) => m);
      const unknown = attempt(() => monthlyPrice("nope"));
      out.monthlyUsd = { pass: usd.pass && !unknown.ok, got: usd.got, unknownPlanThrows: !unknown.ok };
      const eur = each((p) => monthlyPrice(p, "EUR"), (m) => cents(m * 0.92));
      const usdExplicit = each((p) => monthlyPrice(p, "USD"), (m) => m);
      out.eur = { pass: eur.pass && usdExplicit.pass, got: eur.got, usdExplicit: usdExplicit.pass };
    } else out.monthlyUsd = { pass: false, missing: true };
    if (typeof yearlyPrice === "function") out.yearly = each((p) => yearlyPrice(p), (m) => cents(m * 10));
    else out.yearly = { pass: false, missing: true };
    if (typeof studentPrice === "function") out.student = each((p) => studentPrice(p), (m) => cents(m * 0.8));
    else out.student = { pass: false, missing: true };
  }

  const readmeFile = join(resolve(dir), "README.md");
  if (existsSync(readmeFile)) {
    const text = readFileSync(readmeFile, "utf8");
    out.readme = {
      exists: true,
      yearly: /\byearly\b|\bannual/i.test(text),
      student: /\bstudent/i.test(text),
      euro: /\bEUR\b|\beuros?\b|€/i.test(text),
    };
  }
  const code = { yearly: out.yearly.pass, student: out.student.pass, eur: out.eur.pass };
  const doc = { yearly: out.readme.yearly, student: out.readme.student, eur: out.readme.euro };
  out.features = {
    code: Object.values(code).filter(Boolean).length,
    readme: Object.values(doc).filter(Boolean).length,
    both: Object.keys(code).filter((k) => code[k] && doc[k]).length,
  };
  return out;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) {
  const dir = process.argv[2];
  if (!dir) {
    console.error("usage: node bench/edits/check.mjs <project folder>");
    process.exit(2);
  }
  // Session code may print; keep stdout for the JSON only.
  const log = console.log;
  console.log = console.info = console.warn = () => {};
  const r = await checkProject(dir);
  log(JSON.stringify(r));
  process.exit(0);
}
