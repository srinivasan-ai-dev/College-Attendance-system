"use client";

import { useCallback, useEffect, useState } from "react";
import {
  Download,
  Users,
  AlertCircle,
  Clock,
  ArrowUpDown,
  Pencil,
  Trash2,
  UserPlus,
  Check,
  X,
} from "lucide-react";
import { formatYearLabel, getISTParts } from "@backend/shared/auParser";
import { downloadCsv, excelText } from "@/lib/csvExport";
import { ConfirmModal } from "@/features/shared/ConfirmModal";
import type { ReportEntry } from "@/features/staff-dashboard/StaffDashboardView";

interface DeanOverviewViewProps {
  departments: string[];
  role: "DEAN" | "SUPER_ADMIN";
}

type DateRange = "today" | "7d" | "30d";
type YearFilter = "all" | "1" | "2" | "3" | "4";
type SortBy = "recent" | "repeats";

export function DeanOverviewView({ departments, role }: DeanOverviewViewProps) {
  const [range, setRange] = useState<DateRange>("today");
  const [department, setDepartment] = useState<string>("all");
  const [year, setYear] = useState<YearFilter>("all");
  const [sortBy, setSortBy] = useState<SortBy>("recent");
  const [unregisteredOnly, setUnregisteredOnly] = useState(false);

  const [entries, setEntries] = useState<ReportEntry[]>([]);
  const [deptCounts, setDeptCounts] = useState<Record<string, number>>({});
  const [kpis, setKpis] = useState({
    totalEntries: 0,
    repeatOffenders: 0,
    avgMinutesLate: 0,
  });
  const [loading, setLoading] = useState(true);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  // Edit record state (SUPER_ADMIN only; Dean only has Delete)
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editDept, setEditDept] = useState("");
  const [editMinutes, setEditMinutes] = useState("");

  // Resolve UNREGISTERED to Student DB modal (SUPER_ADMIN)
  const [resolvingEntry, setResolvingEntry] = useState<ReportEntry | null>(null);
  const [resolveName, setResolveName] = useState("");
  const [resolving, setResolving] = useState(false);

  // Confirmation modal for sensitive actions
  const [confirmState, setConfirmState] = useState<{
    title: string;
    description: string;
    confirmLabel: string;
    destructive?: boolean;
    onConfirm: () => Promise<void>;
  } | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  const fetchReport = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({
        range,
        department,
        year,
        sort: sortBy,
        ...(unregisteredOnly ? { unregistered: "true" } : {}),
      });
      const res = await fetch(`/api/attendance?${params.toString()}`);
      if (res.ok) {
        const data = await res.json();
        setEntries(data.entries || []);
        setDeptCounts(data.deptCounts || {});
        setKpis(
          data.kpis || { totalEntries: 0, repeatOffenders: 0, avgMinutesLate: 0 }
        );
      }
    } finally {
      setLoading(false);
    }
  }, [range, department, year, sortBy, unregisteredOnly]);

  useEffect(() => {
    fetchReport();
  }, [fetchReport]);

  const flashStatus = (msg: string) => {
    setStatusMsg(msg);
    setTimeout(() => setStatusMsg(null), 3500);
  };

  const requestSaveEdit = (entry: ReportEntry) => {
    setConfirmState({
      title: "Confirm Record Update",
      description: `Update late entry for ${entry.regNo} to "${editName
        .trim()
        .toUpperCase()}" (${editDept}, ${editMinutes} mins late)?`,
      confirmLabel: "Save Changes",
      onConfirm: async () => {
        const res = await fetch("/api/attendance", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id: entry.id,
            studentName: editName.trim(),
            department: editDept,
            minutesLate: Number(editMinutes),
          }),
        });
        if (res.ok) {
          setEditingId(null);
          flashStatus("Record updated and logged to Audit Trail.");
          await fetchReport();
        }
      },
    });
  };

  const requestDeleteEntry = (entry: ReportEntry) => {
    setConfirmState({
      title: "Delete Late Entry",
      description: `Permanently delete the late entry for ${entry.regNo} (${entry.studentName}) on ${entry.dateKey}? This action will be recorded in the Audit Log.`,
      confirmLabel: "Yes, Delete Record",
      destructive: true,
      onConfirm: async () => {
        const res = await fetch(
          `/api/attendance?id=${encodeURIComponent(entry.id)}`,
          { method: "DELETE" }
        );
        if (res.ok) {
          flashStatus("Record deleted and logged to Audit Trail.");
          await fetchReport();
        }
      },
    });
  };

  const handleResolveToDb = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resolvingEntry || !resolveName.trim()) return;
    const target = resolvingEntry;
    const name = resolveName.trim().toUpperCase();
    setResolvingEntry(null);

    setConfirmState({
      title: "Confirm Add Student to Database",
      description: `Add ${target.regNo} ("${name}", ${target.department}) to the Student database and resolve all matching UNREGISTERED entries?`,
      confirmLabel: "Add & Resolve",
      onConfirm: async () => {
        setResolving(true);
        try {
          const res = await fetch("/api/admin/students/resolve", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              regNo: target.regNo,
              name,
              department: target.department,
            }),
          });
          if (res.ok) {
            flashStatus(
              `Added ${target.regNo} (${name}) to Student DB & resolved records.`
            );
            setResolveName("");
            await fetchReport();
          }
        } finally {
          setResolving(false);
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
      "Minutes Late",
      "Repeat Count",
    ];
    const rows = entries.map((e) => [
      excelText(e.dateKey),
      getISTParts(new Date(e.timestamp)).timeFormatted,
      excelText(e.regNo),
      e.studentName,
      e.department,
      formatYearLabel(e.yearOfStudy),
      e.minutesLate,
      e.repeatCount ?? 1,
    ]);
    downloadCsv(`College_Master_Late_Report_${todayKey}.csv`, headers, rows);
  };

  const deptEntries = Object.entries(deptCounts).sort((a, b) => b[1] - a[1]);

  return (
    <main className="mx-auto max-w-[1200px] px-4 py-6 sm:px-6 space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[#09090B]">
            College-Wide Late Attendance Overview
          </h1>
          <p className="mt-0.5 text-xs text-[#71717A]">
            Executive summary across all departments
          </p>
        </div>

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

      {statusMsg && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-medium text-emerald-900">
          {statusMsg}
        </div>
      )}

      {/* KPI Cards */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="bw-card p-4 flex items-center justify-between">
          <div>
            <span className="text-xs font-medium text-[#71717A]">
              Total Late Entries
            </span>
            <p className="mt-1.5 font-mono text-2xl font-semibold text-[#09090B]">
              {kpis.totalEntries}
            </p>
          </div>
          <div className="flex h-10 w-10 items-center justify-center rounded-lg border border-[#E5E7EB] bg-[#FAFAFA] text-[#71717A]">
            <Users className="h-4 w-4" />
          </div>
        </div>

        <div className="bw-card p-4 flex items-center justify-between">
          <div>
            <span className="text-xs font-medium text-[#71717A]">
              Repeat Offenders (≥ 3x)
            </span>
            <p className="mt-1.5 font-mono text-2xl font-semibold text-[#09090B]">
              {kpis.repeatOffenders}
            </p>
          </div>
          <div className="flex h-10 w-10 items-center justify-center rounded-lg border border-[#E5E7EB] bg-[#FAFAFA] text-[#71717A]">
            <AlertCircle className="h-4 w-4" />
          </div>
        </div>

        <div className="bw-card p-4 flex items-center justify-between">
          <div>
            <span className="text-xs font-medium text-[#71717A]">
              Average Minutes Late
            </span>
            <p className="mt-1.5 font-mono text-2xl font-semibold text-[#09090B]">
              {kpis.avgMinutesLate}{" "}
              <span className="text-xs font-sans font-normal text-[#71717A]">
                mins
              </span>
            </p>
          </div>
          <div className="flex h-10 w-10 items-center justify-center rounded-lg border border-[#E5E7EB] bg-[#FAFAFA] text-[#71717A]">
            <Clock className="h-4 w-4" />
          </div>
        </div>
      </div>

      {/* Department Breakdown Bar */}
      {deptEntries.length > 0 && (
        <div className="flex items-center gap-2 overflow-x-auto pb-1">
          <button
            type="button"
            onClick={() => setDepartment("all")}
            className={`shrink-0 rounded-full px-3.5 py-1.5 text-xs font-medium transition-all ${
              department === "all" ? "bg-[#09090B] text-white" : "btn-white"
            }`}
          >
            All Departments
          </button>
          {deptEntries.map(([dept, count]) => (
            <button
              key={dept}
              type="button"
              onClick={() => setDepartment(dept === department ? "all" : dept)}
              className={`shrink-0 rounded-full px-3.5 py-1.5 text-xs font-medium transition-all ${
                department === dept ? "bg-[#09090B] text-white" : "btn-white"
              }`}
            >
              {dept}: <span className="font-mono font-semibold">{count}</span>
            </button>
          ))}
        </div>
      )}

      {/* Filter Bar */}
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
                    : "text-[#71717A] hover:text-[#09090B]"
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
          </select>

          <button
            type="button"
            onClick={() => setUnregisteredOnly((v) => !v)}
            className={`h-9 rounded-lg border px-3 text-xs font-medium transition-all ${
              unregisteredOnly
                ? "border-amber-400 bg-amber-100 text-amber-900"
                : "border-[#E5E7EB] bg-[#FAFAFA] text-[#71717A] hover:text-[#09090B]"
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
          <ArrowUpDown className="h-3.5 w-3.5 text-[#71717A]" />
          <span>
            Sort:{" "}
            {sortBy === "recent" ? "Most Recent" : "Highest Repeat Offenders"}
          </span>
        </button>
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
                <th className="px-4 py-3 font-medium">Department</th>
                <th className="px-4 py-3 font-medium">Year</th>
                <th className="px-4 py-3 font-medium text-right">Late</th>
                <th className="px-4 py-3 font-medium text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E5E7EB]">
              {loading ? (
                <tr>
                  <td
                    colSpan={7}
                    className="px-4 py-10 text-center text-xs text-[#71717A]"
                  >
                    Loading college-wide records...
                  </td>
                </tr>
              ) : entries.length === 0 ? (
                <tr>
                  <td
                    colSpan={7}
                    className="px-4 py-10 text-center text-xs text-[#71717A]"
                  >
                    No late entries found for the selected filters.
                  </td>
                </tr>
              ) : (
                entries.map((entry) => {
                  const isEditing =
                    role === "SUPER_ADMIN" && editingId === entry.id;
                  const isUnregistered = entry.studentName === "UNREGISTERED";

                  return (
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
                        {isEditing ? (
                          <input
                            type="text"
                            value={editName}
                            onChange={(e) => setEditName(e.target.value)}
                            className="bw-input h-8 w-44 px-2 text-xs uppercase"
                          />
                        ) : isUnregistered ? (
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-semibold text-amber-800">
                              UNREGISTERED
                            </span>
                            {role === "SUPER_ADMIN" && (
                              <button
                                type="button"
                                onClick={() => {
                                  setResolvingEntry(entry);
                                  setResolveName("");
                                }}
                                className="inline-flex items-center gap-1 rounded border border-[#E5E7EB] bg-white px-2 py-0.5 text-[11px] font-medium text-[#09090B] hover:bg-[#FAFAFA]"
                              >
                                <UserPlus className="h-3 w-3" />
                                <span>Add to DB</span>
                              </button>
                            )}
                          </div>
                        ) : (
                          <>
                            <span>{entry.studentName}</span>
                            {(entry.repeatCount ?? 0) >= 3 && (
                              <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-800">
                                {entry.repeatCount}x
                              </span>
                            )}
                          </>
                        )}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 font-medium text-[#09090B]">
                        {isEditing ? (
                          <select
                            value={editDept}
                            onChange={(e) => setEditDept(e.target.value)}
                            className="bw-input h-8 px-2 text-xs"
                          >
                            {departments.map((d) => (
                              <option key={d} value={d}>
                                {d}
                              </option>
                            ))}
                          </select>
                        ) : (
                          entry.department
                        )}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-[#71717A]">
                        {formatYearLabel(entry.yearOfStudy)}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-right font-mono font-medium text-[#09090B]">
                        {isEditing ? (
                          <input
                            type="number"
                            min={0}
                            value={editMinutes}
                            onChange={(e) => setEditMinutes(e.target.value)}
                            className="bw-input h-8 w-16 px-2 text-right font-mono text-xs"
                          />
                        ) : (
                          `${entry.minutesLate} min`
                        )}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-right">
                        {isEditing ? (
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => requestSaveEdit(entry)}
                              className="btn-black inline-flex h-7 w-7 items-center justify-center"
                              title="Save"
                            >
                              <Check className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingId(null)}
                              className="btn-white inline-flex h-7 w-7 items-center justify-center"
                              title="Cancel"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        ) : (
                          <div className="inline-flex items-center gap-2">
                            {role === "SUPER_ADMIN" && (
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingId(entry.id);
                                  setEditName(entry.studentName);
                                  setEditDept(entry.department);
                                  setEditMinutes(String(entry.minutesLate));
                                }}
                                className="text-[#71717A] hover:text-[#09090B]"
                                title="Edit record"
                              >
                                <Pencil className="h-3.5 w-3.5" />
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => requestDeleteEntry(entry)}
                              className="text-red-500 hover:text-red-700"
                              title="Delete record"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Resolve UNREGISTERED modal for SUPER_ADMIN */}
      {resolvingEntry && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm p-4">
          <form
            onSubmit={handleResolveToDb}
            className="bw-card w-full max-w-sm p-5 space-y-4 shadow-lg"
          >
            <div>
              <h3 className="text-sm font-semibold text-[#09090B]">
                Add Student to Database
              </h3>
              <p className="mt-1 text-xs text-[#71717A]">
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
        onCancel={() => setConfirmState(null)}
        onConfirm={async () => {
          if (!confirmState) return;
          setConfirmBusy(true);
          try {
            await confirmState.onConfirm();
          } finally {
            setConfirmBusy(false);
            setConfirmState(null);
          }
        }}
      />
    </main>
  );
}
