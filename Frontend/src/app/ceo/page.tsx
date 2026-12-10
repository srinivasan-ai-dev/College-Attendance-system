import { requireCeoSession } from "@/lib/gateway";
import { Shell } from "@/features/shared/Shell";
import { TopNav } from "@/features/shared/TopNav";
import { Suspense } from "react";
import { CeoPanelView } from "@/features/ceo-panel/CeoPanelView";
import { PortalBootstrapProvider } from "@/features/shared/PortalBootstrap";
import { CeoDataStreamer } from "@/features/shared/PortalStreamers";

export default async function CeoPage() {
  const { user } = await requireCeoSession();

  return (
    <PortalBootstrapProvider expectCeoData>
      <Suspense fallback={null}>
        <CeoDataStreamer userId={user.userId} sessionId={user.sessionId} />
      </Suspense>
      <Shell>
        <TopNav username={user.username} role={user.role} />
        <CeoPanelView currentUsername={user.username} expectServerStream />
      </Shell>
    </PortalBootstrapProvider>
  );
}
