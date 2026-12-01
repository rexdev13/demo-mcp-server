// Demo MCP server — "Northwind Stays" bookings API/database.
// Built for Emma's Fiverr gig: "I will build a custom MCP server connecting
// Claude to your API or database".
//
// What it demonstrates (the exact things Upwork buyers ask for — see the
// keyword research in ../../research_notes/mcp-server-fiverr-upwork-keywords-20261201-0528/report.md):
//   - Connect Claude to an API / database (here: data.json standing in for a
//     client's real bookings system)
//   - Read-only by default: list/search/get tools can only read
//   - Human approval for writes: create_booking refuses unless the caller
//     passes confirm=true — i.e. a human has approved that specific write
//   - Audit logging: every tool call is appended to audit.log
//   - Remote deployment: runs as a streamable-HTTP server (--http), not
//     just local stdio, so it can be hosted and linked in a gig / proposal
//
// No dependencies — Node.js standard library only. Node >= 18.
//   Local (Claude Desktop):  node server.mjs
//   Remote (hosted demo):    node server.mjs --http --port 3000
//   Smoke test:               node test.mjs

import { createServer } from "node:http";
import { appendFileSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const DATA_FILE = join(__dirname, "data.json");
const AUDIT_FILE = join(__dirname, "audit.log");

const data = JSON.parse(readFileSync(DATA_FILE, "utf8"));
const bookings = data.bookings;
const customers = data.customers;

const SERVER_INFO = { name: "northwind-stays-demo-mcp", version: "1.0.0" };
const PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];

function audit(tool, args, outcome) {
  try {
    appendFileSync(
      AUDIT_FILE,
      JSON.stringify({ at: new Date().toISOString(), tool, args, outcome }) + "\n"
    );
  } catch {
    // Audit logging must never break a tool call.
  }
}

function textResult(text) {
  return { content: [{ type: "text", text }] };
}

function errorResult(message) {
  return { content: [{ type: "text", text: `Error: ${message}` }], isError: true };
}

const TOOLS = [
  {
    name: "list_customers",
    description:
      "List customers of Northwind Stays (read-only). Optionally filter by city or tier.",
    inputSchema: {
      type: "object",
      properties: {
        city: { type: "string", description: "Filter by city, e.g. Stockholm" },
        limit: { type: "number", description: "Max customers to return (default 10)" },
        tier: { type: "string", description: "Filter by tier: regular or vip" },
      },
    },
  },
  {
    name: "search_bookings",
    description:
      "Search bookings (read-only). Filter by status, customer_id, or a check-in date.",
    inputSchema: {
      type: "object",
      properties: {
        check_in_from: { type: "string", description: "Earliest check-in, YYYY-MM-DD" },
        customer_id: { type: "string", description: "Customer id, e.g. cus_001" },
        status: {
          type: "string",
          description: "Booking status: confirmed, pending, completed, cancelled",
        },
      },
    },
  },
  {
    name: "get_booking",
    description: "Get one booking by id, with the customer attached (read-only).",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string", description: "Booking id, e.g. bk_101" } },
      required: ["id"],
    },
  },
  {
    name: "get_business_summary",
    description:
      "Summarise the business: booking counts by status and revenue from confirmed/completed bookings (read-only).",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "create_booking",
    description:
      "Create a booking. WRITE TOOL — requires human approval: the caller must pass confirm=true after a human has approved this exact booking. Without confirm=true it only previews the booking and refuses to write.",
    inputSchema: {
      type: "object",
      properties: {
        check_in: { type: "string", description: "Check-in date, YYYY-MM-DD" },
        check_out: { type: "string", description: "Check-out date, YYYY-MM-DD" },
        confirm: {
          type: "boolean",
          description: "Set true only after a human approved this exact booking",
        },
        customer_id: { type: "string", description: "Customer id, e.g. cus_001" },
        guests: { type: "number", description: "Number of guests" },
        room: { type: "string", description: "Room type" },
        total_sek: { type: "number", description: "Total price in SEK" },
      },
      required: ["customer_id", "check_in", "check_out", "room"],
    },
  },
];

