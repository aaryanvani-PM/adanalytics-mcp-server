import express from "express";
import { randomUUID } from "node:crypto";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { auditLog, createServer } from "./server.js";
import { RateLimiter } from "./analytics.js";

// API keys: comma-separated in API_KEYS env. Default is a public demo key for
// local evaluation only - set real keys before any deployment.
const API_KEYS = new Set((process.env.API_KEYS || "demo-key-change-me").split(",").map(s => s.trim()).filter(Boolean));
const limiter = new RateLimiter(Number(process.env.RATE_LIMIT_PER_MIN || 60), 60_000);
const app = express();
app.use(express.json({ limit: "1mb" }));

function auth(req: express.Request, res: express.Response, next: express.NextFunction) {
  const key = req.header("x-api-key") || "";
  if (!API_KEYS.has(key)) return res.status(401).json({ error: "Missing or invalid x-api-key header" });
  const check = limiter.check(key);
  res.setHeader("x-ratelimit-remaining", String(check.remaining));
  if (!check.allowed) return res.status(429).json({ error: "Rate limit exceeded", retryAfterMs: check.resetMs });
  (req as any).apiKeyId = key.slice(0, 4) + "***";
  next();
}

const transports: Record<string, StreamableHTTPServerTransport> = {};

app.post("/mcp", auth, async (req, res) => {
  const sessionId = req.header("mcp-session-id");
  try {
    let transport: StreamableHTTPServerTransport;
    if (sessionId && transports[sessionId]) {
      transport = transports[sessionId];
    } else if (!sessionId && isInitializeRequest(req.body)) {
      transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: (id) => { transports[id] = transport; },
      });
      transport.onclose = () => { if (transport.sessionId) delete transports[transport.sessionId]; };
      await createServer().connect(transport);
    } else {
      return res.status(400).json({ jsonrpc: "2.0", error: { code: -32000, message: "No valid session; send initialize first" }, id: null });
    }
    await transport.handleRequest(req, res, req.body);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) res.status(500).json({ error: "Internal server error" });
  }
});

const sessionHandler = async (req: express.Request, res: express.Response) => {
  const sessionId = req.header("mcp-session-id");
  if (!sessionId || !transports[sessionId]) return res.status(400).send("Invalid or missing session id");
  await transports[sessionId].handleRequest(req, res);
};
app.get("/mcp", auth, sessionHandler);
app.delete("/mcp", auth, sessionHandler);

app.get("/health", (_req, res) => res.json({ ok: true, syntheticData: true }));

// Usage analytics: calls per tool, error rate, p95 latency + recent audit entries.
app.get("/analytics", auth, (_req, res) => {
  if ((_req.query.format as string) === "json") {
    return res.json({ summary: auditLog.summary(), recent: auditLog.entries.slice(-50) });
  }
  const rows = Object.entries(auditLog.summary())
    .map(([tool, s]) => `<tr><td>${tool}</td><td>${s.calls}</td><td>${(s.errorRate * 100).toFixed(1)}%</td><td>${s.p95LatencyMs} ms</td></tr>`).join("");
  res.type("html").send(`<!doctype html><title>AdAnalytics MCP usage</title>
<h1>AdAnalytics MCP Server - usage analytics</h1>
<p>Prototype on <strong>synthetic demo data</strong>. Audit log holds tool, args hash, latency, rows returned - never raw arguments.</p>
<table border="1" cellpadding="6"><tr><th>Tool</th><th>Calls</th><th>Error rate</th><th>p95 latency</th></tr>${rows || '<tr><td colspan="4">No calls yet</td></tr>'}</table>
<p>JSON: <code>/analytics?format=json</code> (x-api-key header required)</p>`);
});

const port = Number(process.env.PORT || 3000);
app.listen(port, () => console.error(`adanalytics-mcp-server HTTP on :${port} (POST /mcp, GET /analytics, synthetic data)`));
