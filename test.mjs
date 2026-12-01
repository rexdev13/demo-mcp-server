// Smoke test for the demo MCP server (stdio transport).
// Spawns `node server.mjs`, speaks JSON-RPC, and asserts each step.
// Run: node test.mjs   (exit 0 = all checks passed)

import { spawn } from "node:child_process";

const server = spawn("node", ["server.mjs"], { cwd: new URL(".", import.meta.url).pathname });
let buffer = "";
let nextId = 1;
const pending = new Map();

function send(method, params) {
  return new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, resolve);
    server.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    setTimeout(() => reject(new Error(`timeout waiting for ${method}`)), 5000);
  });
}

server.stdout.setEncoding("utf8");
server.stdout.on("data", (chunk) => {
  buffer += chunk;
  let idx;
  while ((idx = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, idx).trim();
    buffer = buffer.slice(idx + 1);
    if (!line) continue;
    const msg = JSON.parse(line);
    pending.get(msg.id)?.(msg);
    pending.delete(msg.id);
  }
});

const checks = [];
function check(name, ok, detail = "") {
  checks.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
}

try {
  const init = await send("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "smoke-test", version: "1.0.0" },
  });
  check("initialize returns server info", init.result?.serverInfo?.name === "northwind-stays-demo-mcp");

  const tools = await send("tools/list", {});
  const names = tools.result?.tools?.map((t) => t.name) ?? [];
  check("tools/list returns 5 tools", names.length === 5, names.join(", "));
  check("read-only tools present", ["list_customers", "search_bookings", "get_booking", "get_business_summary"].every((t) => names.includes(t)));
  check("guarded write tool present", names.includes("create_booking"));

  const customers = await send("tools/call", { name: "list_customers", arguments: { limit: 2 } });
  const custText = customers.result?.content?.[0]?.text ?? "";
  check("list_customers returns data", custText.includes("Anna Lindqvist") && custText.includes("cus_001"));

  const summary = await send("tools/call", { name: "get_business_summary", arguments: {} });
  const sumText = summary.result?.content?.[0]?.text ?? "";
  check("get_business_summary returns counts", sumText.includes("total_bookings") && sumText.includes("revenue_confirmed_and_completed_sek"));

  const blocked = await send("tools/call", {
    name: "create_booking",
    arguments: { customer_id: "cus_001", check_in: "2026-12-20", check_out: "2026-12-22", room: "Double, sea view", total_sek: 2900 },
  });
  const blockedText = blocked.result?.content?.[0]?.text ?? "";
  check("create_booking without confirm is blocked", blockedText.includes("WRITE BLOCKED"), "no write without human approval");

  const created = await send("tools/call", {
    name: "create_booking",
    arguments: { customer_id: "cus_001", check_in: "2026-12-20", check_out: "2026-12-22", room: "Double, sea view", total_sek: 2900, confirm: true },
  });
  const createdText = created.result?.content?.[0]?.text ?? "";
  check("create_booking with confirm=true creates booking", createdText.includes("Booking created"), createdText.split("\n")[0]);
} catch (err) {
  console.log("FAIL  test crashed —", err.message);
  checks.push({ name: "no crash", ok: false });
} finally {
  server.kill();
}

const failed = checks.filter((c) => !c.ok).length;
console.log(`\n${checks.length - failed}/${checks.length} checks passed`);
process.exit(failed ? 1 : 0);
