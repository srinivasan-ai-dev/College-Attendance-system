"use client";

import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Download,
  Users,
  AlertCircle,
  Clock,
  ArrowUpDown,
  Trash2,
  UserPlus,
  RefreshCw,
  BarChart3,
  TrendingUp,
  ChevronDown,
  ChevronRight,
} from "lucide-react";
import {
  formatEntryReason,
  formatLateDuration,
  formatYearLabel,
  getISTParts,
} from "@backend/shared/auParser";
import {
  ApiFetchError,
  apiFetch,
  readSwrCache,
  writeSwrCache,
} from "@/lib/apiClient";
import { downloadCsv, excelText } from "@/lib/csvExport";
import {
  buildGroupedCsvPayload,
  formatShortIstDate,
  groupEntriesByStudent,
} from "@/lib/attendanceGrouping";
import { usePortalBootstrap } from "@/features/shared/PortalBootstrap";
import { ConfirmModal } from "@/features/shared/ConfirmModal";
import { StudentLateDatesDrawer } from "@/features/shared/StudentLateDatesDrawer";
import type { ReportEntry } from "@/features/staff-dashboard/StaffDashboardView";

export interface DeanInitialReport {
  entries: ReportEntry[];
  deptCounts: Record<string, number>;
  kpis: {
    totalEntries: number;
    repeatOffenders: number;
    avgMinutesLate: number;
  };
  truncated: boolean;
}

interface DeanOverviewViewProps {
  departments: string[];
  role: "DEAN" | "SUPER_ADMIN";
  initialReport?: DeanInitialReport;
  expectServerStream?: boolean;
}

type DateRange = "today" | "7d" | "30d";
type YearFilter = "all" | "1" | "2" | "3" | "4" | "5";
type SortBy = "recent" | "repeats";

interface TrendPoint {
  key: string;
  label: string;
  count: number;
  avgMinutes: number;
}

function buildSmoothAreaPaths(
  pts: Array<{ x: number; y: number }>,
  bottomY: number
): { linePath: string; areaPath: string } {
  if (pts.length === 0) return { linePath: "", areaPath: "" };
  if (pts.length === 1) {
    const p = pts[0];
    return {
      linePath: `M ${p.x - 16} ${p.y} L ${p.x + 16} ${p.y}`,
      areaPath: `M ${p.x - 16} ${bottomY} L ${p.x - 16} ${p.y} L ${
        p.x + 16
      } ${p.y} L ${p.x + 16} ${bottomY} Z`,
    };
  }

  let linePath = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  for (let i = 1; i < pts.length; i++) {
    const prev = pts[i - 1];
    const curr = pts[i];
    const midX = ((prev.x + curr.x) / 2).toFixed(1);
    linePath += ` C ${midX} ${prev.y.toFixed(1)}, ${midX} ${curr.y.toFixed(
      1
    )}, ${curr.x.toFixed(1)} ${curr.y.toFixed(1)}`;
  }

  const areaPath = `${linePath} L ${pts[pts.length - 1].x.toFixed(
    1
  )} ${bottomY.toFixed(1)} L ${pts[0].x.toFixed(1)} ${bottomY.toFixed(1)} Z`;
  return { linePath, areaPath };
}

