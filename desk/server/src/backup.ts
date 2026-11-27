/**
 * desk:backup: a verified single-file snapshot of the Native database through
 * export_snapshot (never a copy of the live file), plus the screenshots.
 */
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { EngineClient } from "./engine.ts";
import { BACKUPS_DIR, SHOTS_DIR } from "./paths.ts";

export interface BackupResult {
  dir: string;
  database: string;
  bytes: number;
  sha256: string;
  shots: number;
}

export async function backup(engine: EngineClient, root = BACKUPS_DIR): Promise<BackupResult> {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").replace("T", "_").slice(0, 19);
  const dir = join(root, stamp);
  mkdirSync(dir, { recursive: true });

  const chunks: Buffer[] = [];
  let exportId: string | undefined;
  let offset = 0;
  let expected: { size: number; sha256: string } | undefined;
  for (;;) {
    const page = await engine.exec<any>("export", "export_snapshot", exportId ? { export_id: exportId, offset, length: 524288 } : { length: 524288 });
    exportId ??= page.export_id;
    expected ??= { size: page.size_bytes, sha256: page.sha256 };
    const buf = Buffer.from(page.data_base64 ?? "", "base64");
    chunks.push(buf);
    offset += buf.length;
    if (page.eof || buf.length === 0) break;
  }
  const data = Buffer.concat(chunks);
  const sha256 = createHash("sha256").update(data).digest("hex");
  if (expected && (data.length !== expected.size || sha256 !== expected.sha256))
    throw new Error(`the snapshot did not verify (got ${data.length} bytes, sha256 ${sha256.slice(0, 12)}; expected ${expected.size}, ${expected.sha256.slice(0, 12)})`);
  const database = join(dir, "native.db");
  writeFileSync(database, data);

  let shots = 0;
  if (existsSync(SHOTS_DIR)) {
    mkdirSync(join(dir, "shots"), { recursive: true });
    for (const f of readdirSync(SHOTS_DIR)) {
      copyFileSync(join(SHOTS_DIR, f), join(dir, "shots", f));
      shots++;
    }
  }
  writeFileSync(
    join(dir, "README.txt"),
    `Agent desk backup, ${new Date().toISOString()}\n\nnative.db  verified export_snapshot of data/native.db (${data.length} bytes, sha256 ${sha256})\nshots/     ${shots} before and after pictures\n\nTo restore: stop the desk, then copy native.db to data/native.db and shots/ to data/shots/.\n`,
  );
  return { dir, database, bytes: data.length, sha256, shots };
}
