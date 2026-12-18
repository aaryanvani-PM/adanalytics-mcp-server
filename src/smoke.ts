import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "./server.js";

const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
const client = new Client({ name: "smoke-test", version: "0.1.0" });
await Promise.all([createServer().connect(serverTransport), client.connect(clientTransport)]);

const tools = await client.listTools();
console.log("Tools:", tools.tools.map(t => t.name).join(", "));
for (const [name, args] of [
  ["list_metrics", {}],
  ["query_campaign_performance", { groupBy: "publisher" }],
  ["explain_metric", { metric: "fill_rate" }],
  ["get_delivery_alerts", {}],
] as const) {
  const res: any = await client.callTool({ name, arguments: args });
  console.log(`\n== ${name} ==\n`, res.content[0].text.slice(0, 600));
}
await client.close();
