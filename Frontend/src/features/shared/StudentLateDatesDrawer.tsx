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

export function StudentLateDatesDrawer({
  summary,
  rangeLabel,
  onDeleteEntry,
}: StudentLateDatesDrawerProps) {
  const { reasonCounts } = summary;

  return (
    <div className="border-l-2 border-[#09090B] bg-[#FAFAFA] px-4 py-3.5 sm:px-6">
      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-2 text-[#3F3F46]">
          <Calendar className="h-3.5 w-3.5 text-[#09090B]" />
          <span className="font-semibold text-[#09090B]">
            {summary.daysLate} {summary.daysLate === 1 ? "date" : "dates"} late
          </span>
          <span className="text-[#A1A1AA]">·</span>
          <span>{rangeLabel}</span>
          <span className="text-[#A1A1AA]">·</span>
          <span className="font-mono text-[#09090B]">
            Total {formatLateDuration(summary.totalMinutesLate)}
          </span>
          <span className="text-[#A1A1AA]">·</span>
          <span className="font-mono">
            Avg {formatLateDuration(summary.avgMinutesLate)}
          </span>
        </div>

        {(reasonCounts.noId > 0 || reasonCounts.damagedQr > 0) && (
          <div className="flex flex-wrap items-center gap-1.5">
            {reasonCounts.noId > 0 && (
              <span className="rounded border border-[#E5E7EB] bg-white px-2 py-0.5 text-[11px] font-medium text-[#3F3F46]">
                No ID Card: {reasonCounts.noId}
              </span>
            )}
            {reasonCounts.damagedQr > 0 && (
              <span className="rounded border border-[#E5E7EB] bg-white px-2 py-0.5 text-[11px] font-medium text-[#3F3F46]">
                Damaged QR: {reasonCounts.damagedQr}
              </span>
            )}
          </div>
        )}
      </div>

      <div className="overflow-hidden rounded-lg border border-[#E5E7EB] bg-white divide-y divide-[#F4F4F5]">
        {summary.entries.map((entry) => {
          const ist = getISTParts(new Date(entry.timestamp));
          const isManual =
            entry.entryReason && entry.entryReason !== "QR_SCAN";

          return (
            <div
              key={entry.id}
              className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 text-xs hover:bg-[#FAFAFA]"
            >
              <div className="flex flex-wrap items-center gap-2.5">
                <span className="font-mono font-medium text-[#09090B]">
                  {formatShortIstDate(entry.dateKey, true)}
                </span>
                <span className="font-mono text-[#52525B]">
                  {ist.timeFormatted}
                </span>
                <span
                  className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${
                    isManual
                      ? "border border-[#E5E7EB] bg-[#FAFAFA] text-[#3F3F46]"
                      : "bg-[#F4F4F5] text-[#52525B]"
                  }`}
                >
                  {formatEntryReason(entry.entryReason)}
                </span>
              </div>

              <div className="flex items-center gap-3">
                <span className="font-mono font-medium text-[#09090B]">
                  {formatLateDuration(entry.minutesLate)}
                </span>
                {onDeleteEntry && (
                  <button
                    type="button"
                    onClick={() => onDeleteEntry(entry)}
                    className="inline-flex h-7 w-7 items-center justify-center rounded-md text-red-500 hover:bg-red-50 hover:text-red-700"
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
