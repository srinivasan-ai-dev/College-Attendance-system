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
        if (mountedRef.current && !silent) {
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
    <main className="mx-auto max-w-[1200px] px-4 py-6 sm:px-6 space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[#09090B]">
            {selectedDept} Department — Late Comers
          </h1>
          <p className="mt-1 text-sm text-[#3F3F46]">
            Department-scoped late attendance overview &amp; reports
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

      <div className="bw-card flex flex-col gap-3 p-3.5 md:flex-row md:items-center md:justify-between">
        <div className="flex flex-wrap items-center gap-2.5">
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
                onClick={() => setRange(key)}
                className={`rounded-md px-3 py-1.5 text-xs font-medium transition-all ${
                  range === key
                    ? "bg-[#09090B] text-white shadow-sm"
                    : "text-[#3F3F46] hover:text-[#09090B]"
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
              <ArrowUpDown className="h-3.5 w-3.5 text-[#3F3F46]" />
              <span>
                Sort: {groupedSort === "days" ? "Highest Late Days" : "Most Recent"}
              </span>
            </button>
          )}
        </div>

        <div className="relative w-full md:w-72">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#3F3F46]" />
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
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#3F3F46] hover:text-[#09090B]"
              aria-label="Clear search"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {truncated && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-2 text-xs font-medium text-amber-900">
          Showing the latest 2,500 records. Narrow the date range or search filter to see older entries.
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
            <span>Click any row to inspect exact late dates</span>
          </div>
        )}
        <div className="overflow-x-auto">
          {isGrouped ? (
            <table className="w-full text-left text-[13px]">
              <thead>
                <tr className="border-b border-[#E5E7EB] bg-[#FAFAFA] text-[#3F3F46]">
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
              <tbody className="divide-y divide-[#E5E7EB]">
                {loading ? (
                  <tr>
                    <td
                      colSpan={6}
                      className="px-4 py-10 text-center text-xs text-[#3F3F46]"
                    >
                      Loading attendance records...
                    </td>
                  </tr>
                ) : groupedStudents.length === 0 ? (
                  <tr>
                    <td
                      colSpan={6}
                      className="px-4 py-10 text-center text-xs text-[#3F3F46]"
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
                              {group.studentName === "UNREGISTERED" ? (
                                <span className="rounded bg-amber-100 px-1.5 py-0.5 text-xs font-semibold text-amber-800">
                                  UNREGISTERED
                                </span>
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
                <tr className="border-b border-[#E5E7EB] bg-[#FAFAFA] text-[#3F3F46]">
                  <th className="px-4 py-3 font-medium">Date &amp; Time</th>
                  <th className="px-4 py-3 font-medium">Register No</th>
                  <th className="px-4 py-3 font-medium">Student Name</th>
                  <th className="px-4 py-3 font-medium">Year</th>
                  <th className="px-4 py-3 font-medium text-right">
                    Late Duration
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E5E7EB]">
                {loading ? (
                  <tr>
                    <td
                      colSpan={5}
                      className="px-4 py-10 text-center text-xs text-[#3F3F46]"
                    >
                      Loading attendance records...
                    </td>
                  </tr>
                ) : entries.length === 0 ? (
                  <tr>
                    <td
                      colSpan={5}
                      className="px-4 py-10 text-center text-xs text-[#3F3F46]"
                    >
                      No late entries found for the selected filters.
                    </td>
                  </tr>
                ) : (
                  entries.map((entry) => (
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
                          {entry.studentName === "UNREGISTERED" ? (
                            <span className="rounded bg-amber-100 px-1.5 py-0.5 text-xs font-semibold text-amber-800">
                              UNREGISTERED
                            </span>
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
                      <td className="whitespace-nowrap px-4 py-3 text-[#3F3F46]">
                        {formatYearLabel(entry.yearOfStudy)}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-right font-mono font-medium text-[#09090B]">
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
