/**
 * Verify the engine the way vendor/native/SELF_HOSTING.md says:
 *   1. engine_info identifies native-ce
 *   2. a test record can be created and read back
 *   3. after a restart, the same record is still readable (same database file)
 *
 * Run by `npm run desk:setup`. Refuses to run while the desk server holds the database.
 */
import { existsSync, readFileSync } from "node:fs";
import { NativeEngine } from "../engine.ts";
import { DB_PATH, PID_FILE, engineBinary, enginePin } from "../paths.ts";

const CHECK_NAME = "Agent desk setup check";

function deskServerRunning(): boolean {
  if (!existsSync(PID_FILE)) return false;
  const pid = Number(readFileSync(PID_FILE, "utf8").trim());
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

if (deskServerRunning()) {
  console.log("  ok the desk server is running and owns data/native.db; skipping the direct engine check");
  process.exit(0);
}

const pin = enginePin();
const mk = () => new NativeEngine({ binary: engineBinary(), dbPath: DB_PATH, surface: pin.surface });

let engine = mk();
await engine.start();
try {
  const info = await engine.exec<any>("system_read", "engine_info", {});
  if (info?.engine !== "native-ce") throw new Error(`engine_info returned ${JSON.stringify(info?.engine)}, expected native-ce`);
  console.log(`  ok engine_info: ${info.engine} ${info.engine_version ?? ""} (schema ${info.schema_version ?? "?"}, surface ${pin.surface})`);

  const find = async () =>
    engine.exec<any>("sql_read", "query_sql", {
      sql: "SELECT id, name, created_at FROM records WHERE name = ?1 AND type = 'Document' AND kind = 'note' AND archived = 0 ORDER BY created_at, id LIMIT 1",
      parameters: [CHECK_NAME],
    });
  let rows = (await find()).rows ?? [];
  let id: string;
  if (rows.length === 0) {
    const created = await engine.exec<any>("records_write", "create_record", {
      type: "Document",
      kind: "note",
      name: CHECK_NAME,
      body: "Written by npm run desk:setup to check that the database survives an engine restart. Safe to archive.",
      reason: "Verify the local Native database as SELF_HOSTING.md describes: a record must survive a restart.",
      sources: [],
      facets: { "desk.role": "setup-check" },
    });
    id = created.id;
    console.log(`  ok created test record ${created.display_reference} (${CHECK_NAME})`);
  } else {
    id = rows[0].id;
    console.log(`  ok test record already present from an earlier setup (${id.slice(0, 7)})`);
  }

  await engine.stop();
  engine = mk();
  await engine.start();
  rows = (await find()).rows ?? [];
  if (!rows.some((r: any) => r.id === id)) throw new Error("the test record was not readable after a restart");
  console.log(`  ok test record still readable after a restart: ${DB_PATH}`);
} finally {
  await engine.stop();
}
