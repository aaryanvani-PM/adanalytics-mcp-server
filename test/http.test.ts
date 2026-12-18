import { test } from "node:test";
import assert from "node:assert";
import type { AddressInfo } from "node:net";
import { createApp, parseApiKeys, type HttpConfig } from "../src/http.js";

async function withServer(config: Partial<HttpConfig>, fn: (base: string) => Promise<void>) {
  const app = createApp({
    apiKeys: new Set(["key-one", "key-two"]),
    rateLimitPerMin: 100,
    rateLimitPerIpPerMin: 100,
    unauthRateLimitPerMin: 100,
    maxSessions: 10,
    trustProxy: false,
    ...config,
  });
  const server = app.listen(0);
  try {
    const { port } = server.address() as AddressInfo;
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    server.close();
  }
}

const analytics = (base: string, key?: string) =>
  fetch(`${base}/analytics?format=json`, { headers: key ? { "x-api-key": key } : {} });

test("parseApiKeys: unset/blank means no valid keys (no default demo key)", () => {
  assert.strictEqual(parseApiKeys(undefined).size, 0);
  assert.strictEqual(parseApiKeys("").size, 0);
  assert.strictEqual(parseApiKeys("  , ").size, 0);
  assert.deepStrictEqual([...parseApiKeys(" a ,b ")], ["a", "b"]);
});

test("fail-closed: without API_KEYS, protected endpoints 503 but health works", async () => {
  await withServer({ apiKeys: parseApiKeys(undefined) }, async (base) => {
    const health = await fetch(`${base}/health`);
    assert.strictEqual(health.status, 200);
    assert.strictEqual((await health.json()).authConfigured, false);

    // Even the old public demo key must not work.
    for (const key of [undefined, "demo-key-change-me", "anything"]) {
      const res = await analytics(base, key);
      assert.strictEqual(res.status, 503);
      assert.match((await res.json()).error, /API_KEYS is not set/);
    }
    const mcp = await fetch(`${base}/mcp`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    assert.strictEqual(mcp.status, 503);
  });
});

test("valid key works, invalid key is 401", async () => {
  await withServer({}, async (base) => {
    assert.strictEqual((await analytics(base, "key-one")).status, 200);
    assert.strictEqual((await analytics(base, "wrong")).status, 401);
    assert.strictEqual((await analytics(base)).status, 401);
  });
});

test("per-IP limit applies across keys, in addition to per-key limit", async () => {
  await withServer({ rateLimitPerIpPerMin: 3, rateLimitPerMin: 100 }, async (base) => {
    // Alternate valid keys: per-key counters stay low, per-IP still trips.
    assert.strictEqual((await analytics(base, "key-one")).status, 200);
    assert.strictEqual((await analytics(base, "key-two")).status, 200);
    assert.strictEqual((await analytics(base, "key-one")).status, 200);
    const blocked = await analytics(base, "key-two");
    assert.strictEqual(blocked.status, 429);
    assert.strictEqual((await blocked.json()).scope, "ip");
  });
});

test("per-key limit still applies under the per-IP ceiling", async () => {
  await withServer({ rateLimitPerMin: 2, rateLimitPerIpPerMin: 100 }, async (base) => {
    assert.strictEqual((await analytics(base, "key-one")).status, 200);
    assert.strictEqual((await analytics(base, "key-one")).status, 200);
    const blocked = await analytics(base, "key-one");
    assert.strictEqual(blocked.status, 429);
    assert.strictEqual((await blocked.json()).scope, "api-key");
    assert.strictEqual((await analytics(base, "key-two")).status, 200);
  });
});

test("unauthenticated requests are throttled per IP", async () => {
  await withServer({ unauthRateLimitPerMin: 2 }, async (base) => {
    assert.strictEqual((await analytics(base, "wrong")).status, 401);
    assert.strictEqual((await analytics(base)).status, 401);
    const blocked = await analytics(base, "wrong");
    assert.strictEqual(blocked.status, 429);
    assert.strictEqual((await blocked.json()).scope, "unauthenticated");
  });
});
