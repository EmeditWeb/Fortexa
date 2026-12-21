import { describe, expect, it } from "vitest";

import {
  POLICY_SECTIONS,
  applyPolicyImport,
  findPolicyConflicts,
  parsePolicyImportFile,
  planPolicyImport,
  undoPolicyImport,
} from "@/lib/policy/import-export";
import type { PolicyConfig } from "@/lib/types/domain";

const basePolicy: PolicyConfig = {
  allowedDomains: ["api.safe-research.ai"],
  blockedDomains: ["wallet-drainer.evil"],
  allowedTools: ["research-pro"],
  blockedTools: ["shadow-shell"],
  perTxCapXLM: 100,
  dailyCapXLM: 300,
  maxToolCallsPerDay: 8,
  riskThreshold: 75,
  allowedHours: { start: 6, end: 23 },
};

function incoming(overrides: Partial<PolicyConfig> = {}): PolicyConfig {
  return {
    allowedDomains: ["api.safe-research.ai", "new.allowed.dev"],
    blockedDomains: ["wallet-drainer.evil", "bad.example"],
    allowedTools: ["research-pro", "market-feed"],
    blockedTools: ["shadow-shell"],
    perTxCapXLM: 120,
    dailyCapXLM: 400,
    maxToolCallsPerDay: 10,
    riskThreshold: 80,
    allowedHours: { start: 5, end: 22 },
    ...overrides,
  };
}

