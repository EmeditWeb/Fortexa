import { evaluatePolicy } from "@/lib/policy/engine";
import type {
  AgentAction,
  DailyUsage,
  DecisionType,
  PolicyConfig,
} from "@/lib/types/domain";

export type PlanFilterOutcome = DecisionType;
export type PlanFilterContext = {
  policy: PolicyConfig;
  usage: DailyUsage;
};

export interface PlanFilterResult {
  outcome: PlanFilterOutcome;
  triggerCodes: string[];
}

/**
 * Deterministic in-memory filter outcome for one plan step against a policy
 * snapshot. It mirrors the policy half of the decision engine; no prompts or
 * network calls are involved.
 */
export function evaluatePlanFilterOutcome(
  action: AgentAction,
  context: PlanFilterContext,
): PlanFilterResult {
  const evaluation = evaluatePolicy(action, context.policy, context.usage);

  let outcome: PlanFilterOutcome = "APPROVE";
  if (evaluation.hardBlock) {
    outcome = "BLOCK";
  } else if (evaluation.requireApproval) {
    outcome = "REQUIRE_APPROVAL";
  } else if (evaluation.warning) {
    outcome = "WARN";
  }

  return {
    outcome,
    triggerCodes: evaluation.triggers.map((trigger) => trigger.code),
  };
}

export type PlanStepDiffStatus =
  | "added"
  | "removed"
  | "moved"
  | "outcome_changed"
  | "moved_and_outcome_changed"
  | "unchanged";

export interface PlanStepDiff {
  /** Deterministic alignment key: `<actionId>#<occurrence>`. */
  key: string;
  actionId: string;
  occurrence: number;
  baseAction: AgentAction | null;
  nextAction: AgentAction | null;
  /** Representative action for display: the new action when present, else the old one. */
  action: AgentAction;
  baseIndex: number | null;
  nextIndex: number | null;
  baseOutcome: PlanFilterOutcome | null;
  nextOutcome: PlanFilterOutcome | null;
  baseTriggerCodes: string[];
  nextTriggerCodes: string[];
  outcomeChanged: boolean;
  newlyBlocked: boolean;
  orderChanged: boolean;
  status: PlanStepDiffStatus;
}

export interface PlanRevisionDiff {
  steps: PlanStepDiff[];
  summary: {
    added: number;
    removed: number;
    moved: number;
    outcomeChanged: number;
    newlyBlocked: number;
    unchanged: number;
  };
}

export interface PlanRevisionDiffOptions {
  base?: PlanFilterContext;
  next?: PlanFilterContext;
}

type IndexedStep = {
  key: string;
  actionId: string;
  occurrence: number;
  action: AgentAction;
  index: number;
};

function indexSteps(steps: readonly AgentAction[]): IndexedStep[] {
  const occurrences = new Map<string, number>();

  return steps.map((action, index) => {
    const occurrence = occurrences.get(action.id) ?? 0;
    occurrences.set(action.id, occurrence + 1);
    return {
      key: `${action.id}#${occurrence}`,
      actionId: action.id,
      occurrence,
      action,
      index,
    };
  });
}

/**
 * Align steps across two in-memory plans by action id and occurrence index.
 * Duplicate actions with the same id stay aligned in a deterministic order.
 */
export function alignPlanSteps(
  baseSteps: readonly AgentAction[],
  nextSteps: readonly AgentAction[],
): Array<{ key: string; base: IndexedStep | null; next: IndexedStep | null }> {
  const baseIndexed = indexSteps(baseSteps);
  const nextIndexed = indexSteps(nextSteps);
  const baseByKey = new Map(baseIndexed.map((step) => [step.key, step]));
  const nextByKey = new Map(nextIndexed.map((step) => [step.key, step]));
  const aligned: Array<{ key: string; base: IndexedStep | null; next: IndexedStep | null }> = [];

  for (const step of nextIndexed) {
    aligned.push({ key: step.key, base: baseByKey.get(step.key) ?? null, next: step });
  }

  for (const step of baseIndexed) {
    if (!nextByKey.has(step.key)) {
      aligned.push({ key: step.key, base: step, next: null });
    }
  }

  return aligned;
}

/**
 * Explain how a revised plan differs from its base revision: additions,
 * removals, relative order changes and filter outcome changes. Raw prompts are
 * never part of the input or output.
 */
