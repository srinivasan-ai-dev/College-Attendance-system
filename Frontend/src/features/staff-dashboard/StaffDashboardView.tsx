"use client";

import { useCallback, useEffect, useState } from "react";
import { Download, Search, Users, AlertCircle, Clock } from "lucide-react";
import { formatYearLabel, getISTParts } from "@backend/shared/auParser";
import { downloadCsv } from "@/lib/csvExport";

export interface ReportEntry {
  id: string;
  regNo: string;
  studentName: string;
  department: string;
  yearOfStudy: number;
  timestamp: string;
  dateKey: string;
  minutesLate: number;
  repeatCount?: number;
}

interface StaffDashboardViewProps {
  initialDepartment: string;
  departments: string[];
  canSwitchDepartment: boolean;
}

type DateRange = "today" | "7d" | "30d";
type YearFilter = "all" | "1" | "2" | "3" | "4";

export function StaffDashboardView({
  initialDepartment,
  departments,
  canSwitchDepartment,
}: StaffDashboardViewProps) {
  const [selectedDept, setSelectedDept] = useState(initialDepartment);
  const [range, setRange] = useState<DateRange>("today");
  const [year, setYear] = useState<YearFilter>("all");
  const [search, setSearch] = useState("");
  const [entries, setEntries] = useState<ReportEntry[]>([]);
  const [kpis, setKpis] = useState({
    totalEntries: 0,
    repeatOffenders: 0,
    avgMinutesLate: 0,
  });
  const [loading, setLoading] = useState(true);

  const fetchReport = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({
        range,
        year,
        search: search.trim(),
        ...(canSwitchDepartment ? { department: selectedDept } : {}),
      });
      const res = await fetch(`/api/attendance?${params.toString()}`);
      if (res.ok) {
        const data = await res.json();
        setEntries(data.entries || []);
        setKpis(
          data.kpis || { totalEntries: 0, repeatOffenders: 0, avgMinutesLate: 0 }
        );
      }
    } finally {
      setLoading(false);
    }
  }, [range, year, search, canSwitchDepartment, selectedDept]);

  useEffect(() => {
    const timer = setTimeout(fetchReport, 150);
    return () => clearTimeout(timer);
  }, [fetchReport]);

  const handleExportCsv = () => {
    const todayKey = getISTParts().dateKey;
    const headers = [
      "Date & Time (IST)",
      "Register No",
      "Student Name",
      "Year",
      "Minutes Late",
    ];
    const rows = entries.map((e) => [
      `${e.dateKey} ${getISTParts(new Date(e.timestamp)).timeFormatted}`,
      e.regNo,
      e.studentName,
      formatYearLabel(e.yearOfStudy),
      e.minutesLate,
    ]);
    downloadCsv(`${selectedDept}_Late_Report_${todayKey}.csv`, headers, rows);
  };

  return (
    <main className="mx-auto max-w-[1200px] px-4 py-6 sm:px-6 space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[#09090B]">
            {selectedDept} Department — Late Comers
          </h1>
          <p className="mt-0.5 text-xs text-[#71717A]">
            Staff portal — {selectedDept} department attendance overview
          </p>
        </div>

        <div className="flex items-center gap-2">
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

      {/* KPI Cards */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="bw-card p-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-[#71717A]">
              Total Late Entries
            </span>
            <Users className="h-4 w-4 text-[#71717A]" />
          </div>
          <p className="mt-2 font-mono text-2xl font-semibold text-[#09090B]">
            {kpis.totalEntries}
          </p>
        </div>

        <div className="bw-card p-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-[#71717A]">
              Repeat Offenders (≥ 3x)
            </span>
            <AlertCircle className="h-4 w-4 text-[#71717A]" />
          </div>
          <p className="mt-2 font-mono text-2xl font-semibold text-[#09090B]">
            {kpis.repeatOffenders}
          </p>
        </div>

        <div className="bw-card p-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-[#71717A]">
              Average Minutes Late
            </span>
            <Clock className="h-4 w-4 text-[#71717A]" />
          </div>
          <p className="mt-2 font-mono text-2xl font-semibold text-[#09090B]">
            {kpis.avgMinutesLate}{" "}
            <span className="text-xs font-sans font-normal text-[#71717A]">
              mins
            </span>
          </p>
        </div>
      </div>

      {/* Filter Bar */}
      <div className="bw-card flex flex-col gap-3 p-3.5 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg border border-[#E5E7EB] bg-[#FAFAFA] p-0.5">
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
                    : "text-[#71717A] hover:text-[#09090B]"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="inline-flex flex-wrap rounded-lg border border-[#E5E7EB] bg-[#FAFAFA] p-0.5">
            {(
              [
                ["all", "All Years"],
                ["1", "1st Yr"],
                ["2", "2nd Yr"],
                ["3", "3rd Yr"],
                ["4", "4th Yr"],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setYear(key)}
                className={`rounded-md px-2.5 py-1.5 text-xs font-medium transition-all ${
                  year === key
                    ? "bg-[#09090B] text-white"
                    : "text-[#71717A] hover:text-[#09090B]"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="relative w-full lg:w-72">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#71717A]" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search name or register no..."
            className="bw-input h-9 w-full pl-8 pr-3 text-xs"
          />
        </div>
      </div>

      {/* Data Table */}
      <div className="bw-card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-[#E5E7EB] bg-[#FAFAFA] text-[#71717A]">
                <th className="px-4 py-3 font-medium">Date &amp; Time</th>
                <th className="px-4 py-3 font-medium">Register No</th>
                <th className="px-4 py-3 font-medium">Student Name</th>
                <th className="px-4 py-3 font-medium">Year</th>
                <th className="px-4 py-3 font-medium text-right">
                  Minutes Late
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E5E7EB]">
              {loading ? (
                <tr>
                  <td
                    colSpan={5}
                    className="px-4 py-10 text-center text-xs text-[#71717A]"
                  >
                    Loading attendance records...
                  </td>
                </tr>
              ) : entries.length === 0 ? (
                <tr>
                  <td
                    colSpan={5}
                    className="px-4 py-10 text-center text-xs text-[#71717A]"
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
                    <td className="whitespace-nowrap px-4 py-3 font-mono text-[#71717A]">
                      {entry.dateKey} ·{" "}
                      {getISTParts(new Date(entry.timestamp)).timeFormatted}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 font-mono font-medium text-[#09090B]">
                      {entry.regNo}
                    </td>
                    <td className="px-4 py-3 font-medium text-[#09090B]">
                      {entry.studentName === "UNREGISTERED" ? (
                        <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-semibold text-amber-800">
                          UNREGISTERED
                        </span>
                      ) : (
                        <span>{entry.studentName}</span>
                      )}
                      {(entry.repeatCount ?? 0) >= 3 && (
                        <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-800">
                          {entry.repeatCount}x
                        </span>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-[#71717A]">
                      {formatYearLabel(entry.yearOfStudy)}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-right font-mono font-medium text-[#09090B]">
                      {entry.minutesLate} min
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </main>
  );
}
