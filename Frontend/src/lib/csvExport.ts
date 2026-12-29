export interface CsvSafeTextToken {
  readonly __csvExcelText: true;
  readonly value: string;
}

/**
 * Wraps plain identifiers (like 12-digit register numbers or YYYY-MM-DD dates)
 * so Excel displays them as text instead of scientific notation or ########.
 */
export function excelText(value: string | number): CsvSafeTextToken {
  const safe = String(value)
    .replace(/[\u0000-\u001F\u007F"]/g, "")
    .trim();
  return { __csvExcelText: true, value: safe };
}

function isExcelTextToken(v: unknown): v is CsvSafeTextToken {
  return Boolean(
    v &&
      typeof v === "object" &&
      (v as CsvSafeTextToken).__csvExcelText === true &&
      typeof (v as CsvSafeTextToken).value === "string"
  );
}

function escapeCsvCell(
  value: string | number | CsvSafeTextToken | null | undefined
): string {
  if (value === null || value === undefined) return "";

  if (isExcelTextToken(value)) {
    // Only permit numeric/date-like safe literals inside Excel's ="..." wrapper
    if (/^[A-Za-z0-9\-.:/ ]+$/.test(value.value)) {
      return `="${value.value}"`;
    }
    const clean = value.value.replace(/^[\s\t\r=+\-@]+/, "'");
    return `"${clean.replace(/"/g, '""')}"`;
  }

  let str = String(value).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");

  // Neutralize CSV/DDE formula injection prefixes (=, +, -, @, leading tab/CR)
  if (/^[\s\t\r]*[=+\-@]/.test(str) || /^[\t\r]/.test(str)) {
    str = `'${str}`;
  }

  if (
    str.includes(",") ||
    str.includes('"') ||
    str.includes("\n") ||
    str.includes("\r")
  ) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function sanitizeCsvFilename(raw: string): string {
  const cleaned = raw
    .replace(/[^a-zA-Z0-9._-]/g, "_")
    .replace(/_+/g, "_")
    .replace(/^\.+/, "");
  const safeBase = cleaned || "export";
  return safeBase.endsWith(".csv") ? safeBase : `${safeBase}.csv`;
}

export function downloadCsv(
  filename: string,
  headers: string[],
  rows: Array<Array<string | number | CsvSafeTextToken | null | undefined>>
): void {
  const csvLines = [
    headers.map((h) => escapeCsvCell(h)).join(","),
    ...rows.map((row) => row.map((cell) => escapeCsvCell(cell)).join(",")),
  ];

  // UTF-8 BOM ensures Excel opens accented/special characters cleanly
  const bom = "\uFEFF";
  const blob = new Blob([bom + csvLines.join("\r\n")], {
    type: "text/csv;charset=utf-8;",
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.setAttribute("download", sanitizeCsvFilename(filename));
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 5000);
}
