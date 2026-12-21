"use client";

import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, CheckCircle2, Clock3, Database, HelpCircle, Shield, ShieldOff } from "lucide-react";
import { Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

type BlocklistHealth = {
  configured: boolean;
  lastRefreshAt: string | null;
  domainCount: number;
  lastError: string | null;
};

type HealthResponse = {
  ok: boolean;
  service: string;
  timestamp: string;
  env: {
    hasGroqKey: boolean;
    hasAuthSecret: boolean;
    hasHorizonUrl: boolean;
  };
  blocklist: BlocklistHealth;
  dependencies: {
    storage: string;
    horizon: string;
    blocklist: string;
    groq: string;
  };
};

type PersistenceBucket = {
  leMs: number | null;
  label: string;
  count: number;
};

type PersistenceOperationMetrics = {
  operation: string;
  samples: number;
  failures: number;
  failureRate: number;
  minMs: number | null;
  maxMs: number | null;
  avgMs: number | null;
  buckets: PersistenceBucket[];
};

type PersistenceStoreMetrics = {
  store: string;
  samples: number;
  failures: number;
  failureRate: number;
  minMs: number | null;
  maxMs: number | null;
  avgMs: number | null;
  buckets: PersistenceBucket[];
  operations: PersistenceOperationMetrics[];
};

type PersistenceMetrics = {
  bucketsMs: number[];
  stores: PersistenceStoreMetrics[];
};

type MetricsResponse = {
  service: string;
  timestamp: string;
  totals: {
    totalCount: number;
    errorCount: number;
    errorRate: number;
  };
  routes: Array<{
    route: string;
    method: string;
    totalCount: number;
    errorCount: number;
    errorRate: number;
    avgDurationMs: number;
    p95DurationMs: number;
    lastStatusCode: number;
    lastSeenAt: string;
  }>;
  persistence?: PersistenceMetrics;
};

type AuditExportResponse = {
  scope: "all";
  exportedBy: string;
  entriesByUser: Record<string, Array<{ stellarTxHash?: string }>>;
};

type MetricSample = {
  label: string;
  requests: number;
  errors: number;
  errorRatePct: number;
};

function formatPct(value: number) {
  return `${(value * 100).toFixed(2)}%`;
}

function formatLatencyRange(minMs: number | null, maxMs: number | null) {
  if (minMs === null || maxMs === null) {
    return "—";
  }
  return `${minMs.toFixed(2)}–${maxMs.toFixed(2)} ms`;
}

function slowestBucketLabel(buckets: PersistenceBucket[]) {
  const slowest = [...buckets].reverse().find((bucket) => bucket.count > 0);
  return slowest ? `${slowest.label} (${slowest.count})` : "—";
}

function formatShortTime(iso: string) {
  const date = new Date(iso);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}:${String(
    date.getSeconds()
  ).padStart(2, "0")}`;
}

function DependencyBadge({ name, status }: { name: string; status: string }) {
  const isHealthy = status === "healthy";
  const isDegraded = status === "degraded";

  const colorClass = isHealthy
    ? "bg-emerald-900/30 text-emerald-300 border-emerald-800"
    : isDegraded
    ? "bg-amber-900/30 text-amber-300 border-amber-800"
    : "bg-neutral-900/30 text-neutral-400 border-neutral-800";

  return (
    <div className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs font-medium ${colorClass}`}>
      {isHealthy ? (
        <CheckCircle2 className="h-3 w-3" />
      ) : isDegraded ? (
        <AlertTriangle className="h-3 w-3" />
      ) : (
        <HelpCircle className="h-3 w-3" />
      )}
      {name}
    </div>
  );
}

