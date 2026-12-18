import { test } from "node:test";
import assert from "node:assert";
import { generateDataset } from "../src/data.js";
import { AuditLog, RateLimiter, explainMetric, getDeliveryAlerts, listMetrics, queryCampaignPerformance } from "../src/analytics.js";

const rows = generateDataset();

test("dataset is deterministic and non-empty", () => {
  assert.ok(rows.length > 100);
  assert.deepStrictEqual(generateDataset(), rows);
});

test("list_metrics and explain_metric", () => {
  assert.ok(listMetrics().metrics.some(m => m.id === "fill_rate"));
  assert.match(explainMetric("ecpm").definition, /1,000/);
  assert.throws(() => explainMetric("nope"), /Unknown metric/);
});

test("query aggregates and validates dates", () => {
  const r = queryCampaignPerformance(rows, { groupBy: "publisher" });
  assert.ok(r.results.length >= 4);
  for (const row of r.results) {
    assert.ok(row.impressions > 0);
    assert.ok(row.fillRate > 0 && row.fillRate <= 1);
    assert.ok(Math.abs(row.ctr - row.clicks / row.impressions) < 0.001);
  }
  const total = r.results.reduce((s, x) => s + x.impressions, 0);
  assert.strictEqual(total, rows.reduce((s, x) => s + x.impressions, 0));
  assert.throws(() => queryCampaignPerformance(rows, { startDate: "17-12-2026" }), /YYYY-MM-DD/);
  assert.throws(() => queryCampaignPerformance(rows, { startDate: "2026-12-10", endDate: "2026-12-01" }), /startDate/);
  const filtered = queryCampaignPerformance(rows, { publisher: "metro", groupBy: "campaign" });
  assert.ok(filtered.rowsMatched > 0 && filtered.rowsMatched < rows.length);
});

test("delivery alerts flag the chronic under-deliverer", () => {
  const { alerts } = getDeliveryAlerts(rows, 0.8, 3);
  assert.ok(alerts.some(a => a.publisher.startsWith("Metro")));
  assert.throws(() => getDeliveryAlerts(rows, 1.5), /threshold/);
});

test("rate limiter enforces fixed window", () => {
  const rl = new RateLimiter(3, 1000);
  assert.ok(rl.check("k", 0).allowed);
  assert.ok(rl.check("k", 10).allowed);
  assert.ok(rl.check("k", 20).allowed);
  assert.ok(!rl.check("k", 30).allowed);
  assert.ok(rl.check("other", 30).allowed);
  assert.ok(rl.check("k", 1001).allowed); // window reset
});

test("audit log summary computes error rate and p95", () => {
  const log = new AuditLog();
  for (let i = 1; i <= 20; i++) log.record({ ts: "", tool: "t", argsHash: "x", latencyMs: i, rowsReturned: 1, ok: i !== 20 });
  const s = log.summary()["t"];
  assert.strictEqual(s.calls, 20);
  assert.strictEqual(s.errorRate, 0.05);
  assert.ok(s.p95LatencyMs >= 19);
});
