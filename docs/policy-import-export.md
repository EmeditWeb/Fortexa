# Selective Policy Import and Export

Fortexa lets an operator merge selected sections of a valid policy file into the
current draft. The import is a dry-run plan first, and applies to the editor as
one reversible operation. It never saves to the server; `Save Policy` is still a
separate, explicit step.

Implementation:

- `src/lib/policy/import-export.ts` — typed sections, validation, preview, conflict checks, apply and undo helpers.
- `src/components/policy-import-export.tsx` — section picker, preview, conflict display and undo button.
- `src/components/policy-editor.tsx` — holds the draft and the single undo snapshot.

## Rule groups

Each `PolicyConfig` field is a typed section (`POLICY_SECTIONS`):

| Group | Sections |
| --- | --- |
| `domains` | `allowedDomains`, `blockedDomains` |
| `tools` | `allowedTools`, `blockedTools` |
| `limits` | `perTxCapXLM`, `dailyCapXLM`, `maxToolCallsPerDay`, `riskThreshold` |
| `schedule` | `allowedHours` |

Selecting a section replaces that section of the draft with the imported
section. Unselected sections keep the draft value.

## Conflict checks

Before an import can apply, the merged policy is validated as a whole:

- Schema validation with `policyConfigSchema` (for example `riskThreshold` must be 1-100).
- `domain_in_allow_and_block` — a domain is in both allowed and blocked domains (case-insensitive).
- `tool_in_allow_and_block` — a tool is in both allowed and blocked tools.
- `per_tx_cap_exceeds_daily_cap` — `perTxCapXLM > dailyCapXLM`.
- `empty_allowed_hours` — `allowedHours.start >= allowedHours.end`.

Every conflict names the sections involved and the reason. Conflicts block the
apply button until the selection or the draft is changed.

## Preview output

For each selected section the plan reports:

- `added` — imported values that are not in the draft yet.
- `replaced` — draft values that the imported section drops.
- `untouched` — values present in both the draft and the imported section.

## Reproducible example

```ts
import {
  applyPolicyImport,
  parsePolicyImportFile,
  planPolicyImport,
  undoPolicyImport,
} from "./src/lib/policy/import-export";
import type { PolicyConfig } from "./src/lib/types/domain";

const draft: PolicyConfig = {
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

const file = JSON.stringify({
  ...draft,
  allowedDomains: ["api.safe-research.ai", "new.allowed.dev"],
  perTxCapXLM: 120,
});

const parsed = parsePolicyImportFile(file);
if (!parsed.ok) throw new Error(parsed.errors.join(", "));

const plan = planPolicyImport(draft, parsed.policy, ["allowedDomains", "perTxCapXLM"]);
console.log({
  added: plan.previews.find((p) => p.id === "allowedDomains")?.added,
  replaced: plan.previews.find((p) => p.id === "allowedDomains")?.replaced,
  untouched: plan.previews.find((p) => p.id === "allowedDomains")?.untouched,
  canApply: plan.canApply,
  summary: plan.summary,
});

const applied = applyPolicyImport(draft, parsed.policy, ["allowedDomains", "perTxCapXLM"]);
if (!applied.ok) throw new Error(applied.reason);

console.log(applied.policy.allowedDomains, applied.policy.perTxCapXLM, applied.policy.dailyCapXLM);
console.log(undoPolicyImport(applied.previousPolicy).allowedDomains);
```

Expected output:

```text
{
  added: [ 'new.allowed.dev' ],
  replaced: [],
  untouched: [ 'api.safe-research.ai' ],
  canApply: true,
  summary: { selected: 2, changedSections: 2, added: 1, replaced: 0, untouched: 1 }
}
[ 'api.safe-research.ai', 'new.allowed.dev' ] 120 300
[ 'api.safe-research.ai' ]
```

Notes:

- `dailyCapXLM` stays `300` because its section was not selected.
- Undo restores the previous draft snapshot in one assignment; the imported
  result and the snapshot are separate copies.
- An empty selection returns `canApply: false` with the reason
  `Select at least one section to import.`

## Tests

`src/lib/policy/import-export.test.ts` covers empty selections, invalid files,
cross-section conflicts, whole-policy validation, apply and undo.