export function DeanOverviewView({
  departments,
  role,
  initialReport,
  expectServerStream = false,
}: DeanOverviewViewProps) {
  const [range, setRange] = useState<DateRange>("today");
  const [department, setDepartment] = useState<string>("all");
  const [year, setYear] = useState<YearFilter>("all");
  const [sortBy, setSortBy] = useState<SortBy>("recent");
  const [unregisteredOnly, setUnregisteredOnly] = useState(false);

  const [entries, setEntries] = useState<ReportEntry[]>(
    initialReport?.entries || []
  );
  const [deptCounts, setDeptCounts] = useState<Record<string, number>>(
    initialReport?.deptCounts || {}
  );
  const [kpis, setKpis] = useState(
    initialReport?.kpis || {
      totalEntries: 0,
      repeatOffenders: 0,
      avgMinutesLate: 0,
    }
  );
  const [truncated, setTruncated] = useState(Boolean(initialReport?.truncated));
  const [loading, setLoading] = useState(!initialReport);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [activeTrendKey, setActiveTrendKey] = useState<string | null>(null);
  const [chartMetric, setChartMetric] = useState<"count" | "avgMinutes">(
    "count"
  );

  const [resolvingEntry, setResolvingEntry] = useState<ReportEntry | null>(null);
  const [resolveName, setResolveName] = useState("");
  const [resolving, setResolving] = useState(false);
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(() => new Set());

  const [confirmState, setConfirmState] = useState<{
    title: string;
    description: string;
    confirmLabel: string;
    destructive?: boolean;
    onConfirm: () => Promise<void>;
  } | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  const mountedRef = useRef(true);
  const statusTimerRef = useRef<number | null>(null);
  const reportAbortRef = useRef<AbortController | null>(null);
  const portalBootstrap = usePortalBootstrap();
  const portalBootstrapRef = useRef(portalBootstrap);
  portalBootstrapRef.current = portalBootstrap;
  const streamConsumedRef = useRef(false);
  const skipInitialFetchRef = useRef(Boolean(initialReport));
  const isDefaultFilters =
    range === "today" &&
    department === "all" &&
    year === "all" &&
    sortBy === "recent" &&
    !unregisteredOnly;
  const isDefaultFiltersRef = useRef(isDefaultFilters);
  isDefaultFiltersRef.current = isDefaultFilters;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      reportAbortRef.current?.abort();
      if (statusTimerRef.current !== null) {
        window.clearTimeout(statusTimerRef.current);
      }
    };
  }, []);

  const flashStatus = useCallback((msg: string) => {
    if (!mountedRef.current) return;
    setErrorMsg(null);
    setStatusMsg(msg);
    if (statusTimerRef.current !== null) {
      window.clearTimeout(statusTimerRef.current);
    }
    statusTimerRef.current = window.setTimeout(() => {
      if (mountedRef.current) setStatusMsg(null);
    }, 3500);
  }, []);

  const fetchReport = useCallback(
    async (silent = false) => {
      reportAbortRef.current?.abort();
      const controller = new AbortController();
      reportAbortRef.current = controller;

      if (!silent) setLoading(true);
      try {
        const params = new URLSearchParams({
          range,
          department,
          year,
          sort: sortBy,
          ...(unregisteredOnly ? { unregistered: "true" } : {}),
        });
        const data = await apiFetch<{
          entries?: ReportEntry[];
          deptCounts?: Record<string, number>;
          kpis?: {
            totalEntries: number;
            repeatOffenders: number;
            avgMinutesLate: number;
          };
          truncated?: boolean;
        }>(`/api/attendance?${params.toString()}`, {
          signal: controller.signal,
          timeoutMs: 12000,
        });

        if (!mountedRef.current || controller.signal.aborted) return;
        const nextReport: DeanInitialReport = {
          entries: data.entries || [],
          deptCounts: data.deptCounts || {},
          kpis: data.kpis || {
            totalEntries: 0,
            repeatOffenders: 0,
            avgMinutesLate: 0,
          },
          truncated: Boolean(data.truncated),
        };
        setEntries(nextReport.entries);
        setDeptCounts(nextReport.deptCounts);
        setKpis(nextReport.kpis);
        setTruncated(nextReport.truncated);
        setErrorMsg(null);
        writeSwrCache(
          `dean:${range}:${department}:${year}:${sortBy}:${
            unregisteredOnly ? 1 : 0
          }`,
          nextReport
        );
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") return;
        if (err instanceof ApiFetchError && err.redirected) return;
        if (mountedRef.current && !silent) {
          setErrorMsg(
            err instanceof Error
              ? err.message
              : "Failed to load college attendance records."
          );
        }
      } finally {
        if (mountedRef.current && !silent) {
          setLoading(false);
        }
      }
    },
    [range, department, year, sortBy, unregisteredOnly]
  );

  const applyReport = useCallback(
    (nextReport: DeanInitialReport, swrKey: string) => {
      if (!mountedRef.current) return;
      setEntries(nextReport.entries);
      setDeptCounts(nextReport.deptCounts);
      setKpis(nextReport.kpis);
      setTruncated(nextReport.truncated);
      setErrorMsg(null);
      setLoading(false);
      writeSwrCache(swrKey, nextReport);
    },
    []
  );

  useLayoutEffect(() => {
    if (skipInitialFetchRef.current) {
      skipInitialFetchRef.current = false;
      if (initialReport) {
        writeSwrCache(
          `dean:${range}:${department}:${year}:${sortBy}:${
            unregisteredOnly ? 1 : 0
          }`,
          initialReport
        );
      }
      return;
    }

    const swrKey = `dean:${range}:${department}:${year}:${sortBy}:${
      unregisteredOnly ? 1 : 0
    }`;
    const cached = readSwrCache<DeanInitialReport>(swrKey);
    if (cached) {
      setEntries(cached.entries);
      setDeptCounts(cached.deptCounts);
      setKpis(cached.kpis);
      setTruncated(cached.truncated);
      setLoading(false);
    }

    if (!isDefaultFilters) {
      streamConsumedRef.current = true;
      void fetchReport(Boolean(cached));
      return;
    }

    const streamed = expectServerStream ? portalBootstrapRef.current?.deanReport : undefined;
    if (streamed && !streamConsumedRef.current) {
      streamConsumedRef.current = true;
      applyReport(streamed, swrKey);
      return;
    }

    if (
      expectServerStream &&
      !streamConsumedRef.current &&
      !portalBootstrapRef.current?.failed.deanReport
    ) {
      return;
    }

    void fetchReport(Boolean(cached));
  }, [
    applyReport,
    expectServerStream,
    fetchReport,
    initialReport,
    isDefaultFilters,
    range,
    department,
    year,
    sortBy,
    unregisteredOnly,
  ]);

  useEffect(() => {
    if (!expectServerStream) return;
    const streamed = portalBootstrap?.deanReport;
    if (!streamed) return;
    writeSwrCache("dean:today:all:all:recent:0", streamed);
    if (!streamConsumedRef.current && isDefaultFiltersRef.current) {
      streamConsumedRef.current = true;
      applyReport(streamed, "dean:today:all:all:recent:0");
    }
  }, [applyReport, expectServerStream, portalBootstrap?.deanReport]);

  useEffect(() => {
    setActiveTrendKey(null);
  }, [range, department, year, sortBy, unregisteredOnly, chartMetric]);

  useEffect(() => {
    if (!expectServerStream || streamConsumedRef.current) return;
    if (portalBootstrap?.failed.deanReport) {
      streamConsumedRef.current = true;
      if (isDefaultFiltersRef.current) {
        void fetchReport(Boolean(readSwrCache("dean:today:all:all:recent:0")));
      }
      return;
    }
    const timer = window.setTimeout(() => {
      if (!streamConsumedRef.current && isDefaultFiltersRef.current) {
        streamConsumedRef.current = true;
        void fetchReport(Boolean(readSwrCache("dean:today:all:all:recent:0")));
      }
    }, 2500);
    return () => window.clearTimeout(timer);
  }, [expectServerStream, fetchReport, portalBootstrap?.failed.deanReport]);

  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === "visible") {
        void fetchReport(true);
      }
    };
    const interval = window.setInterval(refresh, 10000);
    document.addEventListener("visibilitychange", refresh);

    let bc: BroadcastChannel | null = null;
    try {
      if (typeof BroadcastChannel !== "undefined") {
        bc = new BroadcastChannel("gatepass_attendance_sync");
        bc.onmessage = () => void fetchReport(true);
      }
    } catch {
      // Ignore
    }

    return () => {
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", refresh);
      bc?.close();
    };
  }, [fetchReport]);

  useEffect(() => {
    if (!resolvingEntry || confirmState) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !resolving) {
        setResolvingEntry(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [resolvingEntry, confirmState, resolving]);

  const requestDeleteEntry = (entry: ReportEntry) => {
    setErrorMsg(null);
    setConfirmState({
      title: "Delete Late Entry",
      description: `Permanently delete the late entry for ${entry.regNo} (${entry.studentName}) on ${entry.dateKey}? This action will be recorded in the Audit Log.`,
      confirmLabel: "Yes, Delete Record",
      destructive: true,
      onConfirm: async () => {
        try {
          await apiFetch(`/api/attendance?id=${encodeURIComponent(entry.id)}`, {
            method: "DELETE",
            timeoutMs: 10000,
          });
          flashStatus("Record deleted and logged to Audit Trail.");
          await fetchReport(false);
        } catch (err) {
          if (err instanceof ApiFetchError && err.redirected) return;
          setErrorMsg(
            err instanceof Error ? err.message : "Failed to delete entry."
          );
        }
      },
    });
  };

  const handleResolveToDb = (e: React.FormEvent) => {
    e.preventDefault();
    if (!resolvingEntry || !resolveName.trim()) return;
    const target = resolvingEntry;
    const name = resolveName.trim().toUpperCase();
    setErrorMsg(null);

    setConfirmState({
      title: "Confirm Add Student to Database",
      description: `Add ${target.regNo} ("${name}", ${target.department}) to the Student database and resolve all matching UNREGISTERED entries?`,
      confirmLabel: "Add & Resolve",
      onConfirm: async () => {
        setResolving(true);
        try {
          await apiFetch("/api/admin/students/resolve", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              regNo: target.regNo,
              name,
              department: target.department,
            }),
            timeoutMs: 10000,
          });
          setResolvingEntry(null);
          setResolveName("");
          try {
            if (typeof BroadcastChannel !== "undefined") {
              const ch = new BroadcastChannel("gatepass_attendance_sync");
              ch.postMessage({ type: "updated", at: Date.now() });
              ch.close();
            }
          } catch {
            // Ignore BroadcastChannel errors
          }
          flashStatus(
            `Added ${target.regNo} (${name}) to Student DB & resolved records.`
          );
          await fetchReport(false);
        } catch (err) {
          if (err instanceof ApiFetchError && err.redirected) return;
          setResolvingEntry(null);
          setErrorMsg(
            err instanceof Error
              ? err.message
              : "Failed to register student."
          );
        } finally {
          if (mountedRef.current) setResolving(false);
        }
      },
    });
  };

  const isGrouped = range !== "today";
  const rangeLabel = range === "7d" ? "Last 7 Days" : "Last 30 Days";

  const groupedStudents = useMemo(
    () =>
      isGrouped
        ? groupEntriesByStudent(entries, sortBy === "recent" ? "recent" : "days")
        : [],
    [entries, isGrouped, sortBy]
  );

  useEffect(() => {
    setExpandedKeys(new Set());
  }, [range]);

  const toggleExpand = (key: string) => {
    setExpandedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const handleExportMasterCsv = () => {
    const todayKey = getISTParts().dateKey;
    const filterTag = [
      range,
      department === "all" ? "all_dept" : department,
      year === "all" ? "all_yr" : `yr${year}`,
      unregisteredOnly ? "unreg" : "",
    ]
      .filter(Boolean)
      .join("_");

    if (isGrouped) {
      const { headers, rows } = buildGroupedCsvPayload(groupedStudents);
      downloadCsv(
        `College_Master_Late_Summary_${filterTag}_${todayKey}.csv`,
        headers,
        rows
      );
      return;
    }

    const headers = [
      "Date",
      "Time (IST)",
      "Register No",
      "Student Name",
      "Department",
      "Year",
      "Late Duration",
      "Entry Mode",
      "Repeat Count",
    ];
    const rows = entries.map((e) => [
      excelText(e.dateKey),
      getISTParts(new Date(e.timestamp)).timeFormatted,
      excelText(e.regNo),
      e.studentName,
      e.department,
      formatYearLabel(e.yearOfStudy),
      formatLateDuration(e.minutesLate),
      formatEntryReason(e.entryReason),
      e.repeatCount ?? 1,
    ]);
    downloadCsv(`College_Master_Late_Report_${filterTag}_${todayKey}.csv`, headers, rows);
  };

  const deptEntries = useMemo(
    () => Object.entries(deptCounts).sort((a, b) => b[1] - a[1]),
    [deptCounts]
  );

  const totalDeptCount = useMemo(
    () => deptEntries.reduce((acc, [, c]) => acc + c, 0),
    [deptEntries]
  );

  const trendData = useMemo<{
    points: TrendPoint[];
    peakLabel: string;
    peakCount: number;
    severity: { under15: number; m16to30: number; m31to60: number; over1hr: number };
    reasons: { qr: number; noId: number; damagedQr: number };
  }>(() => {
    const severity = { under15: 0, m16to30: 0, m31to60: 0, over1hr: 0 };
    const reasons = { qr: 0, noId: 0, damagedQr: 0 };

    for (const e of entries) {
      if (e.minutesLate <= 15) severity.under15 += 1;
      else if (e.minutesLate <= 30) severity.m16to30 += 1;
      else if (e.minutesLate <= 60) severity.m31to60 += 1;
      else severity.over1hr += 1;

      if (e.entryReason === "NO_ID_CARD") reasons.noId += 1;
      else if (e.entryReason === "DAMAGED_QR") reasons.damagedQr += 1;
      else reasons.qr += 1;
    }

    const points: TrendPoint[] = [];

    if (range === "today" && entries.length > 0) {
      let minSlot = 47;
      let maxSlot = 0;

      for (const e of entries) {
        const { hour, minute } = getISTParts(new Date(e.timestamp));
        const slotIdx = hour * 2 + (minute >= 30 ? 1 : 0);
        if (slotIdx < minSlot) minSlot = slotIdx;
        if (slotIdx > maxSlot) maxSlot = slotIdx;
      }

      const spanSlots = maxSlot - minSlot;
      if (spanSlots <= 12) {
        const isNormalMorning = minSlot >= 15 && maxSlot <= 30;
        const startSlot = isNormalMorning
          ? Math.min(17, minSlot)
          : Math.max(0, minSlot - 2);
        const endSlot = isNormalMorning
          ? Math.max(23, maxSlot)
          : Math.min(47, Math.max(startSlot + 5, maxSlot + 2));

        const buckets = new Map<number, { count: number; totalMins: number }>();
        for (const e of entries) {
          const { hour, minute } = getISTParts(new Date(e.timestamp));
          const slotIdx = hour * 2 + (minute >= 30 ? 1 : 0);
          const cur = buckets.get(slotIdx) || { count: 0, totalMins: 0 };
          cur.count += 1;
          cur.totalMins += e.minutesLate;
          buckets.set(slotIdx, cur);
        }

        for (let s = startSlot; s <= endSlot; s++) {
          const bucket = buckets.get(s);
          const h24 = Math.floor(s / 2);
          const min = s % 2 === 0 ? "00" : "30";
          const period = h24 >= 12 ? "p" : "a";
          const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
          points.push({
            key: String(s),
            label: `${h12}:${min}${period}`,
            count: bucket?.count || 0,
            avgMinutes: bucket ? Math.round(bucket.totalMins / bucket.count) : 0,
          });
        }
      } else {
        // Wide day spread -> proportional hourly timeline without giant empty leaps
        const startHour = Math.floor(minSlot / 2);
        const endHour = Math.floor(maxSlot / 2);
        const hourBuckets = new Map<
          number,
          { count: number; totalMins: number }
        >();
        for (const e of entries) {
          const { hour } = getISTParts(new Date(e.timestamp));
          const cur = hourBuckets.get(hour) || { count: 0, totalMins: 0 };
          cur.count += 1;
          cur.totalMins += e.minutesLate;
          hourBuckets.set(hour, cur);
        }

        for (let h = startHour; h <= endHour; h++) {
          const bucket = hourBuckets.get(h);
          const period = h >= 12 ? "p" : "a";
          const h12 = h % 12 === 0 ? 12 : h % 12;
          points.push({
            key: `h-${h}`,
            label: `${h12}:00${period}`,
            count: bucket?.count || 0,
            avgMinutes: bucket ? Math.round(bucket.totalMins / bucket.count) : 0,
          });
        }
      }
    } else if (entries.length > 0) {
      const days = range === "7d" ? 7 : 30;
      const now = Date.now();
      const byDate = new Map<string, { count: number; totalMins: number }>();
      for (const e of entries) {
        const cur = byDate.get(e.dateKey) || { count: 0, totalMins: 0 };
        cur.count += 1;
        cur.totalMins += e.minutesLate;
        byDate.set(e.dateKey, cur);
      }

      for (let i = days - 1; i >= 0; i--) {
        const d = new Date(now - i * 86400000);
        const { dateKey } = getISTParts(d);
        const [, mm, dd] = dateKey.split("-");
        const label = `${dd}/${mm}`;
        const cur = byDate.get(dateKey);
        points.push({
          key: dateKey,
          label,
          count: cur?.count || 0,
          avgMinutes: cur ? Math.round(cur.totalMins / cur.count) : 0,
        });
      }
    }

    let peakLabel = "—";
    let peakCount = 0;
    for (const p of points) {
      if (p.count > peakCount) {
        peakCount = p.count;
        peakLabel = p.label;
      }
    }

    return { points, peakLabel, peakCount, severity, reasons };
  }, [entries, range]);

  const chartGeometry = useMemo(() => {
    const W = 600;
    const H = 180;
    const padL = 42;
    const padR = 14;
    const padT = 18;
    const padB = 26;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const bottomY = padT + plotH;

    const values = trendData.points.map((p) =>
      chartMetric === "count" ? p.count : p.avgMinutes
    );
    const maxVal = Math.max(1, ...values);
    const n = trendData.points.length;

    const coords = trendData.points.map((pt, i) => {
      const val = chartMetric === "count" ? pt.count : pt.avgMinutes;
      const x = n <= 1 ? padL + plotW / 2 : padL + (i / (n - 1)) * plotW;
      const y = bottomY - (val / maxVal) * plotH;
      return { pt, val, x, y };
    });

    const { linePath, areaPath } = buildSmoothAreaPaths(coords, bottomY);
    const midVal = Math.round(maxVal / 2);

    return { W, H, padL, padR, padT, padB, plotH, bottomY, maxVal, midVal, coords, linePath, areaPath };
  }, [trendData.points, chartMetric]);

  const activePoint = activeTrendKey
    ? trendData.points.find((p) => p.key === activeTrendKey) || null
    : null;
  const activeCoord = activePoint
    ? chartGeometry.coords.find((c) => c.pt.key === activePoint.key) || null
    : null;

  return (
    <main className="mx-auto max-w-[1200px] px-4 py-6 sm:px-6 space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[#09090B]">
            College-Wide Late Attendance Overview
          </h1>
          <p className="mt-1 text-sm text-[#3F3F46]">
            Executive summary &amp; visual analytics across all departments
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void fetchReport(false)}
            className="btn-white inline-flex h-10 items-center gap-1.5 px-3 text-xs"
            title="Refresh now"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            <span className="hidden sm:inline">Refresh</span>
          </button>
          <button
            type="button"
            onClick={handleExportMasterCsv}
            disabled={entries.length === 0}
            className="btn-black inline-flex h-10 items-center justify-center gap-2 px-4 text-xs"
          >
            <Download className="h-3.5 w-3.5" />
            <span>Export Master CSV</span>
          </button>
        </div>
      </div>

      {statusMsg && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-medium text-emerald-900">
          {statusMsg}
        </div>
      )}

      {errorMsg && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-2.5 text-xs font-medium text-red-700">
          {errorMsg}
        </div>
      )}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="bw-card p-4 flex items-center justify-between">
          <div>
            <span className="text-xs font-medium text-[#3F3F46]">
              Total Late Entries
            </span>
            <p className="mt-1.5 font-mono text-2xl font-semibold text-[#09090B]">
              {kpis.totalEntries}
            </p>
          </div>
          <div className="flex h-10 w-10 items-center justify-center rounded-lg border border-[#E5E7EB] bg-[#FAFAFA] text-[#3F3F46]">
            <Users className="h-4 w-4" />
          </div>
        </div>

        <div className="bw-card p-4 flex items-center justify-between">
          <div>
            <span className="text-xs font-medium text-[#3F3F46]">
              Repeat Offenders (≥ 3x)
            </span>
            <p className="mt-1.5 font-mono text-2xl font-semibold text-[#09090B]">
              {kpis.repeatOffenders}
            </p>
          </div>
          <div className="flex h-10 w-10 items-center justify-center rounded-lg border border-[#E5E7EB] bg-[#FAFAFA] text-[#3F3F46]">
            <AlertCircle className="h-4 w-4" />
          </div>
        </div>

        <div className="bw-card p-4 flex items-center justify-between">
          <div>
            <span className="text-xs font-medium text-[#3F3F46]">
              Average Late Duration
            </span>
            <p className="mt-1.5 font-mono text-xl sm:text-2xl font-semibold text-[#09090B]">
              {formatLateDuration(kpis.avgMinutesLate)}
            </p>
          </div>
          <div className="flex h-10 w-10 items-center justify-center rounded-lg border border-[#E5E7EB] bg-[#FAFAFA] text-[#3F3F46]">
            <Clock className="h-4 w-4" />
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="bw-card lg:col-span-5 p-5 flex flex-col justify-between">
          <div className="mb-4 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-[#E5E7EB] bg-[#FAFAFA] text-[#09090B]">
                <BarChart3 className="h-4 w-4" />
              </div>
              <div>
                <h2 className="text-sm font-semibold text-[#09090B]">
                  Department Impact
                </h2>
                <p className="text-xs text-[#3F3F46]">
                  Click a bar to filter table
                </p>
              </div>
            </div>
            {department !== "all" && (
              <button
                type="button"
                onClick={() => setDepartment("all")}
                className="btn-white h-7 px-2.5 text-xs"
              >
                Show All
              </button>
            )}
          </div>

          {deptEntries.length === 0 ? (
            <div className="flex flex-1 items-center justify-center py-8 text-center text-xs text-[#3F3F46]">
              No department late data in this range yet.
            </div>
          ) : (
            <div className="space-y-2.5">
              {deptEntries.map(([dept, count]) => {
                const maxCount = deptEntries[0]?.[1] || 1;
                const widthPct = Math.max(4, Math.round((count / maxCount) * 100));
                const sharePct =
                  totalDeptCount > 0
                    ? Math.round((count / totalDeptCount) * 100)
                    : 0;
                const isSelected = department === dept;
                const dimmed = department !== "all" && !isSelected;

                return (
                  <button
                    key={dept}
                    type="button"
                    onClick={() =>
                      setDepartment((prev) => (prev === dept ? "all" : dept))
                    }
                    className={`group block w-full text-left transition-opacity ${
                      dimmed ? "opacity-65 hover:opacity-90" : "opacity-100"
                    }`}
                  >
                    <div className="mb-1 flex items-center justify-between text-xs">
                      <span className="font-semibold text-[#09090B]">
                        {dept}
                        {isSelected && (
                          <span className="ml-1.5 rounded bg-[#09090B] px-1.5 py-0.5 text-[10px] font-medium text-white">
                            Filtered
                          </span>
                        )}
                      </span>
                      <span className="font-mono text-[#3F3F46]">
                        <strong className="text-[#09090B]">{count}</strong> (
                        {sharePct}%)
                      </span>
                    </div>
                    <div className="h-2.5 w-full overflow-hidden rounded-full border border-[#E5E7EB] bg-[#FAFAFA]">
                      <div
                        className={`h-full rounded-full transition-all duration-300 ${
                          isSelected
                            ? "bg-[#09090B]"
                            : "bg-[#27272A] group-hover:bg-[#09090B]"
                        }`}
                        style={{ width: `${widthPct}%` }}
                      />
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="bw-card lg:col-span-7 p-5 flex flex-col justify-between">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-[#E5E7EB] bg-[#FAFAFA] text-[#09090B]">
                <TrendingUp className="h-4 w-4" />
              </div>
              <div>
                <h2 className="text-sm font-semibold text-[#09090B]">
                  {range === "today"
                    ? "Arrival Time Distribution (IST)"
                    : range === "7d"
                    ? "7-Day Late Trend"
                    : "30-Day Late Trend"}
                </h2>
                <p className="text-xs text-[#3F3F46]">
                  {activePoint
                    ? `${activePoint.label}: ${activePoint.count} entries${
                        activePoint.count > 0
                          ? ` · Avg ${formatLateDuration(activePoint.avgMinutes)}`
                          : ""
                      }`
                    : chartMetric === "avgMinutes" && kpis.avgMinutesLate > 0
                    ? `Average delay: ${formatLateDuration(kpis.avgMinutesLate)} across ${kpis.totalEntries} arrivals`
                    : trendData.peakCount > 0
                    ? `Peak window: ${trendData.peakLabel} (${trendData.peakCount} late arrivals)`
                    : "Live arrival trend line"}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-medium">
              <div className="inline-flex rounded-md border border-[#E5E7EB] bg-[#FAFAFA] p-0.5">
                <button
                  type="button"
                  onClick={() => setChartMetric("count")}
                  className={`rounded px-2 py-0.5 text-[11px] font-medium transition-colors ${
                    chartMetric === "count"
                      ? "bg-[#09090B] text-white"
                      : "text-[#3F3F46] hover:text-[#09090B]"
                  }`}
                >
                  Arrivals
                </button>
                <button
                  type="button"
                  onClick={() => setChartMetric("avgMinutes")}
                  className={`rounded px-2 py-0.5 text-[11px] font-medium transition-colors ${
                    chartMetric === "avgMinutes"
                      ? "bg-[#09090B] text-white"
                      : "text-[#3F3F46] hover:text-[#09090B]"
                  }`}
                >
                  Avg Delay
                </button>
              </div>
              <span className="rounded-md border border-[#E5E7EB] bg-[#FAFAFA] px-2 py-0.5 text-[#09090B]">
                QR: {trendData.reasons.qr}
              </span>
              {trendData.reasons.noId > 0 && (
                <span className="rounded-md border border-amber-200 bg-amber-50 px-2 py-0.5 text-amber-800">
                  No ID: {trendData.reasons.noId}
                </span>
              )}
              {trendData.reasons.damagedQr > 0 && (
                <span className="rounded-md border border-[#D4D4D8] bg-[#FAFAFA] px-2 py-0.5 text-[#3F3F46]">
                  Damaged QR: {trendData.reasons.damagedQr}
                </span>
              )}
            </div>
          </div>

          {trendData.points.length === 0 ? (
            <div className="mt-2 flex h-44 items-center justify-center rounded-lg border border-dashed border-[#E5E7EB] bg-[#FAFAFA] text-xs text-[#3F3F46]">
              No arrival distribution recorded for these filters yet.
            </div>
          ) : (
            <div className="relative mt-2 w-full">
              <svg
                viewBox={`0 0 ${chartGeometry.W} ${chartGeometry.H}`}
                className="h-44 w-full select-none overflow-visible"
                role="img"
                aria-label="Late arrivals trend line chart"
                onMouseLeave={() => setActiveTrendKey(null)}
              >
                <defs>
                  <linearGradient id="deanAreaFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#09090B" stopOpacity="0.14" />
                    <stop offset="100%" stopColor="#09090B" stopOpacity="0.01" />
                  </linearGradient>
                </defs>

                {/* Horizontal Gridlines & Y-Axis Ticks */}
                {[
                  {
                    y: chartGeometry.padT,
                    label:
                      chartMetric === "count"
                        ? String(chartGeometry.maxVal)
                        : `${chartGeometry.maxVal}m`,
                  },
                  ...(chartGeometry.maxVal >= 2 &&
                  chartGeometry.midVal > 0 &&
                  chartGeometry.midVal < chartGeometry.maxVal
                    ? [
                        {
                          y: chartGeometry.padT + chartGeometry.plotH / 2,
                          label:
                            chartMetric === "count"
                              ? String(chartGeometry.midVal)
                              : `${chartGeometry.midVal}m`,
                        },
                      ]
                    : []),
                  {
                    y: chartGeometry.bottomY,
                    label: chartMetric === "count" ? "0" : "0m",
                  },
                ].map((tick, idx, arr) => (
                  <g key={idx}>
                    <line
                      x1={chartGeometry.padL}
                      y1={tick.y}
                      x2={chartGeometry.W - chartGeometry.padR}
                      y2={tick.y}
                      stroke={idx === arr.length - 1 ? "#E5E7EB" : "#F1F5F9"}
                      strokeDasharray={idx === arr.length - 1 ? undefined : "3 3"}
                      strokeWidth="1"
                    />
                    <text
                      x={chartGeometry.padL - 8}
                      y={tick.y + 4}
                      textAnchor="end"
                      className="fill-[#52525B] font-mono text-[11px]"
                    >
                      {tick.label}
                    </text>
                  </g>
                ))}

                {/* Smooth Gradient Fill & Curve */}
                <path d={chartGeometry.areaPath} fill="url(#deanAreaFill)" />
                <path
                  d={chartGeometry.linePath}
                  fill="none"
                  stroke="#09090B"
                  strokeWidth="2.25"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />

                {/* Active Vertical Crosshair */}
                {activeCoord && (
                  <line
                    x1={activeCoord.x}
                    y1={chartGeometry.padT}
                    x2={activeCoord.x}
                    y2={chartGeometry.bottomY}
                    stroke="#A1A1AA"
                    strokeDasharray="2 2"
                    strokeWidth="1"
                  />
                )}

                {/* Data Point Markers */}
                {chartGeometry.coords.map(({ pt, val, x, y }) => {
                  const isActive = activeTrendKey === pt.key;
                  const isPeak =
                    chartMetric === "count"
                      ? pt.count > 0 && pt.count === trendData.peakCount
                      : val > 0 && val === chartGeometry.maxVal;

                  if (!isActive && !isPeak && val === 0 && trendData.points.length > 14) {
                    return null;
                  }

                  return (
                    <circle
                      key={`dot-${pt.key}`}
                      cx={x}
                      cy={y}
                      r={isActive ? 5 : isPeak ? 4 : 3}
                      fill={isActive || isPeak ? "#09090B" : "#FFFFFF"}
                      stroke="#09090B"
                      strokeWidth={isActive ? 2.5 : 1.75}
                    />
                  );
                })}

                {/* X-Axis Labels */}
                {chartGeometry.coords.map(({ pt, x }, i) => {
                  const totalPts = chartGeometry.coords.length;
                  const step = totalPts <= 8 ? 1 : Math.ceil(totalPts / 6);
                  const showTick =
                    totalPts <= 8 ||
                    i === 0 ||
                    i === totalPts - 1 ||
                    (i % step === 0 && totalPts - 1 - i >= 2);
                  if (!showTick) return null;

                  return (
                    <text
                      key={`lbl-${pt.key}`}
                      x={x}
                      y={chartGeometry.H - 6}
                      textAnchor="middle"
                      className="fill-[#3F3F46] font-mono text-[10px]"
                    >
                      {pt.label}
                    </text>
                  );
                })}

                {/* Wide Hit Targets for Effortless Hover / Touch Scrubbing */}
                {chartGeometry.coords.map(({ pt, x }, i) => {
                  const prevX =
                    i === 0
                      ? chartGeometry.padL
                      : (chartGeometry.coords[i - 1].x + x) / 2;
                  const nextX =
                    i === chartGeometry.coords.length - 1
                      ? chartGeometry.W - chartGeometry.padR
                      : (x + chartGeometry.coords[i + 1].x) / 2;
                  return (
                    <rect
                      key={`hit-${pt.key}`}
                      x={prevX}
                      y={chartGeometry.padT - 8}
                      width={Math.max(10, nextX - prevX)}
                      height={chartGeometry.plotH + 16}
                      fill="transparent"
                      className="cursor-pointer"
                      onMouseEnter={() => setActiveTrendKey(pt.key)}
                      onFocus={() => setActiveTrendKey(pt.key)}
                      onClick={() =>
                        setActiveTrendKey((prev) =>
                          prev === pt.key ? null : pt.key
                        )
                      }
                    />
                  );
                })}
              </svg>
            </div>
          )}

          <div className="mt-3 grid grid-cols-4 gap-2 pt-1">
            {[
              ["≤ 15m", trendData.severity.under15],
              ["16–30m", trendData.severity.m16to30],
              ["31–60m", trendData.severity.m31to60],
              ["> 1 hr", trendData.severity.over1hr],
            ].map(([label, val]) => (
              <div
                key={label}
                className="rounded-lg border border-[#E5E7EB] bg-[#FAFAFA] px-2.5 py-1.5 text-center"
              >
                <span className="block text-[11px] font-medium text-[#3F3F46]">
                  {label}
                </span>
                <span className="font-mono text-sm font-semibold text-[#09090B]">
                  {val}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="bw-card flex flex-col gap-3 p-3.5 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg border border-[#E5E7EB] bg-[#FAFAFA] p-1">
            {(
              [
                ["today", "Today"],
                ["7d", "Last 7 Days"],
                ["30d", "Last 30 Days"],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => {
                  if (key !== "today" && range === "today") {
                    setSortBy("repeats");
                  } else if (key === "today" && range !== "today") {
                    setSortBy("recent");
                  }
                  setRange(key);
                }}
                className={`rounded-md px-3 py-1.5 text-xs font-medium transition-all ${
                  range === key
                    ? "bg-[#09090B] text-white"
                    : "text-[#3F3F46] hover:text-[#09090B]"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <select
            value={department}
            onChange={(e) => setDepartment(e.target.value)}
            aria-label="Filter by department"
            className="bw-input h-9 px-2.5 text-xs font-medium"
          >
            <option value="all">All Departments</option>
            {department !== "all" && !departments.includes(department) && (
              <option value={department}>{department}</option>
            )}
            {departments.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>

          <select
            value={year}
            onChange={(e) => setYear(e.target.value as YearFilter)}
            aria-label="Filter by year"
            className="bw-input h-9 px-2.5 text-xs font-medium"
          >
            <option value="all">All Years</option>
            <option value="1">1st Year</option>
            <option value="2">2nd Year</option>
            <option value="3">3rd Year</option>
            <option value="4">4th Year</option>
            <option value="5">5th Year</option>
          </select>

          <button
            type="button"
            onClick={() => setUnregisteredOnly((v) => !v)}
            className={`h-9 rounded-lg border px-3 text-xs font-medium transition-all ${
              unregisteredOnly
                ? "border-amber-400 bg-amber-100 text-amber-900"
                : "border-[#E5E7EB] bg-[#FAFAFA] text-[#3F3F46] hover:text-[#09090B]"
            }`}
          >
            Unregistered Only
          </button>
        </div>

        <button
          type="button"
          onClick={() =>
            setSortBy((prev) => (prev === "recent" ? "repeats" : "recent"))
          }
          className="btn-white inline-flex h-9 items-center gap-1.5 self-start px-3 text-xs lg:self-auto"
        >
          <ArrowUpDown className="h-3.5 w-3.5 text-[#3F3F46]" />
          <span>
            Sort:{" "}
            {sortBy === "recent"
              ? "Most Recent"
              : isGrouped
                ? "Highest Late Days"
                : "Highest Repeat Offenders"}
          </span>
        </button>
      </div>

      {truncated && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-2 text-xs font-medium text-amber-900">
          Showing the latest 2,500 records. Narrow the date range or department filter to inspect older entries.
        </div>
      )}

      <div className="bw-card overflow-hidden">
        {isGrouped && !loading && groupedStudents.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E5E7EB] bg-[#FAFAFA]/80 px-4 py-2 text-[11px] text-[#52525B]">
            <span>
              <strong className="font-semibold text-[#09090B]">
                {groupedStudents.length}
              </strong>{" "}
              unique {groupedStudents.length === 1 ? "student" : "students"} ·{" "}
              {rangeLabel}
            </span>
            <span>Click any row to inspect or manage individual late dates</span>
          </div>
        )}
        <div className="overflow-x-auto">
          {isGrouped ? (
            <table className="w-full text-left text-[13px]">
              <thead>
                <tr className="border-b border-[#E5E7EB] bg-[#FAFAFA] text-[#3F3F46]">
                  <th className="px-4 py-3 font-medium">Register No</th>
                  <th className="px-4 py-3 font-medium">Student Name</th>
                  <th className="px-4 py-3 font-medium">Department</th>
                  <th className="px-4 py-3 font-medium">Year</th>
                  <th className="px-4 py-3 font-medium">Late Days</th>
                  <th className="px-4 py-3 font-medium">Last Late</th>
                  <th className="px-4 py-3 font-medium text-right">
                    Avg / Total Late
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E5E7EB]">
                {loading ? (
                  <tr>
                    <td
                      colSpan={7}
                      className="px-4 py-10 text-center text-xs text-[#3F3F46]"
                    >
                      Loading college-wide records...
                    </td>
                  </tr>
                ) : groupedStudents.length === 0 ? (
                  <tr>
                    <td
                      colSpan={7}
                      className="px-4 py-10 text-center text-xs text-[#3F3F46]"
                    >
                      No late entries found for the selected filters.
                    </td>
                  </tr>
                ) : (
                  groupedStudents.map((group) => {
                    const isUnregistered = group.studentName === "UNREGISTERED";
                    const isExpanded = expandedKeys.has(group.key);
                    const manualCount =
                      group.reasonCounts.noId + group.reasonCounts.damagedQr;

                    return (
                      <Fragment key={group.key}>
                        <tr
                          onClick={() => toggleExpand(group.key)}
                          className={`cursor-pointer transition-colors hover:bg-[#FAFAFA] ${
                            isExpanded ? "bg-[#FAFAFA]" : ""
                          }`}
                        >
                          <td className="whitespace-nowrap px-4 py-3 font-mono font-medium text-[#09090B]">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                toggleExpand(group.key);
                              }}
                              aria-expanded={isExpanded}
                              aria-label={`Toggle late dates for ${group.studentName}`}
                              className="inline-flex items-center gap-2 text-left"
                            >
                              {isExpanded ? (
                                <ChevronDown className="h-3.5 w-3.5 text-[#09090B]" />
                              ) : (
                                <ChevronRight className="h-3.5 w-3.5 text-[#71717A]" />
                              )}
                              <span>{group.regNo}</span>
                            </button>
                          </td>
                          <td className="px-4 py-3 font-medium text-[#09090B]">
                            <div className="flex flex-wrap items-center gap-1.5">
                              {isUnregistered ? (
                                <>
                                  <span className="rounded bg-amber-100 px-1.5 py-0.5 text-xs font-semibold text-amber-800">
                                    UNREGISTERED
                                  </span>
                                  {role === "SUPER_ADMIN" && (
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setResolvingEntry(group.entries[0]);
                                        setResolveName("");
                                      }}
                                      className="inline-flex items-center gap-1 rounded border border-[#E5E7EB] bg-white px-2 py-0.5 text-xs font-medium text-[#09090B] hover:bg-[#FAFAFA]"
                                    >
                                      <UserPlus className="h-3 w-3" />
                                      <span>Add to DB</span>
                                    </button>
                                  )}
                                </>
                              ) : (
                                <span>{group.studentName}</span>
                              )}
                              {manualCount > 0 && (
                                <span className="rounded border border-[#E5E7EB] bg-[#FAFAFA] px-1.5 py-0.5 text-[11px] font-medium text-[#52525B]">
                                  {manualCount} Manual
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="whitespace-nowrap px-4 py-3 font-medium text-[#09090B]">
                            {group.department}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3 text-[#3F3F46]">
                            {formatYearLabel(group.yearOfStudy)}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3">
                            <span
                              className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-medium ${
                                group.daysLate >= 3
                                  ? "border-amber-200 bg-amber-100 text-amber-900"
                                  : "border-[#E5E7EB] bg-[#F4F4F5] text-[#09090B]"
                              }`}
                            >
                              <span className="font-mono font-semibold">
                                {group.daysLate}
                              </span>
                              <span>{group.daysLate === 1 ? "day" : "days"}</span>
                            </span>
                          </td>
                          <td className="whitespace-nowrap px-4 py-3 font-mono text-xs text-[#3F3F46]">
                            {formatShortIstDate(group.latestDateKey)} ·{" "}
                            {
                              getISTParts(new Date(group.latestTimestamp))
                                .timeFormatted
                            }
                          </td>
                          <td className="whitespace-nowrap px-4 py-3 text-right">
                            <div className="font-mono font-medium text-[#09090B]">
                              {formatLateDuration(group.avgMinutesLate)} avg
                            </div>
                            <div className="font-mono text-[11px] text-[#71717A]">
                              Total {formatLateDuration(group.totalMinutesLate)}
                            </div>
                          </td>
                        </tr>
                        {isExpanded && (
                          <tr>
                            <td colSpan={7} className="p-0">
                              <StudentLateDatesDrawer
                                summary={group}
                                rangeLabel={rangeLabel}
                                onDeleteEntry={requestDeleteEntry}
                              />
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })
                )}
              </tbody>
            </table>
          ) : (
            <table className="w-full text-left text-[13px]">
              <thead>
                <tr className="border-b border-[#E5E7EB] bg-[#FAFAFA] text-[#3F3F46]">
                  <th className="px-4 py-3 font-medium">Date &amp; Time</th>
                  <th className="px-4 py-3 font-medium">Register No</th>
                  <th className="px-4 py-3 font-medium">Student Name</th>
                  <th className="px-4 py-3 font-medium">Department</th>
                  <th className="px-4 py-3 font-medium">Year</th>
                  <th className="px-4 py-3 font-medium text-right">
                    Late Duration
                  </th>
                  <th className="px-4 py-3 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E5E7EB]">
                {loading ? (
                  <tr>
                    <td
                      colSpan={7}
                      className="px-4 py-10 text-center text-xs text-[#3F3F46]"
                    >
                      Loading college-wide records...
                    </td>
                  </tr>
                ) : entries.length === 0 ? (
                  <tr>
                    <td
                      colSpan={7}
                      className="px-4 py-10 text-center text-xs text-[#3F3F46]"
                    >
                      No late entries found for the selected filters.
                    </td>
                  </tr>
                ) : (
                  entries.map((entry) => {
                    const isUnregistered = entry.studentName === "UNREGISTERED";

                    return (
                      <tr
                        key={entry.id}
                        className="transition-colors hover:bg-[#FAFAFA]"
                      >
                        <td className="whitespace-nowrap px-4 py-3 font-mono text-[#3F3F46]">
                          {entry.dateKey} ·{" "}
                          {getISTParts(new Date(entry.timestamp)).timeFormatted}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 font-mono font-medium text-[#09090B]">
                          {entry.regNo}
                        </td>
                        <td className="px-4 py-3 font-medium text-[#09090B]">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {isUnregistered ? (
                              <>
                                <span className="rounded bg-amber-100 px-1.5 py-0.5 text-xs font-semibold text-amber-800">
                                  UNREGISTERED
                                </span>
                                {role === "SUPER_ADMIN" && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setResolvingEntry(entry);
                                      setResolveName("");
                                    }}
                                    className="inline-flex items-center gap-1 rounded border border-[#E5E7EB] bg-white px-2 py-0.5 text-xs font-medium text-[#09090B] hover:bg-[#FAFAFA]"
                                  >
                                    <UserPlus className="h-3 w-3" />
                                    <span>Add to DB</span>
                                  </button>
                                )}
                              </>
                            ) : (
                              <span>{entry.studentName}</span>
                            )}
                            {entry.entryReason && entry.entryReason !== "QR_SCAN" && (
                              <span className="rounded border border-[#E5E7EB] bg-[#FAFAFA] px-1.5 py-0.5 text-[11px] font-medium text-[#3F3F46]">
                                {formatEntryReason(entry.entryReason)}
                              </span>
                            )}
                            {(entry.repeatCount ?? 0) >= 3 && (
                              <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-800">
                                {entry.repeatCount}x
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 font-medium text-[#09090B]">
                          {entry.department}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 text-[#3F3F46]">
                          {formatYearLabel(entry.yearOfStudy)}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 text-right font-mono font-medium text-[#09090B]">
                          {formatLateDuration(entry.minutesLate)}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 text-right">
                          <button
                            type="button"
                            onClick={() => requestDeleteEntry(entry)}
                            className="inline-flex min-h-[36px] min-w-[36px] items-center justify-center rounded-md text-red-500 hover:bg-red-50 hover:text-red-700"
                            title="Delete record"
                            aria-label={`Delete late entry for ${entry.regNo}`}
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {resolvingEntry && !confirmState && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm p-4"
          onClick={(e) => {
            if (!resolving && e.target === e.currentTarget) {
              setResolvingEntry(null);
            }
          }}
        >
          <form
            role="dialog"
            aria-modal="true"
            onSubmit={handleResolveToDb}
            className="bw-card w-full max-w-sm p-5 space-y-4 shadow-lg"
          >
            <div>
              <h3 className="text-sm font-semibold text-[#09090B]">
                Add Student to Database
              </h3>
              <p className="mt-1 text-xs text-[#3F3F46]">
                Register No:{" "}
                <span className="font-mono font-medium text-[#09090B]">
                  {resolvingEntry.regNo}
                </span>{" "}
                ({resolvingEntry.department})
              </p>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-[#09090B]">
                Official Student Name
              </label>
              <input
                type="text"
                required
                autoFocus
                value={resolveName}
                onChange={(e) => setResolveName(e.target.value)}
                placeholder="e.g. SRINIVASAN V"
                className="bw-input h-10 w-full px-3 text-xs uppercase"
              />
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={resolving}
                onClick={() => setResolvingEntry(null)}
                className="btn-white h-9 px-3 text-xs"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={resolving || !resolveName.trim()}
                className="btn-black h-9 px-4 text-xs"
              >
                Continue
              </button>
            </div>
          </form>
        </div>
      )}

      <ConfirmModal
        open={Boolean(confirmState)}
        title={confirmState?.title || ""}
        description={confirmState?.description || ""}
        confirmLabel={confirmState?.confirmLabel}
        destructive={confirmState?.destructive}
        loading={confirmBusy}
        onCancel={() => {
          if (!confirmBusy) setConfirmState(null);
        }}
        onConfirm={async () => {
          if (!confirmState) return;
          setConfirmBusy(true);
          try {
            await confirmState.onConfirm();
          } finally {
            if (mountedRef.current) {
              setConfirmBusy(false);
              setConfirmState(null);
            }
          }
        }}
      />
    </main>
  );
}