function callTool(name, args = {}) {
  switch (name) {
    case "list_customers": {
      let rows = customers;
      if (args.city) rows = rows.filter((c) => c.city.toLowerCase() === String(args.city).toLowerCase());
      if (args.tier) rows = rows.filter((c) => c.tier === args.tier);
      rows = rows.slice(0, args.limit ?? 10);
      audit(name, args, `returned ${rows.length} customers`);
      return textResult(JSON.stringify(rows, null, 2));
    }
    case "search_bookings": {
      let rows = bookings;
      if (args.status) rows = rows.filter((b) => b.status === args.status);
      if (args.customer_id) rows = rows.filter((b) => b.customer_id === args.customer_id);
      if (args.check_in_from) rows = rows.filter((b) => b.check_in >= args.check_in_from);
      audit(name, args, `returned ${rows.length} bookings`);
      return textResult(JSON.stringify(rows, null, 2));
    }
    case "get_booking": {
      const booking = bookings.find((b) => b.id === args.id);
      if (!booking) {
        audit(name, args, "not found");
        return errorResult(`No booking with id ${args.id}`);
      }
      const customer = customers.find((c) => c.id === booking.customer_id);
      audit(name, args, "found");
      return textResult(JSON.stringify({ ...booking, customer }, null, 2));
    }
    case "get_business_summary": {
      const byStatus = {};
      let revenueSek = 0;
      for (const b of bookings) {
        byStatus[b.status] = (byStatus[b.status] ?? 0) + 1;
        if (b.status === "confirmed" || b.status === "completed") revenueSek += b.total_sek;
      }
      audit(name, args, "summary returned");
      return textResult(
        JSON.stringify(
          { business: data.business, total_bookings: bookings.length, total_customers: customers.length, by_status: byStatus, revenue_confirmed_and_completed_sek: revenueSek },
          null, 2
        )
      );
    }
    case "create_booking": {
      const customer = customers.find((c) => c.id === args.customer_id);
      if (!customer) {
        audit(name, args, "refused: unknown customer");
        return errorResult(`No customer with id ${args.customer_id}`);
      }
      const preview = {
        customer_id: args.customer_id,
        customer: customer.name,
        room: args.room,
        check_in: args.check_in,
        check_out: args.check_out,
        guests: args.guests ?? 2,
        total_sek: args.total_sek ?? null,
      };
      if (args.confirm !== true) {
        audit(name, args, "refused: awaiting human approval (confirm=true not passed)");
        return textResult(
          "WRITE BLOCKED — human approval required.\n" +
            "This booking was NOT created. A human must approve this exact booking first, " +
            "then call create_booking again with confirm=true.\n" +
            "Preview:\n" + JSON.stringify(preview, null, 2)
        );
      }
      const id = `bk_${Math.max(...bookings.map((b) => Number(b.id.slice(3)))) + 1}`;
      const created = { id, status: "confirmed", ...preview };
      delete created.customer;
      bookings.push(created);
      audit(name, args, `created ${id} after human approval`);
      return textResult(`Booking created (human-approved):\n${JSON.stringify({ ...created, customer: customer.name }, null, 2)}`);
    }
    default:
      audit(name, args, "unknown tool");
      return errorResult(`Unknown tool: ${name}`);
  }
}

function handleRequest(req) {
  if (!req || typeof req !== "object") return null;
  if (req.method?.startsWith("notifications/")) return null; // no reply
  const id = req.id ?? null;

  const result = (r) => ({ jsonrpc: "2.0", id, result: r });
  const error = (code, message) => ({ jsonrpc: "2.0", id, error: { code, message } });

  switch (req.method) {
    case "initialize": {
      const requested = req.params?.protocolVersion;
      return result({
        protocolVersion: PROTOCOL_VERSIONS.includes(requested) ? requested : PROTOCOL_VERSIONS[0],
        capabilities: { tools: {} },
        serverInfo: SERVER_INFO,
      });
    }
    case "ping":
      return result({});
    case "tools/list":
      return result({ tools: TOOLS });
    case "tools/call": {
      const name = req.params?.name;
      const args = req.params?.arguments ?? {};
      return result(callTool(name, args));
    }
    case "resources/list":
      return result({ resources: [] });
    case "prompts/list":
      return result({ prompts: [] });
    default:
      return error(-32601, `Method not found: ${req.method}`);
  }
}

// ---- stdio transport (Claude Desktop / MCP Inspector) ----
function runStdio() {
  let buffer = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    buffer += chunk;
    let idx;
    while ((idx = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (!line) continue;
      let req;
      try {
        req = JSON.parse(line);
      } catch {
        continue;
      }
      const res = handleRequest(req);
      if (res) process.stdout.write(JSON.stringify(res) + "\n");
    }
  });
}

// ---- streamable-HTTP transport (remote / hosted demo) ----
function runHttp(port) {
  const server = createServer((req, res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Mcp-Session-Id");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    if (req.method === "OPTIONS") return res.writeHead(204).end();
    if (req.method === "GET" && req.url === "/") {
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ server: SERVER_INFO.name, status: "ok", mcp_endpoint: "POST /mcp", tools: TOOLS.map((t) => t.name) }, null, 2));
    }
    if (req.method === "POST" && req.url === "/mcp") {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        let parsed;
        try {
          parsed = JSON.parse(body);
        } catch {
          res.writeHead(400, { "Content-Type": "application/json" });
          return res.end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }));
        }
        const response = handleRequest(parsed);
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end(JSON.stringify(response ?? { jsonrpc: "2.0", id: parsed.id ?? null, result: {} }));
      });
      return;
    }
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Use POST /mcp for MCP requests, GET / for status." }));
  });
  server.listen(port, () => {
    console.error(`${SERVER_INFO.name} v${SERVER_INFO.version} listening on http://localhost:${port} (POST /mcp)`);
  });
}

const args = process.argv.slice(2);
if (args.includes("--http")) {
  const portIdx = args.indexOf("--port");
  runHttp(portIdx >= 0 ? Number(args[portIdx + 1]) || 3000 : 3000);
} else {
  runStdio();
}
