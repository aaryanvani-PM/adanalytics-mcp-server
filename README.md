# AdAnalytics MCP Server (Prototype)

A prototype [Model Context Protocol](https://modelcontextprotocol.io) server that exposes governed advertising analytics to LLM agents. Built with TypeScript and the official MCP SDK, over stdio and streamable HTTP.

**Honesty note:** all data is synthetic and generated deterministically from a fixed seed (publishers and campaigns are fictional and labelled as such), frozen at 2026-12-17 — "last 7 days" means the last 7 days of that synthetic dataset, not the real calendar. This is a prototype for demonstrating API/MCP product thinking — not a production system, not hosted anywhere by default, no real clients or usage figures.

## Tools
- `list_metrics` - metrics with definitions, units, caveats.
- `query_campaign_performance` - impressions, delivery ratio, fill rate, viewability, CTR, eCPM, revenue; group by date/publisher/campaign; date-range and substring filters.
- `explain_metric` - definition + caveats for one metric.
- `get_delivery_alerts` - publishers under-delivering vs schedule.

Plus a resource (`adanalytics://metrics/definitions`) and a prompt template (`weekly_performance_review`).

## Governance features
- API-key auth on HTTP (`x-api-key` header), keys via `API_KEYS` env (comma-separated), compared in constant time.
- **Fail-closed:** there is no default/demo key in code. If `API_KEYS` is unset or blank, `/mcp` and `/analytics` return HTTP 503 with an explanatory error and only `GET /health` responds (it reveals no data, just `authConfigured: false`). A public default key in a public repo would not be a secret.
- Rate limiting, all fixed-window per minute with HTTP 429 + `retry-after`: per API key (`RATE_LIMIT_PER_MIN`, default 60), per client IP across all keys (`RATE_LIMIT_PER_IP_PER_MIN`, default 120), and a stricter per-IP cap on unauthenticated requests (`UNAUTH_RATE_LIMIT_PER_MIN`, default 30) so key-guessing and unauthenticated floods are throttled too. `x-ratelimit-remaining` / `x-ratelimit-ip-remaining` headers report headroom.
- Bounded abuse surface: max concurrent MCP sessions (`MAX_SESSIONS`, default 100), 256 KB request-body cap, in-memory audit log capped at 5,000 entries, rate-limiter state pruned so rotating keys/IPs cannot grow memory without limit.
- Audit log of every tool call: timestamp, tool, SHA-256 hash of args (never raw args), latency, rows returned, ok/error.
- Usage analytics at `GET /analytics` (HTML) or `/analytics?format=json`: calls per tool, error rate, p95 latency, recent audit entries. Auth required.

### Security & spend/abuse caps (read before hosting)
- This server makes **no upstream LLM or paid-API calls**, so there is no per-request token spend to cap. The cost risk of hosting it is compute/bandwidth abuse, bounded by the rate limits, session cap, and body cap above — plus whatever your host charges. Set a billing alert / spend cap with your hosting provider; app-level limits are not a billing guarantee.
- For a public demo, issue a **separate low-limit demo key** (its own `API_KEYS` entry is not enough — limits are global per key, so run a separate instance with a low `RATE_LIMIT_PER_MIN` if you need per-key tiers), and rotate/revoke it by changing `API_KEYS` and restarting.
- `TRUST_PROXY=1` makes per-IP limits use `X-Forwarded-For`. Enable it **only** behind a proxy you control that overwrites that header (e.g. Render/Fly/Railway ingress); otherwise clients can spoof it to evade per-IP limits. Behind a shared NAT/proxy, per-IP limits are shared by everyone behind it — raise `RATE_LIMIT_PER_IP_PER_MIN` accordingly.
- Known prototype limits: audit log and rate-limit state are in-memory (lost on restart, not shared across replicas — use a shared store such as Redis before scaling out); any valid key can see aggregate `/analytics` (single-tenant assumption — do not issue keys to parties who must not see each other's usage); API keys are bearer secrets with no per-tool scopes or expiry (OAuth + scopes are roadmap, not implemented).

## Run locally
```bash
npm install
npm test          # 12 unit tests (incl. fail-closed auth + per-IP/unauth throttling)
npm run typecheck # tsc --noEmit
npm run smoke     # in-process MCP client calls all 4 tools
npm start         # stdio transport (for Claude Desktop / Cursor)
API_KEYS=choose-a-real-secret npm run start:http  # HTTP on :3000; without API_KEYS it starts fail-closed (health only)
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
There is no default key to change: if you forget `API_KEYS`, the deployment fails closed (503 on protected endpoints, `/health` still up) instead of silently accepting a public demo key. For a public demo, issue a separate demo key on a low-limit instance and set a hosting spend alert (see Security & spend/abuse caps above). Hosting requires your own Render/Fly/Railway account — none is configured in this repo.

## Product decisions worth discussing
- Metric definitions and caveats are first-class tools, so agents cite definitions instead of hallucinating them.
- Audit log stores args hashes, not raw arguments - accountability without data leakage.
- Read-only by design; write operations would need per-tool scopes and approval flows (roadmap: OAuth, per-tool scopes, real data connectors, alert subscriptions).

## License
MIT — see [LICENSE](LICENSE).
