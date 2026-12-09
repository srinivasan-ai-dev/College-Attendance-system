import crypto from "node:crypto";
import { getISTParts } from "@backend/shared/auParser";
import { requirePageSession } from "@/lib/gateway";
import { Shell } from "@/features/shared/Shell";
import { TopNav } from "@/features/shared/TopNav";
import { ScannerView } from "@/features/scanner/ScannerView";

export default async function ScanPage() {
  const { user, config } = await requirePageSession(["SECURITY", "SUPER_ADMIN"]);
  const initialTodayKey = getISTParts().dateKey;
  const cacheScope = crypto
    .createHash("sha256")
    .update(user.tenantId)
    .digest("hex")
    .slice(0, 12);

  return (
    <Shell>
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
      />
    </Shell>
  );
}
