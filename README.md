# AdAnalytics MCP Server (Prototype)

A prototype [Model Context Protocol](https://modelcontextprotocol.io) server that exposes governed advertising analytics to LLM agents. Built with TypeScript and the official MCP SDK, over stdio and streamable HTTP.

**Honesty note:** all data is synthetic and generated deterministically from a fixed seed (publishers and campaigns are fictional and labelled as such). This is a prototype for demonstrating API/MCP product thinking - not a production system, no real clients or usage figures.

## Tools
- `list_metrics` - metrics with definitions, units, caveats.
- `query_campaign_performance` - impressions, delivery ratio, fill rate, viewability, CTR, eCPM, revenue; group by date/publisher/campaign; date-range and substring filters.
- `explain_metric` - definition + caveats for one metric.
- `get_delivery_alerts` - publishers under-delivering vs schedule.

Plus a resource (`adanalytics://metrics/definitions`) and a prompt template (`weekly_performance_review`).

## Governance features
- API-key auth on HTTP (`x-api-key` header), keys via `API_KEYS` env (comma-separated).
- Per-key fixed-window rate limiting (`RATE_LIMIT_PER_MIN`, default 60), `x-ratelimit-remaining` header, HTTP 429.
- Audit log of every tool call: timestamp, tool, SHA-256 hash of args (never raw args), latency, rows returned, ok/error.
- Usage analytics at `GET /analytics` (HTML) or `/analytics?format=json`: calls per tool, error rate, p95 latency, recent audit entries. Auth required.

## Run locally
```bash
npm install
npm test          # 6 unit tests
npm run smoke     # in-process MCP client calls all 4 tools
npm start         # stdio transport (for Claude Desktop / Cursor)
npm run start:http  # HTTP on :3000 (POST /mcp, GET /analytics, GET /health)
```

## Claude Desktop / Cursor config (stdio)
```json
{
  "mcpServers": {
    "adanalytics": {
      "command": "npx",
      "args": ["tsx", "/absolute/path/to/adanalytics-mcp-server/src/index.ts"]
    }
  }
}
```

## HTTP client example
```bash
API_KEYS=my-secret-key npm run start:http
curl -X POST localhost:3000/mcp \
  -H "x-api-key: my-secret-key" \
  -H "content-type: application/json" \
  -H "accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"curl","version":"0"}}}'
```

## Deploy (your own account required)
Not deployed anywhere by default. To host the HTTP endpoint:
- **Render:** New Web Service from this repo, runtime Docker (uses included `Dockerfile`), set env `API_KEYS` to a real secret. Render injects `PORT`.
- **Fly.io:** `fly launch` (detects Dockerfile), `fly secrets set API_KEYS=...`, `fly deploy`.
- **Railway:** New project from repo, Dockerfile build, set `API_KEYS`.
Change the default demo key before any deployment. For a public demo, issue a separate read-only demo key with a low rate limit.

## Product decisions worth discussing
- Metric definitions and caveats are first-class tools, so agents cite definitions instead of hallucinating them.
- Audit log stores args hashes, not raw arguments - accountability without data leakage.
- Read-only by design; write operations would need per-tool scopes and approval flows (roadmap: OAuth, per-tool scopes, real data connectors, alert subscriptions).
