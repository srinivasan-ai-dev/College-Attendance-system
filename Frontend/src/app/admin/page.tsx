import { Suspense } from "react";
import { requirePageSession } from "@/lib/gateway";
import { Shell } from "@/features/shared/Shell";
import { AdminWorkspace } from "@/features/admin-panel/AdminWorkspace";
import { PortalBootstrapProvider } from "@/features/shared/PortalBootstrap";
import {
  AdminOverviewStreamer,
  buildAdminWorkspaceProps,
} from "@/features/shared/PortalStreamers";

export default async function AdminPage() {
  const { user, config } = await requirePageSession(["SUPER_ADMIN"]);
  const workspaceProps = buildAdminWorkspaceProps(user, config);

  return (
    <PortalBootstrapProvider expectAdminOverview>
      <Suspense fallback={null}>
        <AdminOverviewStreamer
          tenantId={user.tenantId}
          sessionId={user.sessionId}
        />
      </Suspense>
      <Shell>
        <AdminWorkspace initialRoute="/admin" {...workspaceProps} />
      </Shell>
    </PortalBootstrapProvider>
  );
}
