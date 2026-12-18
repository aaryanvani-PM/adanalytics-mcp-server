// SYNTHETIC dataset. All publishers, campaigns and numbers are generated
// deterministically from a fixed seed for demo purposes. No real client data.

export interface DeliveryRow {
  date: string; // YYYY-MM-DD
  publisher: string;
  campaign: string;
  scheduledImpressions: number;
  impressions: number;
  fillRate: number; // 0-1
  viewability: number; // 0-1
  clicks: number;
  revenueUsd: number;
}

export const PUBLISHERS = [
  "Northwind News (synthetic)",
  "StreamPlay OTT (synthetic)",
  "CricketLive Hub (synthetic)",
  "Metro Daily (synthetic)",
  "KidsToons Video (synthetic)",
];

const CAMPAIGNS = ["Brand Awareness Q1", "Product Launch", "Festive Sale", "App Install Push"];

// Small deterministic PRNG (mulberry32) so demos/tests are reproducible.
export function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function isoDate(d: Date) { return d.toISOString().slice(0, 10); }

export function generateDataset(days = 30, endDate = new Date("2026-12-17T00:00:00Z")): DeliveryRow[] {
  const rand = mulberry32(42);
  const rows: DeliveryRow[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const date = new Date(endDate); date.setUTCDate(date.getUTCDate() - i);
    for (const publisher of PUBLISHERS) {
      for (const campaign of CAMPAIGNS) {
        if (rand() < 0.25) continue; // not every campaign runs everywhere daily
        const scheduled = Math.round(20000 + rand() * 180000);
        // One publisher chronically under-delivers so alerts are demonstrable.
        const deliveryRatio = publisher.startsWith("Metro")
          ? 0.45 + rand() * 0.25
          : 0.82 + rand() * 0.2;
        const impressions = Math.round(scheduled * deliveryRatio);
        const fillRate = Math.min(0.99, 0.55 + rand() * 0.42);
        const viewability = Math.min(0.98, 0.5 + rand() * 0.45);
        const ctr = 0.002 + rand() * 0.012;
        const ecpm = 1.2 + rand() * 6.5;
        rows.push({
          date: isoDate(date), publisher, campaign,
          scheduledImpressions: scheduled, impressions,
          fillRate: +fillRate.toFixed(4), viewability: +viewability.toFixed(4),
          clicks: Math.round(impressions * ctr),
          revenueUsd: +((impressions / 1000) * ecpm).toFixed(2),
        });
      }
    }
  }
  return rows;
}

export const METRICS: Record<string, { label: string; definition: string; caveats: string; unit: string }> = {
  impressions: { label: "Impressions", definition: "Ad impressions served and counted on render.", caveats: "Served is not viewable; pair with viewability for quality.", unit: "count" },
  fill_rate: { label: "Fill rate", definition: "Filled ad requests divided by total ad requests.", caveats: "High fill with low eCPM can hide yield loss; check floor settings.", unit: "ratio 0-1" },
  viewability: { label: "Viewability", definition: "Share of impressions meeting the viewable standard (>=50% pixels for >=1s display, >=2s video).", caveats: "Measurement coverage varies by placement; unmeasured impressions are excluded.", unit: "ratio 0-1" },
  ctr: { label: "CTR", definition: "Clicks divided by impressions.", caveats: "Sensitive to accidental clicks on small placements; not a brand-lift measure.", unit: "ratio 0-1" },
  ecpm: { label: "eCPM", definition: "Revenue per 1,000 impressions.", caveats: "Blended across demand partners; segment by partner before acting.", unit: "USD" },
  revenue: { label: "Revenue", definition: "Gross revenue attributed to delivered impressions.", caveats: "Synthetic demo data; real revenue needs reconciliation with billing.", unit: "USD" },
  delivery_ratio: { label: "Delivery ratio", definition: "Delivered impressions divided by scheduled impressions.", caveats: "Below 0.8 sustained over days signals under-delivery risk.", unit: "ratio 0-1" },
};
