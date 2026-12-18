import express from "express";
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { pathToFileURL } from "node:url";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { auditLog, createServer } from "./server.js";
import { RateLimiter } from "./analytics.js";

export interface HttpConfig {
  apiKeys: Set<string>;
  /** Max authenticated requests per API key per minute. */
  rateLimitPerMin: number;
  /** Max requests per client IP per minute, across all keys (and no key). */
  rateLimitPerIpPerMin: number;
  /** Stricter cap for requests with a missing/invalid key, per IP per minute. */
  unauthRateLimitPerMin: number;
  maxSessions: number;
  trustProxy: boolean;
}

function positiveInt(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

/**
 * Parse API_KEYS. Fail closed: unset/blank means NO keys are valid.
 * There is deliberately no default/demo key in code — a public default
 * key in a public repo is not a secret.
 */
export function parseApiKeys(raw: string | undefined): Set<string> {
  return new Set((raw ?? "").split(",").map((s) => s.trim()).filter(Boolean));
}

export function configFromEnv(env: NodeJS.ProcessEnv = process.env): HttpConfig {
  return {
    apiKeys: parseApiKeys(env.API_KEYS),
    rateLimitPerMin: positiveInt(env.RATE_LIMIT_PER_MIN, 60),
    rateLimitPerIpPerMin: positiveInt(env.RATE_LIMIT_PER_IP_PER_MIN, 120),
    unauthRateLimitPerMin: positiveInt(env.UNAUTH_RATE_LIMIT_PER_MIN, 30),
    maxSessions: positiveInt(env.MAX_SESSIONS, 100),
    // Only enable behind a proxy you control that sets X-Forwarded-For;
    // otherwise clients can spoof it and evade per-IP limits.
    trustProxy: env.TRUST_PROXY === "1" || env.TRUST_PROXY === "true",
  };
}

function keyMatches(candidate: string, validKeys: Set<string>): boolean {
  if (!candidate || validKeys.size === 0) return false;
  const digest = (s: string) => createHash("sha256").update(s).digest();
  const candidateDigest = digest(candidate);
  let matched = false;
  for (const key of validKeys) {
    // Compare every key (no early exit) with a constant-time compare.
    if (timingSafeEqual(candidateDigest, digest(key))) matched = true;
  }
  return matched;
}

export function createApp(config: HttpConfig) {
  const keyLimiter = new RateLimiter(config.rateLimitPerMin, 60_000);
  const ipLimiter = new RateLimiter(config.rateLimitPerIpPerMin, 60_000);
  const unauthLimiter = new RateLimiter(config.unauthRateLimitPerMin, 60_000);
  const transports: Record<string, StreamableHTTPServerTransport> = {};

  const app = express();
  if (config.trustProxy) app.set("trust proxy", 1);
  app.disable("x-powered-by");
  app.use(express.json({ limit: "256kb" }));

  const clientIp = (req: express.Request) => req.ip || req.socket.remoteAddress || "unknown";

  function tooMany(res: express.Response, scope: string, resetMs: number) {
    res.setHeader("retry-after", String(Math.max(1, Math.ceil(resetMs / 1000))));
    return res.status(429).json({ error: "Rate limit exceeded", scope, retryAfterMs: resetMs });
  }

  // Order matters: per-IP first (bounds total abuse from one source,
  // authenticated or not), then auth, then per-key.
  function auth(req: express.Request, res: express.Response, next: express.NextFunction) {
    const ipCheck = ipLimiter.check(`ip:${clientIp(req)}`);
    res.setHeader("x-ratelimit-ip-remaining", String(ipCheck.remaining));
    if (!ipCheck.allowed) return tooMany(res, "ip", ipCheck.resetMs);

    if (config.apiKeys.size === 0) {
      // Fail closed: health stays up so operators can diagnose, but no
      // protected endpoint is reachable until API_KEYS is configured.
      const unauthCheck = unauthLimiter.check(`unauth:${clientIp(req)}`);
      if (!unauthCheck.allowed) return tooMany(res, "unauthenticated", unauthCheck.resetMs);
      return res.status(503).json({
        error: "Server misconfigured: API_KEYS is not set, so protected endpoints are disabled (fail-closed). Set API_KEYS to one or more comma-separated secret keys and restart.",
      });
    }

    const key = req.header("x-api-key") || "";
    if (!keyMatches(key, config.apiKeys)) {
      const unauthCheck = unauthLimiter.check(`unauth:${clientIp(req)}`);
      if (!unauthCheck.allowed) return tooMany(res, "unauthenticated", unauthCheck.resetMs);
      return res.status(401).json({ error: "Missing or invalid x-api-key header" });
    }

    const keyCheck = keyLimiter.check(`key:${createHash("sha256").update(key).digest("hex").slice(0, 16)}`);
    res.setHeader("x-ratelimit-remaining", String(keyCheck.remaining));
    if (!keyCheck.allowed) return tooMany(res, "api-key", keyCheck.resetMs);
    next();
  }

  app.post("/mcp", auth, async (req, res) => {
    const sessionId = req.header("mcp-session-id");
    try {
      let transport: StreamableHTTPServerTransport;
      if (sessionId && transports[sessionId]) {
        transport = transports[sessionId];
      } else if (!sessionId && isInitializeRequest(req.body)) {
        if (Object.keys(transports).length >= config.maxSessions) {
          return res.status(503).json({ error: "Too many active sessions; try again later" });
        }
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

  // Health is the only unauthenticated endpoint, and it reveals no data.
  app.get("/health", (_req, res) =>
    res.json({ ok: true, syntheticData: true, authConfigured: config.apiKeys.size > 0 }));

  // Usage analytics: calls per tool, error rate, p95 latency + recent audit entries.
  // Note: any valid key can see aggregate analytics (single-tenant prototype);
  // do not issue keys to parties who should not see each other's usage.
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

  return app;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const config = configFromEnv();
  if (config.apiKeys.size === 0) {
    console.error("WARNING: API_KEYS is not set. Starting fail-closed: only GET /health will respond; /mcp and /analytics return 503 until API_KEYS is configured.");
  }
  const port = Number(process.env.PORT || 3000);
  createApp(config).listen(port, () =>
    console.error(`adanalytics-mcp-server HTTP on :${port} (POST /mcp, GET /analytics, synthetic data)`));
}
