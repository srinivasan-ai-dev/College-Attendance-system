"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
} from "lucide-react";
import {
  formatEntryReason,
  formatLateDuration,
  formatYearLabel,
  getISTParts,
} from "@backend/shared/auParser";
import { ApiFetchError, apiFetch } from "@/lib/apiClient";
import { downloadCsv, excelText } from "@/lib/csvExport";
import { ConfirmModal } from "@/features/shared/ConfirmModal";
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

export function DeanOverviewView({
  departments,
  role,
  initialReport,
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

  const [resolvingEntry, setResolvingEntry] = useState<ReportEntry | null>(null);
  const [resolveName, setResolveName] = useState("");
  const [resolving, setResolving] = useState(false);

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
  const skipInitialFetchRef = useRef(Boolean(initialReport));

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
        setEntries(data.entries || []);
        setDeptCounts(data.deptCounts || {});
        setKpis(
          data.kpis || {
            totalEntries: 0,
            repeatOffenders: 0,
            avgMinutesLate: 0,
          }
        );
        setTruncated(Boolean(data.truncated));
        setErrorMsg(null);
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

  useEffect(() => {
    if (skipInitialFetchRef.current) {
      skipInitialFetchRef.current = false;
      return;
    }
    void fetchReport(false);
  }, [fetchReport]);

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
          flashStatus(
            `Added ${target.regNo} (${name}) to Student DB & resolved records.`
          );
          await fetchReport(false);
        } catch (err) {
          if (err instanceof ApiFetchError && err.redirected) return;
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

  const handleExportMasterCsv = () => {
    const todayKey = getISTParts().dateKey;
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
    downloadCsv(`College_Master_Late_Report_${todayKey}.csv`, headers, rows);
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
      const buckets = new Map<number, { count: number; totalMins: number }>();
      let minSlot = 17; // 08:30
      let maxSlot = 23; // 11:30

      for (const e of entries) {
        const { hour, minute } = getISTParts(new Date(e.timestamp));
        const slotIdx = hour * 2 + (minute >= 30 ? 1 : 0);
        if (slotIdx < minSlot) minSlot = slotIdx;
        if (slotIdx > maxSlot) maxSlot = slotIdx;
        const cur = buckets.get(slotIdx) || { count: 0, totalMins: 0 };
        cur.count += 1;
        cur.totalMins += e.minutesLate;
        buckets.set(slotIdx, cur);
      }

      for (let s = minSlot; s <= maxSlot; s++) {
        // Keep all populated slots + core morning window; omit distant empty middle gaps if span > 14
        const bucket = buckets.get(s);
        if (maxSlot - minSlot > 14 && !bucket && (s < 17 || s > 23)) {
          continue;
        }
        const h24 = Math.floor(s / 2);
        const min = s % 2 === 0 ? "00" : "30";
        const period = h24 >= 12 ? "p" : "a";
        const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
        const label = `${h12}:${min}${period}`;
        points.push({
          key: String(s),
          label,
          count: bucket?.count || 0,
          avgMinutes: bucket ? Math.round(bucket.totalMins / bucket.count) : 0,
        });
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

  const maxTrendCount = Math.max(1, trendData.peakCount);
  const activePoint = activeTrendKey
    ? trendData.points.find((p) => p.key === activeTrendKey) || null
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
                      dimmed ? "opacity-45 hover:opacity-80" : "opacity-100"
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
                    : trendData.peakCount > 0
                    ? `Peak window: ${trendData.peakLabel} (${trendData.peakCount} late arrivals)`
                    : "Live arrival histogram"}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-medium">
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
            <div className="mt-2 flex h-36 items-center justify-center rounded-lg border border-dashed border-[#E5E7EB] bg-[#FAFAFA] text-xs text-[#3F3F46]">
              No arrival distribution recorded for these filters yet.
            </div>
          ) : (
            <div className="mt-2 overflow-x-auto pb-1">
              <div
                className="flex h-36 items-stretch gap-1 sm:gap-1.5"
                style={{
                  minWidth:
                    trendData.points.length > 16
                      ? `${trendData.points.length * 24}px`
                      : "100%",
                }}
              >
                {trendData.points.map((pt, i) => {
                  const heightPct =
                    pt.count === 0
                      ? 4
                      : Math.max(12, Math.round((pt.count / maxTrendCount) * 100));
                  const isPeak =
                    pt.count > 0 && pt.count === trendData.peakCount;
                  const isSelected = activeTrendKey === pt.key;
                  const totalPts = trendData.points.length;
                  const step = totalPts <= 10 ? 1 : Math.ceil(totalPts / 5);
                  const showTick =
                    totalPts <= 10 ||
                    i === 0 ||
                    i === totalPts - 1 ||
                    (i % step === 0 && totalPts - 1 - i >= 3);

                  return (
                    <button
                      key={pt.key}
                      type="button"
                      onClick={() =>
                        setActiveTrendKey((prev) =>
                          prev === pt.key ? null : pt.key
                        )
                      }
                      onMouseEnter={() => setActiveTrendKey(pt.key)}
                      onMouseLeave={() => setActiveTrendKey(null)}
                      onFocus={() => setActiveTrendKey(pt.key)}
                      aria-label={`${pt.label}: ${pt.count} entries`}
                      className="group flex h-full flex-1 flex-col items-center focus:outline-none"
                    >
                      <div className="h-4 flex items-center justify-center">
                        {pt.count > 0 &&
                          (range !== "30d" || isPeak || isSelected) && (
                            <span className="font-mono text-[10px] font-semibold text-[#09090B]">
                              {pt.count}
                            </span>
                          )}
                      </div>
                      <div className="flex flex-1 w-full items-end border-b border-[#E5E7EB] px-0.5">
                        <div
                          className={`w-full rounded-t transition-all duration-200 ${
                            pt.count === 0
                              ? "bg-[#E5E7EB]"
                              : isSelected || isPeak
                              ? "bg-[#09090B]"
                              : "bg-[#52525B] group-hover:bg-[#09090B]"
                          }`}
                          style={{ height: `${heightPct}%` }}
                        />
                      </div>
                      <div className="h-5 flex items-center justify-center">
                        {showTick && (
                          <span className="whitespace-nowrap font-mono text-[10px] text-[#3F3F46]">
                            {pt.label}
                          </span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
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
                onClick={() => setRange(key)}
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
            {sortBy === "recent" ? "Most Recent" : "Highest Repeat Offenders"}
          </span>
        </button>
      </div>

      {truncated && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-2 text-xs font-medium text-amber-900">
          Showing the latest 2,500 records. Narrow the date range or department filter to inspect older entries.
        </div>
      )}

      <div className="bw-card overflow-hidden">
        <div className="overflow-x-auto">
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
                          className="text-red-500 hover:text-red-700"
                          title="Delete record"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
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
