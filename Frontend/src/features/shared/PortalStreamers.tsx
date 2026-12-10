import crypto from "node:crypto";
import { adminService } from "@backend/services/admin.service";
import { analyticsService } from "@backend/services/analytics.service";
import { authService } from "@backend/services/auth.service";
import { ceoService } from "@backend/services/ceo.service";
import { getISTParts } from "@backend/shared/auParser";
import type { AuthUser, UserRole } from "@backend/shared/authMiddleware";
import type { CachedTenantConfig } from "@db/client";
import type { AdminOverviewData } from "@/features/admin-panel/AdminPanelView";
import type { AdminWorkspaceProps } from "@/features/admin-panel/AdminWorkspace";
import type { CeoInitialData } from "@/features/ceo-panel/CeoPanelView";
import type { DeanInitialReport } from "@/features/dean-overview/DeanOverviewView";
import type { TodayEntry } from "@/features/scanner/ScannerView";
import { PortalDataBridge } from "@/features/shared/PortalBootstrap";
import type {
  ReportEntry,
  StaffInitialReport,
} from "@/features/staff-dashboard/StaffDashboardView";

export function buildTenantCacheScope(tenantId: string): string {
  return crypto.createHash("sha256").update(tenantId).digest("hex").slice(0, 12);
}

export function getSortedDepartments(deptMap: Record<string, string>): string[] {
  return Array.from(new Set(Object.values(deptMap))).sort();
}

export function buildAdminWorkspaceProps(
  user: AuthUser & { tenantId: string },
  config: CachedTenantConfig
): Omit<AdminWorkspaceProps, "initialRoute"> {
  const departments = getSortedDepartments(config.deptMap);
  return {
    username: user.username,
    collegeName: config.collegeName,
    cutoffTime: config.cutoffTime,
    deptMap: config.deptMap,
    departments,
    defaultDepartment: departments[0] || "CSE",
    cacheScope: buildTenantCacheScope(user.tenantId),
    initialTodayKey: getISTParts().dateKey,
  };
}

function mapReportEntries(
  raw: Awaited<ReturnType<typeof analyticsService.getAttendanceReport>>["entries"]
): ReportEntry[] {
  return raw.map((e) => ({
    id: e.id,
    regNo: e.regNo,
    studentName: e.studentName,
    department: e.department,
    yearOfStudy: e.yearOfStudy,
    timestamp: e.timestamp,
    dateKey: e.dateKey,
    minutesLate: e.minutesLate,
    entryReason: e.entryReason || undefined,
    repeatCount: e.repeatCount,
  }));
}

export async function AdminOverviewStreamer({
  tenantId,
  sessionId,
}: {
  tenantId: string;
  sessionId: string;
}) {
  try {
    const raw = await adminService.getOverview(tenantId, sessionId);
    const overview: AdminOverviewData = {
      users: raw.users.map((u) => ({
        ...u,
        role: u.role as UserRole,
      })),
      sessions: raw.sessions.map((s) => ({
        ...s,
        role: s.role as UserRole,
      })),
      logs: raw.logs,
      activeStudentCount: raw.activeStudentCount,
      activeBatches: raw.activeBatches,
      graduatedBatches: raw.graduatedBatches,
      settings: raw.settings,
    };
    return <PortalDataBridge adminOverview={overview} />;
  } catch (err) {
    console.error("[stream] AdminOverviewStreamer error:", err);
    return <PortalDataBridge failedKey="adminOverview" />;
  }
}

export async function DeanReportStreamer({ user }: { user: AuthUser }) {
  try {
    const report = await analyticsService.getAttendanceReport(user, {
      range: "today",
      year: "all",
      sort: "recent",
    });
    const payload: DeanInitialReport = {
      entries: mapReportEntries(report.entries),
      deptCounts: report.deptCounts,
      kpis: report.kpis,
      truncated: report.truncated,
    };
    return <PortalDataBridge deanReport={payload} />;
  } catch (err) {
    console.error("[stream] DeanReportStreamer error:", err);
    return <PortalDataBridge failedKey="deanReport" />;
  }
}

export async function StaffReportStreamer({
  user,
  defaultDepartment,
}: {
  user: AuthUser;
  defaultDepartment: string;
}) {
  try {
    const report = await analyticsService.getAttendanceReport(user, {
      range: "today",
      year: "all",
      search: "",
      department: user.role === "STAFF" ? undefined : defaultDepartment,
    });
    const payload: StaffInitialReport = {
      entries: mapReportEntries(report.entries),
      kpis: report.kpis,
      truncated: report.truncated,
    };
    return <PortalDataBridge staffReport={payload} />;
  } catch (err) {
    console.error("[stream] StaffReportStreamer error:", err);
    return <PortalDataBridge failedKey="staffReport" />;
  }
}

export async function ScanTodayStreamer({ user }: { user: AuthUser }) {
  try {
    const report = await analyticsService.getAttendanceReport(user, {
      range: "today",
      year: "all",
    });
    const entries: TodayEntry[] = report.entries.map((e) => ({
      id: e.id,
      regNo: e.regNo,
      studentName: e.studentName,
      department: e.department,
      yearOfStudy: e.yearOfStudy,
      timestamp: e.timestamp,
      dateKey: e.dateKey,
      minutesLate: e.minutesLate,
      entryReason: e.entryReason || undefined,
      recordedBy: e.recordedBy,
    }));
    return <PortalDataBridge todayEntries={entries} />;
  } catch (err) {
    console.error("[stream] ScanTodayStreamer error:", err);
    return <PortalDataBridge failedKey="todayEntries" />;
  }
}

export async function CeoDataStreamer({
  userId,
  sessionId,
}: {
  userId: string;
  sessionId: string;
}) {
  try {
    const [overview, sessions] = await Promise.all([
      ceoService.getPlatformOverview(),
      authService.listOwnSessions(userId, sessionId),
    ]);
    const payload: CeoInitialData = {
      summary: overview.summary,
      tenants: overview.tenants,
      auditLogs: overview.auditLogs.map((l) => ({
        id: l.id,
        actorUsername: l.actorUsername,
        action: l.action,
        targetType: l.targetType,
        targetId: l.targetId,
        details: (l.details as { summary?: string } | null) || null,
        createdAt: l.createdAt,
      })),
      sessions,
    };
    return <PortalDataBridge ceoData={payload} />;
  } catch (err) {
    console.error("[stream] CeoDataStreamer error:", err);
    return <PortalDataBridge failedKey="ceoData" />;
  }
}
