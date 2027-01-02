"use client";

import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Download, Search, Users, AlertCircle, Clock, X, RefreshCw, ArrowUpDown, ChevronDown, ChevronRight } from "lucide-react";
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
import { StudentLateDatesDrawer } from "@/features/shared/StudentLateDatesDrawer";
import { usePortalBootstrap } from "@/features/shared/PortalBootstrap";

export interface ReportEntry {
  id: string;
  regNo: string;
  studentName: string;
  department: string;
  yearOfStudy: number;
  timestamp: string;
  dateKey: string;
  minutesLate: number;
  entryReason?: string;
  repeatCount?: number;
}

export interface StaffInitialReport {
  entries: ReportEntry[];
  kpis: {
    totalEntries: number;
    repeatOffenders: number;
    avgMinutesLate: number;
  };
  truncated: boolean;
}

interface StaffDashboardViewProps {
  initialDepartment: string;
  departments: string[];
  canSwitchDepartment: boolean;
  initialReport?: StaffInitialReport;
  expectServerStream?: boolean;
}

type DateRange = "today" | "7d" | "30d";
type YearFilter = "all" | "1" | "2" | "3" | "4" | "5";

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

export function StaffDashboardView({
  initialDepartment,
  departments,
  canSwitchDepartment,
  initialReport,
  expectServerStream = false,
}: StaffDashboardViewProps) {
  const [selectedDept, setSelectedDept] = useState(initialDepartment);
  const [range, setRange] = useState<DateRange>("today");
  const [year, setYear] = useState<YearFilter>("all");
  const [search, setSearch] = useState("");
  const [groupedSort, setGroupedSort] = useState<"days" | "recent">("days");
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(() => new Set());
  const [entries, setEntries] = useState<ReportEntry[]>(
    initialReport?.entries || []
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
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const reportAbortRef = useRef<AbortController | null>(null);
  const portalBootstrap = usePortalBootstrap();
  const portalBootstrapRef = useRef(portalBootstrap);
  portalBootstrapRef.current = portalBootstrap;
  const streamConsumedRef = useRef(false);
  const skipInitialFetchRef = useRef(Boolean(initialReport));
  const isDefaultFilters =
    range === "today" &&
    selectedDept === initialDepartment &&
    year === "all" &&
    search.trim() === "";
  const isDefaultFiltersRef = useRef(isDefaultFilters);
  isDefaultFiltersRef.current = isDefaultFilters;
  const defaultSwrKey = `staff:${initialDepartment}:today:all:`;

  useEffect(() => {
    setSelectedDept(initialDepartment);
  }, [initialDepartment]);
  const prevSearchRef = useRef(search);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      reportAbortRef.current?.abort();
    };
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
          year,
          search: search.trim(),
          ...(canSwitchDepartment ? { department: selectedDept } : {}),
        });
        const data = await apiFetch<{
          entries?: ReportEntry[];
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
        const nextReport: StaffInitialReport = {
          entries: data.entries || [],
          kpis: data.kpis || {
            totalEntries: 0,
            repeatOffenders: 0,
            avgMinutesLate: 0,
          },
          truncated: Boolean(data.truncated),
        };
        setEntries(nextReport.entries);
        setKpis(nextReport.kpis);
        setTruncated(nextReport.truncated);
        setErrorMsg(null);
        writeSwrCache(
          `staff:${selectedDept}:${range}:${year}:${search.trim()}`,
          nextReport
        );
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") return;
        if (err instanceof ApiFetchError && err.redirected) return;
        if (mountedRef.current && !silent) {
          setErrorMsg(
            err instanceof Error
              ? err.message
              : "Failed to load department late attendance."
          );
        }
      } finally {
        if (mountedRef.current && reportAbortRef.current === controller) {
          setLoading(false);
        }
      }
    },
    [range, year, search, canSwitchDepartment, selectedDept]
  );

  const applyReport = useCallback(
    (nextReport: StaffInitialReport, swrKey: string) => {
      if (!mountedRef.current) return;
      setEntries(nextReport.entries);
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
      prevSearchRef.current = search;
      if (initialReport) {
        writeSwrCache(
          `staff:${selectedDept}:${range}:${year}:${search.trim()}`,
          initialReport
        );
      }
      return;
    }

    const swrKey = `staff:${selectedDept}:${range}:${year}:${search.trim()}`;
    const cached = readSwrCache<StaffInitialReport>(swrKey);
    const searchChanged = prevSearchRef.current !== search;
    prevSearchRef.current = search;

    if (cached) {
      setEntries(cached.entries);
      setKpis(cached.kpis);
      setTruncated(cached.truncated);
      setLoading(false);
    }

    if (!isDefaultFilters) {
      streamConsumedRef.current = true;
      if (cached) {
        void fetchReport(true);
        return;
      }
      if (!searchChanged) {
        void fetchReport(false);
        return;
      }
      const timer = window.setTimeout(() => void fetchReport(false), 150);
      return () => window.clearTimeout(timer);
    }

    const streamed = expectServerStream ? portalBootstrapRef.current?.staffReport : undefined;
    if (streamed && !streamConsumedRef.current) {
      streamConsumedRef.current = true;
      applyReport(streamed, swrKey);
      return;
    }

    if (
      expectServerStream &&
      !streamConsumedRef.current &&
      !portalBootstrapRef.current?.failed.staffReport
    ) {
      return;
    }

    if (cached) {
      void fetchReport(true);
      return;
    }

    if (!searchChanged) {
      void fetchReport(false);
      return;
    }

    const timer = window.setTimeout(() => void fetchReport(false), 150);
    return () => window.clearTimeout(timer);
  }, [
    applyReport,
    expectServerStream,
    fetchReport,
    initialReport,
    isDefaultFilters,
    range,
    search,
    selectedDept,
    year,
  ]);

  useEffect(() => {
    if (!expectServerStream) return;
    const streamed = portalBootstrap?.staffReport;
    if (!streamed) return;
    writeSwrCache(defaultSwrKey, streamed);
    if (!streamConsumedRef.current && isDefaultFiltersRef.current) {
      streamConsumedRef.current = true;
      applyReport(streamed, defaultSwrKey);
    }
  }, [applyReport, defaultSwrKey, expectServerStream, portalBootstrap?.staffReport]);

  useEffect(() => {
    if (!expectServerStream || streamConsumedRef.current) return;
    if (portalBootstrap?.failed.staffReport) {
      streamConsumedRef.current = true;
      if (isDefaultFiltersRef.current) {
        void fetchReport(Boolean(readSwrCache(defaultSwrKey)));
      }
      return;
    }
    const timer = window.setTimeout(() => {
      if (!streamConsumedRef.current && isDefaultFiltersRef.current) {
        streamConsumedRef.current = true;
        void fetchReport(Boolean(readSwrCache(defaultSwrKey)));
      }
    }, 2500);
    return () => window.clearTimeout(timer);
  }, [defaultSwrKey, expectServerStream, fetchReport, portalBootstrap?.failed.staffReport]);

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

  const isGrouped = range !== "today";
  const rangeLabel = range === "7d" ? "Last 7 Days" : "Last 30 Days";

  const groupedStudents = useMemo(
    () => (isGrouped ? groupEntriesByStudent(entries, groupedSort) : []),
    [entries, groupedSort, isGrouped]
  );

  const sparklineSeries = useMemo(() => {
    const counts: number[] = [];
    const repeats: number[] = [];
    const avgMinutes: number[] = [];

    if (entries.length === 0) {
      return { counts, repeats, avgMinutes };
    }

    type BucketAcc = {
      count: number;
      totalMins: number;
      repeatStudents: Set<string>;
    };

    const addEntry = (b: BucketAcc, e: ReportEntry) => {
      b.count += 1;
      b.totalMins += e.minutesLate;
      if ((e.repeatCount ?? 0) >= 3) {
        b.repeatStudents.add(`${e.regNo}::${e.department}`);
      }
    };

    if (range === "today") {
      let minSlot = 47;
      let maxSlot = 0;
      for (const e of entries) {
        const { hour, minute } = getISTParts(new Date(e.timestamp));
        const slotIdx = hour * 2 + (minute >= 30 ? 1 : 0);
        if (slotIdx < minSlot) minSlot = slotIdx;
        if (slotIdx > maxSlot) maxSlot = slotIdx;
      }

      if (maxSlot - minSlot <= 12) {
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
            cur = { count: 0, totalMins: 0, repeatStudents: new Set() };
            buckets.set(slotIdx, cur);
          }
          addEntry(cur, e);
        }

        for (let s = startSlot; s <= endSlot; s++) {
          const b = buckets.get(s);
          counts.push(b?.count || 0);
          repeats.push(b ? b.repeatStudents.size : 0);
          avgMinutes.push(b ? Math.round(b.totalMins / b.count) : 0);
        }
      } else {
        const startHour = Math.floor(minSlot / 2);
        const endHour = Math.floor(maxSlot / 2);
        const buckets = new Map<number, BucketAcc>();
        for (const e of entries) {
          const { hour } = getISTParts(new Date(e.timestamp));
          let cur = buckets.get(hour);
          if (!cur) {
            cur = { count: 0, totalMins: 0, repeatStudents: new Set() };
            buckets.set(hour, cur);
          }
          addEntry(cur, e);
        }

        for (let h = startHour; h <= endHour; h++) {
          const b = buckets.get(h);
          counts.push(b?.count || 0);
          repeats.push(b ? b.repeatStudents.size : 0);
          avgMinutes.push(b ? Math.round(b.totalMins / b.count) : 0);
        }
      }
    } else {
      const days = range === "7d" ? 7 : 30;
      const now = Date.now();
      const byDate = new Map<string, BucketAcc>();
      for (const e of entries) {
        let cur = byDate.get(e.dateKey);
        if (!cur) {
          cur = { count: 0, totalMins: 0, repeatStudents: new Set() };
          byDate.set(e.dateKey, cur);
        }
        addEntry(cur, e);
      }

      for (let i = days - 1; i >= 0; i--) {
        const { dateKey } = getISTParts(new Date(now - i * 86400000));
        const b = byDate.get(dateKey);
        counts.push(b?.count || 0);
        repeats.push(b ? b.repeatStudents.size : 0);
        avgMinutes.push(b ? Math.round(b.totalMins / b.count) : 0);
      }
    }

    return { counts, repeats, avgMinutes };
  }, [entries, range]);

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

  const handleExportCsv = () => {
    const todayKey = getISTParts().dateKey;
    const yrTag = year === "all" ? "all_yr" : `yr${year}`;

    if (isGrouped) {
      const { headers, rows } = buildGroupedCsvPayload(groupedStudents);
      downloadCsv(
        `${selectedDept}_Late_Summary_${range}_${yrTag}_${todayKey}.csv`,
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
    downloadCsv(
      `${selectedDept}_Late_Report_${range}_${yrTag}_${todayKey}.csv`,
      headers,
      rows
    );
  };

  return (
    <main className="mx-auto max-w-[1280px] px-4 py-6 sm:px-6 space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[#F8FAFC]">
            {selectedDept} Department — Late Comers
          </h1>
          <p className="mt-1 text-sm text-[#94A3B8]">
            Department-scoped late attendance overview &amp; reports
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void fetchReport(false)}
            className="btn-white inline-flex h-10 items-center gap-1.5 px-3.5 text-xs"
            title="Refresh now"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            <span className="hidden sm:inline">Refresh</span>
          </button>
          {canSwitchDepartment && (
            <select
              value={selectedDept}
              onChange={(e) => setSelectedDept(e.target.value)}
              aria-label="Select Department"
              className="bw-input h-10 px-3 text-xs font-medium"
            >
              {departments.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          )}

          <button
            type="button"
            onClick={handleExportCsv}
            disabled={entries.length === 0}
            className="btn-black inline-flex h-10 items-center justify-center gap-2 px-4 text-xs"
          >
            <Download className="h-3.5 w-3.5" />
            <span>Export CSV</span>
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="rounded-xl border border-rose-400/35 bg-rose-400/15 px-4 py-2.5 text-xs font-medium text-rose-200 backdrop-blur-md">
          {errorMsg}
        </div>
      )}

      {/* Top Glass KPI Cards */}
      <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-3">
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
          <MiniSparkline values={sparklineSeries.counts} color="#38BDF8" />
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
          <MiniSparkline values={sparklineSeries.repeats} color="#A78BFA" />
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
          <MiniSparkline values={sparklineSeries.avgMinutes} color="#34D399" />
        </div>
      </div>

      {/* Filter Toolbar */}
      <div className="bw-card border-white/[0.12] bg-[#121B33]/85 flex flex-col gap-3 p-3.5 md:flex-row md:items-center md:justify-between">
        <div className="flex flex-wrap items-center gap-2.5">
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
                onClick={() => setRange(key)}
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
            value={year}
            onChange={(e) => setYear(e.target.value as YearFilter)}
            aria-label="Filter by academic year"
            className="bw-input h-9 px-3 text-xs font-medium"
          >
            <option value="all">All Years</option>
            <option value="1">1st Year</option>
            <option value="2">2nd Year</option>
            <option value="3">3rd Year</option>
            <option value="4">4th Year</option>
            <option value="5">5th Year</option>
          </select>

          {isGrouped && (
            <button
              type="button"
              onClick={() =>
                setGroupedSort((prev) =>
                  prev === "days" ? "recent" : "days"
                )
              }
              className="btn-white inline-flex h-9 items-center gap-1.5 px-3 text-xs"
            >
              <ArrowUpDown className="h-3.5 w-3.5 text-[#94A3B8]" />
              <span>
                Sort: {groupedSort === "days" ? "Highest Late Days" : "Most Recent"}
              </span>
            </button>
          )}
        </div>

        <div className="relative w-full md:w-72">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#94A3B8]" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search name or register no..."
            className="bw-input h-9 w-full pl-8 pr-8 text-xs"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch("")}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#94A3B8] hover:text-[#F8FAFC]"
              aria-label="Clear search"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {truncated && (
        <div className="rounded-xl border border-amber-400/35 bg-amber-400/15 px-4 py-2 text-xs font-medium text-amber-200 backdrop-blur-md">
          Showing the latest 2,500 records. Narrow the date range or search filter to see older entries.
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
            <span>Click any row to inspect exact late dates</span>
          </div>
        )}
        <div className="overflow-x-auto">
          {isGrouped ? (
            <table className="w-full text-left text-[13px]">
              <thead>
                <tr className="border-b border-white/[0.13] bg-[#182442]/70 text-[#CBD5E1]">
                  <th className="px-4 py-3 font-medium">Register No</th>
                  <th className="px-4 py-3 font-medium">Student Name</th>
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
                      colSpan={6}
                      className="px-4 py-10 text-center text-xs text-[#94A3B8]"
                    >
                      Loading attendance records...
                    </td>
                  </tr>
                ) : groupedStudents.length === 0 ? (
                  <tr>
                    <td
                      colSpan={6}
                      className="px-4 py-10 text-center text-xs text-[#94A3B8]"
                    >
                      No late entries found for the selected filters.
                    </td>
                  </tr>
                ) : (
                  groupedStudents.map((group) => {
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
                              {group.studentName === "UNREGISTERED" ? (
                                <span className="rounded border border-amber-400/35 bg-amber-400/15 px-1.5 py-0.5 text-xs font-semibold text-[#FBBF24]">
                                  UNREGISTERED
                                </span>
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
                            <td colSpan={6} className="p-0">
                              <StudentLateDatesDrawer
                                summary={group}
                                rangeLabel={rangeLabel}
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
                  <th className="px-4 py-3 font-medium">Year</th>
                  <th className="px-4 py-3 font-medium text-right">
                    Late Duration
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.08]">
                {loading ? (
                  <tr>
                    <td
                      colSpan={5}
                      className="px-4 py-10 text-center text-xs text-[#94A3B8]"
                    >
                      Loading attendance records...
                    </td>
                  </tr>
                ) : entries.length === 0 ? (
                  <tr>
                    <td
                      colSpan={5}
                      className="px-4 py-10 text-center text-xs text-[#94A3B8]"
                    >
                      No late entries found for the selected filters.
                    </td>
                  </tr>
                ) : (
                  entries.map((entry) => (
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
                          {entry.studentName === "UNREGISTERED" ? (
                            <span className="rounded border border-amber-400/35 bg-amber-400/15 px-1.5 py-0.5 text-xs font-semibold text-[#FBBF24]">
                              UNREGISTERED
                            </span>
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
                      <td className="whitespace-nowrap px-4 py-3 text-[#94A3B8]">
                        {formatYearLabel(entry.yearOfStudy)}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-right font-mono font-medium text-[#F8FAFC]">
                        {formatLateDuration(entry.minutesLate)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </main>
  );
}
