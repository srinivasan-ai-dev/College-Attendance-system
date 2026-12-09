import { authService } from "@backend/services/auth.service";
import { ceoService } from "@backend/services/ceo.service";
import { requireCeoSession } from "@/lib/gateway";
import { Shell } from "@/features/shared/Shell";
import { TopNav } from "@/features/shared/TopNav";
import { CeoPanelView } from "@/features/ceo-panel/CeoPanelView";

export default async function CeoPage() {
  const { user } = await requireCeoSession();
  const [overview, sessions] = await Promise.all([
    ceoService.getPlatformOverview(),
    authService.listOwnSessions(user.userId, user.sessionId),
  ]);

  return (
    <Shell>
      <TopNav username={user.username} role={user.role} />
      <CeoPanelView
        currentUsername={user.username}
        initialData={{
          summary: overview.summary,
          tenants: overview.tenants,
          auditLogs: overview.auditLogs.map((l) => ({
            ...l,
            details: (l.details as { summary?: string } | null) || null,
          })),
          sessions,
        }}
      />
    </Shell>
  );
}
