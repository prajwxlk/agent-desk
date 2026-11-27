/**
 * M0 exploration: ask the engine about each concept in PLAN.md's data model
 * before committing to a type and kind. Runs against a scratch database.
 *
 *   tsx src/cli/m0-explore.ts <scratch.db> [shape|ops|lifecycle]
 */
import { NativeEngine } from "../engine.ts";
import { engineBinary } from "../paths.ts";

const db = process.argv[2];
const what = process.argv[3] ?? "shape";
const engine = new NativeEngine({ binary: engineBinary(), dbPath: db, surface: "executor", log: () => {} });
await engine.start();

const concepts: Array<[string, string, string]> = [
  ["Project", "Collection", "folder"],
  ["Session", "WorkItem", "agent-session"],
  ["Goal", "Outcome", "goal"],
  ["Change", "WorkItem", "task"],
  ["Open question (Message)", "Message", "question"],
  ["Open question (Annotation)", "Annotation", "question"],
  ["Answer", "Resolution", "decision"],
  ["Before/after", "Document", "before-after"],
  ["Context note", "Document", "note"],
];

function short(v: unknown, n = 1800) {
  const s = JSON.stringify(v);
  return s.length > n ? s.slice(0, n) + "…" : s;
}

try {
  if (what === "shape") {
    for (const [label, type, kind] of concepts) {
      const r = await engine.exec("schema_read", "preview_record_shape", { type, kind });
      console.log(`\n### ${label}: ${type}/${kind}`);
      const { catalogs, schema, ...rest } = r;
      console.log(JSON.stringify(rest).slice(0, 4000));
    }
  } else if (what === "kinds") {
    for (const type of ["WorkItem", "Outcome", "Document", "Annotation", "Message", "Resolution", "Collection"]) {
      const r = await engine.exec("schema_read", "preview_record_shape", { type, kind: "x-probe" });
      const kinds = (r.selection?.active_kinds ?? []).map((k: any) => `${k.token}: ${k.metadata?.definition ?? ""}`);
      console.log(`\n## ${type}\n- ${kinds.join("\n- ")}`);
    }
  } else if (what === "ops") {
    const op = process.argv[4]!;
    const [executor, operation] = op.split(".");
    const r = await engine.call("describe_operation", { executor, operation });
    console.log(JSON.stringify(r.input_schema ?? r, null, 1).slice(0, 8000));
  } else if (what === "raw") {
    const [executor, operation, json] = process.argv.slice(4);
    const r = await engine.exec(executor!, operation!, JSON.parse(json ?? "{}"));
    console.log(JSON.stringify(r, null, 1).slice(0, 12000));
  }
} catch (e: any) {
  console.error("ERROR", e.message, short(e.detail, 3000));
} finally {
  await engine.stop();
}
