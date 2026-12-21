import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { getMetricsSnapshot, toPrometheusText } from "@/lib/observability/metrics";
import {
  PERSISTENCE_LATENCY_BUCKETS_MS,
  bucketIndexFor,
  getPersistenceMetricsSnapshot,
  recordPersistenceSample,
  resetPersistenceClock,
  resetPersistenceMetrics,
  setPersistenceClock,
  withPersistenceTiming,
} from "@/lib/observability/persistence-metrics";

function findOperation(
  snapshot: ReturnType<typeof getPersistenceMetricsSnapshot>,
  store: string,
  operation: string,
) {
  return snapshot.stores
    .find((item) => item.store === store)
    ?.operations.find((item) => item.operation === operation);
}

describe("persistence metrics", () => {
  beforeEach(() => {
    resetPersistenceMetrics();
    resetPersistenceClock();
  });

  afterEach(() => {
    resetPersistenceClock();
  });

  it("returns empty samples for every fixed store and operation", () => {
    const snapshot = getPersistenceMetricsSnapshot();

    expect(snapshot.bucketsMs).toEqual([...PERSISTENCE_LATENCY_BUCKETS_MS]);
    expect(snapshot.stores.map((item) => item.store)).toEqual(["audit", "policy"]);

    for (const store of snapshot.stores) {
      expect(store.samples).toBe(0);
      expect(store.failures).toBe(0);
      expect(store.minMs).toBeNull();
      expect(store.maxMs).toBeNull();
      expect(store.avgMs).toBeNull();
      expect(store.operations.map((item) => item.operation)).toEqual(["read", "write"]);
      expect(store.buckets.every((bucket) => bucket.count === 0)).toBe(true);
    }
  });

  it("uses the injected monotonic clock for timings", async () => {
    let now = 1000;
    setPersistenceClock(() => now);

    const result = await withPersistenceTiming("audit", "read", async () => {
      now += 12;
      return "loaded";
    });

    expect(result).toBe("loaded");

    const snapshot = getPersistenceMetricsSnapshot();
    const read = findOperation(snapshot, "audit", "read");
    expect(read).toMatchObject({ samples: 1, failures: 0, minMs: 12, maxMs: 12, avgMs: 12 });
    expect(read?.buckets.find((bucket) => bucket.leMs === 25)?.count).toBe(1);
  });

  it("records failed writes and preserves the original error", async () => {
    let now = 0;
    setPersistenceClock(() => now);

    const failure = new Error("disk full");
    await expect(
      withPersistenceTiming("policy", "write", async () => {
        now += 30;
        throw failure;
      }),
    ).rejects.toBe(failure);

    const snapshot = getPersistenceMetricsSnapshot();
    const write = findOperation(snapshot, "policy", "write");
    expect(write).toMatchObject({ samples: 1, failures: 1, failureRate: 1, minMs: 30, maxMs: 30 });

    const store = snapshot.stores.find((item) => item.store === "policy");
    expect(store).toMatchObject({ samples: 1, failures: 1, minMs: 30, maxMs: 30 });
  });

  it("maps durations to inclusive bucket boundaries", () => {
    expect(bucketIndexFor(0)).toBe(0);
    expect(bucketIndexFor(1)).toBe(0); // <= 1ms
    expect(bucketIndexFor(1.01)).toBe(1); // <= 5ms
    expect(bucketIndexFor(5)).toBe(1);
    expect(bucketIndexFor(5.01)).toBe(2); // <= 10ms
    expect(bucketIndexFor(1000)).toBe(PERSISTENCE_LATENCY_BUCKETS_MS.length - 1);
    expect(bucketIndexFor(1000.01)).toBe(PERSISTENCE_LATENCY_BUCKETS_MS.length); // overflow

    recordPersistenceSample({ store: "audit", operation: "write", durationMs: 1, ok: true });
    recordPersistenceSample({ store: "audit", operation: "write", durationMs: 5, ok: true });
    recordPersistenceSample({ store: "audit", operation: "write", durationMs: 1000, ok: true });
    recordPersistenceSample({ store: "audit", operation: "write", durationMs: 1500, ok: false });

    const write = findOperation(getPersistenceMetricsSnapshot(), "audit", "write");
    expect(write?.buckets.find((bucket) => bucket.leMs === 1)?.count).toBe(1);
    expect(write?.buckets.find((bucket) => bucket.leMs === 5)?.count).toBe(1);
    expect(write?.buckets.find((bucket) => bucket.leMs === 1000)?.count).toBe(1);
    expect(write?.buckets.find((bucket) => bucket.leMs === null)?.count).toBe(1);
    expect(write?.failures).toBe(1);
    expect(write?.minMs).toBe(1);
    expect(write?.maxMs).toBe(1500);
  });

  it("aggregates many samples into bounded buckets", () => {
    for (let index = 0; index < 5000; index += 1) {
      recordPersistenceSample({
        store: "audit",
        operation: "read",
        durationMs: index % 1200,
        ok: index % 10 !== 0,
      });
    }

    const snapshot = getPersistenceMetricsSnapshot();
    const read = findOperation(snapshot, "audit", "read");
    expect(read?.samples).toBe(5000);
    expect(read?.failures).toBe(500);
    expect(read?.buckets.reduce((total, bucket) => total + bucket.count, 0)).toBe(5000);

    const store = snapshot.stores.find((item) => item.store === "audit");
    expect(store?.samples).toBe(5000);
    expect(store?.minMs).toBe(0);
    expect(store?.maxMs).toBe(1199);
  });

  it("surfaces persistence latency in the metrics snapshot and Prometheus text", () => {
    recordPersistenceSample({ store: "audit", operation: "read", durationMs: 7, ok: true });
    recordPersistenceSample({ store: "audit", operation: "write", durationMs: 40, ok: false });

    const snapshot = getMetricsSnapshot();
    expect(snapshot.persistence.stores.length).toBe(2);
    expect(findOperation(snapshot.persistence, "audit", "read")?.samples).toBe(1);

    const output = toPrometheusText();
    expect(output).toContain(
      'fortexa_persistence_samples_total{store="audit",operation="read"} 1',
    );
    expect(output).toContain(
      'fortexa_persistence_failures_total{store="audit",operation="write"} 1',
    );
    expect(output).toContain(
      'fortexa_persistence_latency_ms_bucket{store="audit",operation="read",le="10"} 1',
    );
    expect(output).toContain(
      'fortexa_persistence_latency_ms_max{store="audit",operation="write"} 40.00',
    );
  });
});
