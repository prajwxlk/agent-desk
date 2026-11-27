/**
 * Developer probe: list an engine surface's tools, or make one call.
 *
 *   tsx src/cli/probe.ts <surface> <db> list
 *   tsx src/cli/probe.ts <surface> <db> describe <tool>
 *   tsx src/cli/probe.ts <surface> <db> call <tool> '<json args>'
 *   tsx src/cli/probe.ts <surface> <db> exec <executor> <operation> '<json args>'
 *
 * Never point this at data/native.db while the desk server is running.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { engineBinary } from "../paths.ts";

const [surface, db, cmd, ...rest] = process.argv.slice(2);
if (!surface || !db || !cmd) {
  console.error("usage: probe.ts <surface> <db> list|describe|call|exec ...");
  process.exit(2);
}
const env: Record<string, string> = {};
for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
env.NATIVE_CE_MCP_SURFACE = surface;
const transport = new StdioClientTransport({ command: engineBinary(), args: [db], env, stderr: "inherit" });
const client = new Client({ name: "desk-probe", version: "0" }, { capabilities: {} });
await client.connect(transport);
try {
  if (cmd === "list") {
    const { tools } = await client.listTools();
    for (const t of tools) console.log(`${t.name}\t${(t.description ?? "").slice(0, 160).replace(/\s+/g, " ")}`);
    console.log(`(${tools.length} tools, ${JSON.stringify(tools).length} bytes)`);
  } else if (cmd === "describe") {
    const { tools } = await client.listTools();
    const t = tools.find((x) => x.name === rest[0]);
    console.log(JSON.stringify(t, null, 2));
  } else if (cmd === "call") {
    const res = await client.callTool({ name: rest[0], arguments: JSON.parse(rest[1] ?? "{}") });
    console.log(JSON.stringify(res.structuredContent ?? res.content, null, 2));
    if (res.isError) process.exitCode = 1;
  } else if (cmd === "exec") {
    const res = await client.callTool({ name: rest[0], arguments: { operation: rest[1], arguments: JSON.parse(rest[2] ?? "{}") } });
    console.log(JSON.stringify(res.structuredContent ?? res.content, null, 2));
    if (res.isError) process.exitCode = 1;
  }
} finally {
  await client.close();
}
