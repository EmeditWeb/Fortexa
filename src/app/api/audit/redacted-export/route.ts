import { NextRequest, NextResponse } from "next/server";

import { collectRedactedCsvLines } from "@/lib/audit/redacted-export";
import { requireAuth } from "@/lib/auth/require-auth";
import { jsonWithRequestContext } from "@/lib/observability/http";
import { getRequestLogContext, logError, logInfo, logWarn } from "@/lib/observability/logger";
import {
  AUDIT_EXPORT_MAX_ROWS,
  AUDIT_PAGE_MAX_LIMIT,
  validateAuditFilter,
  type AuditFilter,
} from "@/lib/storage/audit-store";

export const runtime = "nodejs";

const CHUNK_LINES = 50;

export async function GET(request: NextRequest) {
  const startedAtMs = Date.now();
  const context = getRequestLogContext(request, "/api/audit/redacted-export");
  const auth = requireAuth(request);

  if (!auth.ok) {
    logWarn("Redacted activity export unauthorized", context);
    return auth.response;
  }

  const filter: AuditFilter = {
    from: request.nextUrl.searchParams.get("from") ?? undefined,
    to: request.nextUrl.searchParams.get("to") ?? undefined,
    decision: request.nextUrl.searchParams.get("decision") ?? undefined,
    domain: request.nextUrl.searchParams.get("domain") ?? undefined,
    actionId: request.nextUrl.searchParams.get("actionId") ?? undefined,
  };

  const validationError = validateAuditFilter(filter);
  if (validationError) {
    return jsonWithRequestContext(request, {
      route: "/api/audit/redacted-export",
      startedAtMs,
      status: 400,
      body: { error: validationError },
    });
  }

  const rawPageSize = Number(request.nextUrl.searchParams.get("pageSize") ?? "");
  const pageSize =
    Number.isFinite(rawPageSize) && rawPageSize > 0
      ? Math.min(Math.floor(rawPageSize), AUDIT_PAGE_MAX_LIMIT)
      : AUDIT_PAGE_MAX_LIMIT;

  try {
    const { lines, rowCount, truncated } = await collectRedactedCsvLines(auth.session.userId, {
      filter,
      pageSize,
      maxRows: AUDIT_EXPORT_MAX_ROWS,
    });

    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let index = 0; index < lines.length; index += CHUNK_LINES) {
          const chunk = lines.slice(index, index + CHUNK_LINES).join("\n");
          controller.enqueue(encoder.encode(`${chunk}\n`));
        }
        controller.close();
      },
    });

    const filename = `fortexa-activity-redacted-${new Date().toISOString().slice(0, 10)}.csv`;
    logInfo("Redacted activity export success", {
      ...context,
      userId: auth.session.userId,
      rowCount,
      truncated,
    });

    return new NextResponse(stream, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename=${filename}`,
        "Cache-Control": "no-store",
        "x-fortexa-truncated": truncated ? "true" : "false",
        "x-fortexa-row-count": String(rowCount),
        "x-fortexa-row-limit": String(AUDIT_EXPORT_MAX_ROWS),
        "x-request-id": request.headers.get("x-request-id") ?? crypto.randomUUID(),
      },
    });
  } catch (error) {
    logError("Redacted activity export internal error", {
      ...context,
      userId: auth.session.userId,
      detail: error instanceof Error ? error.message : "unknown",
    });

    return jsonWithRequestContext(request, {
      route: "/api/audit/redacted-export",
      startedAtMs,
      status: 500,
      body: {
        error: error instanceof Error ? error.message : "Failed to export redacted activity.",
      },
    });
  }
}
