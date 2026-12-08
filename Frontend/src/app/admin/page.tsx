import { requirePageSession } from "@/lib/gateway";
import { Shell } from "@/features/shared/Shell";
import { TopNav } from "@/features/shared/TopNav";
import { AdminPanelView } from "@/features/admin-panel/AdminPanelView";

export default async function AdminPage() {
  const { user, config } = await requirePageSession(["SUPER_ADMIN"]);

  return (
    <Shell>
      <TopNav
        username={user.username}
        role={user.role}
        department={user.department}
        collegeName={config.collegeName}
        tenantSlug={config.slug}
      />
      <AdminPanelView
        initialCollegeName={config.collegeName}
        initialCutoffTime={config.cutoffTime}
        initialDeptMap={config.deptMap}
        currentUsername={user.username}
        tenantSlug={config.slug}
        plan={config.plan}
        maxStudents={config.maxStudents}
        maxUsers={config.maxUsers}
      />
    </Shell>
  );
}
