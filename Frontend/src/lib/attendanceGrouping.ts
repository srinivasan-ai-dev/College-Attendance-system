import {
  formatEntryReason,
  formatLateDuration,
  formatYearLabel,
  getISTParts,
} from "@backend/shared/auParser";
import { excelText, type CsvSafeTextToken } from "@/lib/csvExport";
import type { ReportEntry } from "@/features/staff-dashboard/StaffDashboardView";

export interface StudentLateSummary {
  key: string;
  regNo: string;
  studentName: string;
  department: string;
  yearOfStudy: number;
  daysLate: number;
  latestTimestamp: string;
  latestDateKey: string;
  totalMinutesLate: number;
  avgMinutesLate: number;
  entries: ReportEntry[];
  reasonCounts: {
    qr: number;
    noId: number;
    damagedQr: number;
  };
}

const MONTH_ABBR = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

/**
 * Formats an IST dateKey ("YYYY-MM-DD") cleanly as "02 Jan" or "02 Jan 2027"
 * without timezone drift.
 */
export function formatShortIstDate(dateKey: string, includeYear = false): string {
  const parts = dateKey.split("-");
  if (parts.length !== 3) return dateKey;
  const [yyyy, mmStr, dd] = parts;
  const monthIdx = parseInt(mmStr, 10) - 1;
  const month = MONTH_ABBR[monthIdx] || mmStr;
  return includeYear ? `${dd} ${month} ${yyyy}` : `${dd} ${month}`;
}

/**
 * Groups individual late-attendance entries into one summary row per student
 * (keyed by regNo + department), preserving exact distinct late dates and
 * sorting individual occurrences newest-first.
 */
export function groupEntriesByStudent(
  entries: ReportEntry[],
  sortBy: "days" | "recent" = "days"
): StudentLateSummary[] {
  const map = new Map<
    string,
    {
      regNo: string;
      studentName: string;
      department: string;
      yearOfStudy: number;
      dateKeys: Set<string>;
      latestTimestamp: string;
      latestDateKey: string;
      totalMinutesLate: number;
      entries: ReportEntry[];
      reasonCounts: { qr: number; noId: number; damagedQr: number };
    }
  >();

  for (const entry of entries) {
    const key = `${entry.regNo}::${entry.department}`;
    let group = map.get(key);
    if (!group) {
      group = {
        regNo: entry.regNo,
        studentName: entry.studentName,
        department: entry.department,
        yearOfStudy: entry.yearOfStudy,
        dateKeys: new Set([entry.dateKey]),
        latestTimestamp: entry.timestamp,
        latestDateKey: entry.dateKey,
        totalMinutesLate: entry.minutesLate,
        entries: [entry],
        reasonCounts: { qr: 0, noId: 0, damagedQr: 0 },
      };
      map.set(key, group);
    } else {
      group.entries.push(entry);
      group.dateKeys.add(entry.dateKey);
      group.totalMinutesLate += entry.minutesLate;
      if (
        group.studentName === "UNREGISTERED" &&
        entry.studentName !== "UNREGISTERED"
      ) {
        group.studentName = entry.studentName;
      }
      if (
        new Date(entry.timestamp).getTime() >
        new Date(group.latestTimestamp).getTime()
      ) {
        group.latestTimestamp = entry.timestamp;
        group.latestDateKey = entry.dateKey;
        group.yearOfStudy = entry.yearOfStudy;
      }
    }

    if (entry.entryReason === "NO_ID_CARD") {
      group.reasonCounts.noId += 1;
    } else if (entry.entryReason === "DAMAGED_QR") {
      group.reasonCounts.damagedQr += 1;
    } else {
      group.reasonCounts.qr += 1;
    }
  }

  const summaries: StudentLateSummary[] = [];
  for (const [key, g] of map.entries()) {
    g.entries.sort(
      (a, b) =>
        new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
    );
    summaries.push({
      key,
      regNo: g.regNo,
      studentName: g.studentName,
      department: g.department,
      yearOfStudy: g.yearOfStudy,
      daysLate: g.dateKeys.size,
      latestTimestamp: g.latestTimestamp,
      latestDateKey: g.latestDateKey,
      totalMinutesLate: g.totalMinutesLate,
      avgMinutesLate: Math.round(g.totalMinutesLate / g.entries.length),
      entries: g.entries,
      reasonCounts: g.reasonCounts,
    });
  }

  summaries.sort((a, b) => {
    if (sortBy === "recent") {
      const timeDiff =
        new Date(b.latestTimestamp).getTime() -
        new Date(a.latestTimestamp).getTime();
      if (timeDiff !== 0) return timeDiff;
      return b.daysLate - a.daysLate;
    }
    const dayDiff = b.daysLate - a.daysLate;
    if (dayDiff !== 0) return dayDiff;
    return (
      new Date(b.latestTimestamp).getTime() -
      new Date(a.latestTimestamp).getTime()
    );
  });

  return summaries;
}

/**
 * Builds CSV headers and rows for grouped 7-day / 30-day student summaries.
 */
export function buildGroupedCsvPayload(groups: StudentLateSummary[]): {
  headers: string[];
  rows: Array<Array<string | number | CsvSafeTextToken>>;
} {
  const headers = [
    "Register No",
    "Student Name",
    "Department",
    "Year",
    "Late Days",
    "Avg Late Duration",
    "Total Late Duration",
    "Latest Late Date",
    "All Late Dates (IST)",
  ];

  const rows = groups.map((g) => {
    const datesSummary = g.entries
      .map((e) => {
        const time = getISTParts(new Date(e.timestamp)).timeFormatted;
        const reason =
          e.entryReason && e.entryReason !== "QR_SCAN"
            ? ` · ${formatEntryReason(e.entryReason)}`
            : "";
        return `${e.dateKey} (${time}, ${formatLateDuration(e.minutesLate)}${reason})`;
      })
      .join("; ");

    return [
      excelText(g.regNo),
      g.studentName,
      g.department,
      formatYearLabel(g.yearOfStudy),
      g.daysLate,
      formatLateDuration(g.avgMinutesLate),
      formatLateDuration(g.totalMinutesLate),
      excelText(g.latestDateKey),
      datesSummary,
    ];
  });

  return { headers, rows };
}
