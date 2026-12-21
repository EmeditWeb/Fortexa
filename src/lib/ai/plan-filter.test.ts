import { describe, expect, it } from "vitest";

import {
  PlanRevisionTracker,
  diffPlanRevisions,
  evaluatePlanFilterOutcome,
  type PlanRevision,
} from "@/lib/ai/plan-filter";
import type { AgentAction, DailyUsage, PolicyConfig } from "@/lib/types/domain";

const usage: DailyUsage = { spentXLM: 0, toolCalls: 0, lastUpdated: "1970-01-01T00:00:00.000Z" };

// allowedHours is omitted so filter outcomes do not depend on the wall clock.
const basePolicy: PolicyConfig = {
  allowedDomains: ["api.safe-research.ai"],
  blockedDomains: ["wallet-drainer.evil"],
  allowedTools: ["research-pro"],
  blockedTools: ["shadow-shell"],
  perTxCapXLM: 100,
  dailyCapXLM: 300,
  maxToolCallsPerDay: 8,
  riskThreshold: 75,
};

function step(id: string, overrides: Partial<AgentAction> = {}): AgentAction {
  return {
    id,
    name: `Step ${id}`,
    kind: "api_payment",
    target: `https://api.safe-research.ai/${id}`,
    domain: "api.safe-research.ai",
    amountXLM: 10,
    ...overrides,
  };
}

describe("plan filter outcomes", () => {
  it("classifies allowed, warned, approval and blocked actions", () => {
    expect(evaluatePlanFilterOutcome(step("a"), { policy: basePolicy, usage }).outcome).toBe(
      "APPROVE",
    );
    expect(
      evaluatePlanFilterOutcome(step("b", { domain: "unlisted.example" }), {
        policy: basePolicy,
        usage,
      }).outcome,
    ).toBe("WARN");
    expect(
      evaluatePlanFilterOutcome(step("c", { amountXLM: 150 }), { policy: basePolicy, usage })
        .outcome,
    ).toBe("REQUIRE_APPROVAL");
    expect(
      evaluatePlanFilterOutcome(step("d", { domain: "wallet-drainer.evil" }), {
        policy: basePolicy,
        usage,
      }).outcome,
    ).toBe("BLOCK");
  });
});

