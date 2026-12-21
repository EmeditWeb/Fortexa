"use client";

import { useRef, useState } from "react";
import { Download, Loader2, X } from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";

type ExportState =
  | { kind: "idle" }
  | { kind: "exporting" }
  | { kind: "complete"; rows: number }
  | { kind: "truncated"; rows: number; limit: number }
  | { kind: "cancelled" }
  | { kind: "error"; message: string };

const DECISION_OPTIONS = [
  { value: "", label: "All decisions" },
  { value: "APPROVE", label: "APPROVE" },
  { value: "WARN", label: "WARN" },
  { value: "REQUIRE_APPROVAL", label: "REQUIRE_APPROVAL" },
  { value: "BLOCK", label: "BLOCK" },
];

export function ActivityExportPanel() {
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [decision, setDecision] = useState("");
  const [domain, setDomain] = useState("");
  const [state, setState] = useState<ExportState>({ kind: "idle" });
  const abortRef = useRef<AbortController | null>(null);

  const exporting = state.kind === "exporting";

  function buildUrl() {
    const params = new URLSearchParams();
    if (from) params.set("from", new Date(from).toISOString());
    if (to) params.set("to", new Date(to).toISOString());
    if (decision) params.set("decision", decision);
    if (domain.trim()) params.set("domain", domain.trim());
    const query = params.toString();
    return `/api/audit/redacted-export${query ? `?${query}` : ""}`;
  }

  async function startExport() {
    const controller = new AbortController();
    abortRef.current = controller;
    setState({ kind: "exporting" });

    try {
      const response = await fetch(buildUrl(), {
        method: "GET",
        cache: "no-store",
        signal: controller.signal,
      });

      if (!response.ok) {
        let message = `Export failed (HTTP ${response.status}).`;
        try {
          const payload = (await response.json()) as { error?: string };
          if (payload.error) {
            message = payload.error;
          }
        } catch {
          // Keep the generic status message when the body is not JSON.
        }
        setState({ kind: "error", message });
        return;
      }

      const blob = await response.blob();
      const rows = Number(response.headers.get("x-fortexa-row-count") ?? "0") || 0;
      const truncated = response.headers.get("x-fortexa-truncated") === "true";
      const limit = Number(response.headers.get("x-fortexa-row-limit") ?? "0") || 0;
      const disposition = response.headers.get("Content-Disposition") ?? "";
      const filenameMatch = disposition.match(/filename=([^;]+)/);
      const filename = filenameMatch?.[1]?.trim() || "fortexa-activity-redacted.csv";

      const url = URL.createObjectURL(blob);
      try {
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = filename;
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
      } finally {
        URL.revokeObjectURL(url);
      }

      setState(
        truncated
          ? { kind: "truncated", rows, limit }
          : { kind: "complete", rows },
      );
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") {
        setState({ kind: "cancelled" });
        return;
      }
      setState({
        kind: "error",
        message: error instanceof Error ? error.message : "Export failed.",
      });
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
    }
  }

  function cancelExport() {
    abortRef.current?.abort();
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Export activity (redacted CSV)</CardTitle>
        <CardDescription>
          Download a filtered audit period with public decision fields only. Account data, memos and
          payloads are excluded.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="space-y-1 text-xs text-[hsl(var(--muted-foreground))]">
            <span className="block font-medium uppercase tracking-wider">From</span>
            <Input
              type="datetime-local"
              value={from}
              disabled={exporting}
              onChange={(event) => setFrom(event.target.value)}
              aria-label="Export start date and time"
            />
          </label>
          <label className="space-y-1 text-xs text-[hsl(var(--muted-foreground))]">
            <span className="block font-medium uppercase tracking-wider">To</span>
            <Input
              type="datetime-local"
              value={to}
              disabled={exporting}
              onChange={(event) => setTo(event.target.value)}
              aria-label="Export end date and time"
            />
          </label>
          <label className="space-y-1 text-xs text-[hsl(var(--muted-foreground))]">
            <span className="block font-medium uppercase tracking-wider">Decision</span>
            <select
              className="h-10 w-full rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--muted)/0.4)] px-3 text-sm"
              value={decision}
              disabled={exporting}
              onChange={(event) => setDecision(event.target.value)}
              aria-label="Filter by decision"
            >
              {DECISION_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1 text-xs text-[hsl(var(--muted-foreground))]">
            <span className="block font-medium uppercase tracking-wider">Domain contains</span>
            <Input
              value={domain}
              disabled={exporting}
              onChange={(event) => setDomain(event.target.value)}
              placeholder="stellar.org"
              aria-label="Filter by domain"
            />
          </label>
        </div>

        <div className="flex flex-wrap gap-2">
          <Button onClick={startExport} disabled={exporting} className="gap-2">
            {exporting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
            {exporting ? "Exporting..." : "Export redacted CSV"}
          </Button>
          {exporting ? (
            <Button variant="outline" onClick={cancelExport} className="gap-2">
              <X className="h-4 w-4" /> Cancel export
            </Button>
          ) : null}
        </div>

        <div role="status" aria-live="polite" className="text-sm">
          {state.kind === "complete" ? (
            <span className="text-emerald-300">Export complete: {state.rows} row(s) downloaded.</span>
          ) : null}
          {state.kind === "truncated" ? (
            <span className="text-amber-300">
              Export truncated: the first {state.rows} row(s) were downloaded (limit {state.limit}). Narrow
              the filters to get a complete export.
            </span>
          ) : null}
          {state.kind === "cancelled" ? (
            <span className="text-[hsl(var(--muted-foreground))]">Export cancelled. No file was saved.</span>
          ) : null}
        </div>

        {state.kind === "error" ? (
          <Alert className="border-rose-500/30 bg-rose-500/10" role="alert">
            <AlertTitle>Export failed</AlertTitle>
            <AlertDescription>{state.message}</AlertDescription>
          </Alert>
        ) : null}
      </CardContent>
    </Card>
  );
}
