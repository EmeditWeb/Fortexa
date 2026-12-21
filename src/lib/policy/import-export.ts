import type { PolicyConfig } from "@/lib/types/domain";
import { policyConfigSchema } from "@/lib/validation/schemas";

export type PolicySectionId =
  | "allowedDomains"
  | "blockedDomains"
  | "allowedTools"
  | "blockedTools"
  | "perTxCapXLM"
  | "dailyCapXLM"
  | "maxToolCallsPerDay"
  | "riskThreshold"
  | "allowedHours";

export type PolicySectionGroup = "domains" | "tools" | "limits" | "schedule";
export type PolicySectionKind = "list" | "number" | "hours";

export interface PolicySectionDefinition {
  id: PolicySectionId;
  label: string;
  group: PolicySectionGroup;
  kind: PolicySectionKind;
  description: string;
}

/** Fixed, typed list of the rule groups a policy file can contribute. */
export const POLICY_SECTIONS: readonly PolicySectionDefinition[] = [
  {
    id: "allowedDomains",
    label: "Allowed domains",
    group: "domains",
    kind: "list",
    description: "Hostnames the agent may call.",
  },
  {
    id: "blockedDomains",
    label: "Blocked domains",
    group: "domains",
    kind: "list",
    description: "Hostnames the agent must never call.",
  },
  {
    id: "allowedTools",
    label: "Allowed tools",
    group: "tools",
    kind: "list",
    description: "Tools the agent may use.",
  },
  {
    id: "blockedTools",
    label: "Blocked tools",
    group: "tools",
    kind: "list",
    description: "Tools the agent must never use.",
  },
  {
    id: "perTxCapXLM",
    label: "Per-transaction cap",
    group: "limits",
    kind: "number",
    description: "Maximum XLM per single transaction.",
  },
  {
    id: "dailyCapXLM",
    label: "Daily cap",
    group: "limits",
    kind: "number",
    description: "Maximum XLM per day.",
  },
  {
    id: "maxToolCallsPerDay",
    label: "Max tool calls per day",
    group: "limits",
    kind: "number",
    description: "Maximum tool calls allowed per day.",
  },
  {
    id: "riskThreshold",
    label: "Risk threshold",
    group: "limits",
    kind: "number",
    description: "Risk score at which manual approval is required.",
  },
  {
    id: "allowedHours",
    label: "Allowed hours",
    group: "schedule",
    kind: "hours",
    description: "Operating window (start hour and end hour, 0-23).",
  },
];

const SECTION_BY_ID = new Map<PolicySectionId, PolicySectionDefinition>(
  POLICY_SECTIONS.map((section) => [section.id, section]),
);

export type PolicyPreviewStatus = "added" | "replaced" | "untouched";

export interface SectionPreview {
  id: PolicySectionId;
  label: string;
  group: PolicySectionGroup;
  kind: PolicySectionKind;
  selected: boolean;
  status: PolicyPreviewStatus;
  /** Values the imported section adds to the draft. */
  added: string[];
  /** Values in the current draft that the imported section replaces. */
  replaced: string[];
  /** Values shared by the current draft and the imported section. */
  untouched: string[];
}

export interface PolicyConflict {
  code:
    | "domain_in_allow_and_block"
    | "tool_in_allow_and_block"
    | "per_tx_cap_exceeds_daily_cap"
    | "empty_allowed_hours";
  sections: PolicySectionId[];
  message: string;
}

export interface PolicyImportPlan {
  selectedSections: PolicySectionId[];
  mergedPolicy: PolicyConfig;
  previews: SectionPreview[];
  validationErrors: string[];
  conflicts: PolicyConflict[];
  hasChanges: boolean;
  canApply: boolean;
  reasons: string[];
  summary: {
    selected: number;
    changedSections: number;
    added: number;
    replaced: number;
    untouched: number;
  };
}

