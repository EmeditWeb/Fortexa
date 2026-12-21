export const PERSISTENCE_STORES = ["audit", "policy"] as const;
export type PersistenceStore = (typeof PERSISTENCE_STORES)[number];

export const PERSISTENCE_OPERATIONS = ["read", "write"] as const;
export type PersistenceOperation = (typeof PERSISTENCE_OPERATIONS)[number];

/** Fixed inclusive upper bounds (milliseconds) for bounded latency buckets. */
export const PERSISTENCE_LATENCY_BUCKETS_MS = [
  1, 5, 10, 25, 50, 100, 250, 500, 1000,
] as const;

export interface PersistenceBucketCount {
  /** Inclusive upper bound in ms, or null for the overflow bucket. */
  leMs: number | null;
  label: string;
  count: number;
}

export interface PersistenceOperationMetrics {
  operation: PersistenceOperation;
  samples: number;
  failures: number;
  failureRate: number;
  minMs: number | null;
  maxMs: number | null;
  avgMs: number | null;
  buckets: PersistenceBucketCount[];
}

export interface PersistenceStoreMetrics {
  store: PersistenceStore;
  samples: number;
  failures: number;
  failureRate: number;
  minMs: number | null;
  maxMs: number | null;
  avgMs: number | null;
  buckets: PersistenceBucketCount[];
  operations: PersistenceOperationMetrics[];
}

export interface PersistenceMetricsSnapshot {
  bucketsMs: number[];
  stores: PersistenceStoreMetrics[];
}

type BucketState = {
  samples: number;
  failures: number;
  totalMs: number;
  minMs: number | null;
  maxMs: number | null;
  bucketCounts: number[];
};

function emptyState(): BucketState {
  return {
    samples: 0,
    failures: 0,
    totalMs: 0,
    minMs: null,
    maxMs: null,
    bucketCounts: new Array<number>(PERSISTENCE_LATENCY_BUCKETS_MS.length + 1).fill(0),
  };
}

const states = new Map<string, BucketState>();

let clock: () => number = () => performance.now();

function stateKey(store: PersistenceStore, operation: PersistenceOperation) {
  return `${store}:${operation}`;
}

function getState(store: PersistenceStore, operation: PersistenceOperation) {
  const key = stateKey(store, operation);
  let state = states.get(key);
  if (!state) {
    state = emptyState();
    states.set(key, state);
  }
  return state;
}

/** Injectable monotonic clock, used by tests to remove real-time flakiness. */
export function setPersistenceClock(nextClock: () => number) {
  clock = nextClock;
}

export function resetPersistenceClock() {
  clock = () => performance.now();
}

export function bucketIndexFor(durationMs: number): number {
  const normalized = Number.isFinite(durationMs) ? Math.max(0, durationMs) : 0;
  for (let index = 0; index < PERSISTENCE_LATENCY_BUCKETS_MS.length; index += 1) {
    if (normalized <= PERSISTENCE_LATENCY_BUCKETS_MS[index]) {
      return index;
    }
  }
  return PERSISTENCE_LATENCY_BUCKETS_MS.length;
}

export function recordPersistenceSample(input: {
  store: PersistenceStore;
  operation: PersistenceOperation;
  durationMs: number;
  ok: boolean;
}) {
  const normalized = Number.isFinite(input.durationMs) ? Math.max(0, input.durationMs) : 0;
  const state = getState(input.store, input.operation);

  state.samples += 1;
  state.totalMs += normalized;
  if (!input.ok) {
    state.failures += 1;
  }
  state.minMs = state.minMs === null ? normalized : Math.min(state.minMs, normalized);
  state.maxMs = state.maxMs === null ? normalized : Math.max(state.maxMs, normalized);
  state.bucketCounts[bucketIndexFor(normalized)] += 1;
}

function addState(target: BucketState, source: BucketState) {
  target.samples += source.samples;
  target.failures += source.failures;
  target.totalMs += source.totalMs;
  if (source.minMs !== null) {
    target.minMs = target.minMs === null ? source.minMs : Math.min(target.minMs, source.minMs);
  }
  if (source.maxMs !== null) {
    target.maxMs = target.maxMs === null ? source.maxMs : Math.max(target.maxMs, source.maxMs);
  }
  source.bucketCounts.forEach((count, index) => {
    target.bucketCounts[index] += count;
  });
}

function buildBuckets(bucketCounts: number[]): PersistenceBucketCount[] {
  return [
    ...PERSISTENCE_LATENCY_BUCKETS_MS.map((leMs, index) => ({
      leMs,
      label: `<=${leMs}ms`,
      count: bucketCounts[index] ?? 0,
    })),
    {
      leMs: null,
      label: ">1000ms",
      count: bucketCounts[PERSISTENCE_LATENCY_BUCKETS_MS.length] ?? 0,
    },
  ];
}

function summarizeState(target: BucketState) {
  return {
    samples: target.samples,
    failures: target.failures,
    failureRate: target.samples > 0 ? target.failures / target.samples : 0,
    minMs: target.minMs,
    maxMs: target.maxMs,
    avgMs: target.samples > 0 ? target.totalMs / target.samples : null,
    buckets: buildBuckets(target.bucketCounts),
  };
}

export function getPersistenceMetricsSnapshot(): PersistenceMetricsSnapshot {
  const stores: PersistenceStoreMetrics[] = PERSISTENCE_STORES.map((store) => {
    const aggregate = emptyState();
    const operations = PERSISTENCE_OPERATIONS.map((operation) => {
      const state = getState(store, operation);
      addState(aggregate, state);
      return {
        operation,
        ...summarizeState(state),
      };
    });

    return {
      store,
      ...summarizeState(aggregate),
      operations,
    };
  });

  return {
    bucketsMs: [...PERSISTENCE_LATENCY_BUCKETS_MS],
    stores,
  };
}

export function resetPersistenceMetrics() {
  states.clear();
}

/**
 * Run a persistence operation with a monotonic timing. The original result or
 * error is always preserved; failures are only recorded before the error is
 * rethrown.
 */
export async function withPersistenceTiming<T>(
  store: PersistenceStore,
  operation: PersistenceOperation,
  fn: () => Promise<T>,
): Promise<T> {
  const startedAt = clock();
  try {
    const result = await fn();
    recordPersistenceSample({
      store,
      operation,
      durationMs: clock() - startedAt,
      ok: true,
    });
    return result;
  } catch (error) {
    recordPersistenceSample({
      store,
      operation,
      durationMs: clock() - startedAt,
      ok: false,
    });
    throw error;
  }
}
