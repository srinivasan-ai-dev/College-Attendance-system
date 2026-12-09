import { redirect } from "next/navigation";
import { analyticsService } from "@backend/services/analytics.service";
import { requirePageSession } from "@/lib/gateway";
import { Shell } from "@/features/shared/Shell";
import { TopNav } from "@/features/shared/TopNav";
import { StaffDashboardView } from "@/features/staff-dashboard/StaffDashboardView";

export default async function DashboardPage() {
  const { user, config } = await requirePageSession(["STAFF", "SUPER_ADMIN"]);
  const departments = Array.from(new Set(Object.values(config.deptMap)));

  if (user.role === "STAFF" && !user.department) {
    redirect("/login");
  }

  const initialDepartment =
    user.role === "STAFF"
      ? user.department!
      : departments[0] || "CSE";

  const initialReport = await analyticsService.getAttendanceReport(user, {
    range: "today",
    department: initialDepartment,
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
      <StaffDashboardView
        initialDepartment={initialDepartment}
        departments={departments}
        canSwitchDepartment={user.role === "SUPER_ADMIN"}
        initialReport={initialReport}
      />
    </Shell>
  );
}
