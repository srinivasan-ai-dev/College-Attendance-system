import { Suspense } from "react";
import { getISTParts } from "@backend/shared/auParser";
import { requirePageSession } from "@/lib/gateway";
import { Shell } from "@/features/shared/Shell";
import { TopNav } from "@/features/shared/TopNav";
import { AdminWorkspace } from "@/features/admin-panel/AdminWorkspace";
import { PortalBootstrapProvider } from "@/features/shared/PortalBootstrap";
import {
  buildAdminWorkspaceProps,
  buildTenantCacheScope,
  ScanTodayStreamer,
} from "@/features/shared/PortalStreamers";
import { ScannerView } from "@/features/scanner/ScannerView";

export default async function ScanPage() {
  const { user, config } = await requirePageSession(["SECURITY", "SUPER_ADMIN"]);
  const workspaceProps =
    user.role === "SUPER_ADMIN"
      ? buildAdminWorkspaceProps(user, config)
      : null;
  const initialTodayKey =
    workspaceProps?.initialTodayKey || getISTParts().dateKey;
  const cacheScope =
    workspaceProps?.cacheScope || buildTenantCacheScope(user.tenantId);

  return (
    <PortalBootstrapProvider expectTodayEntries>
      <Suspense fallback={null}>
        <ScanTodayStreamer user={user} />
      </Suspense>
      <Shell>
        {workspaceProps ? (
          <AdminWorkspace initialRoute="/scan" {...workspaceProps} />
        ) : (
          <>
            <TopNav
              username={user.username}
              role={user.role}
              department={user.department}
              collegeName={config.collegeName}
            />
            <ScannerView
              cacheScope={cacheScope}
              username={user.username}
              cutoffTime={config.cutoffTime}
              deptMap={config.deptMap}
              initialTodayKey={initialTodayKey}
              expectServerStream
            />
          </>
        )}
      </Shell>
    </PortalBootstrapProvider>
  );
}
