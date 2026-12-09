import { analyticsService } from "@backend/services/analytics.service";
import { requirePageSession } from "@/lib/gateway";
import { Shell } from "@/features/shared/Shell";
import { TopNav } from "@/features/shared/TopNav";
import { DeanOverviewView } from "@/features/dean-overview/DeanOverviewView";

export default async function DeanPage() {
  const { user, config } = await requirePageSession(["DEAN", "SUPER_ADMIN"]);
  const departments = Array.from(new Set(Object.values(config.deptMap)));
  const initialReport = await analyticsService.getAttendanceReport(user, {
    range: "today",
    department: "all",
    year: "all",
    sort: "recent",
    search: "",
  });

  return (
    <Shell>
      <TopNav
        username={user.username}
        role={user.role}
        department={user.department}
        collegeName={config.collegeName}
      />
      <DeanOverviewView
        departments={departments}
        role={user.role === "SUPER_ADMIN" ? "SUPER_ADMIN" : "DEAN"}
        initialReport={initialReport}
      />
    </Shell>
  );
}
