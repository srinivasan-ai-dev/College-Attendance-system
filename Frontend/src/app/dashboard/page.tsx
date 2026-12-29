import { redirect } from "next/navigation";
import { Suspense } from "react";
import { requirePageSession } from "@/lib/gateway";
import { Shell } from "@/features/shared/Shell";
import { TopNav } from "@/features/shared/TopNav";
import { AdminWorkspace } from "@/features/admin-panel/AdminWorkspace";
import { PortalBootstrapProvider } from "@/features/shared/PortalBootstrap";
import {
  buildAdminWorkspaceProps,
  getSortedDepartments,
  StaffReportStreamer,
} from "@/features/shared/PortalStreamers";
import { StaffDashboardView } from "@/features/staff-dashboard/StaffDashboardView";

export default async function DashboardPage() {
  const { user, config } = await requirePageSession(["STAFF", "SUPER_ADMIN"]);
  const departments = getSortedDepartments(config.deptMap);

  if (user.role === "STAFF" && !user.department) {
    redirect("/login");
  }

  const workspaceProps =
    user.role === "SUPER_ADMIN"
      ? buildAdminWorkspaceProps(user, config)
      : null;

  const initialDepartment =
    user.role === "STAFF"
      ? user.department!
      : workspaceProps?.defaultDepartment || departments[0] || "CSE";

  return (
    <PortalBootstrapProvider expectStaffReport>
      <Suspense fallback={null}>
        <StaffReportStreamer user={user} defaultDepartment={initialDepartment} />
      </Suspense>
      <Shell>
        {workspaceProps ? (
          <AdminWorkspace initialRoute="/dashboard" {...workspaceProps} />
        ) : (
          <>
            <TopNav
              username={user.username}
              role={user.role}
              department={user.department}
              collegeName={config.collegeName}
            />
            <StaffDashboardView
              initialDepartment={initialDepartment}
              departments={departments}
              canSwitchDepartment={false}
              expectServerStream
            />
          </>
        )}
      </Shell>
    </PortalBootstrapProvider>
  );
}
