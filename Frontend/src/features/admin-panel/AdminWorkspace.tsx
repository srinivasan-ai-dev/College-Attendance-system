"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useState } from "react";
import { TopNav } from "@/features/shared/TopNav";

export type AdminRoutePath = "/admin" | "/dean" | "/dashboard" | "/scan";

const VALID_ADMIN_ROUTES = new Set<string>([
  "/admin",
  "/dean",
  "/dashboard",
  "/scan",
]);

function isAdminRoutePath(href: string): href is AdminRoutePath {
  return VALID_ADMIN_ROUTES.has(href);
}

const AdminPanelView = dynamic(
  () =>
    import("@/features/admin-panel/AdminPanelView").then(
      (m) => m.AdminPanelView
    ),
  { loading: () => null }
);

const DeanOverviewView = dynamic(
  () =>
    import("@/features/dean-overview/DeanOverviewView").then(
      (m) => m.DeanOverviewView
    ),
  { loading: () => null }
);

const StaffDashboardView = dynamic(
  () =>
    import("@/features/staff-dashboard/StaffDashboardView").then(
      (m) => m.StaffDashboardView
    ),
  { loading: () => null }
);

const ScannerView = dynamic(
  () => import("@/features/scanner/ScannerView").then((m) => m.ScannerView),
  { loading: () => null }
);

export interface AdminWorkspaceProps {
  initialRoute: AdminRoutePath;
  username: string;
  collegeName: string;
  cutoffTime: string;
  deptMap: Record<string, string>;
  departments: string[];
  defaultDepartment: string;
  cacheScope: string;
  initialTodayKey: string;
}

export function AdminWorkspace({
  initialRoute,
  username,
  collegeName,
  cutoffTime,
  deptMap,
  departments,
  defaultDepartment,
  cacheScope,
  initialTodayKey,
}: AdminWorkspaceProps) {
  const [activeRoute, setActiveRoute] = useState<AdminRoutePath>(initialRoute);
  const [hasSwitched, setHasSwitched] = useState(false);

  const handleSelectRoute = useCallback(
    (href: string) => {
      if (!isAdminRoutePath(href) || href === activeRoute) return;
      setHasSwitched(true);
      setActiveRoute(href);
      try {
        if (window.location.pathname !== href) {
          window.history.pushState({ adminRoute: href }, "", href);
        }
      } catch {
        // Ignore history pushState errors
      }
    },
    [activeRoute]
  );

  useEffect(() => {
    const onPopState = () => {
      const path = window.location.pathname;
      if (isAdminRoutePath(path)) {
        setHasSwitched(true);
        setActiveRoute(path);
      }
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (initialRoute !== "/admin") {
        void import("@/features/admin-panel/AdminPanelView");
      }
      if (initialRoute !== "/dean") {
        void import("@/features/dean-overview/DeanOverviewView");
      }
      if (initialRoute !== "/dashboard") {
        void import("@/features/staff-dashboard/StaffDashboardView");
      }
      if (initialRoute !== "/scan") {
        void import("@/features/scanner/ScannerView");
      }
    }, 250);
    return () => window.clearTimeout(timer);
  }, [initialRoute]);

  const useInitialStream = !hasSwitched && activeRoute === initialRoute;

  return (
    <>
      <TopNav
        username={username}
        role="SUPER_ADMIN"
        collegeName={collegeName}
        activeRoute={activeRoute}
        onSelectAdminRoute={handleSelectRoute}
      />

      {activeRoute === "/admin" && (
        <AdminPanelView
          initialCollegeName={collegeName}
          initialCutoffTime={cutoffTime}
          initialDeptMap={deptMap}
          currentUsername={username}
          expectServerStream={useInitialStream}
        />
      )}

      {activeRoute === "/dean" && (
        <DeanOverviewView
          departments={departments}
          role="SUPER_ADMIN"
          expectServerStream={useInitialStream}
        />
      )}

      {activeRoute === "/dashboard" && (
        <StaffDashboardView
          initialDepartment={defaultDepartment}
          departments={departments}
          canSwitchDepartment
          expectServerStream={useInitialStream}
        />
      )}

      {activeRoute === "/scan" && (
        <ScannerView
          cacheScope={cacheScope}
          username={username}
          cutoffTime={cutoffTime}
          deptMap={deptMap}
          initialTodayKey={initialTodayKey}
          expectServerStream={useInitialStream}
        />
      )}
    </>
  );
}
