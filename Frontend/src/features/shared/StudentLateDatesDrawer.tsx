"use client";

import { Calendar, Trash2 } from "lucide-react";
import {
  formatEntryReason,
  formatLateDuration,
  getISTParts,
} from "@backend/shared/auParser";
import type { StudentLateSummary } from "@/lib/attendanceGrouping";
import { formatShortIstDate } from "@/lib/attendanceGrouping";
import type { ReportEntry } from "@/features/staff-dashboard/StaffDashboardView";

interface StudentLateDatesDrawerProps {
  summary: StudentLateSummary;
  rangeLabel: string;
  onDeleteEntry?: (entry: ReportEntry) => void;
}

function getReasonPillClass(reason?: string | null): string {
  switch (reason) {
    case "NO_ID_CARD":
      return "border-amber-500/30 bg-amber-500/15 text-amber-300";
    case "DAMAGED_QR":
      return "border-rose-500/30 bg-rose-500/15 text-rose-300";
    case "QR_SCAN":
      return "border-emerald-500/25 bg-emerald-500/10 text-emerald-300";
    default:
      return "border-zinc-500/25 bg-zinc-500/10 text-zinc-300";
  }
}

export function StudentLateDatesDrawer({
  summary,
  rangeLabel,
  onDeleteEntry,
}: StudentLateDatesDrawerProps) {
  const { reasonCounts } = summary;

  return (
    <div className="border-l-2 border-[#8B5CF6] bg-[#0A0F1E]/85 px-4 py-3.5 sm:px-6 backdrop-blur-md">
      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-2 text-[#CBD5E1]">
          <Calendar className="h-3.5 w-3.5 text-[#8B5CF6]" />
          <span className="font-semibold text-[#F8FAFC]">
            {summary.daysLate} {summary.daysLate === 1 ? "date" : "dates"} late
          </span>
          <span className="text-[#64748B]">·</span>
          <span className="text-[#94A3B8]">{rangeLabel}</span>
          <span className="text-[#64748B]">·</span>
          <span className="font-mono text-[#F8FAFC]">
            Total {formatLateDuration(summary.totalMinutesLate)}
          </span>
          <span className="text-[#64748B]">·</span>
          <span className="font-mono text-[#94A3B8]">
            Avg {formatLateDuration(summary.avgMinutesLate)}
          </span>
        </div>

        {(reasonCounts.noId > 0 || reasonCounts.damagedQr > 0) && (
          <div className="flex flex-wrap items-center gap-1.5">
            {reasonCounts.noId > 0 && (
              <span className="rounded-md border border-amber-500/30 bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-300">
                No ID Card: {reasonCounts.noId}
              </span>
            )}
            {reasonCounts.damagedQr > 0 && (
              <span className="rounded-md border border-rose-500/30 bg-rose-500/15 px-2 py-0.5 text-[11px] font-medium text-rose-300">
                Damaged QR: {reasonCounts.damagedQr}
              </span>
            )}
          </div>
        )}
      </div>

      <div className="overflow-hidden rounded-xl border border-white/[0.08] bg-[#0F1629]/70 divide-y divide-white/[0.06]">
        {summary.entries.map((entry) => {
          const ist = getISTParts(new Date(entry.timestamp));

          return (
            <div
              key={entry.id}
              className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 text-xs transition-colors hover:bg-white/[0.04]"
            >
              <div className="flex flex-wrap items-center gap-2.5">
                <span className="font-mono font-medium text-[#F8FAFC]">
                  {formatShortIstDate(entry.dateKey, true)}
                </span>
                <span className="font-mono text-[#94A3B8]">
                  {ist.timeFormatted}
                </span>
                <span
                  className={`rounded-md border px-2 py-0.5 text-[11px] font-medium ${getReasonPillClass(
                    entry.entryReason
                  )}`}
                >
                  {formatEntryReason(entry.entryReason)}
                </span>
              </div>

              <div className="flex items-center gap-3">
                <span className="font-mono font-medium text-[#F8FAFC]">
                  {formatLateDuration(entry.minutesLate)}
                </span>
                {onDeleteEntry && (
                  <button
                    type="button"
                    onClick={() => onDeleteEntry(entry)}
                    className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[#EF4444] transition-colors hover:bg-rose-500/15 hover:text-rose-300"
                    title={`Delete entry from ${entry.dateKey}`}
                    aria-label={`Delete late entry for ${summary.regNo} on ${entry.dateKey}`}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
