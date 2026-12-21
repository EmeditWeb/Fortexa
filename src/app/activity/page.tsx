import { cookies } from "next/headers";

import { ActivityExportPanel } from "@/components/activity-export-panel";
import { ActivityTimeline } from "@/components/activity-timeline";
import { AUTH_COOKIE_KEY, verifySessionToken } from "@/lib/auth/session";
import { listAuditEntries } from "@/lib/storage/audit-store";

export default async function ActivityPage() {
  const cookieStore = await cookies();
  const sessionToken = cookieStore.get(AUTH_COOKIE_KEY)?.value;
  const session = sessionToken ? verifySessionToken(sessionToken) : null;
  const userId = session?.userId;
  const entries = userId ? await listAuditEntries(userId) : [];

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <ActivityExportPanel />
      <ActivityTimeline entries={entries} />
    </div>
  );
}