export type PolicyImportParseResult =
  | { ok: true; policy: PolicyConfig }
  | { ok: false; errors: string[] };

export type PolicyImportApplyResult =
  | { ok: true; policy: PolicyConfig; previousPolicy: PolicyConfig; plan: PolicyImportPlan }
  | { ok: false; plan: PolicyImportPlan; reason: string };

export function clonePolicy(policy: PolicyConfig): PolicyConfig {
  return {
    ...policy,
    allowedDomains: [...policy.allowedDomains],
    blockedDomains: [...policy.blockedDomains],
    allowedTools: [...policy.allowedTools],
    blockedTools: [...policy.blockedTools],
    allowedHours: policy.allowedHours ? { ...policy.allowedHours } : undefined,
  };
}

/**
 * Parse and validate a policy file. Accepts either a raw PolicyConfig object or
 * an envelope shaped like `{ "policy": { ... } }`.
 */
export function parsePolicyImportFile(text: string): PolicyImportParseResult {
  if (!text.trim()) {
    return { ok: false, errors: ["The policy file is empty."] };
  }

  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    const detail = error instanceof Error ? error.message : "unknown parse error";
    return { ok: false, errors: [`The policy file is not valid JSON (${detail}).`] };
  }

  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, errors: ["The policy file must contain a JSON object."] };
  }

  const envelope = raw as Record<string, unknown>;
  const candidate =
    envelope.policy !== null && typeof envelope.policy === "object" && !Array.isArray(envelope.policy)
      ? envelope.policy
      : raw;

  const parsed = policyConfigSchema.safeParse(candidate);
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.map(
        (issue) => `${issue.path.join(".") || "policy"}: ${issue.message}`,
      ),
    };
  }

  return { ok: true, policy: clonePolicy(parsed.data as PolicyConfig) };
}

/**
 * Explain semantic conflicts that a schema check alone cannot catch, such as a
 * domain that is both allowed and blocked.
 */
export function findPolicyConflicts(policy: PolicyConfig): PolicyConflict[] {
  const conflicts: PolicyConflict[] = [];
  const blockedDomains = new Set(policy.blockedDomains.map((value) => value.toLowerCase()));

  for (const domain of policy.allowedDomains) {
    if (blockedDomains.has(domain.toLowerCase())) {
      conflicts.push({
        code: "domain_in_allow_and_block",
        sections: ["allowedDomains", "blockedDomains"],
        message: `Domain "${domain}" is in both allowed and blocked domains.`,
      });
    }
  }

  const blockedTools = new Set(policy.blockedTools);

  for (const tool of policy.allowedTools) {
    if (blockedTools.has(tool)) {
      conflicts.push({
        code: "tool_in_allow_and_block",
        sections: ["allowedTools", "blockedTools"],
        message: `Tool "${tool}" is in both allowed and blocked tools.`,
      });
    }
  }

  if (policy.perTxCapXLM > policy.dailyCapXLM) {
    conflicts.push({
      code: "per_tx_cap_exceeds_daily_cap",
      sections: ["perTxCapXLM", "dailyCapXLM"],
      message: `Per-transaction cap (${policy.perTxCapXLM} XLM) is higher than the daily cap (${policy.dailyCapXLM} XLM).`,
    });
  }

  if (policy.allowedHours && policy.allowedHours.start >= policy.allowedHours.end) {
    conflicts.push({
      code: "empty_allowed_hours",
      sections: ["allowedHours"],
      message: `Allowed hours window (${policy.allowedHours.start}-${policy.allowedHours.end}) must end after it starts.`,
    });
  }

  return conflicts;
}

function formatHours(hours: PolicyConfig["allowedHours"]): string {
  return hours ? `${hours.start}-${hours.end}` : "none";
}