export function OpsDashboard() {
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [metrics, setMetrics] = useState<MetricsResponse | null>(null);
  const [txCount, setTxCount] = useState<number | null>(null);
  const [samples, setSamples] = useState<MetricSample[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [txLoading, setTxLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;

    async function loadTxCount() {
      setTxLoading(true);

      try {
        const auditResponse = await fetch("/api/audit/export?format=json&scope=all", { cache: "no-store" });

        if (!auditResponse.ok) {
          throw new Error("Failed to fetch signed transaction count.");
        }

        const auditPayload = (await auditResponse.json()) as AuditExportResponse;
        const extractedTxCount = Object.values(auditPayload.entriesByUser)
          .flatMap((entries) => entries)
          .filter((entry) => Boolean(entry.stellarTxHash)).length;

        if (cancelled) {
          return;
        }

        setTxCount(extractedTxCount);
      } catch {
        if (!cancelled) {
          setTxCount(null);
        }
      } finally {
        if (!cancelled) {
          setTxLoading(false);
        }
      }
    }

    async function loadCore() {
      try {
        const [healthResponse, metricsResponse] = await Promise.all([
          fetch("/api/health", { cache: "no-store" }),
          fetch("/api/metrics", { cache: "no-store" }),
        ]);

        if (!healthResponse.ok || !metricsResponse.ok) {
          throw new Error("Failed to fetch ops telemetry.");
        }

        const healthPayload = (await healthResponse.json()) as HealthResponse;
        const metricsPayload = (await metricsResponse.json()) as MetricsResponse;

        if (cancelled) {
          return;
        }

        setHealth(healthPayload);
        setMetrics(metricsPayload);
        setSamples((current) => {
          const next = [
            ...current,
            {
              label: formatShortTime(metricsPayload.timestamp),
              requests: metricsPayload.totals.totalCount,
              errors: metricsPayload.totals.errorCount,
              errorRatePct: Number((metricsPayload.totals.errorRate * 100).toFixed(2)),
            },
          ];

          return next.slice(-15);
        });
        setError(null);
      } catch (loadError) {
        if (!cancelled) {
          setError(loadError instanceof Error ? loadError.message : "Ops data fetch failed.");
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }

      void loadTxCount();
    }

    void loadCore();
    const interval = window.setInterval(() => {
      void loadCore();
    }, 8000);

    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, []);

  const hotRoutes = useMemo(() => {
    if (!metrics) {
      return [];
    }

    return [...metrics.routes]
      .sort((left, right) => right.totalCount - left.totalCount)
      .slice(0, 5);
  }, [metrics]);

  return (
    <div className="space-y-6">
      {error ? (
        <Card>
          <CardContent className="py-6 text-sm text-red-300">{error}</CardContent>
        </Card>
      ) : null}

      <section className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        <Card>
          <CardHeader>
            <CardDescription>Service Health</CardDescription>
            <CardTitle className="flex items-center gap-2 text-2xl">
              <CheckCircle2 className="h-5 w-5 text-emerald-300" />
              {health?.ok ? "Healthy" : loading ? "Loading" : "Unknown"}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="text-sm text-[hsl(var(--muted-foreground))]">
              {health?.timestamp ?? "-"}
            </div>
            {health?.dependencies ? (
              <div className="flex flex-wrap gap-2">
                <DependencyBadge name="Storage" status={health.dependencies.storage} />
                <DependencyBadge name="Horizon" status={health.dependencies.horizon} />
                <DependencyBadge name="Blocklist" status={health.dependencies.blocklist} />
                <DependencyBadge name="Groq" status={health.dependencies.groq} />
              </div>
            ) : null}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardDescription>Total Requests</CardDescription>
            <CardTitle className="flex items-center gap-2 text-2xl">
              <Database className="h-5 w-5 text-blue-300" />
              {metrics?.totals.totalCount ?? 0}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-sm text-[hsl(var(--muted-foreground))]">
            Last scrape: {metrics?.timestamp ? formatShortTime(metrics.timestamp) : "-"}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardDescription>Error Rate</CardDescription>
            <CardTitle className="flex items-center gap-2 text-2xl">
              <AlertTriangle className="h-5 w-5 text-amber-300" />
              {metrics ? formatPct(metrics.totals.errorRate) : "0.00%"}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-sm text-[hsl(var(--muted-foreground))]">
            Errors: {metrics?.totals.errorCount ?? 0}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardDescription>Signed TX Count</CardDescription>
            <CardTitle className="flex items-center gap-2 text-2xl">
              <Clock3 className="h-5 w-5 text-fuchsia-300" />
              {txLoading ? "Loading" : txCount ?? "-"}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-sm text-[hsl(var(--muted-foreground))]">
            From audit export (`scope=all`)
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardDescription>Blocklist Feed</CardDescription>
            <CardTitle className="flex items-center gap-2 text-2xl">
              {health?.blocklist.configured ? (
                <Shield className="h-5 w-5 text-emerald-300" />
              ) : (
                <ShieldOff className="h-5 w-5 text-amber-400" />
              )}
              {health ? (health.blocklist.configured ? "Active" : "Unconfigured") : loading ? "Loading" : "-"}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-1 text-sm text-[hsl(var(--muted-foreground))]">
            {health?.blocklist.configured ? (
              <>
                <p>Domains: {health.blocklist.domainCount}</p>
                <p>
                  Last refresh:{" "}
                  {health.blocklist.lastRefreshAt
                    ? new Date(health.blocklist.lastRefreshAt).toLocaleString()
                    : "never"}
                </p>
                {health.blocklist.lastError ? (
                  <p className="text-red-300">Last error: {health.blocklist.lastError}</p>
                ) : null}
              </>
            ) : (
              <p>Set FORTEXA_BLOCKLIST_URL to enable threat-intel feed.</p>
            )}
          </CardContent>
        </Card>
      </section>

      <section className="grid gap-4 lg:grid-cols-5">
        <Card className="lg:col-span-3">
          <CardHeader>
            <CardTitle>Traffic Trend</CardTitle>
            <CardDescription>Rolling 15 samples (8s interval)</CardDescription>
          </CardHeader>
          <CardContent>
            <div className="h-72 w-full min-w-0">
              {samples.length === 0 ? (
                <p className="text-sm text-[hsl(var(--muted-foreground))]">No samples yet.</p>
              ) : (
                <ResponsiveContainer width="100%" height={288} minWidth={1}>
                  <LineChart data={samples}>
                    <XAxis dataKey="label" tick={{ fontSize: 12 }} />
                    <YAxis yAxisId="left" tick={{ fontSize: 12 }} />
                    <YAxis yAxisId="right" orientation="right" tick={{ fontSize: 12 }} />
                    <Tooltip />
                    <Line yAxisId="left" type="monotone" dataKey="requests" stroke="#22d3ee" strokeWidth={2} dot={false} />
                    <Line yAxisId="left" type="monotone" dataKey="errors" stroke="#f59e0b" strokeWidth={2} dot={false} />
                    <Line yAxisId="right" type="monotone" dataKey="errorRatePct" stroke="#ef4444" strokeWidth={2} dot={false} />
                  </LineChart>
                </ResponsiveContainer>
              )}
            </div>
          </CardContent>
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Top Routes</CardTitle>
            <CardDescription>Highest request counts</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            {hotRoutes.length === 0 ? (
              <p className="text-[hsl(var(--muted-foreground))]">No route metrics yet.</p>
            ) : (
              hotRoutes.map((route) => (
                <div key={`${route.method}:${route.route}`} className="rounded-lg border border-[hsl(var(--border))] p-2 text-[hsl(var(--muted-foreground))]">
                  <p className="font-medium text-white">
                    {route.method} {route.route}
                  </p>
                  <p>requests: {route.totalCount} · errors: {route.errorCount} · p95: {route.p95DurationMs.toFixed(1)} ms</p>
                </div>
              ))
            )}
          </CardContent>
        </Card>
      </section>

      <section className="grid gap-4">
        <Card>
          <CardHeader>
            <CardTitle>Persistence Latency</CardTitle>
            <CardDescription>
              Per-store read/write timings with bounded latency buckets (milliseconds).
            </CardDescription>
          </CardHeader>
          <CardContent>
            {!metrics?.persistence || metrics.persistence.stores.every((store) => store.samples === 0) ? (
              <p className="text-sm text-[hsl(var(--muted-foreground))]">No persistence samples yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <caption className="sr-only">Persistence latency by store and operation</caption>
                  <thead>
                    <tr className="border-b border-[hsl(var(--border))] text-xs uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
                      <th scope="col" className="py-2 pr-3">Store</th>
                      <th scope="col" className="py-2 pr-3">Operation</th>
                      <th scope="col" className="py-2 pr-3">Samples</th>
                      <th scope="col" className="py-2 pr-3">Failures</th>
                      <th scope="col" className="py-2 pr-3">Latency range</th>
                      <th scope="col" className="py-2">Slowest bucket</th>
                    </tr>
                  </thead>
                  <tbody>
                    {metrics.persistence.stores.flatMap((store) => [
                      <tr key={`${store.store}:all`} className="border-b border-[hsl(var(--border))]">
                        <td className="py-2 pr-3 font-medium capitalize">{store.store} (all)</td>
                        <td className="py-2 pr-3">all</td>
                        <td className="py-2 pr-3">{store.samples}</td>
                        <td className="py-2 pr-3">{store.failures}</td>
                        <td className="py-2 pr-3">{formatLatencyRange(store.minMs, store.maxMs)}</td>
                        <td className="py-2">{slowestBucketLabel(store.buckets)}</td>
                      </tr>,
                      ...store.operations.map((operation) => (
                        <tr
                          key={`${store.store}:${operation.operation}`}
                          className="border-b border-[hsl(var(--border)/0.5)]"
                        >
                          <td className="py-2 pr-3 capitalize">{store.store}</td>
                          <td className="py-2 pr-3">{operation.operation}</td>
                          <td className="py-2 pr-3">{operation.samples}</td>
                          <td className="py-2 pr-3">{operation.failures}</td>
                          <td className="py-2 pr-3">
                            {formatLatencyRange(operation.minMs, operation.maxMs)}
                          </td>
                          <td className="py-2">{slowestBucketLabel(operation.buckets)}</td>
                        </tr>
                      )),
                    ])}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>
      </section>
    </div>
  );
}
