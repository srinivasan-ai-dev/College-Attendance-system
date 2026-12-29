export const DEFAULT_DEPT_MAP: Record<string, string> = {
  "104": "CSE",
  "106": "ECE",
  "135": "GEO",
  "243": "AI",
  "114": "MECH",
};

export interface ParsedRegNo {
  regNo: string;
  collegeCode: string;
  batchYear: number;
  deptCode: string;
  department: string;
  yearOfStudy: number;
}

export function isValidDate(date: Date): boolean {
  return date instanceof Date && !Number.isNaN(date.getTime());
}

export function parseValidDate(raw?: string | number | Date | null): Date | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const d = raw instanceof Date ? raw : new Date(raw);
  return isValidDate(d) ? d : null;
}

export function hasCsvFormulaPrefix(value: string): boolean {
  return /^[\s\t\r]*[=+\-@]/.test(value);
}

export function sanitizeCsvUnsafeText(raw: string): string {
  // Strip ASCII control characters and any leading whitespace/formula operators iteratively
  return raw
    .replace(/[\u0000-\u001F\u007F]/g, " ")
    .replace(/^[\s=+\-@]+/, "")
    .trim();
}

function decodeBase64(b64: string): string {
  const normalized = b64
    .trim()
    .replace(/ /g, "+")
    .replace(/-/g, "+")
    .replace(/_/g, "/");
  if (!normalized || normalized.length % 4 === 1) {
    throw new Error("Invalid base64 payload");
  }
  const padded =
    normalized.length % 4 === 0
      ? normalized
      : normalized + "=".repeat(4 - (normalized.length % 4));
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(padded)) {
    throw new Error("Invalid base64 characters");
  }
  if (typeof window !== "undefined" && typeof window.atob === "function") {
    return window.atob(padded);
  }
  return Buffer.from(padded, "base64").toString("utf-8");
}

export function extractRegNoFromQR(qrText: string): {
  valid: boolean;
  regNo?: string;
  error?: string;
} {
  try {
    const trimmed = qrText.trim();
    if (!trimmed) {
      return { valid: false, error: "Not a valid Anna University ID QR" };
    }

    let url: URL;
    try {
      url = new URL(trimmed);
    } catch {
      return { valid: false, error: "Not a valid Anna University ID QR" };
    }

    const host = url.hostname.toLowerCase();
    const isAuHost =
      (host === "auegov.ac.in" || host.endsWith(".auegov.ac.in")) &&
      url.pathname.toLowerCase().includes("qrstudentidcard");

    if (!isAuHost) {
      return { valid: false, error: "Not a valid Anna University ID QR" };
    }

    let qrParam: string | null = null;
    for (const [k, v] of url.searchParams.entries()) {
      if (k.toLowerCase() === "qr" && v) {
        qrParam = v;
        break;
      }
    }
    if (!qrParam) {
      return { valid: false, error: "Not a valid Anna University ID QR" };
    }

    const decoded = decodeBase64(qrParam).trim();
    if (!/^\d{12}$/.test(decoded)) {
      return { valid: false, error: "Not a valid Anna University ID QR" };
    }

    return { valid: true, regNo: decoded };
  } catch {
    return { valid: false, error: "Not a valid Anna University ID QR" };
  }
}

export function getISTParts(inputDate: Date = new Date()): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  dateKey: string;
  timeFormatted: string;
} {
  const date = isValidDate(inputDate) ? inputDate : new Date();

  const formatter = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });

  const parts = formatter.formatToParts(date);
  const map: Record<string, string> = {};
  for (const p of parts) {
    if (p.type !== "literal") map[p.type] = p.value;
  }

  const year = parseInt(map.year, 10);
  const month = parseInt(map.month, 10);
  const day = parseInt(map.day, 10);
  const hour = parseInt(map.hour, 10) % 24;
  const minute = parseInt(map.minute, 10);
  const second = parseInt(map.second, 10);
  const dateKey = `${map.year}-${map.month}-${map.day}`;

  const timeFormatted = new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  }).format(date);

  return { year, month, day, hour, minute, second, dateKey, timeFormatted };
}

