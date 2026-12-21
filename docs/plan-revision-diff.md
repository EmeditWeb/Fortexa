# Plan Revision Comparison

The Console can compare two in-memory agent plan revisions so a reviewer sees
what changed before approving a new plan. The comparison never shows the raw
goal or context prompts.

Implementation:

- `src/lib/ai/plan-filter.ts` — deterministic alignment, filter outcomes, diff and session reset tracker.
- `src/components/decision-console.tsx` — revision history, selectors and accessible comparison table.

## Alignment and duplicates

Steps are aligned by `<action id>#<occurrence>`. Two steps with the same action
id stay matched in order: the first occurrence pairs with the first occurrence,
the second with the second, and so on. An unpaired step in the new plan is
`added`; an unpaired step in the base plan is `removed`.

Relative order is measured only over steps present in both plans, so a pure
addition at the start of a plan does not mark every later step as moved.

## Change markers

| Status | Meaning |
| --- | --- |
| `added` | Step exists only in the new plan |
| `removed` | Step exists only in the base plan |
| `moved` | Step order changed between the plans |
| `outcome_changed` | Same step, different filter outcome |
| `moved_and_outcome_changed` | Both order and filter outcome changed |
| `unchanged` | Same order and same filter outcome |

Filter outcomes come from `evaluatePlanFilterOutcome`, which mirrors the policy
half of the decision engine: `BLOCK` (hard block), `REQUIRE_APPROVAL` (caps),
`WARN` (medium triggers) or `APPROVE`. A step that was not `BLOCK` before and is
`BLOCK` now is flagged `newlyBlocked`.

## Session reset

`PlanRevisionTracker` keeps at most five revisions in memory. `record` and
`resetForSession` compare the session key (`user:<email>` or `anonymous`). When
the key changes, old revisions are discarded. The Console calls
`resetForSession` and clears the comparison state whenever the signed-in user
or session changes.

## Reproducible example

```ts
import { diffPlanRevisions } from "./src/lib/ai/plan-filter";
import type { AgentAction, DailyUsage, PolicyConfig } from "./src/lib/types/domain";

const usage: DailyUsage = { spentXLM: 0, toolCalls: 0, lastUpdated: "1970-01-01T00:00:00.000Z" };
const policy: PolicyConfig = {
  allowedDomains: ["api.safe-research.ai"],
  blockedDomains: ["wallet-drainer.evil"],
  allowedTools: ["research-pro"],
  blockedTools: ["shadow-shell"],
  perTxCapXLM: 100,
  dailyCapXLM: 300,
  maxToolCallsPerDay: 8,
  riskThreshold: 75,
};

const step = (id: string, domain = "api.safe-research.ai"): AgentAction => ({
  id,
  name: `Step ${id}`,
  kind: "api_payment",
  target: `https://${domain}/query`,
  domain,
  amountXLM: 10,
});

const base = [step("a"), step("b"), step("b")];
const next = [step("b", "new-api.dev"), step("a"), step("b")];
const nextPolicy = { ...policy, blockedDomains: ["wallet-drainer.evil", "new-api.dev"] };

const diff = diffPlanRevisions(base, next, {
  base: { policy, usage },
  next: { policy: nextPolicy, usage },
});

console.log(diff.steps.map((s) => `${s.key}:${s.status}:${s.nextOutcome}`));
console.log(diff.summary);
```

Expected output:

```text
[ 'b#0:moved_and_outcome_changed:BLOCK', 'a#0:moved:APPROVE', 'b#1:unchanged:APPROVE' ]
{ added: 0, removed: 0, moved: 2, outcomeChanged: 1, newlyBlocked: 1, unchanged: 1 }
```

Notes:

- `b#0` is the first duplicate `b`; it moved and is now blocked by the new policy.
- `b#1` is the second duplicate `b`; it stays aligned with the second base `b`.
- The step objects contain only action fields. Goal and context prompts are
  never passed to `diffPlanRevisions` and never appear in its result.

## Accessible comparison view

The Console section "Plan revision changes" has:

- A labelled heading and a real table with a caption and column headers.
- Labelled `<select>` controls for the base and new revisions.
- Text labels for every status and a "Newly blocked" badge, not color alone.
- A polite live region that announces the summary counts.

## Tests

`src/lib/ai/plan-filter.test.ts` covers duplicate steps, reordered plans, newly
blocked actions, moved plus outcome changes, and session reset.