describe("policy selective import", () => {
  it("previews added, replaced and untouched values for selected sections", () => {
    const plan = planPolicyImport(basePolicy, incoming(), ["allowedDomains"]);

    const preview = plan.previews.find((section) => section.id === "allowedDomains");
    expect(preview).toBeDefined();
    expect(preview?.selected).toBe(true);
    expect(preview?.status).toBe("replaced");
    expect(preview?.added).toEqual(["new.allowed.dev"]);
    expect(preview?.replaced).toEqual([]);
    expect(preview?.untouched).toEqual(["api.safe-research.ai"]);

    // Unselected sections stay untouched in the merged policy.
    expect(plan.mergedPolicy.dailyCapXLM).toBe(300);
    expect(plan.mergedPolicy.allowedDomains).toEqual(["api.safe-research.ai", "new.allowed.dev"]);
    expect(plan.canApply).toBe(true);
    expect(plan.summary).toMatchObject({ selected: 1, changedSections: 1, added: 1, replaced: 0 });
  });

  it("reports replaced values when the imported list drops entries", () => {
    const imported = incoming({ allowedDomains: ["new.allowed.dev"] });
    const plan = planPolicyImport(basePolicy, imported, ["allowedDomains"]);
    const preview = plan.previews.find((section) => section.id === "allowedDomains");

    expect(preview?.added).toEqual(["new.allowed.dev"]);
    expect(preview?.replaced).toEqual(["api.safe-research.ai"]);
    expect(preview?.untouched).toEqual([]);
  });

  it("treats an empty selection as a no-op that cannot be applied", () => {
    const plan = planPolicyImport(basePolicy, incoming(), []);
    expect(plan.selectedSections).toEqual([]);
    expect(plan.hasChanges).toBe(false);
    expect(plan.canApply).toBe(false);
    expect(plan.reasons[0]).toContain("Select at least one section");

    const applied = applyPolicyImport(basePolicy, incoming(), []);
    expect(applied.ok).toBe(false);
    expect(plan.mergedPolicy).toEqual(basePolicy);
  });

  it("rejects invalid policy files with readable errors", () => {
    expect(parsePolicyImportFile("").ok).toBe(false);
    expect(parsePolicyImportFile("{ not json").ok).toBe(false);

    const emptyObject = parsePolicyImportFile("{}");
    expect(emptyObject.ok).toBe(false);
    if (!emptyObject.ok) {
      expect(emptyObject.errors.some((message) => message.includes("allowedDomains"))).toBe(true);
    }

    const invalidField = parsePolicyImportFile(
      JSON.stringify({ ...basePolicy, riskThreshold: 500 }),
    );
    expect(invalidField.ok).toBe(false);
    if (!invalidField.ok) {
      expect(invalidField.errors.some((message) => message.includes("riskThreshold"))).toBe(true);
    }

    const raw = parsePolicyImportFile(JSON.stringify(basePolicy));
    expect(raw.ok).toBe(true);

    const envelope = parsePolicyImportFile(JSON.stringify({ policy: basePolicy }));
    expect(envelope.ok).toBe(true);
    if (envelope.ok) {
      expect(envelope.policy).toEqual(basePolicy);
    }
  });

  it("explains cross-section conflicts before applying", () => {
    // Importing allowedDomains adds a domain that the current draft blocks.
    const conflictingDomains = incoming({ allowedDomains: ["wallet-drainer.evil"] });
    const domainPlan = planPolicyImport(basePolicy, conflictingDomains, ["allowedDomains"]);

    expect(domainPlan.conflicts.map((conflict) => conflict.code)).toContain(
      "domain_in_allow_and_block",
    );
    expect(domainPlan.canApply).toBe(false);
    expect(domainPlan.reasons.join(" ")).toContain("conflicts");

    // Importing a lower daily cap below the current per-tx cap conflicts.
    const capPlan = planPolicyImport(basePolicy, incoming({ dailyCapXLM: 50 }), ["dailyCapXLM"]);
    expect(capPlan.conflicts.map((conflict) => conflict.code)).toContain(
      "per_tx_cap_exceeds_daily_cap",
    );
    expect(capPlan.canApply).toBe(false);

    // Tools are checked the same way.
    const toolPlan = planPolicyImport(basePolicy, incoming({ allowedTools: ["shadow-shell"] }), [
      "allowedTools",
    ]);
    expect(toolPlan.conflicts.map((conflict) => conflict.code)).toContain(
      "tool_in_allow_and_block",
    );

    const emptyWindow = findPolicyConflicts({
      ...basePolicy,
      allowedHours: { start: 12, end: 12 },
    });
    expect(emptyWindow.map((conflict) => conflict.code)).toContain("empty_allowed_hours");
  });

  it("validates the resulting policy as a whole", () => {
    const incomingWithInvalidHours = incoming({
      allowedHours: { start: 25, end: 2 } as PolicyConfig["allowedHours"],
    });
    const plan = planPolicyImport(basePolicy, incomingWithInvalidHours, ["allowedHours"]);

    expect(plan.validationErrors.length).toBeGreaterThan(0);
    expect(plan.canApply).toBe(false);
  });

  it("applies selected sections in one operation and supports undo", () => {
    const applied = applyPolicyImport(basePolicy, incoming(), ["allowedDomains", "perTxCapXLM"]);

    expect(applied.ok).toBe(true);
    if (!applied.ok) {
      return;
    }

    expect(applied.policy.allowedDomains).toEqual(["api.safe-research.ai", "new.allowed.dev"]);
    expect(applied.policy.perTxCapXLM).toBe(120);
    // Unselected sections keep the draft values.
    expect(applied.policy.dailyCapXLM).toBe(300);
    expect(applied.policy.allowedTools).toEqual(["research-pro"]);

    // The previous draft is preserved untouched for undo.
    expect(applied.previousPolicy).toEqual(basePolicy);
    expect(basePolicy.allowedDomains).toEqual(["api.safe-research.ai"]);

    const restored = undoPolicyImport(applied.previousPolicy);
    expect(restored).toEqual(basePolicy);
    expect(restored).not.toBe(applied.previousPolicy);

    // Mutating the applied result does not leak into the undo snapshot.
    applied.policy.allowedDomains.push("mutated.example");
    expect(applied.previousPolicy.allowedDomains).toEqual(["api.safe-research.ai"]);
  });

  it("exposes a fixed typed section list", () => {
    expect(POLICY_SECTIONS.map((section) => section.id)).toContain("allowedHours");
    expect(new Set(POLICY_SECTIONS.map((section) => section.id)).size).toBe(POLICY_SECTIONS.length);
  });
});
