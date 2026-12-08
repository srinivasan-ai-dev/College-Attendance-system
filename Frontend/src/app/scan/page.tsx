import { getISTParts } from "@backend/shared/auParser";
import { requirePageSession } from "@/lib/gateway";
import { Shell } from "@/features/shared/Shell";
import { TopNav } from "@/features/shared/TopNav";
import { ScannerView } from "@/features/scanner/ScannerView";

export default async function ScanPage() {
  const { user, config } = await requirePageSession(["SECURITY", "SUPER_ADMIN"]);
  const initialTodayKey = getISTParts().dateKey;

  return (
    <Shell>
      <TopNav
        username={user.username}
        role={user.role}
        department={user.department}
        collegeName={config.collegeName}
        tenantSlug={config.slug}
      />
      <ScannerView
        tenantId={user.tenantId}
        username={user.username}
        cutoffTime={config.cutoffTime}
        deptMap={config.deptMap}
        initialTodayKey={initialTodayKey}
      />
    </Shell>
  );
}
