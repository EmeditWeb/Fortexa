import { promises as fs } from "node:fs";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.hoisted(() => {
  const tmpDir = `/tmp/fortexa-redacted-route-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  process.env.FORTEXA_STORE_DIR = tmpDir;
  process.env.FORTEXA_AUTH_SECRET = "redacted-route-test-secret";
  delete process.env.DATABASE_URL;
});

import { GET } from "@/app/api/audit/redacted-export/route";
import { AUTH_COOKIE_KEY, createSessionToken } from "@/lib/auth/session";
import { appendAuditEntry, resetAuditState } from "@/lib/storage/audit-store";
import type { AuditEntry, DecisionType } from "@/lib/types/domain";

const VIEWER_USER = "viewer-redacted-export";
const OTHER_USER = "other-redacted-export";

function cookieFor(userId: string, role: "operator" | "viewer" = "viewer") {
  const token = createSessionToken({
    email: `${role}@fortexa.local`,
    role,
    userId,
    expiresInSeconds: 120,
  });
  return `${AUTH_COOKIE_KEY}=${token}`;
}

function makeEntry(id: string, overrides: Partial<AuditEntry> = {}): AuditEntry {
  return {
    id,
    timestamp: "2026-12-20T12:00:00.000Z",
    action: {
      id: `action-${id}`,
      name: "Sensitive action name",
      kind: "api_payment",
      target: "GDESTINATIONTARGETKEY",
      domain: "api.safe-research.ai",
      amountXLM: 12,
      tool: "research-pro",
      outputPreview: "secret output payload",
      metadata: { wallet: "GSECRETWALLET" },
    },
    decision: "APPROVE" as DecisionType,
    explanation: "Sensitive explanation",
    triggeredPolicies: [],
    riskFindings: [],
    paymentQuote: {
      destination: "GDESTINATIONACCOUNTKEY",
      amountXLM: "12.0000000",
      asset: "native",
      memo: "secret-memo-value",
      network: "testnet",
    },
    ...overrides,
  };
}

function request(url: string, cookie?: string) {
  const headers: Record<string, string> = {};
  if (cookie) headers.cookie = cookie;
  return new NextRequest(url, { method: "GET", headers });
}

beforeAll(async () => {
  await resetAuditState(VIEWER_USER);
  await resetAuditState(OTHER_USER);
  await appendAuditEntry(VIEWER_USER, makeEntry("viewer-1"));
  await appendAuditEntry(
    VIEWER_USER,
    makeEntry("viewer-2", {
      timestamp: "2026-12-21T12:00:00.000Z",
      decision: "BLOCK",
      triggeredPolicies: ["BLOCKED_DOMAIN"],
    }),
  );
  await appendAuditEntry(
    OTHER_USER,
    makeEntry("other-1", { action: { ...makeEntry("other-1").action, domain: "other-secret.example" } }),
  );
});

afterAll(async () => {
  const storeDir = process.env.FORTEXA_STORE_DIR;
  if (storeDir && storeDir.startsWith("/tmp/fortexa-redacted-route-")) {
    await fs.rm(storeDir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe("/api/audit/redacted-export route", () => {
  it("returns 401 when unauthenticated", async () => {
    const response = await GET(request("http://localhost/api/audit/redacted-export"));
    expect(response.status).toBe(401);
  });

  it("returns 400 for an invalid decision filter", async () => {
    const response = await GET(
      request(
        "http://localhost/api/audit/redacted-export?decision=NOT_A_DECISION",
        cookieFor(VIEWER_USER),
      ),
    );
    expect(response.status).toBe(400);
    const payload = (await response.json()) as { error: string };
    expect(payload.error).toContain("decision");
  });

  it("streams a redacted CSV for the signed-in user only", async () => {
    const response = await GET(
      request("http://localhost/api/audit/redacted-export", cookieFor(VIEWER_USER)),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("text/csv; charset=utf-8");
    expect(response.headers.get("Content-Disposition")).toMatch(
      /^attachment; filename=fortexa-activity-redacted-\d{4}-\d{2}-\d{2}\.csv$/,
    );
    expect(response.headers.get("x-fortexa-truncated")).toBe("false");
    expect(response.headers.get("x-fortexa-row-count")).toBe("2");

    const body = await response.text();
    const [header, ...rows] = body.trim().split("\n");

    expect(header).toBe(
      "timestamp,decision,actionKind,domain,amountXLM,tool,triggeredPolicies,riskFindings",
    );
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain("2026-12-21T12:00:00.000Z");
    expect(rows[0]).toContain("BLOCK");
    expect(rows[1]).toContain("APPROVE");

    // Account isolation and redaction.
    expect(body).toContain("api.safe-research.ai");
    expect(body).not.toContain("other-secret.example");
    expect(body).not.toContain("secret-memo-value");
    expect(body).not.toContain("GDESTINATIONACCOUNTKEY");
    expect(body).not.toContain("GSECRETWALLET");
    expect(body).not.toContain("secret output payload");
    expect(body).not.toContain("Sensitive explanation");
    expect(body).not.toContain("Sensitive action name");
  });

  it("applies activity filters to the redacted export", async () => {
    const response = await GET(
      request(
        "http://localhost/api/audit/redacted-export?decision=BLOCK&from=2026-12-21T00:00:00Z",
        cookieFor(VIEWER_USER),
      ),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("x-fortexa-row-count")).toBe("1");
    const body = await response.text();
    expect(body).toContain("BLOCK");
    expect(body).not.toContain("APPROVE");
  });
});
