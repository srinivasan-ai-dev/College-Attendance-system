import { requirePageSession } from "@/lib/gateway";
import { Shell } from "@/features/shared/Shell";
import { TopNav } from "@/features/shared/TopNav";
import { Suspense } from "react";
import { AdminWorkspace } from "@/features/admin-panel/AdminWorkspace";
import { DeanOverviewView } from "@/features/dean-overview/DeanOverviewView";
import { PortalBootstrapProvider } from "@/features/shared/PortalBootstrap";
import {
  buildAdminWorkspaceProps,
  DeanReportStreamer,
  getSortedDepartments,
} from "@/features/shared/PortalStreamers";

export default async function DeanPage() {
  const { user, config } = await requirePageSession(["DEAN", "SUPER_ADMIN"]);
  const departments = getSortedDepartments(config.deptMap);
  const isSuperAdmin = user.role === "SUPER_ADMIN";
  const workspaceProps = isSuperAdmin
    ? buildAdminWorkspaceProps(user, config)
    : null;

  return (
    <PortalBootstrapProvider expectDeanReport>
      <Suspense fallback={null}>
        <DeanReportStreamer user={user} />
      </Suspense>
      <Shell>
        {workspaceProps ? (
          <AdminWorkspace initialRoute="/dean" {...workspaceProps} />
        ) : (
          <>
            <TopNav
              username={user.username}
              role={user.role}
              department={user.department}
              collegeName={config.collegeName}
            />
            <DeanOverviewView
              departments={departments}
              role={user.role === "SUPER_ADMIN" ? "SUPER_ADMIN" : "DEAN"}
              expectServerStream
            />
          </>
        )}
      </Shell>
    </PortalBootstrapProvider>
  );
}
