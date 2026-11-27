/**
 * Write the design's sample sessions into Native when the desk server is not running.
 * (When it is running, desk/scripts/seed.mjs asks it to do this instead: one writer only.)
 *
 *   tsx src/cli/seed.ts [--reset] [--pricing asking|working|finished]
 */
import { NativeEngine } from "../engine.ts";
import { acquireLock } from "../lock.ts";
import { DeskRepo } from "../native/repo.ts";
import { DB_PATH, PID_FILE, engineBinary, enginePin } from "../paths.ts";
import { seedSampleData, type PricingState } from "../seed.ts";

const args = process.argv.slice(2);
const reset = args.includes("--reset");
const pi = args.indexOf("--pricing");
const pricingState = (pi >= 0 ? args[pi + 1] : "asking") as PricingState;

const release = acquireLock(PID_FILE);
const engine = new NativeEngine({ binary: engineBinary(), dbPath: DB_PATH, surface: enginePin().surface });
try {
  await engine.start();
  const repo = new DeskRepo(engine);
  await repo.ensureRoots();
  if (reset) console.log(`  archived ${await repo.archiveSamples()} sample records`);
  await seedSampleData(repo, { pricingState, log: (s) => console.log(`  ${s}`) });
} finally {
  await engine.stop();
  release();
}
