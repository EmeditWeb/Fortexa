# Paginated Redacted Activity CSV Export

The activity view can export a filtered audit period without payment details,
account identifiers, memos or raw payloads. The export is user-scoped and
bounded.

Implementation:

- `src/lib/storage/audit-store.ts` — `listAuditEntriesPage` (deterministic cursor paging).
- `src/lib/audit/redacted-export.ts` — column whitelist, formula escaping and bounded collection.
- `src/app/api/audit/redacted-export/route.ts` — streaming CSV endpoint.
- `src/components/activity-export-panel.tsx` — filters, download, cancel and error states.
- `src/app/activity/page.tsx` and `src/app/settings/page.tsx` (Activity tab) — render the panel.

## Endpoint

`GET /api/audit/redacted-export`

Requires a signed-in session (operator or viewer). The session user id is always
used, so one account can never read another account's entries.

Query filters match the existing audit export:

| Param | Meaning |
| --- | --- |
| `from`, `to` | ISO 8601 timestamps |
| `decision` | `APPROVE`, `WARN`, `REQUIRE_APPROVAL` or `BLOCK` |
| `domain` | Case-insensitive substring of the action domain |
| `actionId` | Case-insensitive substring of the action id |
| `pageSize` | Optional store page size; clamped to 1-100 |

Response headers tell a complete download from a truncated one:

| Header | Meaning |
| --- | --- |
| `x-fortexa-row-count` | Rows included in this download |
| `x-fortexa-row-limit` | Fixed upper bound (1000 rows) |
| `x-fortexa-truncated` | `true` when more rows exist beyond the limit |

The UI shows "Export complete" for `false` and "Export truncated" for `true`.
While the download runs, `Cancel export` aborts the request and reports
"Export cancelled". HTTP failures show the server error message in an alert.

## Whitelisted columns

Only these public decision fields are exported:

```text
timestamp,decision,actionKind,domain,amountXLM,tool,triggeredPolicies,riskFindings
```

Excluded on purpose: user ids, wallet keys, payment quote destinations, memos,
transaction hashes, explanations, action names, targets, metadata, output
previews and raw payloads.

Every cell is passed through `sanitizeCsvCell` before CSV quoting. Values that
start with `=`, `+`, `-` or `@` get a leading `'` so spreadsheets do not
execute them; embedded quotes are doubled.

## Paging guarantees

- Order is deterministic: `timestamp DESC`, then `id DESC`. Equal timestamps
  never swap between pages.
- The first page captures a `snapshot` cursor. Later pages only read entries at
  or before that snapshot, so inserts that arrive after the export starts
  (newer timestamps, or same timestamp with a higher id) do not shift or repeat
  rows.
- A `cursor` walks strictly older entries. Each page is limited to at most 100
  rows, and the whole export stops at 1000 rows.

## Reproducible example

Seed three entries for `user-a` and one for `user-b`, then run the collector:

```ts
import { collectRedactedCsvLines } from "./src/lib/audit/redacted-export";

const result = await collectRedactedCsvLines("user-a", { pageSize: 1, maxRows: 2 });
console.log({ rowCount: result.rowCount, truncated: result.truncated });
console.log(result.lines.join("\n"));
```

Expected output when `user-a` has entries at 10:00, 11:00 and 12:00:

```text
{ rowCount: 2, truncated: true }
timestamp,decision,actionKind,domain,amountXLM,tool,triggeredPolicies,riskFindings
"2026-12-20T12:00:00.000Z","APPROVE","api_payment","api.safe-research.ai","25","research-pro","",""
"2026-12-20T11:00:00.000Z","APPROVE","api_payment","api.safe-research.ai","25","research-pro","",""
```

The 10:00 row and every `user-b` row are absent. With `maxRows: 3` the same call
returns `{ rowCount: 3, truncated: false }`.

HTTP example:

```bash
curl -b /tmp/fortexa-cookies.txt \
  "http://localhost:3001/api/audit/redacted-export?decision=BLOCK&from=2026-12-20T00:00:00Z" \
  -D -
```

Expected headers include:

```text
content-type: text/csv; charset=utf-8
content-disposition: attachment; filename=fortexa-activity-redacted-2026-12-21.csv
x-fortexa-row-count: 1
x-fortexa-row-limit: 1000
x-fortexa-truncated: false
```

## Tests

- `src/lib/storage/audit-store.paging.test.ts` — equal timestamps, concurrent inserts, account isolation, filters, upper bound.
- `src/lib/audit/redacted-export.test.ts` — whitelist, formula escaping, special characters, truncation.
- `src/app/api/audit/redacted-export/route.test.ts` — auth, filters, redaction headers and account isolation.