export function calculateYearOfStudy(
  batchYear: number,
  referenceDate: Date = new Date()
): number {
  const { year, month } = getISTParts(referenceDate);
  const academicYearStart = month >= 6 ? year : year - 1;
  const rawYear = academicYearStart - batchYear + 1;
  // Supports 4-year BE/BTech as well as 5-year B.Arch / Integrated programs
  return Math.max(1, Math.min(5, rawYear));
}

export function parseRegisterNumber(
  regNo: string,
  deptMap: Record<string, string> = DEFAULT_DEPT_MAP,
  referenceDate: Date = new Date()
): ParsedRegNo | null {
  const cleaned = regNo.trim();
  if (!/^\d{12}$/.test(cleaned)) {
    return null;
  }

  const collegeCode = cleaned.slice(0, 4);
  const yy = parseInt(cleaned.slice(4, 6), 10);
  const batchYear = 2000 + yy;
  const { year: currentYear } = getISTParts(referenceDate);
  if (batchYear < 2000 || batchYear > currentYear + 1) {
    return null;
  }

  const deptCode = cleaned.slice(6, 9);
  const department = deptMap[deptCode] || `DEPT-${deptCode}`;
  const yearOfStudy = calculateYearOfStudy(batchYear, referenceDate);

  return {
    regNo: cleaned,
    collegeCode,
    batchYear,
    deptCode,
    department,
    yearOfStudy,
  };
}

export function isValidCutoffTime(value: string): boolean {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
}

export function calculateMinutesLate(
  scanDate: Date,
  cutoffTime: string = "09:00"
): number {
  const safeCutoff = isValidCutoffTime(cutoffTime) ? cutoffTime : "09:00";
  const { hour, minute } = getISTParts(scanDate);
  const [cutoffHStr, cutoffMStr] = safeCutoff.split(":");
  const parsedH = Number.parseInt(cutoffHStr, 10);
  const parsedM = Number.parseInt(cutoffMStr, 10);
  const cutoffH = Number.isNaN(parsedH) ? 9 : Math.min(23, Math.max(0, parsedH));
  const cutoffM = Number.isNaN(parsedM) ? 0 : Math.min(59, Math.max(0, parsedM));

  return Math.max(0, hour * 60 + minute - (cutoffH * 60 + cutoffM));
}

export function formatYearLabel(year: number): string {
  const n = Math.max(1, Math.round(year || 1));
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th Yr`;
  switch (n % 10) {
    case 1:
      return `${n}st Yr`;
    case 2:
      return `${n}nd Yr`;
    case 3:
      return `${n}rd Yr`;
    default:
      return `${n}th Yr`;
  }
}

export function formatCutoffDisplay(cutoffTime: string): string {
  const safeCutoff = isValidCutoffTime(cutoffTime) ? cutoffTime : "09:00";
  const [hStr, mStr] = safeCutoff.split(":");
  const parsedH = Number.parseInt(hStr, 10);
  const parsedM = Number.parseInt(mStr, 10);
  const h = Number.isNaN(parsedH) ? 9 : Math.min(23, Math.max(0, parsedH));
  const m = Number.isNaN(parsedM) ? 0 : Math.min(59, Math.max(0, parsedM));
  const period = h >= 12 ? "PM" : "AM";
  const displayH = h % 12 === 0 ? 12 : h % 12;
  return `${String(displayH).padStart(2, "0")}:${String(m).padStart(
    2,
    "0"
  )} ${period}`;
}

export function formatLateDuration(totalMinutes: number): string {
  const mins = Math.max(0, Math.round(totalMinutes || 0));
  if (mins < 60) {
    return `${mins} ${mins === 1 ? "min" : "mins"}`;
  }
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  const hrPart = `${hrs} ${hrs === 1 ? "hr" : "hrs"}`;
  if (rem === 0) return hrPart;
  return `${hrPart} ${rem} ${rem === 1 ? "min" : "mins"}`;
}

export type EntryReasonCode = "QR_SCAN" | "NO_ID_CARD" | "DAMAGED_QR";

export function formatEntryReason(reason?: string | null): string {
  switch (reason) {
    case "NO_ID_CARD":
      return "No ID Card";
    case "DAMAGED_QR":
      return "Damaged / Unreadable QR";
    default:
      return "QR Scan";
  }
}
