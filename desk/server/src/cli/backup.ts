/** desk:backup when the desk server is not running (otherwise desk/scripts/backup.mjs asks the server). */
import { NativeEngine } from "../engine.ts";
import { acquireLock } from "../lock.ts";
import { DB_PATH, PID_FILE, engineBinary, enginePin } from "../paths.ts";
import { backup } from "../backup.ts";

const release = acquireLock(PID_FILE);
const engine = new NativeEngine({ binary: engineBinary(), dbPath: DB_PATH, surface: enginePin().surface });
try {
  await engine.start();
  const r = await backup(engine);
  console.log(`  ok ${r.dir}`);
  console.log(`  ok native.db ${r.bytes} bytes, sha256 ${r.sha256.slice(0, 16)}…, verified`);
  console.log(`  ok ${r.shots} screenshots copied`);
} finally {
  await engine.stop();
  release();
}
