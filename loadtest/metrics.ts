// A tiny Prometheus exporter (text format 0.0.4), so the load generator needs
// no extra dependencies. Counters, gauges and histograms with labels.

type Labels = Record<string, string>;

const key = (labels: Labels) =>
  Object.keys(labels)
    .sort()
    .map((k) => `${k}="${String(labels[k]).replace(/["\\\n]/g, "_")}"`)
    .join(",");

const fmt = (name: string, labels: string, value: number) =>
  `${name}${labels ? `{${labels}}` : ""} ${Number.isFinite(value) ? value : 0}`;

interface Metric {
  render(): string;
}

const registry: Metric[] = [];

export class Counter implements Metric {
  private values = new Map<string, number>();
  constructor(private name: string, private help: string) {
    registry.push(this);
  }
  inc(labels: Labels = {}, by = 1) {
    const k = key(labels);
    this.values.set(k, (this.values.get(k) ?? 0) + by);
  }
  render() {
    const lines = [`# HELP ${this.name} ${this.help}`, `# TYPE ${this.name} counter`];
    for (const [k, v] of this.values) lines.push(fmt(this.name, k, v));
    return lines.join("\n");
  }
}

export class Gauge implements Metric {
  private values = new Map<string, number>();
  constructor(private name: string, private help: string) {
    registry.push(this);
  }
  set(value: number, labels: Labels = {}) {
    this.values.set(key(labels), value);
  }
  inc(labels: Labels = {}, by = 1) {
    const k = key(labels);
    this.values.set(k, (this.values.get(k) ?? 0) + by);
  }
  dec(labels: Labels = {}, by = 1) {
    this.inc(labels, -by);
  }
  render() {
    const lines = [`# HELP ${this.name} ${this.help}`, `# TYPE ${this.name} gauge`];
    for (const [k, v] of this.values) lines.push(fmt(this.name, k, v));
    return lines.join("\n");
  }
}

/** Default buckets in seconds, tuned for a game: 0.5 ms .. 10 s. */
export const LATENCY_BUCKETS = [
  0.0005, 0.001, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.075, 0.1, 0.15, 0.25,
  0.5, 1, 2.5, 5, 10,
];

export class Histogram implements Metric {
  private series = new Map<
    string,
    { counts: number[]; sum: number; count: number; samples: number[] }
  >();
  constructor(
    private name: string,
    private help: string,
    private buckets = LATENCY_BUCKETS,
    /** Raw samples kept per series for the end-of-run percentile summary. */
    private keepSamples = 50_000,
  ) {
    registry.push(this);
  }
  observe(value: number, labels: Labels = {}) {
    const k = key(labels);
    let s = this.series.get(k);
    if (!s) {
      s = { counts: this.buckets.map(() => 0), sum: 0, count: 0, samples: [] };
      this.series.set(k, s);
    }
    for (let i = 0; i < this.buckets.length; i++) {
      if (value <= this.buckets[i]) s.counts[i]++;
    }
    s.sum += value;
    s.count++;
    // Reservoir sampling keeps an unbiased sample once the cap is reached.
    if (s.samples.length < this.keepSamples) s.samples.push(value);
    else {
      const j = Math.floor(Math.random() * s.count);
      if (j < this.keepSamples) s.samples[j] = value;
    }
  }
  render() {
    const lines = [`# HELP ${this.name} ${this.help}`, `# TYPE ${this.name} histogram`];
    for (const [k, s] of this.series) {
      const sep = k ? "," : "";
      this.buckets.forEach((b, i) =>
        lines.push(fmt(`${this.name}_bucket`, `${k}${sep}le="${b}"`, s.counts[i])),
      );
      lines.push(fmt(`${this.name}_bucket`, `${k}${sep}le="+Inf"`, s.count));
      lines.push(fmt(`${this.name}_sum`, k, s.sum));
      lines.push(fmt(`${this.name}_count`, k, s.count));
    }
    return lines.join("\n");
  }
  /** Percentile summary per label set, for printing at the end of a run. */
  summary() {
    const out: { labels: string; count: number; p50: number; p95: number; p99: number; max: number }[] = [];
    for (const [k, s] of this.series) {
      const sorted = [...s.samples].sort((a, b) => a - b);
      const at = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? 0;
      out.push({
        labels: k,
        count: s.count,
        p50: at(0.5),
        p95: at(0.95),
        p99: at(0.99),
        max: sorted[sorted.length - 1] ?? 0,
      });
    }
    return out.sort((a, b) => a.labels.localeCompare(b.labels));
  }
}

export function renderAll() {
  return registry.map((m) => m.render()).join("\n") + "\n";
}

/** Serve /metrics on the given port (Bun or Node). */
export async function serveMetrics(port: number) {
  const { createServer } = await import("node:http");
  const server = createServer((req, res) => {
    if (req.url?.startsWith("/metrics")) {
      res.writeHead(200, { "content-type": "text/plain; version=0.0.4" });
      res.end(renderAll());
    } else {
      res.writeHead(404).end();
    }
  });
  await new Promise<void>((resolve) => server.listen(port, "0.0.0.0", resolve));
  return server;
}