function arraysEqual(left: string[], right: string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function sectionValuesEqual(
  current: PolicyConfig,
  incoming: PolicyConfig,
  section: PolicySectionDefinition,
): boolean {
  switch (section.id) {
    case "allowedDomains":
      return arraysEqual(current.allowedDomains, incoming.allowedDomains);
    case "blockedDomains":
      return arraysEqual(current.blockedDomains, incoming.blockedDomains);
    case "allowedTools":
      return arraysEqual(current.allowedTools, incoming.allowedTools);
    case "blockedTools":
      return arraysEqual(current.blockedTools, incoming.blockedTools);
    case "perTxCapXLM":
      return current.perTxCapXLM === incoming.perTxCapXLM;
    case "dailyCapXLM":
      return current.dailyCapXLM === incoming.dailyCapXLM;
    case "maxToolCallsPerDay":
      return current.maxToolCallsPerDay === incoming.maxToolCallsPerDay;
    case "riskThreshold":
      return current.riskThreshold === incoming.riskThreshold;
    case "allowedHours":
      return (
        current.allowedHours?.start === incoming.allowedHours?.start &&
        current.allowedHours?.end === incoming.allowedHours?.end
      );
  }
}

function buildListPreview(
  values: string[],
  incomingValues: string[],
): Pick<SectionPreview, "added" | "replaced" | "untouched"> {
  const currentSet = new Set(values);
  const incomingSet = new Set(incomingValues);

  return {
    added: incomingValues.filter((value) => !currentSet.has(value)),
    replaced: values.filter((value) => !incomingSet.has(value)),
    untouched: incomingValues.filter((value) => currentSet.has(value)),
  };
}

function buildPreview(
  section: PolicySectionDefinition,
  current: PolicyConfig,
  incoming: PolicyConfig,
  selected: boolean,
): SectionPreview {
  const same = sectionValuesEqual(current, incoming, section);

  if (section.kind === "list") {
    const values = current[section.id] as string[];
    const incomingValues = incoming[section.id] as string[];
    const preview = buildListPreview(values, incomingValues);
    const status: PolicyPreviewStatus =
      selected && !same ? (values.length === 0 ? "added" : "replaced") : "untouched";

    return {
      id: section.id,
      label: section.label,
      group: section.group,
      kind: section.kind,
      selected,
      status,
      ...preview,
    };
  }

  if (section.kind === "number") {
    const currentValue = current[section.id] as number;
    const incomingValue = incoming[section.id] as number;

    return {
      id: section.id,
      label: section.label,
      group: section.group,
      kind: section.kind,
      selected,
      status: selected && !same ? "replaced" : "untouched",
      added: same ? [] : [String(incomingValue)],
      replaced: same ? [] : [String(currentValue)],
      untouched: same ? [String(currentValue)] : [],
    };
  }

  const currentHours = formatHours(current.allowedHours);
  const incomingHours = formatHours(incoming.allowedHours);

  return {
    id: section.id,
    label: section.label,
    group: section.group,
    kind: section.kind,
    selected,
    status: selected && !same ? (current.allowedHours ? "replaced" : "added") : "untouched",
    added: same ? [] : [incomingHours],
    replaced: same || !current.allowedHours ? [] : [currentHours],
    untouched: same ? [currentHours] : [],
  };
}

function mergeSections(
  current: PolicyConfig,
  incoming: PolicyConfig,
  selectedSections: PolicySectionId[],
): PolicyConfig {
  const merged = clonePolicy(current);

  for (const id of selectedSections) {
    switch (id) {
      case "allowedDomains":
        merged.allowedDomains = [...incoming.allowedDomains];
        break;
      case "blockedDomains":
        merged.blockedDomains = [...incoming.blockedDomains];
        break;
      case "allowedTools":
        merged.allowedTools = [...incoming.allowedTools];
        break;
      case "blockedTools":
        merged.blockedTools = [...incoming.blockedTools];
        break;
      case "perTxCapXLM":
        merged.perTxCapXLM = incoming.perTxCapXLM;
        break;
      case "dailyCapXLM":
        merged.dailyCapXLM = incoming.dailyCapXLM;
        break;
      case "maxToolCallsPerDay":
        merged.maxToolCallsPerDay = incoming.maxToolCallsPerDay;
        break;
      case "riskThreshold":
        merged.riskThreshold = incoming.riskThreshold;
        break;
      case "allowedHours":
        merged.allowedHours = incoming.allowedHours ? { ...incoming.allowedHours } : undefined;
        break;
    }
  }

  return merged;
}

function validatePolicyAsWhole(policy: PolicyConfig): string[] {
  const parsed = policyConfigSchema.safeParse(policy);
  if (parsed.success) {
    return [];
  }

  return parsed.error.issues.map(
    (issue) => `${issue.path.join(".") || "policy"}: ${issue.message}`,
  );
}

/**
 * Build a dry-run plan for importing selected sections of `incoming` into the
 * current draft. The plan never mutates its inputs.
 */
export function planPolicyImport(
  current: PolicyConfig,
  incoming: PolicyConfig,
  selectedSections: readonly PolicySectionId[],
): PolicyImportPlan {
  const requested = new Set(selectedSections);
  const selected = POLICY_SECTIONS.filter((section) => requested.has(section.id)).map(
    (section) => section.id,
  );
  const selectedSet = new Set(selected);

  const previews = POLICY_SECTIONS.map((section) =>
    buildPreview(section, current, incoming, selectedSet.has(section.id)),
  );

  const mergedPolicy = mergeSections(current, incoming, selected);
  const validationErrors = validatePolicyAsWhole(mergedPolicy);
  const conflicts = findPolicyConflicts(mergedPolicy);
  const changedSections = selected.filter((id) => {
    const definition = SECTION_BY_ID.get(id);
    return definition ? !sectionValuesEqual(current, incoming, definition) : false;
  });
  const hasChanges = changedSections.length > 0;

  const selectedPreviews = previews.filter((preview) => preview.selected);
  const summary = {
    selected: selected.length,
    changedSections: changedSections.length,
    added: selectedPreviews.reduce((total, preview) => total + preview.added.length, 0),
    replaced: selectedPreviews.reduce((total, preview) => total + preview.replaced.length, 0),
    untouched: selectedPreviews.reduce((total, preview) => total + preview.untouched.length, 0),
  };

  const reasons: string[] = [];
  if (selected.length === 0) {
    reasons.push("Select at least one section to import.");
  } else if (!hasChanges) {
    reasons.push("The selected sections already match the current draft.");
  }
  if (validationErrors.length > 0) {
    reasons.push("The resulting policy does not pass schema validation.");
  }
  if (conflicts.length > 0) {
    reasons.push("The resulting policy contains conflicts. Resolve them before applying.");
  }

  return {
    selectedSections: selected,
    mergedPolicy,
    previews,
    validationErrors,
    conflicts,
    hasChanges,
    canApply: selected.length > 0 && hasChanges && validationErrors.length === 0 && conflicts.length === 0,
    reasons,
    summary,
  };
}

/**
 * Apply the import plan as one operation. Returns the merged policy and the
 * previous draft so the caller can undo with a single assignment.
 */
export function applyPolicyImport(
  current: PolicyConfig,
  incoming: PolicyConfig,
  selectedSections: readonly PolicySectionId[],
): PolicyImportApplyResult {
  const plan = planPolicyImport(current, incoming, selectedSections);

  if (!plan.canApply) {
    return {
      ok: false,
      plan,
      reason: plan.reasons[0] ?? "The import cannot be applied.",
    };
  }

  return {
    ok: true,
    policy: clonePolicy(plan.mergedPolicy),
    previousPolicy: clonePolicy(current),
    plan,
  };
}

export function undoPolicyImport(previousPolicy: PolicyConfig): PolicyConfig {
  return clonePolicy(previousPolicy);
}
