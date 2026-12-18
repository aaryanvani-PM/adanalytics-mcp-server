import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { generateDataset, METRICS } from "./data.js";
import { AuditLog, explainMetric, getDeliveryAlerts, hashArgs, listMetrics, queryCampaignPerformance } from "./analytics.js";

export const rows = generateDataset();
export const auditLog = new AuditLog();

function audited<T>(tool: string, args: unknown, fn: () => T, countRows: (r: T) => number) {
  const start = performance.now();
  try {
    const result = fn();
    auditLog.record({ ts: new Date().toISOString(), tool, argsHash: hashArgs(args), latencyMs: +(performance.now() - start).toFixed(2), rowsReturned: countRows(result), ok: true });
    return { content: [{ type: "text" as const, text: JSON.stringify(result, null, 2) }] };
  } catch (e) {
    auditLog.record({ ts: new Date().toISOString(), tool, argsHash: hashArgs(args), latencyMs: +(performance.now() - start).toFixed(2), rowsReturned: 0, ok: false, error: String(e) });
    return { isError: true, content: [{ type: "text" as const, text: `Error: ${(e as Error).message}` }] };
  }
}

export function createServer() {
  const server = new McpServer({ name: "adanalytics-mcp-server", version: "0.1.0" });

  server.registerTool("list_metrics", {
    title: "List metrics",
    description: "List advertising analytics metrics available on this synthetic demo dataset, with definitions and caveats.",
    inputSchema: {},
  }, async () => audited("list_metrics", {}, () => listMetrics(), r => r.metrics.length));

  server.registerTool("query_campaign_performance", {
    title: "Query campaign performance",
    description: "Aggregate synthetic campaign delivery (impressions, fill rate, viewability, CTR, eCPM, revenue, delivery ratio) by date, publisher, or campaign. Optional date range and publisher/campaign substring filters.",
    inputSchema: {
      startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("YYYY-MM-DD"),
      endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("YYYY-MM-DD"),
      publisher: z.string().optional().describe("Publisher name substring"),
      campaign: z.string().optional().describe("Campaign name substring"),
      groupBy: z.enum(["date", "publisher", "campaign"]).optional(),
    },
  }, async (args) => audited("query_campaign_performance", args, () => queryCampaignPerformance(rows, args), r => r.results.length));

  server.registerTool("explain_metric", {
    title: "Explain metric",
    description: "Definition, unit, and caveats for one metric id (see list_metrics).",
    inputSchema: { metric: z.string().describe("Metric id, e.g. fill_rate") },
  }, async ({ metric }) => audited("explain_metric", { metric }, () => explainMetric(metric), () => 1));

  server.registerTool("get_delivery_alerts", {
    title: "Get delivery alerts",
    description: "Publishers under-delivering vs schedule (delivery ratio below threshold on at least minDays days) in the synthetic dataset.",
    inputSchema: {
      threshold: z.number().min(0.01).max(1).optional().describe("Default 0.8"),
      minDays: z.number().int().min(1).max(30).optional().describe("Default 3"),
    },
  }, async ({ threshold, minDays }) => audited("get_delivery_alerts", { threshold, minDays }, () => getDeliveryAlerts(rows, threshold, minDays), r => r.alerts.length));

  server.registerResource("metric-definitions", "adanalytics://metrics/definitions", {
    title: "Metric definitions", description: "Definitions and caveats for all metrics (synthetic demo).", mimeType: "text/markdown",
  }, async (uri) => ({
    contents: [{
      uri: uri.href, mimeType: "text/markdown",
      text: "# Metric definitions (synthetic demo data)\n\n" + Object.entries(METRICS)
        .map(([id, m]) => `## ${m.label} (\`${id}\`, ${m.unit})\n${m.definition}\n\nCaveats: ${m.caveats}`).join("\n\n"),
    }],
  }));

  server.registerPrompt("weekly_performance_review", {
    title: "Weekly performance review",
    description: "Prompt template for a weekly advertising performance review using these tools.",
    argsSchema: { publisher: z.string().optional().describe("Optional publisher focus") },
  }, ({ publisher }) => ({
    messages: [{
      role: "user" as const,
      content: {
        type: "text" as const,
        text: `Prepare a weekly performance review${publisher ? ` for ${publisher}` : ""} using the AdAnalytics tools. Query the last 7 days grouped by publisher and by date, check delivery alerts, explain any metric you cite, and flag data caveats. Note: the dataset is synthetic demo data.`,
      },
    }],
  }));

  return server;
}