describe("diffPlanRevisions", () => {
  it("aligns duplicate actions deterministically", () => {
    const base = [step("a"), step("a")];
    const next = [step("a"), step("a")];

    const diff = diffPlanRevisions(base, next);
    expect(diff.steps.map((item) => item.key)).toEqual(["a#0", "a#1"]);
    expect(diff.steps.every((item) => item.status === "unchanged")).toBe(true);
    expect(diff.summary).toMatchObject({ added: 0, removed: 0, moved: 0, unchanged: 2 });
  });

  it("marks the extra duplicate as removed when a plan shrinks", () => {
    const diff = diffPlanRevisions([step("a"), step("a")], [step("a")]);

    expect(diff.steps.map((item) => `${item.key}:${item.status}`)).toEqual([
      "a#0:unchanged",
      "a#1:removed",
    ]);
    expect(diff.summary).toMatchObject({ added: 0, removed: 1, unchanged: 1 });
  });

  it("marks additions and removals without flagging order changes", () => {
    const base = [step("a"), step("b")];
    const next = [step("x"), step("a"), step("b")];

    const diff = diffPlanRevisions(base, next);
    expect(diff.steps.map((item) => `${item.key}:${item.status}`)).toEqual([
      "x#0:added",
      "a#0:unchanged",
      "b#0:unchanged",
    ]);
    expect(diff.summary).toMatchObject({ added: 1, removed: 0, moved: 0 });

    const removed = diffPlanRevisions(base, [step("b")]);
    expect(removed.steps.map((item) => `${item.key}:${item.status}`)).toEqual([
      "b#0:unchanged",
      "a#0:removed",
    ]);
  });

  it("marks reordered plans", () => {
    const base = [step("a"), step("b"), step("c")];
    const next = [step("b"), step("a"), step("c")];

    const diff = diffPlanRevisions(base, next);
    const byKey = new Map(diff.steps.map((item) => [item.key, item]));

    expect(byKey.get("a#0")?.status).toBe("moved");
    expect(byKey.get("a#0")?.orderChanged).toBe(true);
    expect(byKey.get("a#0")?.baseIndex).toBe(0);
    expect(byKey.get("a#0")?.nextIndex).toBe(1);
    expect(byKey.get("b#0")?.status).toBe("moved");
    expect(byKey.get("c#0")?.status).toBe("unchanged");
    expect(diff.summary.moved).toBe(2);
  });

  it("marks newly blocked actions when filter outcomes change", () => {
    const action = step("risky", { domain: "new-api.dev" });
    const baseContext = { policy: basePolicy, usage };
    const nextPolicy: PolicyConfig = {
      ...basePolicy,
      blockedDomains: [...basePolicy.blockedDomains, "new-api.dev"],
    };
    const nextContext = { policy: nextPolicy, usage };

    const diff = diffPlanRevisions([action], [action], { base: baseContext, next: nextContext });
    const item = diff.steps[0];

    expect(item.baseOutcome).toBe("WARN");
    expect(item.nextOutcome).toBe("BLOCK");
    expect(item.outcomeChanged).toBe(true);
    expect(item.newlyBlocked).toBe(true);
    expect(item.status).toBe("outcome_changed");
    expect(diff.summary).toMatchObject({ outcomeChanged: 1, newlyBlocked: 1 });
  });

  it("combines moved and outcome changes", () => {
    const first = step("a");
    const second = step("b", { domain: "review.example" });
    const nextContext = { policy: { ...basePolicy, blockedDomains: ["review.example"] }, usage };

    const diff = diffPlanRevisions([first, second], [second, first], {
      base: { policy: basePolicy, usage },
      next: nextContext,
    });
    const byKey = new Map(diff.steps.map((item) => [item.key, item]));

    expect(byKey.get("a#0")?.status).toBe("moved");
    expect(byKey.get("b#0")?.status).toBe("moved_and_outcome_changed");
    expect(byKey.get("b#0")?.newlyBlocked).toBe(true);
  });

  it("does not include raw prompt text in the diff shape", () => {
    const diff = diffPlanRevisions([step("a")], [step("b")]);
    const serialized = JSON.stringify(diff);

    expect(serialized).not.toContain("Goal:");
    expect(serialized).not.toContain("Context:");
    expect(diff.summary).toMatchObject({ added: 1, removed: 1 });
  });
});

describe("PlanRevisionTracker", () => {
  function revision(id: string): PlanRevision {
    return { id, createdAt: "2026-12-21T00:00:00.000Z", steps: [step(id)] };
  }

  it("resets the comparison history when the session changes", () => {
    const tracker = new PlanRevisionTracker();

    tracker.record("user:alice", revision("r1"));
    tracker.record("user:alice", revision("r2"));
    expect(tracker.getRevisions().map((item) => item.id)).toEqual(["r1", "r2"]);

    // Same session keeps history.
    expect(tracker.resetForSession("user:alice").map((item) => item.id)).toEqual(["r1", "r2"]);

    // A new session clears it.
    expect(tracker.resetForSession("user:bob")).toEqual([]);

    // Recording for another session after a prior one also starts clean.
    tracker.record("user:alice", revision("r3"));
    const nextRevisions = tracker.record("user:bob", revision("r4"));
    expect(nextRevisions.map((item) => item.id)).toEqual(["r4"]);
  });

  it("bounds the stored revision history", () => {
    const tracker = new PlanRevisionTracker(2);
    tracker.record("user:alice", revision("r1"));
    tracker.record("user:alice", revision("r2"));
    tracker.record("user:alice", revision("r3"));
    expect(tracker.getRevisions().map((item) => item.id)).toEqual(["r2", "r3"]);
  });
});
