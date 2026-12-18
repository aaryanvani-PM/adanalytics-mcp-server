import { createHash } from "node:crypto";
import { DeliveryRow, METRICS } from "./data.js";

export interface AuditEntry {
  ts: string; tool: string; argsHash: string; latencyMs: number;
  rowsReturned: number; ok: boolean; error?: string; apiKeyId?: string;
}

export class AuditLog {
  entries: AuditEntry[] = [];
  record(e: AuditEntry) { this.entries.push(e); if (this.entries.length > 5000) this.entries.shift(); }
  summary() {
    const byTool: Record<string, { calls: number; errors: number; latencies: number[] }> = {};
    for (const e of this.entries) {
      byTool[e.tool] ??= { calls: 0, errors: 0, latencies: [] };
      byTool[e.tool].calls++; if (!e.ok) byTool[e.tool].errors++;
      byTool[e.tool].latencies.push(e.latencyMs);
    }
    const p95 = (xs: number[]) => xs.length ? [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(0.95 * xs.length))] : 0;
    return Object.fromEntries(Object.entries(byTool).map(([tool, s]) => [tool, {
      calls: s.calls, errors: s.errors,
      errorRate: s.calls ? +(s.errors / s.calls).toFixed(4) : 0,
      p95LatencyMs: +p95(s.latencies).toFixed(2),
    }]));
  }
}

export function hashArgs(args: unknown) {
  return createHash("sha256").update(JSON.stringify(args ?? {})).digest("hex").slice(0, 16);
}

// Fixed-window per-key rate limiter.
export class RateLimiter {
  private hits = new Map<string, { windowStart: number; count: number }>();
  constructor(private limit = 60, private windowMs = 60_000) {}
  check(key: string, now = Date.now()): { allowed: boolean; remaining: number; resetMs: number } {
    // Bound memory: an attacker rotating keys/IPs must not grow this map
    // without limit. Prune expired windows once it gets large.
    if (this.hits.size > 10_000) {
      for (const [k, v] of this.hits) if (now - v.windowStart >= this.windowMs) this.hits.delete(k);
    }
    const cur = this.hits.get(key);
    if (!cur || now - cur.windowStart >= this.windowMs) {
      this.hits.set(key, { windowStart: now, count: 1 });
      return { allowed: true, remaining: this.limit - 1, resetMs: this.windowMs };
    }
    if (cur.count >= this.limit) return { allowed: false, remaining: 0, resetMs: this.windowMs - (now - cur.windowStart) };
    cur.count++;
    return { allowed: true, remaining: this.limit - cur.count, resetMs: this.windowMs - (now - cur.windowStart) };
  }
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function listMetrics() {
  return { syntheticData: true, metrics: Object.entries(METRICS).map(([id, m]) => ({ id, ...m })) };
}

export function explainMetric(metric: string) {
  const m = METRICS[metric];
  if (!m) throw new Error(`Unknown metric "${metric}". Known: ${Object.keys(METRICS).join(", ")}`);
  return { id: metric, ...m, syntheticData: true };
}

export interface QueryArgs { startDate?: string; endDate?: string; publisher?: string; campaign?: string; groupBy?: "date" | "publisher" | "campaign" }

export function queryCampaignPerformance(rows: DeliveryRow[], args: QueryArgs) {
  const { startDate, endDate, publisher, campaign, groupBy = "publisher" } = args;
  for (const [name, v] of [["startDate", startDate], ["endDate", endDate]] as const) {
    if (v !== undefined && !DATE_RE.test(v)) throw new Error(`${name} must be YYYY-MM-DD`);
  }
  if (startDate && endDate && startDate > endDate) throw new Error("startDate must be <= endDate");
  const filtered = rows.filter(r =>
    (!startDate || r.date >= startDate) && (!endDate || r.date <= endDate) &&
    (!publisher || r.publisher.toLowerCase().includes(publisher.toLowerCase())) &&
    (!campaign || r.campaign.toLowerCase().includes(campaign.toLowerCase())));
  const groups = new Map<string, DeliveryRow[]>();
  for (const r of filtered) {
    const key = groupBy === "date" ? r.date : groupBy === "campaign" ? r.campaign : r.publisher;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  const results = [...groups.entries()].map(([key, rs]) => {
    const impressions = rs.reduce((s, r) => s + r.impressions, 0);
    const scheduled = rs.reduce((s, r) => s + r.scheduledImpressions, 0);
    const clicks = rs.reduce((s, r) => s + r.clicks, 0);
    const revenue = rs.reduce((s, r) => s + r.revenueUsd, 0);
    const wAvg = (f: (r: DeliveryRow) => number) => impressions ? rs.reduce((s, r) => s + f(r) * r.impressions, 0) / impressions : 0;
    return {
      [groupBy]: key, impressions, scheduledImpressions: scheduled,
      deliveryRatio: scheduled ? +(impressions / scheduled).toFixed(4) : 0,
      fillRate: +wAvg(r => r.fillRate).toFixed(4),
      viewability: +wAvg(r => r.viewability).toFixed(4),
      clicks, ctr: impressions ? +(clicks / impressions).toFixed(5) : 0,
      revenueUsd: +revenue.toFixed(2),
      ecpmUsd: impressions ? +((revenue / impressions) * 1000).toFixed(2) : 0,
    };
  }).sort((a, b) => b.impressions - a.impressions);
  return { syntheticData: true, groupBy, rowsMatched: filtered.length, results };
}

export function getDeliveryAlerts(rows: DeliveryRow[], threshold = 0.8, minDays = 3) {
  if (threshold <= 0 || threshold > 1) throw new Error("threshold must be in (0, 1]");
  const byPublisherDay = new Map<string, { publisher: string; date: string; imp: number; sched: number }>();
  for (const r of rows) {
    const k = `${r.publisher}|${r.date}`;
    const cur = byPublisherDay.get(k) ?? { publisher: r.publisher, date: r.date, imp: 0, sched: 0 };
    cur.imp += r.impressions; cur.sched += r.scheduledImpressions; byPublisherDay.set(k, cur);
  }
  const badDays = new Map<string, { date: string; deliveryRatio: number }[]>();
  for (const v of byPublisherDay.values()) {
    const ratio = v.sched ? v.imp / v.sched : 1;
    if (ratio < threshold) badDays.set(v.publisher, [...(badDays.get(v.publisher) ?? []), { date: v.date, deliveryRatio: +ratio.toFixed(4) }]);
  }
  const alerts = [...badDays.entries()]
    .filter(([, days]) => days.length >= minDays)
    .map(([publisher, days]) => ({
      publisher, threshold, underDeliveryDays: days.length,
      worstDay: days.reduce((a, b) => (b.deliveryRatio < a.deliveryRatio ? b : a)),
      recommendation: "Check floor prices, demand partner latency, and scheduling caps; consider make-good inventory.",
    }));
  return { syntheticData: true, alerts };
}
