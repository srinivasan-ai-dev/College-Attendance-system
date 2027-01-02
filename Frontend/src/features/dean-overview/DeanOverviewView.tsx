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
  UserCheck,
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
  Award,
  PieChart,
  Zap,
  X,
  Calendar,
  ShieldAlert,
  AlertTriangle,
  CheckCircle2,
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
  type StudentLateSummary,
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
  uniqueCount: number;
  repeatCount: number;
}

const DEPT_BAR_PALETTE = [
  "#8B5CF6",
  "#38BDF8",
  "#22D3EE",
  "#FBBF24",
  "#34D399",
  "#FB7185",
] as const;

function getStudentInitials(name: string): string {
  if (!name || name === "UNREGISTERED") return "UR";
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function getDossierReasonPillClass(reason?: string | null): string {
  switch (reason) {
    case "NO_ID_CARD":
      return "border-amber-400/35 bg-amber-400/15 text-[#FBBF24]";
    case "DAMAGED_QR":
      return "border-rose-400/35 bg-rose-400/15 text-[#FB7185]";
    case "QR_SCAN":
      return "border-emerald-400/30 bg-emerald-400/15 text-[#34D399]";
    default:
      return "border-white/[0.14] bg-[#182442]/70 text-[#CBD5E1]";
  }
}

function MiniSparkline({
  values,
  color,
}: {
  values: number[];
  color: string;
}) {
  const W = 140;
  const H = 26;
  const padX = 2;
  const padY = 4;
  const bottomY = H - 2;
  const normalized = values.length === 1 ? [values[0], values[0]] : values;
  const maxVal = normalized.length > 0 ? Math.max(...normalized) : 0;

  if (normalized.length < 2 || maxVal <= 0) {
    return (
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="mt-3 h-6 w-full overflow-visible"
        aria-hidden="true"
      >
        <line
          x1={padX}
          y1={bottomY}
          x2={W - padX}
          y2={bottomY}
          stroke={color}
          strokeOpacity="0.3"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
      </svg>
    );
  }

  const plotW = W - padX * 2;
  const plotH = bottomY - padY;
  const pts = normalized.map((v, i) => ({
    x: padX + (i / (normalized.length - 1)) * plotW,
    y: bottomY - (v / maxVal) * plotH,
  }));
  const { linePath, areaPath } = buildSmoothAreaPaths(pts, bottomY);

  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      className="mt-3 h-6 w-full overflow-visible"
      aria-hidden="true"
    >
      <path d={areaPath} fill={color} fillOpacity="0.14" />
      <path
        d={linePath}
        fill="none"
        stroke={color}
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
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

  const [topStudentsRange, setTopStudentsRange] = useState<"7d" | "30d">("7d");
  const [topEntries, setTopEntries] = useState<ReportEntry[]>([]);
  const [topLoading, setTopLoading] = useState(true);
  const [topErrorMsg, setTopErrorMsg] = useState<string | null>(null);
  const [spotlightDept, setSpotlightDept] = useState<string | null>(null);
  const [selectedStudentSummary, setSelectedStudentSummary] =
    useState<StudentLateSummary | null>(null);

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
  const topAbortRef = useRef<AbortController | null>(null);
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
      topAbortRef.current?.abort();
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
        if (mountedRef.current && reportAbortRef.current === controller) {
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

  const fetchTopStudents = useCallback(
    async (silent = false) => {
      topAbortRef.current?.abort();
      const controller = new AbortController();
      topAbortRef.current = controller;

      if (!silent) setTopLoading(true);
      try {
        const params = new URLSearchParams({
          range: topStudentsRange,
          department,
          year,
          sort: "repeats",
        });
        const data = await apiFetch<{
          entries?: ReportEntry[];
        }>(`/api/attendance?${params.toString()}`, {
          signal: controller.signal,
          timeoutMs: 12000,
        });

        if (!mountedRef.current || controller.signal.aborted) return;
        const nextEntries = data.entries || [];
        setTopEntries(nextEntries);
        setTopErrorMsg(null);
        writeSwrCache(
          `dean:top-students:${topStudentsRange}:${department}:${year}`,
          nextEntries
        );
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") return;
        if (err instanceof ApiFetchError && err.redirected) return;
        if (mountedRef.current && !silent) {
          setTopErrorMsg(
            err instanceof Error
              ? err.message
              : "Failed to load top late students."
          );
        }
      } finally {
        if (mountedRef.current && topAbortRef.current === controller) {
          setTopLoading(false);
        }
      }
    },
    [topStudentsRange, department, year]
  );

  useLayoutEffect(() => {
    const swrKey = `dean:top-students:${topStudentsRange}:${department}:${year}`;
    const cached = readSwrCache<ReportEntry[]>(swrKey);
    setTopErrorMsg(null);
    if (cached) {
      setTopEntries(cached);
      setTopLoading(false);
    } else {
      setTopEntries([]);
      setTopLoading(true);
    }
    void fetchTopStudents(Boolean(cached));
  }, [fetchTopStudents, topStudentsRange, department, year]);

  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === "visible") {
        void fetchReport(true);
        void fetchTopStudents(true);
      }
    };
    const interval = window.setInterval(refresh, 10000);
    document.addEventListener("visibilitychange", refresh);

    let bc: BroadcastChannel | null = null;
    try {
      if (typeof BroadcastChannel !== "undefined") {
        bc = new BroadcastChannel("gatepass_attendance_sync");
        bc.onmessage = () => {
          void fetchReport(true);
          void fetchTopStudents(true);
        };
      }
    } catch {
      // Ignore
    }

    return () => {
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", refresh);
      bc?.close();
    };
  }, [fetchReport, fetchTopStudents]);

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
          await Promise.all([fetchReport(false), fetchTopStudents(true)]);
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
          await Promise.all([fetchReport(false), fetchTopStudents(true)]);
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

  const uniqueStudentCount = useMemo(
    () => new Set(entries.map((e) => `${e.regNo}::${e.department}`)).size,
    [entries]
  );

  const topLateStudents = useMemo(
    () => groupEntriesByStudent(topEntries, "days").slice(0, 5),
    [topEntries]
  );

  const activeDossierSummary = useMemo(() => {
    if (!selectedStudentSummary) return null;
    const grouped = groupEntriesByStudent(topEntries, "days");
    return grouped.find((g) => g.key === selectedStudentSummary.key) || null;
  }, [selectedStudentSummary, topEntries]);

  useEffect(() => {
    if (selectedStudentSummary && !topLoading && !activeDossierSummary) {
      setSelectedStudentSummary(null);
    }
  }, [selectedStudentSummary, topLoading, activeDossierSummary]);

  useEffect(() => {
    if (!activeDossierSummary || confirmState) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setSelectedStudentSummary(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeDossierSummary, confirmState]);

  const handleExportStudentCsv = (summary: StudentLateSummary) => {
    const todayKey = getISTParts().dateKey;
    const headers = [
      "Date",
      "Time (IST)",
      "Register No",
      "Student Name",
      "Department",
      "Year",
      "Late Duration",
      "Minutes Late",
      "Entry Mode",
    ];
    const rows = summary.entries.map((e) => [
      excelText(e.dateKey),
      getISTParts(new Date(e.timestamp)).timeFormatted,
      excelText(e.regNo),
      summary.studentName,
      summary.department,
      formatYearLabel(e.yearOfStudy),
      formatLateDuration(e.minutesLate),
      e.minutesLate,
      formatEntryReason(e.entryReason),
    ]);
    downloadCsv(
      `${summary.regNo}_${summary.department}_Late_Dossier_${topStudentsRange}_${todayKey}.csv`,
      headers,
      rows
    );
  };

  const unregisteredEntryCount = useMemo(
    () => entries.filter((e) => e.studentName === "UNREGISTERED").length,
    [entries]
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

    type BucketAcc = {
      count: number;
      totalMins: number;
      students: Set<string>;
      repeatStudents: Set<string>;
    };

    const addEntryToBucket = (bucket: BucketAcc, e: ReportEntry) => {
      const studentKey = `${e.regNo}::${e.department}`;
      bucket.count += 1;
      bucket.totalMins += e.minutesLate;
      bucket.students.add(studentKey);
      if ((e.repeatCount ?? 0) >= 3) {
        bucket.repeatStudents.add(studentKey);
      }
    };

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

        const buckets = new Map<number, BucketAcc>();
        for (const e of entries) {
          const { hour, minute } = getISTParts(new Date(e.timestamp));
          const slotIdx = hour * 2 + (minute >= 30 ? 1 : 0);
          let cur = buckets.get(slotIdx);
          if (!cur) {
            cur = { count: 0, totalMins: 0, students: new Set(), repeatStudents: new Set() };
            buckets.set(slotIdx, cur);
          }
          addEntryToBucket(cur, e);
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
            uniqueCount: bucket ? bucket.students.size : 0,
            repeatCount: bucket ? bucket.repeatStudents.size : 0,
          });
        }
      } else {
        // Wide day spread -> proportional hourly timeline without giant empty leaps
        const startHour = Math.floor(minSlot / 2);
        const endHour = Math.floor(maxSlot / 2);
        const hourBuckets = new Map<number, BucketAcc>();
        for (const e of entries) {
          const { hour } = getISTParts(new Date(e.timestamp));
          let cur = hourBuckets.get(hour);
          if (!cur) {
            cur = { count: 0, totalMins: 0, students: new Set(), repeatStudents: new Set() };
            hourBuckets.set(hour, cur);
          }
          addEntryToBucket(cur, e);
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
            uniqueCount: bucket ? bucket.students.size : 0,
            repeatCount: bucket ? bucket.repeatStudents.size : 0,
          });
        }
      }
    } else if (entries.length > 0) {
      const days = range === "7d" ? 7 : 30;
      const now = Date.now();
      const byDate = new Map<string, BucketAcc>();
      for (const e of entries) {
        let cur = byDate.get(e.dateKey);
        if (!cur) {
          cur = { count: 0, totalMins: 0, students: new Set(), repeatStudents: new Set() };
          byDate.set(e.dateKey, cur);
        }
        addEntryToBucket(cur, e);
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
          uniqueCount: cur ? cur.students.size : 0,
          repeatCount: cur ? cur.repeatStudents.size : 0,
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
    const H = 188;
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

    const avgVal =
      values.length > 0
        ? values.reduce((sum, v) => sum + v, 0) / values.length
        : 0;
    const avgBaselineY =
      avgVal > 0 ? bottomY - (avgVal / maxVal) * plotH : null;

    const coords = trendData.points.map((pt, i) => {
      const val = chartMetric === "count" ? pt.count : pt.avgMinutes;
      const x = n <= 1 ? padL + plotW / 2 : padL + (i / (n - 1)) * plotW;
      const y = bottomY - (val / maxVal) * plotH;
      return { pt, val, x, y };
    });

    const { linePath, areaPath } = buildSmoothAreaPaths(coords, bottomY);
    const midVal = Math.round(maxVal / 2);

    return {
      W,
      H,
      padL,
      padR,
      padT,
      padB,
      plotH,
      bottomY,
      maxVal,
      midVal,
      avgVal,
      avgBaselineY,
      coords,
      linePath,
      areaPath,
    };
  }, [trendData.points, chartMetric]);

  const activePoint = activeTrendKey
    ? trendData.points.find((p) => p.key === activeTrendKey) || null
    : null;
  const activeCoord = activePoint
    ? chartGeometry.coords.find((c) => c.pt.key === activePoint.key) || null
    : null;

  return (
    <main className="mx-auto max-w-[1280px] px-4 py-6 sm:px-6 space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[#F8FAFC]">
            College-Wide Late Attendance Overview
          </h1>
          <p className="mt-1 text-sm text-[#94A3B8]">
            Executive summary &amp; visual analytics across all departments
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              void fetchReport(false);
              void fetchTopStudents(true);
            }}
            className="btn-white inline-flex h-10 items-center gap-1.5 px-3.5 text-xs"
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
        <div className="rounded-xl border border-emerald-400/35 bg-emerald-400/15 px-4 py-2.5 text-xs font-medium text-emerald-200 backdrop-blur-md">
          {statusMsg}
        </div>
      )}

      {errorMsg && (
        <div className="rounded-xl border border-rose-400/35 bg-rose-400/15 px-4 py-2.5 text-xs font-medium text-rose-200 backdrop-blur-md">
          {errorMsg}
        </div>
      )}

      {/* Top KPI Strip */}
      <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-4">
        <div className="bw-card border-white/[0.12] bg-[#121B33]/85 p-4 flex flex-col justify-between">
          <div className="flex items-start justify-between gap-2">
            <div>
              <span className="text-xs font-medium text-[#CBD5E1]">
                Total Late Entries
              </span>
              <p className="mt-1.5 font-mono text-2xl font-bold tracking-tight text-[#F8FAFC]">
                {kpis.totalEntries}
              </p>
            </div>
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-sky-400/30 bg-sky-400/15 text-[#38BDF8]">
              <Users className="h-4 w-4" />
            </div>
          </div>
          <MiniSparkline
            values={trendData.points.map((p) => p.count)}
            color="#38BDF8"
          />
        </div>

        <div className="bw-card border-white/[0.12] bg-[#121B33]/85 p-4 flex flex-col justify-between">
          <div className="flex items-start justify-between gap-2">
            <div>
              <span className="text-xs font-medium text-[#CBD5E1]">
                Unique Late Students
              </span>
              <p className="mt-1.5 font-mono text-2xl font-bold tracking-tight text-[#F8FAFC]">
                {uniqueStudentCount}
              </p>
            </div>
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-cyan-400/30 bg-cyan-400/15 text-[#22D3EE]">
              <UserCheck className="h-4 w-4" />
            </div>
          </div>
          <MiniSparkline
            values={trendData.points.map((p) => p.uniqueCount)}
            color="#22D3EE"
          />
        </div>

        <div className="bw-card border-white/[0.12] bg-[#121B33]/85 p-4 flex flex-col justify-between">
          <div className="flex items-start justify-between gap-2">
            <div>
              <span className="text-xs font-medium text-[#CBD5E1]">
                Repeat Offenders (&ge; 3x)
              </span>
              <p className="mt-1.5 font-mono text-2xl font-bold tracking-tight text-[#F8FAFC]">
                {kpis.repeatOffenders}
              </p>
            </div>
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-violet-400/30 bg-violet-400/15 text-[#A78BFA]">
              <AlertCircle className="h-4 w-4" />
            </div>
          </div>
          <MiniSparkline
            values={trendData.points.map((p) => p.repeatCount)}
            color="#A78BFA"
          />
        </div>

        <div className="bw-card border-white/[0.12] bg-[#121B33]/85 p-4 flex flex-col justify-between">
          <div className="flex items-start justify-between gap-2">
            <div>
              <span className="text-xs font-medium text-[#CBD5E1]">
                Average Late Duration
              </span>
              <p className="mt-1.5 font-mono text-xl sm:text-2xl font-bold tracking-tight text-[#F8FAFC]">
                {formatLateDuration(kpis.avgMinutesLate)}
              </p>
            </div>
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-emerald-400/30 bg-emerald-400/15 text-[#34D399]">
              <Clock className="h-4 w-4" />
            </div>
          </div>
          <MiniSparkline
            values={trendData.points.map((p) => p.avgMinutes)}
            color="#34D399"
          />
        </div>
      </div>

      {/* Executive Visual Analytics Grid */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Left: Late Comer Trends */}
        <div className="bw-card border-white/[0.12] bg-[#121B33]/85 lg:col-span-7 p-5 flex flex-col justify-between">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-violet-400/30 bg-violet-400/15 text-[#A78BFA]">
                <TrendingUp className="h-4 w-4" />
              </div>
              <div>
                <h2 className="text-sm font-semibold text-[#F8FAFC]">
                  {range === "today"
                    ? "Late Comer Trends (IST)"
                    : range === "7d"
                    ? "7-Day Late Comer Trends"
                    : "30-Day Late Comer Trends"}
                </h2>
                <p className="text-xs text-[#94A3B8]">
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

            <div className="inline-flex rounded-lg border border-white/[0.13] bg-[#182442]/70 p-0.5">
              <button
                type="button"
                onClick={() => setChartMetric("count")}
                className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-all ${
                  chartMetric === "count"
                    ? "bg-[#7C3AED] text-white shadow-sm"
                    : "text-[#CBD5E1] hover:bg-white/[0.06] hover:text-[#F8FAFC]"
                }`}
              >
                Entries
              </button>
              <button
                type="button"
                onClick={() => setChartMetric("avgMinutes")}
                className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-all ${
                  chartMetric === "avgMinutes"
                    ? "bg-[#7C3AED] text-white shadow-sm"
                    : "text-[#CBD5E1] hover:bg-white/[0.06] hover:text-[#F8FAFC]"
                }`}
              >
                Avg Late
              </button>
            </div>
          </div>

          {trendData.points.length === 0 ? (
            <div className="mt-2 flex h-48 items-center justify-center rounded-xl border border-dashed border-white/[0.13] bg-[#182442]/70 text-xs text-[#94A3B8]">
              No arrival distribution recorded for these filters yet.
            </div>
          ) : (
            <div className="relative mt-2 w-full">
              <svg
                viewBox={`0 0 ${chartGeometry.W} ${chartGeometry.H}`}
                className="h-48 w-full select-none overflow-visible"
                role="img"
                aria-label="Late arrivals trend line chart"
                onMouseLeave={() => setActiveTrendKey(null)}
              >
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
                      stroke={
                        idx === arr.length - 1
                          ? "rgba(255,255,255,0.16)"
                          : "rgba(255,255,255,0.08)"
                      }
                      strokeDasharray={idx === arr.length - 1 ? undefined : "3 3"}
                      strokeWidth="1"
                    />
                    <text
                      x={chartGeometry.padL - 8}
                      y={tick.y + 4}
                      textAnchor="end"
                      className="fill-[#94A3B8] font-mono text-[11px]"
                    >
                      {tick.label}
                    </text>
                  </g>
                ))}

                {/* Average Reference Baseline */}
                {chartGeometry.avgBaselineY !== null && (
                  <g>
                    <line
                      x1={chartGeometry.padL}
                      y1={chartGeometry.avgBaselineY}
                      x2={chartGeometry.W - chartGeometry.padR}
                      y2={chartGeometry.avgBaselineY}
                      stroke="#CBD5E1"
                      strokeOpacity="0.35"
                      strokeDasharray="4 4"
                      strokeWidth="1"
                    />
                    <text
                      x={chartGeometry.W - chartGeometry.padR}
                      y={chartGeometry.avgBaselineY - 4}
                      textAnchor="end"
                      className="fill-[#CBD5E1] font-mono text-[9px]"
                    >
                      avg{" "}
                      {chartMetric === "count"
                        ? Math.round(chartGeometry.avgVal * 10) / 10
                        : `${Math.round(chartGeometry.avgVal)}m`}
                    </text>
                  </g>
                )}

                {/* Flat Translucent Area Fill & Smooth Stroke */}
                <path
                  d={chartGeometry.areaPath}
                  fill="#A78BFA"
                  fillOpacity="0.14"
                />
                <path
                  d={chartGeometry.linePath}
                  fill="none"
                  stroke="#A78BFA"
                  strokeWidth="2.5"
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
                    stroke="#A78BFA"
                    strokeOpacity="0.5"
                    strokeDasharray="3 3"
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
                    <g key={`dot-${pt.key}`}>
                      {isActive && (
                        <circle
                          cx={x}
                          cy={y}
                          r={9}
                          fill="#A78BFA"
                          fillOpacity="0.28"
                        />
                      )}
                      <circle
                        cx={x}
                        cy={y}
                        r={isActive ? 4.5 : isPeak ? 4 : 2.75}
                        fill={isActive || isPeak ? "#A78BFA" : "#121B33"}
                        stroke={isActive ? "#F8FAFC" : "#A78BFA"}
                        strokeWidth={isActive ? 2 : 1.75}
                      />
                    </g>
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
                      className="fill-[#94A3B8] font-mono text-[10px]"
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

              {/* Floating Dark Glass Tooltip */}
              {activeCoord && (
                <div
                  className={`pointer-events-none absolute z-10 -translate-x-1/2 rounded-lg border border-white/[0.14] bg-[#121B33]/95 px-2.5 py-1.5 text-[11px] shadow-xl backdrop-blur-xl ${
                    activeCoord.y < 64
                      ? "translate-y-2.5"
                      : "-translate-y-[calc(100%+10px)]"
                  }`}
                  style={{
                    left: `${Math.min(
                      84,
                      Math.max(16, (activeCoord.x / chartGeometry.W) * 100)
                    )}%`,
                    top: `${(activeCoord.y / chartGeometry.H) * 100}%`,
                  }}
                >
                  <div className="font-mono font-semibold text-[#F8FAFC]">
                    {activeCoord.pt.label}
                  </div>
                  <div className="mt-0.5 flex items-center gap-2 whitespace-nowrap">
                    <span className="font-mono font-semibold text-[#A78BFA]">
                      {activeCoord.pt.count}{" "}
                      {activeCoord.pt.count === 1 ? "entry" : "entries"}
                    </span>
                    {activeCoord.pt.count > 0 && (
                      <span className="font-mono text-[#CBD5E1]">
                        {formatLateDuration(activeCoord.pt.avgMinutes)} avg
                      </span>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Severity Breakdown Sub-cards */}
          <div className="mt-3 grid grid-cols-2 gap-2 pt-1 sm:grid-cols-4">
            {[
              {
                label: "≤ 15m",
                val: trendData.severity.under15,
                dot: "bg-[#34D399]",
              },
              {
                label: "16–30m",
                val: trendData.severity.m16to30,
                dot: "bg-[#22D3EE]",
              },
              {
                label: "31–60m",
                val: trendData.severity.m31to60,
                dot: "bg-[#FBBF24]",
              },
              {
                label: "> 1 hr",
                val: trendData.severity.over1hr,
                dot: "bg-[#FB7185]",
              },
            ].map((item) => (
              <div
                key={item.label}
                className="rounded-xl border border-white/[0.12] bg-[#182442]/70 px-2.5 py-2 text-center backdrop-blur-md"
              >
                <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[#CBD5E1]">
                  <span className={`h-1.5 w-1.5 rounded-full ${item.dot}`} />
                  {item.label}
                </span>
                <span className="mt-0.5 block font-mono text-sm font-semibold text-[#F8FAFC]">
                  {item.val}
                </span>
              </div>
            ))}
          </div>
        </div>

        {/* Right: Department-wise Overview */}
        <div className="bw-card border-white/[0.12] bg-[#121B33]/85 lg:col-span-5 p-5 flex flex-col justify-between">
          <div className="mb-4 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-sky-400/30 bg-sky-400/15 text-[#38BDF8]">
                <BarChart3 className="h-4 w-4" />
              </div>
              <div>
                <h2 className="text-sm font-semibold text-[#F8FAFC]">
                  Department-wise Overview
                </h2>
                <p className="text-xs text-[#94A3B8]">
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
            <div className="flex flex-1 items-center justify-center rounded-xl border border-dashed border-white/[0.12] bg-[#182442]/70 py-8 text-center text-xs text-[#94A3B8]">
              No department late data in this range yet.
            </div>
          ) : (
            <div className="space-y-3">
              {deptEntries.map(([dept, count], idx) => {
                const maxCount = deptEntries[0]?.[1] || 1;
                const widthPct =
                  count === 0
                    ? 0
                    : Math.max(4, Math.round((count / maxCount) * 100));
                const sharePct =
                  totalDeptCount > 0
                    ? Math.round((count / totalDeptCount) * 100)
                    : 0;
                const isSelected = department === dept;
                const dimmed = department !== "all" && !isSelected;
                const barColor =
                  DEPT_BAR_PALETTE[idx % DEPT_BAR_PALETTE.length];

                return (
                  <button
                    key={dept}
                    type="button"
                    onClick={() =>
                      setDepartment((prev) => (prev === dept ? "all" : dept))
                    }
                    className={`group block w-full rounded-lg px-2 py-1 text-left transition-all hover:bg-white/[0.06] ${
                      dimmed ? "opacity-50 hover:opacity-85" : "opacity-100"
                    }`}
                  >
                    <div className="mb-1.5 flex items-center justify-between text-xs">
                      <span className="inline-flex items-center gap-2 font-semibold text-[#F8FAFC]">
                        <span
                          className="h-2 w-2 rounded-full"
                          style={{ backgroundColor: barColor }}
                        />
                        <span>{dept}</span>
                        {isSelected && (
                          <span className="rounded bg-[#7C3AED] px-1.5 py-0.5 text-[10px] font-medium text-white">
                            Filtered
                          </span>
                        )}
                      </span>
                      <span className="font-mono text-[#94A3B8]">
                        <strong className="text-[#F8FAFC]">{count}</strong> (
                        {sharePct}%)
                      </span>
                    </div>
                    <div className="h-2.5 w-full overflow-hidden rounded-full border border-white/[0.12] bg-white/[0.08]">
                      <div
                        className="h-full rounded-full transition-all duration-300"
                        style={{
                          width: `${widthPct}%`,
                          backgroundColor: barColor,
                        }}
                      />
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Secondary Executive Insights Row */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Top Late Students */}
        <div className="bw-card border-white/[0.12] bg-[#121B33]/85 lg:col-span-5 p-5 flex flex-col justify-between">
          <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-amber-400/30 bg-amber-400/15 text-[#FBBF24]">
                <Award className="h-4 w-4" />
              </div>
              <div>
                <h2 className="text-sm font-semibold text-[#F8FAFC]">
                  Top Late Students
                </h2>
                <p className="text-xs text-[#94A3B8]">
                  Click any student to open dossier ·{" "}
                  {topStudentsRange === "7d" ? "Last 7 Days" : "Last 30 Days"}
                </p>
              </div>
            </div>

            <div
              className="inline-flex rounded-lg border border-white/[0.13] bg-[#182442]/70 p-0.5"
              role="group"
              aria-label="Top late students range"
            >
              {(
                [
                  ["7d", "7 Days"],
                  ["30d", "30 Days"],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setTopStudentsRange(key)}
                  className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-all ${
                    topStudentsRange === key
                      ? "bg-[#7C3AED] text-white shadow-sm"
                      : "text-[#CBD5E1] hover:bg-white/[0.06] hover:text-[#F8FAFC]"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {topLoading && topLateStudents.length === 0 ? (
            <div className="flex flex-1 items-center justify-center rounded-xl border border-dashed border-white/[0.12] bg-[#182442]/70 py-8 text-xs text-[#94A3B8]">
              Loading top repeat offenders...
            </div>
          ) : topErrorMsg && topLateStudents.length === 0 ? (
            <div className="flex flex-1 items-center justify-center rounded-xl border border-rose-400/30 bg-rose-500/15 px-4 py-8 text-center text-xs text-rose-200">
              {topErrorMsg}
            </div>
          ) : topLateStudents.length === 0 ? (
            <div className="flex flex-1 items-center justify-center rounded-xl border border-dashed border-white/[0.12] bg-[#182442]/70 py-8 text-xs text-[#94A3B8]">
              No late entries in this{" "}
              {topStudentsRange === "7d" ? "7-day" : "30-day"} window
            </div>
          ) : (
            <div className="space-y-2">
              {topLateStudents.map((student, idx) => {
                const rankBadgeClass =
                  idx === 0
                    ? "border-amber-400/40 bg-amber-400/15 text-[#FBBF24]"
                    : idx === 1
                    ? "border-sky-400/35 bg-sky-400/15 text-[#38BDF8]"
                    : idx === 2
                    ? "border-cyan-400/35 bg-cyan-400/15 text-[#22D3EE]"
                    : "border-white/[0.14] bg-white/[0.06] text-[#CBD5E1]";

                return (
                  <button
                    key={student.key}
                    type="button"
                    onClick={() => setSelectedStudentSummary(student)}
                    className="group flex w-full items-center justify-between gap-3 rounded-xl border border-white/[0.12] bg-[#182442]/70 px-3 py-2.5 text-left transition-all hover:border-white/[0.2] hover:bg-white/[0.06]"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span
                        className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full border font-mono text-xs font-bold ${rankBadgeClass}`}
                      >
                        {idx + 1}
                      </span>
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          {student.studentName === "UNREGISTERED" ? (
                            <span className="rounded border border-amber-400/35 bg-amber-400/15 px-1.5 py-0.5 text-[11px] font-semibold text-[#FBBF24]">
                              UNREGISTERED
                            </span>
                          ) : (
                            <span className="truncate text-xs font-semibold text-[#F8FAFC] group-hover:text-white">
                              {student.studentName}
                            </span>
                          )}
                          <span className="shrink-0 rounded-md border border-white/[0.12] bg-[#121B33]/85 px-1.5 py-0.5 text-[10px] font-medium text-[#CBD5E1]">
                            {student.department}
                          </span>
                          <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[#94A3B8] transition-transform group-hover:translate-x-0.5 group-hover:text-[#A78BFA]" />
                        </div>
                        <div className="mt-0.5 font-mono text-[11px] text-[#94A3B8]">
                          {student.regNo}
                        </div>
                      </div>
                    </div>

                    <div className="shrink-0 text-right">
                      <span
                        className={`inline-flex items-center rounded-full border px-2 py-0.5 font-mono text-[11px] font-semibold ${
                          student.daysLate >= 3
                            ? "border-rose-400/35 bg-rose-400/15 text-[#FB7185]"
                            : student.daysLate === 2
                            ? "border-amber-400/35 bg-amber-400/15 text-[#FBBF24]"
                            : "border-violet-400/35 bg-violet-400/15 text-[#A78BFA]"
                        }`}
                      >
                        {student.daysLate}{" "}
                        {student.daysLate === 1 ? "day" : "days"}
                      </span>
                      <div className="mt-0.5 font-mono text-[11px] text-[#94A3B8]">
                        {
                          getISTParts(new Date(student.latestTimestamp))
                            .timeFormatted
                        }
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Department Contribution Donut */}
        <div className="bw-card border-white/[0.12] bg-[#121B33]/85 lg:col-span-3 p-5 flex flex-col justify-between">
          <div className="mb-3 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-sky-400/30 bg-sky-400/15 text-[#38BDF8]">
                <PieChart className="h-4 w-4" />
              </div>
              <div>
                <h2 className="text-sm font-semibold text-[#F8FAFC]">
                  Department Contribution
                </h2>
                <p className="text-xs text-[#94A3B8]">
                  Share of total late arrivals
                </p>
              </div>
            </div>
            {department !== "all" && (
              <button
                type="button"
                onClick={() => {
                  setDepartment("all");
                  setSpotlightDept(null);
                }}
                className="btn-white h-6 px-2 text-[11px]"
              >
                All
              </button>
            )}
          </div>

          {(() => {
            const activeDepts = deptEntries.filter(([, count]) => count > 0);
            const r = 50;
            const circumference = 2 * Math.PI * r;
            const sliceGap =
              activeDepts.length > 1
                ? Math.min(2, (circumference * 0.35) / activeDepts.length)
                : 0;
            const usableCircumference =
              circumference - activeDepts.length * sliceGap;

            const spotlightEntry =
              (spotlightDept &&
                activeDepts.find(([d]) => d === spotlightDept)) ||
              (department !== "all" &&
                activeDepts.find(([d]) => d === department)) ||
              activeDepts[0] ||
              null;

            const spotlightName = spotlightEntry?.[0] || null;
            const spotlightCount = spotlightEntry?.[1] || 0;
            const spotlightPct =
              totalDeptCount > 0 && spotlightEntry
                ? Math.round((spotlightCount / totalDeptCount) * 100)
                : 0;

            let accOffset = 0;

            return (
              <div className="flex flex-1 flex-col items-center justify-between gap-3">
                <div className="relative flex h-36 w-36 items-center justify-center">
                  <svg
                    viewBox="0 0 140 140"
                    className="h-36 w-36 -rotate-90"
                    role="img"
                    aria-label="Department contribution donut chart"
                    onMouseLeave={() => setSpotlightDept(null)}
                  >
                    <circle
                      cx={70}
                      cy={70}
                      r={r}
                      fill="none"
                      stroke="rgba(255,255,255,0.1)"
                      strokeWidth={14}
                    />
                    {totalDeptCount > 0 &&
                      activeDepts.map(([dept, count], idx) => {
                        const color =
                          DEPT_BAR_PALETTE[idx % DEPT_BAR_PALETTE.length];
                        const segLen =
                          (count / totalDeptCount) * usableCircumference;
                        const dashArray = `${segLen} ${circumference - segLen}`;
                        const dashOffset = -accOffset;
                        accOffset += segLen + sliceGap;

                        const isSpotlight = spotlightName === dept;
                        const isDimmed =
                          spotlightName !== null && !isSpotlight;

                        return (
                          <circle
                            key={dept}
                            cx={70}
                            cy={70}
                            r={r}
                            fill="none"
                            stroke={color}
                            strokeWidth={isSpotlight ? 16 : 13}
                            strokeDasharray={dashArray}
                            strokeDashoffset={dashOffset}
                            strokeLinecap="butt"
                            opacity={isDimmed ? 0.4 : 1}
                            className="cursor-pointer transition-all duration-150"
                            onMouseEnter={() => setSpotlightDept(dept)}
                            onFocus={() => setSpotlightDept(dept)}
                            onBlur={() => setSpotlightDept(null)}
                            onClick={() =>
                              setDepartment((prev) =>
                                prev === dept ? "all" : dept
                              )
                            }
                          />
                        );
                      })}
                  </svg>
                  <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-4 text-center">
                    <span className="font-mono text-xl font-bold leading-none text-[#F8FAFC]">
                      {totalDeptCount > 0 && spotlightEntry
                        ? `${spotlightPct}%`
                        : "0%"}
                    </span>
                    <span className="mt-1 max-w-[78px] truncate text-[11px] font-semibold text-[#CBD5E1]">
                      {spotlightName || "No entries"}
                    </span>
                    {totalDeptCount > 0 && spotlightEntry && (
                      <span className="font-mono text-[10px] text-[#94A3B8]">
                        {spotlightCount}{" "}
                        {spotlightCount === 1 ? "entry" : "entries"}
                      </span>
                    )}
                  </div>
                </div>

                {activeDepts.length === 0 ? (
                  <div className="w-full rounded-xl border border-dashed border-white/[0.12] bg-[#182442]/70 py-3 text-center text-xs text-[#94A3B8]">
                    No department contributions yet.
                  </div>
                ) : (
                  <div className="w-full space-y-1.5">
                    {activeDepts.map(([dept, count], idx) => {
                      const color =
                        DEPT_BAR_PALETTE[idx % DEPT_BAR_PALETTE.length];
                      const pct =
                        totalDeptCount > 0
                          ? Math.round((count / totalDeptCount) * 100)
                          : 0;
                      const isActive = spotlightName === dept;
                      const isFiltered = department === dept;

                      return (
                        <button
                          key={dept}
                          type="button"
                          onMouseEnter={() => setSpotlightDept(dept)}
                          onMouseLeave={() => setSpotlightDept(null)}
                          onFocus={() => setSpotlightDept(dept)}
                          onBlur={() => setSpotlightDept(null)}
                          onClick={() =>
                            setDepartment((prev) =>
                              prev === dept ? "all" : dept
                            )
                          }
                          className={`flex w-full items-center gap-2 rounded-lg px-2 py-1 text-left text-xs transition-colors ${
                            isActive || isFiltered
                              ? "bg-white/[0.08]"
                              : "hover:bg-white/[0.06]"
                          }`}
                        >
                          <span
                            className="h-2 w-2 shrink-0 rounded-full"
                            style={{ backgroundColor: color }}
                          />
                          <span className="w-12 shrink-0 truncate font-semibold text-[#F8FAFC]">
                            {dept}
                          </span>
                          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/[0.1]">
                            <div
                              className="h-full rounded-full transition-all duration-300"
                              style={{
                                width: `${Math.max(4, pct)}%`,
                                backgroundColor: color,
                              }}
                            />
                          </div>
                          <span className="shrink-0 font-mono text-[11px] text-[#94A3B8]">
                            <strong className="text-[#F8FAFC]">{count}</strong>{" "}
                            ({pct}%)
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })()}
        </div>

        {/* Live Alerts & Insights */}
        <div className="bw-card border-white/[0.12] bg-[#121B33]/85 lg:col-span-4 p-5 flex flex-col justify-between">
          <div className="mb-3.5 flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-cyan-400/30 bg-cyan-400/15 text-[#22D3EE]">
              <Zap className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-[#F8FAFC]">
                Live Alerts &amp; Insights
              </h2>
              <p className="text-xs text-[#94A3B8]">
                Computed from active window
              </p>
            </div>
          </div>

          <div className="space-y-2.5 flex-1 flex flex-col justify-center">
            {deptEntries.length > 0 ? (
              (() => {
                const [topDept, topDeptCount] = deptEntries[0];
                const topShare =
                  totalDeptCount > 0
                    ? Math.round((topDeptCount / totalDeptCount) * 100)
                    : 0;
                return (
                  <div className="flex items-start gap-2.5 rounded-xl border border-white/[0.12] bg-[#182442]/70 p-3 backdrop-blur-md">
                    <span className="mt-1 h-2 w-2 shrink-0 rounded-full bg-[#FB7185]" />
                    <div className="text-xs leading-relaxed text-[#CBD5E1]">
                      <span className="font-semibold text-[#F8FAFC]">
                        {topDept}
                      </span>{" "}
                      leads late arrivals with{" "}
                      <span className="font-mono font-semibold text-[#F8FAFC]">
                        {topDeptCount}
                      </span>{" "}
                      ({topShare}% of department total).
                    </div>
                  </div>
                );
              })()
            ) : (
              <div className="flex items-start gap-2.5 rounded-xl border border-white/[0.12] bg-[#182442]/70 p-3 backdrop-blur-md">
                <span className="mt-1 h-2 w-2 shrink-0 rounded-full bg-[#34D399]" />
                <div className="text-xs leading-relaxed text-[#CBD5E1]">
                  No department late-arrival spikes recorded in this window.
                </div>
              </div>
            )}

            {unregisteredEntryCount > 0 ? (
              <div className="flex items-start gap-2.5 rounded-xl border border-white/[0.12] bg-[#182442]/70 p-3 backdrop-blur-md">
                <span className="mt-1 h-2 w-2 shrink-0 rounded-full bg-[#FBBF24]" />
                <div className="text-xs leading-relaxed text-[#CBD5E1]">
                  <span className="font-mono font-semibold text-[#FBBF24]">
                    {unregisteredEntryCount}
                  </span>{" "}
                  unregistered{" "}
                  {unregisteredEntryCount === 1 ? "entry needs" : "entries need"}{" "}
                  student database verification.
                </div>
              </div>
            ) : (
              <div className="flex items-start gap-2.5 rounded-xl border border-white/[0.12] bg-[#182442]/70 p-3 backdrop-blur-md">
                <span className="mt-1 h-2 w-2 shrink-0 rounded-full bg-[#34D399]" />
                <div className="text-xs leading-relaxed text-[#CBD5E1]">
                  All students in the current view are verified in the database.
                </div>
              </div>
            )}

            <div className="flex items-start gap-2.5 rounded-xl border border-white/[0.12] bg-[#182442]/70 p-3 backdrop-blur-md">
              <span className="mt-1 h-2 w-2 shrink-0 rounded-full bg-[#A78BFA]" />
              <div className="text-xs leading-relaxed text-[#CBD5E1]">
                {kpis.repeatOffenders > 0 && uniqueStudentCount > 0 ? (
                  <>
                    <span className="font-mono font-semibold text-[#A78BFA]">
                      {kpis.repeatOffenders}
                    </span>{" "}
                    repeat{" "}
                    {kpis.repeatOffenders === 1 ? "offender" : "offenders"} (
                    {Math.round((kpis.repeatOffenders / uniqueStudentCount) * 100)}
                    % of unique late students) reached 3+ occurrences.
                  </>
                ) : trendData.peakCount > 0 ? (
                  <>
                    Peak late window occurred at{" "}
                    <span className="font-mono font-semibold text-[#F8FAFC]">
                      {trendData.peakLabel}
                    </span>{" "}
                    with{" "}
                    <span className="font-mono font-semibold text-[#F8FAFC]">
                      {trendData.peakCount}
                    </span>{" "}
                    arrivals; avg delay{" "}
                    <span className="font-mono font-semibold text-[#F8FAFC]">
                      {formatLateDuration(kpis.avgMinutesLate)}
                    </span>
                    .
                  </>
                ) : (
                  <>
                    Repeat-offender tracking and peak arrival insights update
                    automatically as entries arrive.
                  </>
                )}
              </div>
            </div>
          </div>

          {/* Compact Entry Mode Telemetry Chips */}
          <div className="mt-3 pt-2.5 border-t border-white/[0.1]">
            <div className="mb-1.5 flex items-center justify-between text-[11px] font-medium text-[#94A3B8]">
              <span>Entry Mode Split</span>
              <span className="font-mono">
                {trendData.reasons.qr +
                  trendData.reasons.noId +
                  trendData.reasons.damagedQr}{" "}
                total
              </span>
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              {[
                {
                  label: "QR Scan",
                  count: trendData.reasons.qr,
                  dot: "bg-[#34D399]",
                },
                {
                  label: "No ID Card",
                  count: trendData.reasons.noId,
                  dot: "bg-[#FBBF24]",
                },
                {
                  label: "Damaged QR",
                  count: trendData.reasons.damagedQr,
                  dot: "bg-[#FB7185]",
                },
              ].map((chip) => (
                <div
                  key={chip.label}
                  className="flex flex-col rounded-lg border border-white/[0.12] bg-[#182442]/70 px-2 py-1.5"
                >
                  <span className="inline-flex items-center gap-1 text-[10px] font-medium text-[#CBD5E1]">
                    <span className={`h-1.5 w-1.5 rounded-full ${chip.dot}`} />
                    <span className="truncate">{chip.label}</span>
                  </span>
                  <span className="mt-0.5 font-mono text-xs font-semibold text-[#F8FAFC]">
                    {chip.count}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* Filter Toolbar */}
      <div className="bw-card border-white/[0.12] bg-[#121B33]/85 flex flex-col gap-3 p-3.5 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg border border-white/[0.13] bg-[#182442]/70 p-1">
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
                    ? "bg-[#7C3AED] text-white shadow-sm"
                    : "text-[#CBD5E1] hover:bg-white/[0.06] hover:text-[#F8FAFC]"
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
                ? "border-amber-400/40 bg-amber-400/15 text-[#FBBF24]"
                : "border-white/[0.13] bg-[#182442]/70 text-[#CBD5E1] hover:bg-white/[0.06] hover:text-[#F8FAFC]"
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
          <ArrowUpDown className="h-3.5 w-3.5 text-[#94A3B8]" />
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
        <div className="rounded-xl border border-amber-400/35 bg-amber-400/15 px-4 py-2 text-xs font-medium text-amber-200 backdrop-blur-md">
          Showing the latest 2,500 records. Narrow the date range or department filter to inspect older entries.
        </div>
      )}

      {/* Attendance Data Table */}
      <div className="bw-card border-white/[0.12] bg-[#121B33]/85 overflow-hidden">
        {isGrouped && !loading && groupedStudents.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.12] bg-[#182442]/70 px-4 py-2 text-[11px] text-[#CBD5E1]">
            <span>
              <strong className="font-semibold text-[#F8FAFC]">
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
                <tr className="border-b border-white/[0.13] bg-[#182442]/70 text-[#CBD5E1]">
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
              <tbody className="divide-y divide-white/[0.08]">
                {loading ? (
                  <tr>
                    <td
                      colSpan={7}
                      className="px-4 py-10 text-center text-xs text-[#94A3B8]"
                    >
                      Loading college-wide records...
                    </td>
                  </tr>
                ) : groupedStudents.length === 0 ? (
                  <tr>
                    <td
                      colSpan={7}
                      className="px-4 py-10 text-center text-xs text-[#94A3B8]"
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
                          className={`cursor-pointer transition-colors hover:bg-white/[0.06] ${
                            isExpanded ? "bg-white/[0.06]" : ""
                          }`}
                        >
                          <td className="whitespace-nowrap px-4 py-3 font-mono font-medium text-[#F8FAFC]">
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
                                <ChevronDown className="h-3.5 w-3.5 text-[#A78BFA]" />
                              ) : (
                                <ChevronRight className="h-3.5 w-3.5 text-[#94A3B8]" />
                              )}
                              <span>{group.regNo}</span>
                            </button>
                          </td>
                          <td className="px-4 py-3 font-medium text-[#F8FAFC]">
                            <div className="flex flex-wrap items-center gap-1.5">
                              {isUnregistered ? (
                                <>
                                  <span className="rounded border border-amber-400/35 bg-amber-400/15 px-1.5 py-0.5 text-xs font-semibold text-[#FBBF24]">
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
                                      className="inline-flex items-center gap-1 rounded-md border border-white/[0.14] bg-white/[0.06] px-2 py-0.5 text-xs font-medium text-[#F8FAFC] hover:bg-white/[0.12]"
                                    >
                                      <UserPlus className="h-3 w-3 text-[#A78BFA]" />
                                      <span>Add to DB</span>
                                    </button>
                                  )}
                                </>
                              ) : (
                                <span>{group.studentName}</span>
                              )}
                              {manualCount > 0 && (
                                <span className="rounded border border-white/[0.14] bg-[#182442]/70 px-1.5 py-0.5 text-[11px] font-medium text-[#E2E8F0]">
                                  {manualCount} Manual
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="whitespace-nowrap px-4 py-3 font-medium text-[#CBD5E1]">
                            {group.department}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3 text-[#94A3B8]">
                            {formatYearLabel(group.yearOfStudy)}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3">
                            <span
                              className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-medium ${
                                group.daysLate >= 3
                                  ? "border-amber-400/35 bg-amber-400/15 text-[#FBBF24]"
                                  : "border-white/[0.14] bg-[#182442]/70 text-[#CBD5E1]"
                              }`}
                            >
                              <span className="font-mono font-semibold">
                                {group.daysLate}
                              </span>
                              <span>{group.daysLate === 1 ? "day" : "days"}</span>
                            </span>
                          </td>
                          <td className="whitespace-nowrap px-4 py-3 font-mono text-xs text-[#94A3B8]">
                            {formatShortIstDate(group.latestDateKey)} ·{" "}
                            {
                              getISTParts(new Date(group.latestTimestamp))
                                .timeFormatted
                            }
                          </td>
                          <td className="whitespace-nowrap px-4 py-3 text-right">
                            <div className="font-mono font-medium text-[#F8FAFC]">
                              {formatLateDuration(group.avgMinutesLate)} avg
                            </div>
                            <div className="font-mono text-[11px] text-[#94A3B8]">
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
                <tr className="border-b border-white/[0.13] bg-[#182442]/70 text-[#CBD5E1]">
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
              <tbody className="divide-y divide-white/[0.08]">
                {loading ? (
                  <tr>
                    <td
                      colSpan={7}
                      className="px-4 py-10 text-center text-xs text-[#94A3B8]"
                    >
                      Loading college-wide records...
                    </td>
                  </tr>
                ) : entries.length === 0 ? (
                  <tr>
                    <td
                      colSpan={7}
                      className="px-4 py-10 text-center text-xs text-[#94A3B8]"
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
                        className="transition-colors hover:bg-white/[0.06]"
                      >
                        <td className="whitespace-nowrap px-4 py-3 font-mono text-[#94A3B8]">
                          {entry.dateKey} ·{" "}
                          {getISTParts(new Date(entry.timestamp)).timeFormatted}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 font-mono font-medium text-[#F8FAFC]">
                          {entry.regNo}
                        </td>
                        <td className="px-4 py-3 font-medium text-[#F8FAFC]">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {isUnregistered ? (
                              <>
                                <span className="rounded border border-amber-400/35 bg-amber-400/15 px-1.5 py-0.5 text-xs font-semibold text-[#FBBF24]">
                                  UNREGISTERED
                                </span>
                                {role === "SUPER_ADMIN" && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setResolvingEntry(entry);
                                      setResolveName("");
                                    }}
                                    className="inline-flex items-center gap-1 rounded-md border border-white/[0.14] bg-white/[0.06] px-2 py-0.5 text-xs font-medium text-[#F8FAFC] hover:bg-white/[0.12]"
                                  >
                                    <UserPlus className="h-3 w-3 text-[#A78BFA]" />
                                    <span>Add to DB</span>
                                  </button>
                                )}
                              </>
                            ) : (
                              <span>{entry.studentName}</span>
                            )}
                            {entry.entryReason && entry.entryReason !== "QR_SCAN" && (
                              <span className="rounded border border-white/[0.14] bg-[#182442]/70 px-1.5 py-0.5 text-[11px] font-medium text-[#E2E8F0]">
                                {formatEntryReason(entry.entryReason)}
                              </span>
                            )}
                            {(entry.repeatCount ?? 0) >= 3 && (
                              <span className="rounded-full border border-amber-400/35 bg-amber-400/15 px-2 py-0.5 text-[10px] font-semibold text-[#FBBF24]">
                                {entry.repeatCount}x
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 font-medium text-[#CBD5E1]">
                          {entry.department}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 text-[#94A3B8]">
                          {formatYearLabel(entry.yearOfStudy)}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 text-right font-mono font-medium text-[#F8FAFC]">
                          {formatLateDuration(entry.minutesLate)}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 text-right">
                          <button
                            type="button"
                            onClick={() => requestDeleteEntry(entry)}
                            className="inline-flex min-h-[36px] min-w-[36px] items-center justify-center rounded-md text-[#FB7185] transition-colors hover:bg-rose-400/15 hover:text-rose-200"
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

      {/* Dean Student Late-Attendance Dossier Popup Modal */}
      {activeDossierSummary &&
        !confirmState &&
        (() => {
          const summary = activeDossierSummary;
          const dossierRangeLabel =
            topStudentsRange === "7d" ? "Last 7 Days" : "Last 30 Days";

          const riskInfo =
            summary.daysLate >= 3
              ? {
                  label: "Repeat Offender",
                  badgeClass:
                    "border-rose-400/35 bg-rose-400/15 text-[#FB7185]",
                  Icon: ShieldAlert,
                }
              : summary.daysLate === 2
              ? {
                  label: "Watchlist",
                  badgeClass:
                    "border-amber-400/35 bg-amber-400/15 text-[#FBBF24]",
                  Icon: AlertTriangle,
                }
              : {
                  label: "Single Incident",
                  badgeClass:
                    "border-cyan-400/35 bg-cyan-400/15 text-[#22D3EE]",
                  Icon: CheckCircle2,
                };

          let worstEntry = summary.entries[0];
          let earliestArrivalEntry = summary.entries[0];
          let latestArrivalEntry = summary.entries[0];
          let earliestSec = Infinity;
          let latestSec = -1;

          for (const e of summary.entries) {
            if (e.minutesLate > (worstEntry?.minutesLate ?? -1)) {
              worstEntry = e;
            }
            const ist = getISTParts(new Date(e.timestamp));
            const todSec = ist.hour * 3600 + ist.minute * 60 + ist.second;
            if (todSec < earliestSec) {
              earliestSec = todSec;
              earliestArrivalEntry = e;
            }
            if (todSec > latestSec) {
              latestSec = todSec;
              latestArrivalEntry = e;
            }
          }

          const earliestTime = earliestArrivalEntry
            ? getISTParts(new Date(earliestArrivalEntry.timestamp)).timeFormatted
            : "—";
          const latestTime = latestArrivalEntry
            ? getISTParts(new Date(latestArrivalEntry.timestamp)).timeFormatted
            : "—";

          const manualCount =
            summary.reasonCounts.noId + summary.reasonCounts.damagedQr;

          const advisories: string[] = [];
          if (summary.daysLate >= 3) {
            advisories.push(
              `High repeat frequency (${summary.daysLate} late days in ${dossierRangeLabel}). Recommended: departmental counseling & formal attendance warning.`
            );
          } else if (summary.daysLate === 2) {
            advisories.push(
              `Approaching repeat-offender threshold (2 late days in ${dossierRangeLabel}). Monitor subsequent morning arrivals.`
            );
          } else if (summary.avgMinutesLate <= 15) {
            advisories.push(
              `Minor single delay (${formatLateDuration(summary.avgMinutesLate)} average). No formal escalation required.`
            );
          } else {
            advisories.push(
              `Single late arrival with ${formatLateDuration(summary.avgMinutesLate)} delay. Keep on routine monitoring.`
            );
          }

          if (manualCount >= 2) {
            advisories.push(
              `${manualCount} manual overrides logged (No ID Card: ${summary.reasonCounts.noId}, Damaged QR: ${summary.reasonCounts.damagedQr}). Recommended: verify ID card status or issue replacement QR badge.`
            );
          }

          const RiskIcon = riskInfo.Icon;

          return (
            <div
              className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-black/75 p-4 backdrop-blur-md"
              onClick={(e) => {
                if (e.target === e.currentTarget) {
                  setSelectedStudentSummary(null);
                }
              }}
            >
              <div
                role="dialog"
                aria-modal="true"
                aria-labelledby="dean-student-dossier-title"
                className="bw-card flex max-h-[calc(100vh-2rem)] w-full max-w-2xl flex-col overflow-hidden border-white/[0.14] bg-[#121B33]/95"
              >
                {/* 1. Student Header */}
                <div className="flex shrink-0 items-start justify-between gap-3 border-b border-white/[0.12] bg-[#182442]/70 px-5 py-4">
                  <div className="flex min-w-0 items-center gap-3.5">
                    <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl border border-violet-400/35 bg-violet-400/15 font-mono text-sm font-bold text-[#A78BFA]">
                      {getStudentInitials(summary.studentName)}
                    </div>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        {summary.studentName === "UNREGISTERED" ? (
                          <span
                            id="dean-student-dossier-title"
                            className="rounded border border-amber-400/35 bg-amber-400/15 px-2 py-0.5 text-sm font-semibold text-[#FBBF24]"
                          >
                            UNREGISTERED
                          </span>
                        ) : (
                          <h3
                            id="dean-student-dossier-title"
                            className="truncate text-base font-semibold text-[#F8FAFC]"
                          >
                            {summary.studentName}
                          </h3>
                        )}
                        <span
                          className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${riskInfo.badgeClass}`}
                        >
                          <RiskIcon className="h-3 w-3" />
                          <span>{riskInfo.label}</span>
                        </span>
                      </div>

                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs">
                        <span className="font-mono font-medium text-[#CBD5E1]">
                          {summary.regNo}
                        </span>
                        <span className="text-[#64748B]">·</span>
                        <span className="rounded-md border border-white/[0.13] bg-[#121B33]/85 px-2 py-0.5 text-[11px] font-medium text-[#E2E8F0]">
                          {summary.department}
                        </span>
                        <span className="rounded-md border border-white/[0.13] bg-[#121B33]/85 px-2 py-0.5 text-[11px] font-medium text-[#CBD5E1]">
                          {formatYearLabel(summary.yearOfStudy)}
                        </span>
                      </div>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => setSelectedStudentSummary(null)}
                    className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-white/[0.12] bg-white/[0.05] text-[#CBD5E1] transition-colors hover:bg-white/[0.1] hover:text-[#F8FAFC]"
                    aria-label="Close student dossier"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>

                <div className="flex-1 space-y-4 overflow-y-auto p-5">
                  {/* 2. 4-Card Executive Metrics Grid */}
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                    <div className="rounded-xl border border-white/[0.12] bg-[#182442]/70 p-3">
                      <span className="text-[11px] font-medium text-[#94A3B8]">
                        Late Days
                      </span>
                      <p className="mt-1 font-mono text-lg font-bold text-[#F8FAFC]">
                        {summary.daysLate}{" "}
                        <span className="text-xs font-medium text-[#CBD5E1]">
                          {summary.daysLate === 1 ? "day" : "days"}
                        </span>
                      </p>
                      <span className="text-[10px] text-[#94A3B8]">
                        in {dossierRangeLabel}
                      </span>
                    </div>

                    <div className="rounded-xl border border-white/[0.12] bg-[#182442]/70 p-3">
                      <span className="text-[11px] font-medium text-[#94A3B8]">
                        Average Delay
                      </span>
                      <p className="mt-1 font-mono text-lg font-bold text-[#38BDF8]">
                        {formatLateDuration(summary.avgMinutesLate)}
                      </p>
                      <span className="text-[10px] text-[#94A3B8]">
                        across {summary.entries.length}{" "}
                        {summary.entries.length === 1 ? "entry" : "entries"}
                      </span>
                    </div>

                    <div className="rounded-xl border border-white/[0.12] bg-[#182442]/70 p-3">
                      <span className="text-[11px] font-medium text-[#94A3B8]">
                        Worst Delay
                      </span>
                      <p className="mt-1 font-mono text-lg font-bold text-[#FB7185]">
                        {worstEntry
                          ? formatLateDuration(worstEntry.minutesLate)
                          : "—"}
                      </p>
                      <span className="font-mono text-[10px] text-[#94A3B8]">
                        {worstEntry
                          ? formatShortIstDate(worstEntry.dateKey)
                          : "—"}
                      </span>
                    </div>

                    <div className="rounded-xl border border-white/[0.12] bg-[#182442]/70 p-3">
                      <span className="text-[11px] font-medium text-[#94A3B8]">
                        Total Time Lost
                      </span>
                      <p className="mt-1 font-mono text-lg font-bold text-[#A78BFA]">
                        {formatLateDuration(summary.totalMinutesLate)}
                      </p>
                      <span className="text-[10px] text-[#94A3B8]">
                        cumulative delay
                      </span>
                    </div>
                  </div>

                  {/* 3. Behavioral Pattern & Dean Advisory Strip */}
                  <div className="rounded-xl border border-white/[0.12] bg-[#182442]/70 p-3.5 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="flex flex-wrap items-center gap-2 text-[#CBD5E1]">
                        <Clock className="h-3.5 w-3.5 text-[#22D3EE]" />
                        <span>
                          Arrival spread (IST):{" "}
                          <strong className="font-mono text-[#F8FAFC]">
                            {earliestTime}
                          </strong>{" "}
                          to{" "}
                          <strong className="font-mono text-[#F8FAFC]">
                            {latestTime}
                          </strong>
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="rounded-md border border-emerald-400/30 bg-emerald-400/15 px-2 py-0.5 font-mono text-[11px] font-medium text-[#34D399]">
                          QR Scan: {summary.reasonCounts.qr}
                        </span>
                        <span className="rounded-md border border-amber-400/35 bg-amber-400/15 px-2 py-0.5 font-mono text-[11px] font-medium text-[#FBBF24]">
                          No ID Card: {summary.reasonCounts.noId}
                        </span>
                        <span className="rounded-md border border-rose-400/35 bg-rose-400/15 px-2 py-0.5 font-mono text-[11px] font-medium text-[#FB7185]">
                          Damaged QR: {summary.reasonCounts.damagedQr}
                        </span>
                      </div>
                    </div>

                    <div className="border-t border-white/[0.08] pt-2 text-xs leading-relaxed text-[#E2E8F0] space-y-1">
                      {advisories.map((msg, i) => (
                        <p key={i}>{msg}</p>
                      ))}
                    </div>
                  </div>

                  {/* 4. Chronological Late Dates Timeline */}
                  <div>
                    <div className="mb-2 flex items-center justify-between text-xs">
                      <span className="inline-flex items-center gap-1.5 font-semibold text-[#F8FAFC]">
                        <Calendar className="h-3.5 w-3.5 text-[#A78BFA]" />
                        <span>Late Dates Timeline</span>
                      </span>
                      <span className="font-mono text-[11px] text-[#94A3B8]">
                        {summary.entries.length}{" "}
                        {summary.entries.length === 1 ? "record" : "records"}
                      </span>
                    </div>

                    <div className="max-h-56 overflow-y-auto rounded-xl border border-white/[0.12] bg-[#182442]/70 divide-y divide-white/[0.08]">
                      {summary.entries.map((entry) => {
                        const ist = getISTParts(new Date(entry.timestamp));

                        return (
                          <div
                            key={entry.id}
                            className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 text-xs transition-colors hover:bg-white/[0.06]"
                          >
                            <div className="flex flex-wrap items-center gap-2.5">
                              <span className="font-mono font-medium text-[#F8FAFC]">
                                {formatShortIstDate(entry.dateKey, true)}
                              </span>
                              <span className="font-mono text-[#94A3B8]">
                                {ist.timeFormatted}
                              </span>
                              <span
                                className={`rounded-md border px-2 py-0.5 text-[11px] font-medium ${getDossierReasonPillClass(
                                  entry.entryReason
                                )}`}
                              >
                                {formatEntryReason(entry.entryReason)}
                              </span>
                            </div>

                            <div className="flex items-center gap-3">
                              <span className="font-mono font-semibold text-[#F8FAFC]">
                                {formatLateDuration(entry.minutesLate)}
                              </span>
                              <button
                                type="button"
                                onClick={() => requestDeleteEntry(entry)}
                                className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[#FB7185] transition-colors hover:bg-rose-400/15 hover:text-rose-200"
                                title={`Delete entry from ${entry.dateKey}`}
                                aria-label={`Delete late entry for ${summary.regNo} on ${entry.dateKey}`}
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>

                {/* 5. Modal Footer */}
                <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-white/[0.12] bg-[#182442]/70 px-5 py-3.5">
                  <button
                    type="button"
                    onClick={() => handleExportStudentCsv(summary)}
                    className="btn-black inline-flex h-9 items-center gap-2 px-3.5 text-xs"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>Export Student CSV</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedStudentSummary(null)}
                    className="btn-white h-9 px-4 text-xs"
                  >
                    Close
                  </button>
                </div>
              </div>
            </div>
          );
        })()}

      {resolvingEntry && !confirmState && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-md p-4"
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
            className="bw-card w-full max-w-sm border-white/[0.14] p-5 space-y-4"
          >
            <div>
              <h3 className="text-sm font-semibold text-[#F8FAFC]">
                Add Student to Database
              </h3>
              <p className="mt-1 text-xs text-[#94A3B8]">
                Register No:{" "}
                <span className="font-mono font-medium text-[#F8FAFC]">
                  {resolvingEntry.regNo}
                </span>{" "}
                ({resolvingEntry.department})
              </p>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-[#CBD5E1]">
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

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={resolving}
                onClick={() => setResolvingEntry(null)}
                className="btn-white h-9 px-3.5 text-xs"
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
