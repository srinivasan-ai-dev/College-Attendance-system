"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import type { AdminOverviewData } from "../admin-panel/AdminPanelView";
import type { DeanInitialReport } from "../dean-overview/DeanOverviewView";
import type { StaffInitialReport } from "../staff-dashboard/StaffDashboardView";
import type { TodayEntry } from "../scanner/ScannerView";
import type { CeoInitialData } from "../ceo-panel/CeoPanelView";

export type PortalStreamKey =
  | "adminOverview"
  | "deanReport"
  | "staffReport"
  | "todayEntries"
  | "ceoData";

export interface PortalBootstrapPayload {
  adminOverview?: AdminOverviewData;
  deanReport?: DeanInitialReport;
  staffReport?: StaffInitialReport;
  todayEntries?: TodayEntry[];
  ceoData?: CeoInitialData;
  failedKey?: PortalStreamKey;
}

interface PortalBootstrapContextValue {
  adminOverview: AdminOverviewData | undefined;
  deanReport: DeanInitialReport | undefined;
  staffReport: StaffInitialReport | undefined;
  todayEntries: TodayEntry[] | undefined;
  ceoData: CeoInitialData | undefined;
  expecting: Record<PortalStreamKey, boolean>;
  failed: Record<PortalStreamKey, boolean>;
  publish: (payload: PortalBootstrapPayload) => void;
}

const DEFAULT_FLAGS: Record<PortalStreamKey, boolean> = {
  adminOverview: false,
  deanReport: false,
  staffReport: false,
  todayEntries: false,
  ceoData: false,
};

const PortalBootstrapContext = createContext<PortalBootstrapContextValue | null>(null);

export function PortalBootstrapProvider({
  children,
  expectAdminOverview = false,
  expectDeanReport = false,
  expectStaffReport = false,
  expectTodayEntries = false,
  expectCeoData = false,
}: {
  children: ReactNode;
  expectAdminOverview?: boolean;
  expectDeanReport?: boolean;
  expectStaffReport?: boolean;
  expectTodayEntries?: boolean;
  expectCeoData?: boolean;
}) {
  const [adminOverview, setAdminOverview] = useState<AdminOverviewData | undefined>(undefined);
  const [deanReport, setDeanReport] = useState<DeanInitialReport | undefined>(undefined);
  const [staffReport, setStaffReport] = useState<StaffInitialReport | undefined>(undefined);
  const [todayEntries, setTodayEntries] = useState<TodayEntry[] | undefined>(undefined);
  const [ceoData, setCeoData] = useState<CeoInitialData | undefined>(undefined);
  const [failed, setFailed] = useState<Record<PortalStreamKey, boolean>>(DEFAULT_FLAGS);

  const expecting = useMemo<Record<PortalStreamKey, boolean>>(
    () => ({
      adminOverview: expectAdminOverview,
      deanReport: expectDeanReport,
      staffReport: expectStaffReport,
      todayEntries: expectTodayEntries,
      ceoData: expectCeoData,
    }),
    [
      expectAdminOverview,
      expectDeanReport,
      expectStaffReport,
      expectTodayEntries,
      expectCeoData,
    ]
  );

  const publish = useCallback((payload: PortalBootstrapPayload) => {
    if (payload.adminOverview !== undefined) setAdminOverview(payload.adminOverview);
    if (payload.deanReport !== undefined) setDeanReport(payload.deanReport);
    if (payload.staffReport !== undefined) setStaffReport(payload.staffReport);
    if (payload.todayEntries !== undefined) setTodayEntries(payload.todayEntries);
    if (payload.ceoData !== undefined) setCeoData(payload.ceoData);
    if (payload.failedKey) {
      const key = payload.failedKey;
      setFailed((prev) => (prev[key] ? prev : { ...prev, [key]: true }));
    }
  }, []);

  const value = useMemo<PortalBootstrapContextValue>(
    () => ({
      adminOverview,
      deanReport,
      staffReport,
      todayEntries,
      ceoData,
      expecting,
      failed,
      publish,
    }),
    [adminOverview, deanReport, staffReport, todayEntries, ceoData, expecting, failed, publish]
  );

  return (
    <PortalBootstrapContext.Provider value={value}>
      {children}
    </PortalBootstrapContext.Provider>
  );
}

export function usePortalBootstrap(): PortalBootstrapContextValue | null {
  return useContext(PortalBootstrapContext);
}

export function PortalDataBridge(props: PortalBootstrapPayload) {
  const ctx = useContext(PortalBootstrapContext);
  const publish = ctx?.publish;

  useEffect(() => {
    if (!publish) return;
    publish(props);
  }, [
    publish,
    props.adminOverview,
    props.deanReport,
    props.staffReport,
    props.todayEntries,
    props.ceoData,
    props.failedKey,
  ]);

  return null;
}
