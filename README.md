# demo-mcp-server

Demo MCP server — Northwind Stays bookings.

- Read-only by default: list_customers, search_bookings, get_booking, get_business_summary
- Human approval for writes: create_booking needs confirm=true
- Audit logging to audit.log
- No dependencies, Node.js 18+

Run:
```
node test.mjs
node server.mjs --http --port 3000
```

Status: GET /
MCP endpoint: POST /mcp
