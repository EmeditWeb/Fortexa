"use client";

import { useMemo, useState } from "react";
import { FileUp, RotateCcw, Undo2 } from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  POLICY_SECTIONS,
  applyPolicyImport,
  parsePolicyImportFile,
  planPolicyImport,
  type PolicyPreviewStatus,
  type PolicySectionId,
} from "@/lib/policy/import-export";
import type { PolicyConfig } from "@/lib/types/domain";
import { cn } from "@/lib/utils/cn";

const GROUP_LABELS: Record<string, string> = {
  domains: "Domains",
  tools: "Tools",
  limits: "Caps & thresholds",
  schedule: "Schedule",
};

const STATUS_STYLE: Record<PolicyPreviewStatus, string> = {
  added: "bg-emerald-500/15 text-emerald-300",
  replaced: "bg-amber-500/15 text-amber-300",
  untouched: "text-[hsl(var(--muted-foreground))]",
};

const STATUS_LABEL: Record<PolicyPreviewStatus, string> = {
  added: "Added",
  replaced: "Replaced",
  untouched: "Untouched",
};

export function PolicyImportExport({
  currentPolicy,
  disabled = false,
  onApply,
  canUndo = false,
  onUndo,
}: {
  currentPolicy: PolicyConfig | null;
  disabled?: boolean;
  onApply: (nextPolicy: PolicyConfig) => void;
  canUndo?: boolean;
  onUndo: () => void;
}) {
  const [fileName, setFileName] = useState<string | null>(null);
  const [importedPolicy, setImportedPolicy] = useState<PolicyConfig | null>(null);
  const [parseErrors, setParseErrors] = useState<string[]>([]);
  const [selectedSections, setSelectedSections] = useState<PolicySectionId[]>([]);
  const [applyMessage, setApplyMessage] = useState<string | null>(null);
  const [applyError, setApplyError] = useState<string | null>(null);

  const plan = useMemo(() => {
    if (!currentPolicy || !importedPolicy) {
      return null;
    }
    return planPolicyImport(currentPolicy, importedPolicy, selectedSections);
  }, [currentPolicy, importedPolicy, selectedSections]);

  async function handleFile(file: File | null) {
    setApplyMessage(null);
    setApplyError(null);
    setImportedPolicy(null);
    setParseErrors([]);
    setSelectedSections([]);
    setFileName(file?.name ?? null);

    if (!file) {
      return;
    }

    const text = await file.text();
    const parsed = parsePolicyImportFile(text);
    if (!parsed.ok) {
      setParseErrors(parsed.errors);
      return;
    }

    setImportedPolicy(parsed.policy);

    if (currentPolicy) {
      // Preselect only the sections that would change the draft.
      const preview = planPolicyImport(
        currentPolicy,
        parsed.policy,
        POLICY_SECTIONS.map((section) => section.id),
      );
      const changed = preview.previews
        .filter((section) => section.selected && section.status !== "untouched")
        .map((section) => section.id);
      setSelectedSections(changed);
    }
  }

  function toggleSection(id: PolicySectionId, checked: boolean) {
    setApplyMessage(null);
    setApplyError(null);
    setSelectedSections((current) =>
      checked ? [...new Set([...current, id])] : current.filter((value) => value !== id),
    );
  }

  function selectAll() {
    setSelectedSections(POLICY_SECTIONS.map((section) => section.id));
  }

  function clearSelection() {
    setSelectedSections([]);
  }

  function applyImport() {
    if (!currentPolicy || !importedPolicy || !plan) {
      return;
    }

    const result = applyPolicyImport(currentPolicy, importedPolicy, selectedSections);
    if (!result.ok) {
      setApplyError(result.reason);
      return;
    }

    onApply(result.policy);
    setApplyError(null);
    setApplyMessage(
      `Applied ${result.plan.summary.changedSections} section(s) to the draft. Nothing was saved to the server.`,
    );
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Import selected rule groups</CardTitle>
        <CardDescription>
          Merge selected sections of a valid policy file into this draft. Preview every change before
          applying, and undo with one step. The server is not updated until you save.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-center gap-3">
          <label className="inline-flex cursor-pointer items-center gap-2 rounded-xl border border-[hsl(var(--border))] px-3 py-2 text-sm">
            <FileUp className="h-4 w-4" />
            <span>{fileName ?? "Choose policy JSON file"}</span>
            <input
              type="file"
              accept="application/json,.json"
              className="sr-only"
              disabled={disabled}
              aria-label="Choose a policy JSON file to import"
              onChange={(event) => {
                const file = event.target.files?.[0] ?? null;
                void handleFile(file);
                event.target.value = "";
              }}
            />
          </label>
          {importedPolicy ? (
            <>
              <Button variant="outline" size="sm" onClick={selectAll} disabled={disabled}>
                Select all sections
              </Button>
              <Button variant="outline" size="sm" onClick={clearSelection} disabled={disabled}>
                Clear selection
              </Button>
            </>
          ) : null}
          {canUndo ? (
            <Button variant="outline" size="sm" onClick={onUndo} className="gap-1.5">
              <Undo2 className="h-3.5 w-3.5" /> Undo import
            </Button>
          ) : null}
        </div>

        {!currentPolicy ? (
          <p className="text-sm text-[hsl(var(--muted-foreground))]">Load the policy before importing.</p>
        ) : null}

        {parseErrors.length > 0 ? (
          <Alert className="border-rose-500/30 bg-rose-500/10" role="alert">
            <AlertTitle>Invalid policy file</AlertTitle>
            <AlertDescription>
              <ul className="list-disc space-y-1 pl-4">
                {parseErrors.map((error) => (
                  <li key={error}>{error}</li>
                ))}
              </ul>
            </AlertDescription>
          </Alert>
        ) : null}

        {importedPolicy && plan ? (
          <>
            <fieldset className="space-y-4">
              <legend className="text-sm font-semibold">Choose sections to import</legend>
              {Object.entries(GROUP_LABELS).map(([group, groupLabel]) => (
                <div key={group} className="space-y-2">
                  <p className="text-xs font-semibold uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
                    {groupLabel}
                  </p>
                  <div className="grid gap-2 md:grid-cols-2">
                    {plan.previews
                      .filter((preview) => preview.group === group)
                      .map((preview) => {
                        const checkboxId = `policy-import-${preview.id}`;
                        return (
                          <div
                            key={preview.id}
                            className={cn(
                              "rounded-xl border p-3 text-sm",
                              preview.selected
                                ? "border-[hsl(var(--accent)/0.4)] bg-[hsl(var(--accent)/0.05)]"
                                : "border-[hsl(var(--border))]",
                            )}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <label htmlFor={checkboxId} className="flex items-center gap-2 font-medium">
                                <input
                                  id={checkboxId}
                                  type="checkbox"
                                  checked={preview.selected}
                                  disabled={disabled}
                                  onChange={(event) => toggleSection(preview.id, event.target.checked)}
                                />
                                {preview.label}
                              </label>
                              <span
                                className={cn(
                                  "rounded px-2 py-0.5 text-xs font-medium",
                                  STATUS_STYLE[preview.selected ? preview.status : "untouched"],
                                )}
                              >
                                {preview.selected ? STATUS_LABEL[preview.status] : "Skipped"}
                              </span>
                            </div>
                            <p className="mt-1 text-xs text-[hsl(var(--muted-foreground))]">
                              {POLICY_SECTIONS.find((section) => section.id === preview.id)?.description}
                            </p>
                            {preview.selected && preview.status !== "untouched" ? (
                              <dl className="mt-2 space-y-1 text-xs">
                                {preview.added.length > 0 ? (
                                  <div className="flex gap-1">
                                    <dt className="font-medium text-emerald-300">Added:</dt>
                                    <dd className="break-words">{preview.added.join(", ")}</dd>
                                  </div>
                                ) : null}
                                {preview.replaced.length > 0 ? (
                                  <div className="flex gap-1">
                                    <dt className="font-medium text-amber-300">Replaced:</dt>
                                    <dd className="break-words line-through opacity-80">
                                      {preview.replaced.join(", ")}
                                    </dd>
                                  </div>
                                ) : null}
                                {preview.untouched.length > 0 ? (
                                  <div className="flex gap-1">
                                    <dt className="font-medium text-[hsl(var(--muted-foreground))]">
                                      Untouched:
                                    </dt>
                                    <dd className="break-words">{preview.untouched.join(", ")}</dd>
                                  </div>
                                ) : null}
                                {preview.added.length === 0 &&
                                preview.replaced.length === 0 &&
                                preview.untouched.length === 0 ? (
                                  <p className="text-[hsl(var(--muted-foreground))]">
                                    Order changes only. The imported list replaces the current order.
                                  </p>
                                ) : null}
                              </dl>
                            ) : null}
                          </div>
                        );
                      })}
                  </div>
                </div>
              ))}
            </fieldset>

            {plan.validationErrors.length > 0 ? (
              <Alert className="border-rose-500/30 bg-rose-500/10" role="alert">
                <AlertTitle>Resulting policy is invalid</AlertTitle>
                <AlertDescription>
                  <ul className="list-disc space-y-1 pl-4">
                    {plan.validationErrors.map((error) => (
                      <li key={error}>{error}</li>
                    ))}
                  </ul>
                </AlertDescription>
              </Alert>
            ) : null}

            {plan.conflicts.length > 0 ? (
              <Alert className="border-amber-500/30 bg-amber-500/10" role="alert">
                <AlertTitle>Conflicts to resolve before applying</AlertTitle>
                <AlertDescription>
                  <ul className="list-disc space-y-1 pl-4">
                    {plan.conflicts.map((conflict) => (
                      <li key={`${conflict.code}-${conflict.message}`}>{conflict.message}</li>
                    ))}
                  </ul>
                </AlertDescription>
              </Alert>
            ) : null}

            {plan.reasons.length > 0 ? (
              <p className="text-sm text-[hsl(var(--muted-foreground))]" role="status">
                {plan.reasons[0]}
              </p>
            ) : null}

            <div className="flex flex-wrap items-center gap-3">
              <Button
                onClick={applyImport}
                disabled={disabled || !plan.canApply}
                className="gap-2"
              >
                <RotateCcw className="h-4 w-4" />
                Apply import to draft
              </Button>
              <span className="text-xs text-[hsl(var(--muted-foreground))]">
                {plan.summary.added} added · {plan.summary.replaced} replaced · {plan.summary.untouched}{" "}
                untouched
              </span>
            </div>
          </>
        ) : null}

        {applyError ? (
          <Alert className="border-rose-500/30 bg-rose-500/10" role="alert">
            <AlertTitle>Import not applied</AlertTitle>
            <AlertDescription>{applyError}</AlertDescription>
          </Alert>
        ) : null}

        {applyMessage ? (
          <Alert
            className="border-emerald-500/25 bg-emerald-500/8"
            role="status"
            aria-live="polite"
          >
            <AlertTitle>Import applied</AlertTitle>
            <AlertDescription>{applyMessage}</AlertDescription>
          </Alert>
        ) : null}
      </CardContent>
    </Card>
  );
}