export function diffPlanRevisions(
  baseSteps: readonly AgentAction[],
  nextSteps: readonly AgentAction[],
  options: PlanRevisionDiffOptions = {},
): PlanRevisionDiff {
  const baseIndexed = indexSteps(baseSteps);
  const nextIndexed = indexSteps(nextSteps);
  const baseOrder = baseIndexed.map((step) => step.key);
  const nextOrder = nextIndexed.map((step) => step.key);
  const baseSet = new Set(baseOrder);
  const nextSet = new Set(nextOrder);

  // Rank only the steps present in both plans so pure insertions do not look
  // like order changes.
  const commonBaseOrder = baseOrder.filter((key) => nextSet.has(key));
  const commonNextOrder = nextOrder.filter((key) => baseSet.has(key));
  const baseRank = new Map(commonBaseOrder.map((key, rank) => [key, rank]));
  const nextRank = new Map(commonNextOrder.map((key, rank) => [key, rank]));

  const aligned = alignPlanSteps(baseSteps, nextSteps);

  const steps: PlanStepDiff[] = aligned.map(({ key, base, next }) => {
    const baseRanks = base ? baseRank.get(key) : undefined;
    const nextRanks = next ? nextRank.get(key) : undefined;
    const orderChanged =
      base !== null &&
      next !== null &&
      baseRanks !== undefined &&
      nextRanks !== undefined &&
      baseRanks !== nextRanks;

    const baseResult = base && options.base ? evaluatePlanFilterOutcome(base.action, options.base) : null;
    const nextResult = next && options.next ? evaluatePlanFilterOutcome(next.action, options.next) : null;
    const outcomeChanged =
      baseResult !== null &&
      nextResult !== null &&
      baseResult.outcome !== nextResult.outcome;
    const newlyBlocked = nextResult?.outcome === "BLOCK" && baseResult?.outcome !== "BLOCK";

    let status: PlanStepDiffStatus;
    if (base === null) {
      status = "added";
    } else if (next === null) {
      status = "removed";
    } else if (orderChanged && outcomeChanged) {
      status = "moved_and_outcome_changed";
    } else if (orderChanged) {
      status = "moved";
    } else if (outcomeChanged) {
      status = "outcome_changed";
    } else {
      status = "unchanged";
    }

    return {
      key,
      actionId: (next ?? base)!.actionId,
      occurrence: (next ?? base)!.occurrence,
      baseAction: base?.action ?? null,
      nextAction: next?.action ?? null,
      action: (next ?? base)!.action,
      baseIndex: base?.index ?? null,
      nextIndex: next?.index ?? null,
      baseOutcome: baseResult?.outcome ?? null,
      nextOutcome: nextResult?.outcome ?? null,
      baseTriggerCodes: baseResult?.triggerCodes ?? [],
      nextTriggerCodes: nextResult?.triggerCodes ?? [],
      outcomeChanged,
      newlyBlocked,
      orderChanged,
      status,
    };
  });

  return {
    steps,
    summary: {
      added: steps.filter((step) => step.status === "added").length,
      removed: steps.filter((step) => step.status === "removed").length,
      moved: steps.filter((step) => step.orderChanged).length,
      outcomeChanged: steps.filter((step) => step.outcomeChanged).length,
      newlyBlocked: steps.filter((step) => step.newlyBlocked).length,
      unchanged: steps.filter((step) => step.status === "unchanged").length,
    },
  };
}

export interface PlanRevision {
  id: string;
  createdAt: string;
  steps: AgentAction[];
}

function normalizeSessionKey(sessionKey: string | null | undefined): string {
  return sessionKey ?? "anonymous";
}

/**
 * Small in-memory store for plan revisions. It resets automatically when the
 * user or session changes so one reviewer never sees another session's diff.
 */
export class PlanRevisionTracker {
  private revisions: PlanRevision[] = [];
  private sessionKey: string | null = null;

  constructor(private readonly maxRevisions = 5) {}

  getSessionKey(): string | null {
    return this.sessionKey;
  }

  reset(sessionKey: string | null | undefined = null): PlanRevision[] {
    this.revisions = [];
    this.sessionKey = sessionKey === null || sessionKey === undefined ? null : normalizeSessionKey(sessionKey);
    return this.getRevisions();
  }

  resetForSession(sessionKey: string | null | undefined): PlanRevision[] {
    const normalized = normalizeSessionKey(sessionKey);
    if (this.sessionKey !== normalized) {
      this.revisions = [];
      this.sessionKey = normalized;
    }
    return this.getRevisions();
  }

  getRevisions(): PlanRevision[] {
    return [...this.revisions];
  }

  record(sessionKey: string | null | undefined, revision: PlanRevision): PlanRevision[] {
    const normalized = normalizeSessionKey(sessionKey);
    if (this.sessionKey !== normalized) {
      this.revisions = [];
      this.sessionKey = normalized;
    }

    const next = [...this.revisions, revision];
    this.revisions = next.slice(-Math.max(1, this.maxRevisions));
    return this.getRevisions();
  }
}
