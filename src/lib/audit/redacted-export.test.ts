import { promises as fs } from "node:fs";

import { afterAll, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  const tmpDir = `/tmp/fortexa-redacted-export-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  process.env.FORTEXA_STORE_DIR = tmpDir;
  delete process.env.DATABASE_URL;
});

import {
  REDACTED_CSV_COLUMNS,
  collectRedactedCsvLines,
  escapeRedactedCsvValue,
  redactedCsvHeaderLine,
  redactedCsvLine,
  toRedactedCsvRow,
} from "@/lib/audit/redacted-export";
import { appendAuditEntry } from "@/lib/storage/audit-store";
import type { AuditEntry } from "@/lib/types/domain";

afterAll(async () => {
  const storeDir = process.env.FORTEXA_STORE_DIR;
  if (storeDir && storeDir.startsWith("/tmp/fortexa-redacted-export-")) {
    await fs.rm(storeDir, { recursive: true, force: true }).catch(() => undefined);
  }
});

function makeEntry(id: string, timestamp: string, overrides: Partial<AuditEntry> = {}): AuditEntry {
  return {
    id,
    timestamp,
    action: {
      id: `action-${id}`,
      name: "Pay premium market data",
      kind: "api_payment",
      target: "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7",
      domain: "api.safe-research.ai",
      amountXLM: 25,
      tool: "research-pro",
      outputPreview: "payload preview text",
      metadata: { walletAddress: "GSECRETMETADATAWALLET" },
    },
    decision: "REQUIRE_APPROVAL",
    explanation: "Fortexa flagged this as high impact.",
    triggeredPolicies: ["PER_TX_CAP_EXCEEDED"],
    riskFindings: ["NEW_DOMAIN"],
    paymentQuote: {
      destination: "GDESTINATIONACCOUNTKEY",
      amountXLM: "25.0000000",
      asset: "native",
      memo: "private-memo-123",
      network: "testnet",
    },
    stellarTxHash: "tx-hash-should-not-export",
    ...overrides,
  };
}

describe("redacted CSV shaping", () => {
  it("exports only whitelisted public decision fields", () => {
    const entry = makeEntry("r1", "2026-12-20T12:00:00.000Z");
    const row = toRedactedCsvRow(entry);

    expect(Object.keys(row)).toEqual([...REDACTED_CSV_COLUMNS]);
    expect(row).toEqual({
      timestamp: "2026-12-20T12:00:00.000Z",
      decision: "REQUIRE_APPROVAL",
      actionKind: "api_payment",
      domain: "api.safe-research.ai",
      amountXLM: "25",
      tool: "research-pro",
      triggeredPolicies: "PER_TX_CAP_EXCEEDED",
      riskFindings: "NEW_DOMAIN",
    });

    const line = redactedCsvLine(entry);
    // Sensitive fields are excluded: account data, memo, quote and payloads.
    expect(line).not.toContain("GDESTINATIONACCOUNTKEY");
    expect(line).not.toContain("GSECRETMETADATAWALLET");
    expect(line).not.toContain("private-memo-123");
    expect(line).not.toContain("payload preview text");
    expect(line).not.toContain("tx-hash-should-not-export");
    expect(line).not.toContain("Fortexa flagged this as high impact.");
    expect(line).not.toContain("Pay premium market data");
    expect(line).not.toContain("GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7");
  });

  it("neutralizes spreadsheet formulas and quotes special characters", () => {
    expect(escapeRedactedCsvValue("=SUM(A1)")).toBe("\"'=SUM(A1)\"");
    expect(escapeRedactedCsvValue("+1")).toBe("\"'+1\"");
    expect(escapeRedactedCsvValue("-cmd")).toBe("\"'-cmd\"");
    expect(escapeRedactedCsvValue("@import")).toBe("\"'@import\"");
    expect(escapeRedactedCsvValue('a"b,c')).toBe('"a""b,c"');
    expect(escapeRedactedCsvValue("line1\nline2")).toBe('"line1\nline2"');

    const entry = makeEntry("r2", "2026-12-20T12:00:00.000Z", {
      action: {
        id: "action-r2",
        name: "Formula action",
        kind: "tool_access",
        target: "https://api.safe-research.ai",
        domain: "api.safe-research.ai",
        amountXLM: 1,
        tool: "=HYPERLINK(\"http://evil\")",
      },
    });
    const line = redactedCsvLine(entry);
    expect(line).toContain("\"'=HYPERLINK(\"\"http://evil\"\")\"");

    expect(redactedCsvHeaderLine()).toBe(
      "timestamp,decision,actionKind,domain,amountXLM,tool,triggeredPolicies,riskFindings",
    );
  });
});

describe("collectRedactedCsvLines", () => {
  it("streams bounded pages in deterministic order and isolates accounts", async () => {
    const userA = "redacted-user-a";
    const userB = "redacted-user-b";
    await appendAuditEntry(userA, makeEntry("a1", "2026-12-20T10:00:00.000Z"));
    await appendAuditEntry(userA, makeEntry("a2", "2026-12-20T11:00:00.000Z"));
    await appendAuditEntry(userA, makeEntry("a3", "2026-12-20T12:00:00.000Z"));
    await appendAuditEntry(userB, makeEntry("b1", "2026-12-20T12:30:00.000Z"));

    const result = await collectRedactedCsvLines(userA, { pageSize: 1, maxRows: 10 });
    expect(result.rowCount).toBe(3);
    expect(result.truncated).toBe(false);
    expect(result.lines).toHaveLength(4);
    expect(result.lines[1]).toContain("2026-12-20T12:00:00.000Z");
    expect(result.lines[2]).toContain("2026-12-20T11:00:00.000Z");
    expect(result.lines[3]).toContain("2026-12-20T10:00:00.000Z");
    expect(result.lines.join("\n")).not.toContain("2026-12-20T12:30:00.000Z");
  });

  it("flags truncated results when the fixed upper bound is hit", async () => {
    const userId = "redacted-user-limit";
    await appendAuditEntry(userId, makeEntry("l1", "2026-12-20T10:00:00.000Z"));
    await appendAuditEntry(userId, makeEntry("l2", "2026-12-20T11:00:00.000Z"));
    await appendAuditEntry(userId, makeEntry("l3", "2026-12-20T12:00:00.000Z"));

    const truncated = await collectRedactedCsvLines(userId, { pageSize: 1, maxRows: 2 });
    expect(truncated.truncated).toBe(true);
    expect(truncated.rowCount).toBe(2);
    expect(truncated.lines).toHaveLength(3);
    expect(truncated.lines[1]).toContain("2026-12-20T12:00:00.000Z");
    expect(truncated.lines[2]).toContain("2026-12-20T11:00:00.000Z");

    const complete = await collectRedactedCsvLines(userId, { pageSize: 2, maxRows: 3 });
    expect(complete.truncated).toBe(false);
    expect(complete.rowCount).toBe(3);
  });

  it("keeps equal-timestamp ordering stable across pages", async () => {
    const userId = "redacted-user-tie";
    const timestamp = "2026-12-20T12:00:00.000Z";
    await appendAuditEntry(userId, makeEntry("e1", timestamp, { action: { ...makeEntry("e1", timestamp).action, id: "one" } }));
    await appendAuditEntry(
      userId,
      makeEntry("e2", timestamp, {
        action: { ...makeEntry("e2", timestamp).action, id: "two", domain: "second.example" },
      }),
    );
    await appendAuditEntry(
      userId,
      makeEntry("e3", timestamp, {
        action: { ...makeEntry("e3", timestamp).action, id: "three", domain: "third.example" },
      }),
    );

    const result = await collectRedactedCsvLines(userId, { pageSize: 1, maxRows: 10 });
    expect(result.rowCount).toBe(3);
    // id descending: e3 (third.example), e2 (second.example), e1.
    expect(result.lines[1]).toContain("third.example");
    expect(result.lines[2]).toContain("second.example");
    expect(result.lines[3]).toContain("api.safe-research.ai");
  });
});
