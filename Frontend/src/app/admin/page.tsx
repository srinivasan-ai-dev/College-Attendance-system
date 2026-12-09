import { adminService } from "@backend/services/admin.service";
import { requirePageSession } from "@/lib/gateway";
import { Shell } from "@/features/shared/Shell";
import { TopNav } from "@/features/shared/TopNav";
import { AdminPanelView } from "@/features/admin-panel/AdminPanelView";

export default async function AdminPage() {
  const { user, config } = await requirePageSession(["SUPER_ADMIN"]);
  const initialOverview = await adminService.getOverview(
    user.tenantId,
    user.sessionId
  );

  return (
    <Shell>
      <TopNav
        username={user.username}
        role={user.role}
        department={user.department}
        collegeName={config.collegeName}
      />
      <AdminPanelView
        initialCollegeName={config.collegeName}
        initialCutoffTime={config.cutoffTime}
        initialDeptMap={config.deptMap}
        currentUsername={user.username}
        initialOverview={initialOverview}
      />
    </Shell>
  );
}
