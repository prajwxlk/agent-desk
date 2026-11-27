/**
 * A pid file in data/ stops a second desk server from opening the same database.
 * The engine allows one writer per database file.
 */
import { mkdirSync, openSync, writeSync, closeSync, readFileSync, unlinkSync, existsSync } from "node:fs";
import { dirname } from "node:path";

export class LockError extends Error {}

function alive(pid: number): boolean {
  if (!pid || pid === process.pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e: any) {
    return e?.code === "EPERM";
  }
}

const heldHere = new Set<string>();

export function acquireLock(file: string): () => void {
  if (heldHere.has(file)) throw new LockError(`This process already runs a desk server on this database. The engine allows only one writer per database file. Lock: ${file}`);
  mkdirSync(dirname(file), { recursive: true });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(file, "wx");
      writeSync(fd, `${process.pid}\n`);
      closeSync(fd);
      heldHere.add(file);
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        heldHere.delete(file);
        try {
          if (existsSync(file) && Number(readFileSync(file, "utf8").trim()) === process.pid) unlinkSync(file);
        } catch {}
      };
      return release;
    } catch (e: any) {
      if (e?.code !== "EEXIST") throw e;
      const pid = Number(readFileSync(file, "utf8").trim());
      if (alive(pid)) {
        throw new LockError(
          `Another desk server (pid ${pid}) already owns this database. Stop it first; the engine allows only one writer per database file. Lock: ${file}`,
        );
      }
      // Stale lock from a crashed server: take it over.
      try {
        unlinkSync(file);
      } catch {}
    }
  }
  throw new LockError(`Could not take the desk lock at ${file}`);
}
