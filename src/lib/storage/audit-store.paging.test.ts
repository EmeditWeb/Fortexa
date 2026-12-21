import { promises as fs } from "node:fs";

import { afterAll, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  const tmpDir = `/tmp/fortexa-audit-paging-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  process.env.FORTEXA_STORE_DIR = tmpDir;
  delete process.env.DATABASE_URL;
});

import {
  AUDIT_PAGE_MAX_LIMIT,
  appendAuditEntry,
  listAuditEntriesPage,
  type AuditPageCursor,
} from "@/lib/storage/audit-store";
import type { AuditEntry, DecisionType } from "@/lib/types/domain";

afterAll(async () => {
  const storeDir = process.env.FORTEXA_STORE_DIR;
  if (storeDir && storeDir.startsWith("/tmp/fortexa-audit-paging-")) {
    await fs.rm(storeDir, { recursive: true, force: true }).catch(() => undefined);
  }
});

function makeEntry(
  id: string,
  timestamp: string,
  overrides: Partial<AuditEntry> = {},
): AuditEntry {
  return {
    id,
    timestamp,
    action: {
      id: `action-${id}`,
      name: `Action ${id}`,
      kind: "api_payment",
      target: "https://api.safe-research.ai/query",
      domain: "api.safe-research.ai",
      amountXLM: 10,
    },
    decision: "APPROVE" as DecisionType,
    explanation: `Entry ${id}`,
    triggeredPolicies: [],
    riskFindings: [],
    ...overrides,
  };
}

async function seed(userId: string, entries: AuditEntry[]) {
  for (const entry of entries) {
    await appendAuditEntry(userId, entry);
  }
}

async function collectAllPages(
  userId: string,
  options: { limit?: number; filter?: Parameters<typeof listAuditEntriesPage>[1] extends infer O ? (O extends { filter?: infer F } ? F : never) : never } = {},
) {
  const ids: string[] = [];
  let cursor: AuditPageCursor | null = null;
  let snapshot: AuditPageCursor | null = null;
  let guard = 0;

  while (guard < 100) {
    guard += 1;
    const page = await listAuditEntriesPage(userId, {
      limit: options.limit ?? 2,
      cursor,
      snapshot,
      filter: options.filter,
    });
    ids.push(...page.entries.map((entry) => entry.id));
    snapshot = page.snapshot;
    if (!page.hasMore) {
      break;
    }
    cursor = page.nextCursor;
  }

  return ids;
}

describe("audit store deterministic paging", () => {
  it("orders equal timestamps deterministically by id and never repeats rows", async () => {
    const userId = "paging-tie-user";
    const timestamp = "2026-12-20T12:00:00.000Z";
    await seed(
      userId,
      ["e1", "e2", "e3", "e4", "e5"].map((id) => makeEntry(id, timestamp)),
    );

    const first = await listAuditEntriesPage(userId, { limit: 2 });
    expect(first.entries.map((entry) => entry.id)).toEqual(["e5", "e4"]);
    expect(first.hasMore).toBe(true);
    expect(first.nextCursor).toEqual({ timestamp, id: "e4" });

    const second = await listAuditEntriesPage(userId, {
      limit: 2,
      cursor: first.nextCursor,
      snapshot: first.snapshot,
    });
    expect(second.entries.map((entry) => entry.id)).toEqual(["e3", "e2"]);

    const third = await listAuditEntriesPage(userId, {
      limit: 2,
      cursor: second.nextCursor,
      snapshot: first.snapshot,
    });
    expect(third.entries.map((entry) => entry.id)).toEqual(["e1"]);
    expect(third.hasMore).toBe(false);
    expect(third.nextCursor).toBeNull();

    expect(await collectAllPages(userId, { limit: 2 })).toEqual([
      "e5",
      "e4",
      "e3",
      "e2",
      "e1",
    ]);
  });

  it("keeps later pages stable when concurrent inserts arrive", async () => {
    const userId = "paging-concurrent-user";
    await seed(userId, [
      makeEntry("t1", "2026-12-20T10:00:00.000Z"),
      makeEntry("t2", "2026-12-20T11:00:00.000Z"),
      makeEntry("t3", "2026-12-20T12:00:00.000Z"),
    ]);

    const first = await listAuditEntriesPage(userId, { limit: 1 });
    expect(first.entries.map((entry) => entry.id)).toEqual(["t3"]);

    // A newer entry and a same-timestamp higher-id entry are inserted after the
    // first page was read. The snapshot keeps them out of this export.
    await appendAuditEntry(userId, makeEntry("t4-newer", "2026-12-20T13:00:00.000Z"));
    await appendAuditEntry(userId, makeEntry("z-same-ts", "2026-12-20T12:00:00.000Z"));

    const second = await listAuditEntriesPage(userId, {
      limit: 10,
      cursor: first.nextCursor,
      snapshot: first.snapshot,
    });
    expect(second.entries.map((entry) => entry.id)).toEqual(["t2", "t1"]);
    expect(second.hasMore).toBe(false);

    // A fresh export sees the new entries.
    expect(await collectAllPages(userId, { limit: 2 })).toEqual([
      "t4-newer",
      "z-same-ts",
      "t3",
      "t2",
      "t1",
    ]);
  });

  it("isolates pages by account", async () => {
    const userA = "paging-isolation-a";
    const userB = "paging-isolation-b";
    await seed(userA, [
      makeEntry("a1", "2026-12-20T10:00:00.000Z"),
      makeEntry("a2", "2026-12-20T11:00:00.000Z"),
    ]);
    await seed(userB, [
      makeEntry("b1", "2026-12-20T10:00:00.000Z"),
      makeEntry("b2", "2026-12-20T11:00:00.000Z"),
    ]);

    expect(await collectAllPages(userA, { limit: 1 })).toEqual(["a2", "a1"]);
    expect(await collectAllPages(userB, { limit: 1 })).toEqual(["b2", "b1"]);
  });

  it("applies filters across pages", async () => {
    const userId = "paging-filter-user";
    await seed(userId, [
      makeEntry("p1", "2026-12-20T10:00:00.000Z", { decision: "APPROVE" }),
      makeEntry("p2", "2026-12-20T11:00:00.000Z", { decision: "BLOCK" }),
      makeEntry("p3", "2026-12-20T12:00:00.000Z", { decision: "APPROVE" }),
      makeEntry("p4", "2026-12-20T13:00:00.000Z", { decision: "BLOCK" }),
    ]);

    const ids = await collectAllPages(userId, { limit: 1, filter: { decision: "BLOCK" } });
    expect(ids).toEqual(["p4", "p2"]);
  });

  it("clamps page sizes to a fixed upper bound", async () => {
    const userId = "paging-bound-user";
    const base = Date.parse("2026-12-20T00:00:00.000Z");
    const entries = Array.from({ length: AUDIT_PAGE_MAX_LIMIT + 5 }, (_, index) =>
      makeEntry(
        `bound-${String(index).padStart(3, "0")}`,
        new Date(base + index * 1000).toISOString(),
      ),
    );
    await seed(userId, entries);

    const oversized = await listAuditEntriesPage(userId, { limit: 5000 });
    expect(oversized.entries).toHaveLength(AUDIT_PAGE_MAX_LIMIT);
    expect(oversized.hasMore).toBe(true);

    const tooSmall = await listAuditEntriesPage(userId, { limit: 0 });
    expect(tooSmall.entries).toHaveLength(1);

    const all = await collectAllPages(userId, { limit: AUDIT_PAGE_MAX_LIMIT });
    expect(all).toHaveLength(AUDIT_PAGE_MAX_LIMIT + 5);
    expect(new Set(all).size).toBe(AUDIT_PAGE_MAX_LIMIT + 5);
    expect(all[0]).toBe(`bound-${String(AUDIT_PAGE_MAX_LIMIT + 4).padStart(3, "0")}`);
  });
});
