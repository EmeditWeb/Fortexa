import {
  AUDIT_EXPORT_MAX_ROWS,
  AUDIT_PAGE_MAX_LIMIT,
  listAuditEntriesPage,
  type AuditFilter,
  type AuditPageCursor,
} from "@/lib/storage/audit-store";
import type { AuditEntry } from "@/lib/types/domain";
import { sanitizeCsvCell } from "@/utils/csv.utils";

/**
 * Public decision fields included in the redacted activity export. Account
 * identifiers, memos, payment quotes and raw action payloads (metadata,
 * output previews, targets) are intentionally excluded.
 */
export const REDACTED_CSV_COLUMNS = [
  "timestamp",
  "decision",
  "actionKind",
  "domain",
  "amountXLM",
  "tool",
  "triggeredPolicies",
  "riskFindings",
] as const;

export type RedactedCsvColumn = (typeof REDACTED_CSV_COLUMNS)[number];
export type RedactedCsvRow = Record<RedactedCsvColumn, string>;

export function toRedactedCsvRow(entry: AuditEntry): RedactedCsvRow {
  return {
    timestamp: entry.timestamp,
    decision: entry.decision,
    actionKind: entry.action.kind,
    domain: entry.action.domain,
    amountXLM: String(entry.action.amountXLM),
    tool: entry.action.tool ?? "",
    triggeredPolicies: entry.triggeredPolicies.join(";"),
    riskFindings: entry.riskFindings.join(";"),
  };
}

/** Escape a CSV cell: neutralize spreadsheet formulas first, then quote. */
export function escapeRedactedCsvValue(value: string): string {
  return `"${sanitizeCsvCell(value).replaceAll('"', '""')}"`;
}

export function redactedCsvHeaderLine(): string {
  return REDACTED_CSV_COLUMNS.join(",");
}

export function redactedCsvLine(entry: AuditEntry): string {
  const row = toRedactedCsvRow(entry);
  return REDACTED_CSV_COLUMNS.map((column) => escapeRedactedCsvValue(row[column])).join(",");
}

export interface CollectRedactedExportOptions {
  filter?: AuditFilter;
  /** Rows fetched per store page. Clamped by the store page limit. */
  pageSize?: number;
  /** Fixed upper bound of rows. Defaults to the store export limit. */
  maxRows?: number;
}

export interface CollectedRedactedExport {
  /** CSV lines, including the header line first. */
  lines: string[];
  rowCount: number;
  truncated: boolean;
}

/**
 * Read bounded, user-scoped pages in deterministic order and shape them into
 * redacted CSV lines. When the fixed upper bound is reached while more rows
 * exist, `truncated` is true so callers can tell partial from complete exports.
 */
export async function collectRedactedCsvLines(
  userId: string,
  options: CollectRedactedExportOptions = {},
): Promise<CollectedRedactedExport> {
  const maxRows = Math.max(1, options.maxRows ?? AUDIT_EXPORT_MAX_ROWS);
  const pageSize = Math.max(1, options.pageSize ?? AUDIT_PAGE_MAX_LIMIT);
  const lines: string[] = [redactedCsvHeaderLine()];

  let cursor: AuditPageCursor | null = null;
  let snapshot: AuditPageCursor | null = null;
  let rowCount = 0;
  let truncated = false;

  while (rowCount < maxRows) {
    const remaining = maxRows - rowCount;
    const page = await listAuditEntriesPage(userId, {
      filter: options.filter,
      cursor,
      snapshot,
      limit: Math.min(pageSize, remaining),
    });

    snapshot = page.snapshot;
    for (const entry of page.entries) {
      lines.push(redactedCsvLine(entry));
      rowCount += 1;
    }

    if (!page.hasMore) {
      break;
    }

    cursor = page.nextCursor;
    if (rowCount >= maxRows) {
      truncated = true;
      break;
    }
  }

  return { lines, rowCount, truncated };
}
