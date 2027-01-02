"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  Upload,
  Users,
  Settings,
  Database,
  Trash2,
  KeyRound,
  Plus,
  CheckCircle2,
  AlertTriangle,
  X,
  ClipboardPaste,
  Archive,
  RotateCcw,
  Pencil,
  Check,
  Search,
  Laptop,
  Smartphone,
  ShieldOff,
  RefreshCw,
  Eye,
} from "lucide-react";
import {
  DEFAULT_DEPT_MAP,
  formatEntryReason,
  formatLateDuration,
  getISTParts,
  parseRegisterNumber,
} from "@backend/shared/auParser";
import type { UserRole } from "@backend/shared/authMiddleware";
import {
  ApiFetchError,
  apiFetch,
  readSwrCache,
  writeSwrCache,
} from "@/lib/apiClient";
import { PasswordInput } from "@/features/shared/PasswordInput";
import { ConfirmModal } from "@/features/shared/ConfirmModal";
import { usePortalBootstrap } from "@/features/shared/PortalBootstrap";

interface UserRow {
  id: string;
  username: string;
  role: UserRole;
  department: string | null;
  createdAt: string;
}

interface ParsedStudentRow {
  regNo: string;
  name: string;
  department: string;
  batchYear: number;
}

interface DeptMappingRow {
  uid: string;
  code: string;
  name: string;
}

interface AuditLogRow {
  id: string;
  actorUsername: string;
  action: string;
  targetType: string;
  targetId: string | null;
  details: { summary?: string } | null;
  createdAt: string;
}

interface BatchCount {
  batchYear: number;
  count: number;
}

interface ActiveSessionRow {
  id: string;
  userId: string;
  username: string;
  role: UserRole;
  department: string | null;
  deviceName: string;
  ipAddress: string;
  lastSeenAt: string;
  createdAt: string;
  expiresAt: string;
  isCurrent: boolean;
}

type DbTableName =
  | "Student"
  | "GraduatedStudent"
  | "LateEntry"
  | "User"
  | "Department"
  | "Tenant"
  | "AuditLog";

export interface AdminSettingsSnapshot {
  collegeName: string;
  cutoffTime: string;
  deptMap: Record<string, string>;
}

export interface AdminOverviewData {
  users: UserRow[];
  sessions: ActiveSessionRow[];
  logs: AuditLogRow[];
  activeStudentCount: number;
  activeBatches: BatchCount[];
  graduatedBatches: BatchCount[];
  settings?: AdminSettingsSnapshot;
}

export interface AdminPanelViewProps {
  initialCollegeName: string;
  initialCutoffTime: string;
  initialDeptMap: Record<string, string>;
  currentUsername: string;
  initialOverview?: AdminOverviewData;
  expectServerStream?: boolean;
  onSettingsChange?: (settings: AdminSettingsSnapshot) => void;
}

type AdminTab = "students" | "users" | "sessions" | "database" | "settings";

let deptUidSeq = 0;
function nextDeptUid(): string {
  deptUidSeq += 1;
  return `dept-row-${deptUidSeq}`;
}

function formatISTDateTime(value: unknown): string {
  if (!value) return "—";
  const d = new Date(String(value));
  if (Number.isNaN(d.getTime())) return String(value);
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  }).format(d);
}

function extractCsvField(
  normalizedRow: Record<string, string>,
  aliases: string[]
): string {
  for (const alias of aliases) {
    if (normalizedRow[alias]) return normalizedRow[alias];
  }
  return "";
}

export function AdminPanelView({
  initialCollegeName,
  initialCutoffTime,
  initialDeptMap,
  currentUsername,
  initialOverview,
  expectServerStream = false,
  onSettingsChange,
}: AdminPanelViewProps) {
  const [activeTab, setActiveTab] = useState<AdminTab>("students");
  const [banner, setBanner] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  const [confirmState, setConfirmState] = useState<{
    title: string;
    description: string;
    confirmLabel: string;
    destructive?: boolean;
    onConfirm: () => Promise<void>;
  } | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  // Tab 1: Bulk Student Upload & Excel Paste
  const [excelPasteText, setExcelPasteText] = useState("");
  const [parsedRows, setParsedRows] = useState<ParsedStudentRow[]>([]);
  const [dragActive, setDragActive] = useState(false);
  const [studentCount, setStudentCount] = useState<number | null>(
    initialOverview?.activeStudentCount ?? null
  );
  const [importProgress, setImportProgress] = useState<{
    done: number;
    total: number;
  } | null>(null);
  const csvFileInputRef = useRef<HTMLInputElement | null>(null);

  // Tab 2: Users
  const [users, setUsers] = useState<UserRow[]>(initialOverview?.users || []);
  const [newUsername, setNewUsername] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [newRole, setNewRole] = useState<UserRole>("SECURITY");
  const [newDept, setNewDept] = useState("CSE");
  const [resetUserId, setResetUserId] = useState<string | null>(null);
  const [resetPasswordVal, setResetPasswordVal] = useState("");

  // Tab 3: Logged-In Devices & Sessions
  const [sessions, setSessions] = useState<ActiveSessionRow[]>(
    initialOverview?.sessions || []
  );

  // Tab 4: Database Explorer (Contextual Filters)
  const [dbTable, setDbTable] = useState<DbTableName>("Student");
  const [dbDept, setDbDept] = useState("ALL");
  const [dbBatch, setDbBatch] = useState("");
  const [dbDateKey, setDbDateKey] = useState("");
  const [dbRole, setDbRole] = useState("ALL");
  const [dbSearch, setDbSearch] = useState("");
  const [dbRows, setDbRows] = useState<Array<Record<string, unknown>>>([]);
  const [dbHasMore, setDbHasMore] = useState(false);
  const [dbLoading, setDbLoading] = useState(false);
  const [dbError, setDbError] = useState("");
  const [dbEditIndex, setDbEditIndex] = useState<number | null>(null);
  const [dbEditDraft, setDbEditDraft] = useState<Record<string, string>>({});
  const [inspectRow, setInspectRow] = useState<Record<string, unknown> | null>(
    null
  );

  // Tab 5: Settings, Passed-out Batches & Audit Log
  const [collegeName, setCollegeName] = useState(initialCollegeName);
  const [cutoffTime, setCutoffTime] = useState(initialCutoffTime);
  const [deptRows, setDeptRows] = useState<DeptMappingRow[]>(() =>
    Object.entries(initialDeptMap || DEFAULT_DEPT_MAP).map(([code, name]) => ({
      uid: nextDeptUid(),
      code,
      name,
    }))
  );
  const [newCodeInput, setNewCodeInput] = useState("");
  const [newDeptNameInput, setNewDeptNameInput] = useState("");
  const [activeBatches, setActiveBatches] = useState<BatchCount[]>(
    initialOverview?.activeBatches || []
  );
  const [graduatedBatches, setGraduatedBatches] = useState<BatchCount[]>(
    initialOverview?.graduatedBatches || []
  );
  const [auditLogs, setAuditLogs] = useState<AuditLogRow[]>(
    initialOverview?.logs || []
  );
  const [panelRefreshing, setPanelRefreshing] = useState(false);

  const mountedRef = useRef(true);
  const bannerTimerRef = useRef<number | null>(null);
  const dbAbortRef = useRef<AbortController | null>(null);
  const panelAbortRef = useRef<AbortController | null>(null);
  const portalBootstrap = usePortalBootstrap();
  const portalBootstrapRef = useRef(portalBootstrap);
  portalBootstrapRef.current = portalBootstrap;
  const onSettingsChangeRef = useRef(onSettingsChange);
  onSettingsChangeRef.current = onSettingsChange;
  const settingsDirtyRef = useRef(false);
  const streamConsumedRef = useRef(false);
  const skipInitialLoadRef = useRef(Boolean(initialOverview));

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      dbAbortRef.current?.abort();
      panelAbortRef.current?.abort();
      if (bannerTimerRef.current !== null) {
        window.clearTimeout(bannerTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!inspectRow) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setInspectRow(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [inspectRow]);

  const activeDeptMap: Record<string, string> = {};
  for (const row of deptRows) {
    if (row.code.trim() && row.name.trim()) {
      activeDeptMap[row.code.trim()] = row.name.trim().toUpperCase();
    }
  }
  const deptOptions = Array.from(new Set(Object.values(activeDeptMap)));
  const deptOptionsKey = deptOptions.join("|");
  const hasDean = users.some((u) => u.role === "DEAN");

  useEffect(() => {
    if (deptOptions.length > 0 && !deptOptions.includes(newDept)) {
      setNewDept(deptOptions[0]);
    }
  }, [deptOptionsKey, newDept, deptOptions]);

  useEffect(() => {
    if (hasDean && newRole === "DEAN") {
      setNewRole("SECURITY");
    }
  }, [hasDean, newRole]);

  const showBanner = useCallback((type: "success" | "error", text: string) => {
    if (!mountedRef.current) return;
    setBanner({ type, text });
    if (bannerTimerRef.current !== null) {
      window.clearTimeout(bannerTimerRef.current);
    }
    bannerTimerRef.current = window.setTimeout(() => {
      if (mountedRef.current) setBanner(null);
    }, 4500);
  }, []);

  const applyOverview = useCallback((data: AdminOverviewData, writeCache = true) => {
    if (!mountedRef.current) return;
    setUsers(data.users || []);
    setSessions(data.sessions || []);
    setAuditLogs(data.logs || []);
    setActiveBatches(data.activeBatches || []);
    setGraduatedBatches(data.graduatedBatches || []);
    if (typeof data.activeStudentCount === "number") {
      setStudentCount(data.activeStudentCount);
    }
    if (data.settings) {
      onSettingsChangeRef.current?.(data.settings);
      if (!settingsDirtyRef.current) {
        setCollegeName(data.settings.collegeName);
        setCutoffTime(data.settings.cutoffTime);
        setDeptRows(
          Object.entries(data.settings.deptMap || DEFAULT_DEPT_MAP).map(
            ([code, name]) => ({
              uid: nextDeptUid(),
              code,
              name,
            })
          )
        );
      }
    }
    if (writeCache) {
      writeSwrCache("admin:overview", data);
    }
  }, []);

  const loadPanelData = useCallback(
    async (silent = false) => {
      panelAbortRef.current?.abort();
      const controller = new AbortController();
      panelAbortRef.current = controller;

      if (!silent) setPanelRefreshing(true);
      try {
        const data = await apiFetch<AdminOverviewData>("/api/admin/overview", {
          signal: controller.signal,
          timeoutMs: 12000,
        });

        if (!mountedRef.current || controller.signal.aborted) return;
        applyOverview(data, true);
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") return;
        if (err instanceof ApiFetchError && err.redirected) return;
        if (!silent) {
          showBanner(
            "error",
            err instanceof Error ? err.message : "Failed to load admin data."
          );
        }
      } finally {
        if (mountedRef.current && !silent) {
          setPanelRefreshing(false);
        }
      }
    },
    [applyOverview, showBanner]
  );

  useLayoutEffect(() => {
    if (skipInitialLoadRef.current) {
      skipInitialLoadRef.current = false;
      if (initialOverview) writeSwrCache("admin:overview", initialOverview);
      return;
    }
    const cached = readSwrCache<AdminOverviewData>("admin:overview");
    if (cached) {
      applyOverview(cached, false);
    }

    const streamed = expectServerStream ? portalBootstrapRef.current?.adminOverview : undefined;
    if (streamed && !streamConsumedRef.current) {
      streamConsumedRef.current = true;
      applyOverview(streamed, true);
      setPanelRefreshing(false);
      return;
    }

    if (
      expectServerStream &&
      !streamConsumedRef.current &&
      !portalBootstrapRef.current?.failed.adminOverview
    ) {
      if (!cached) setPanelRefreshing(true);
      return;
    }

    void loadPanelData(Boolean(cached));
  }, [applyOverview, expectServerStream, initialOverview, loadPanelData]);

  useEffect(() => {
    if (!expectServerStream) return;
    const streamed = portalBootstrap?.adminOverview;
    if (!streamed || streamConsumedRef.current) return;
    streamConsumedRef.current = true;
    applyOverview(streamed);
    setPanelRefreshing(false);
  }, [applyOverview, expectServerStream, portalBootstrap?.adminOverview]);

  useEffect(() => {
    if (!expectServerStream || streamConsumedRef.current) return;
    if (portalBootstrap?.failed.adminOverview) {
      streamConsumedRef.current = true;
      void loadPanelData(Boolean(readSwrCache("admin:overview")));
      return;
    }
    const timer = window.setTimeout(() => {
      if (!streamConsumedRef.current) {
        streamConsumedRef.current = true;
        void loadPanelData(Boolean(readSwrCache("admin:overview")));
      }
    }, 2500);
    return () => window.clearTimeout(timer);
  }, [expectServerStream, loadPanelData, portalBootstrap?.failed.adminOverview]);

  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === "visible") {
        void loadPanelData(true);
      }
    };
    const interval = window.setInterval(refresh, 10000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [loadPanelData]);

  // Tab 1: Excel Paste & CSV
  const handleParseExcelPaste = async () => {
    const lines = excelPasteText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    const knownDepts = new Set(
      Object.values(activeDeptMap).map((d) => d.trim().toUpperCase())
    );
    const Papa = lines.some((l) => l.includes('"') || l.includes(","))
      ? (await import("papaparse")).default
      : null;

    const mapped: ParsedStudentRow[] = [];
    const seenKeys = new Set<string>();
    let invalidCount = 0;
    let dupCount = 0;
    let unmappedDeptCount = 0;

    for (const line of lines) {
      let regNo = "";
      let name = "";

      if (line.includes("\t") || line.includes(",")) {
        let cells: string[];
        if (line.includes("\t")) {
          cells = line
            .split("\t")
            .map((c) => c.trim())
            .filter(Boolean);
        } else if (Papa) {
          const parsedLine = Papa.parse<string[]>(line, { header: false });
          cells = (parsedLine.data?.[0] || [])
            .map((c) => String(c || "").trim())
            .filter(Boolean);
        } else {
          cells = line
            .split(",")
            .map((c) => c.trim())
            .filter(Boolean);
        }

        const regIdx = cells.findIndex((c) => /^\d{12}$/.test(c));
        if (regIdx === -1) {
          invalidCount += 1;
          continue;
        }
        regNo = cells[regIdx];

        const otherCells = cells
          .filter((_, idx) => idx !== regIdx)
          .filter(
            (c) =>
              !/^\d{1,6}$/.test(c) &&
              !knownDepts.has(c.toUpperCase()) &&
              !/^(s\.?\s*no|sl\.?\s*no|sno|name|student\s*name|reg(?:ister)?\s*no|dept|department)$/i.test(
                c
              )
          );
        name = otherCells[0] || "";
      } else {
        const match12 = line.match(/\b(\d{12})\b/);
        if (!match12) {
          invalidCount += 1;
          continue;
        }
        regNo = match12[1];
        name = line
          .replace(match12[1], "")
          .replace(/^[\d\s.)/-]+/, "")
          .replace(/[\s./-]+$/, "")
          .trim();
      }

      if (!name) {
        invalidCount += 1;
        continue;
      }
      const parsed = parseRegisterNumber(regNo, activeDeptMap);
      if (!parsed) {
        invalidCount += 1;
        continue;
      }

      const dedupKey = `${regNo}:${parsed.department}`;
      if (seenKeys.has(dedupKey)) {
        dupCount += 1;
        continue;
      }
      seenKeys.add(dedupKey);
      if (parsed.department.startsWith("DEPT-")) {
        unmappedDeptCount += 1;
      }

      mapped.push({
        regNo,
        name: name.toUpperCase(),
        department: parsed.department,
        batchYear: parsed.batchYear,
      });
    }

    if (mapped.length === 0) {
      showBanner(
        "error",
        "No valid rows detected. Include Name and 12-digit Register No."
      );
      return;
    }

    setParsedRows(mapped);
    const notes: string[] = [`Parsed ${mapped.length} valid student row(s)`];
    if (invalidCount > 0) notes.push(`${invalidCount} invalid skipped`);
    if (dupCount > 0) notes.push(`${dupCount} duplicates skipped`);
    if (unmappedDeptCount > 0) {
      notes.push(`${unmappedDeptCount} unmapped dept code(s) — verify Settings`);
    }
    showBanner("success", `${notes.join(" · ")}. Review preview and click Import.`);
  };

  const handleCsvFile = async (file: File) => {
    if (/\.(xlsx|xls)$/i.test(file.name)) {
      showBanner(
        "error",
        "Excel binary (.xlsx/.xls) cannot be uploaded directly. Save as CSV (.csv) or copy & paste cells into the paste box."
      );
      return;
    }
    const Papa = (await import("papaparse")).default;
    Papa.parse<Record<string, string>>(file, {
      header: true,
      skipEmptyLines: true,
      complete: (results) => {
        const mapped: ParsedStudentRow[] = [];
        const seenKeys = new Set<string>();
        let invalidCount = 0;
        let dupCount = 0;
        let unmappedDeptCount = 0;

        for (const rawRow of results.data) {
          const normalized: Record<string, string> = {};
          for (const [k, v] of Object.entries(rawRow)) {
            const cleanKey = k
              .replace(/^\ufeff/, "")
              .toLowerCase()
              .replace(/[^a-z0-9]/g, "");
            if (cleanKey && typeof v === "string") {
              normalized[cleanKey] = v.trim();
            }
          }

          const regNo = extractCsvField(normalized, [
            "regno",
            "registerno",
            "registernumber",
            "rollno",
            "reg",
          ]);
          const name = extractCsvField(normalized, [
            "name",
            "studentname",
            "fullname",
            "student",
          ]);

          if (!/^\d{12}$/.test(regNo) || !name) {
            invalidCount += 1;
            continue;
          }
          const parsed = parseRegisterNumber(regNo, activeDeptMap);
          if (!parsed) {
            invalidCount += 1;
            continue;
          }

          const dedupKey = `${regNo}:${parsed.department}`;
          if (seenKeys.has(dedupKey)) {
            dupCount += 1;
            continue;
          }
          seenKeys.add(dedupKey);
          if (parsed.department.startsWith("DEPT-")) unmappedDeptCount += 1;

          mapped.push({
            regNo,
            name: name.toUpperCase(),
            department: parsed.department,
            batchYear: parsed.batchYear,
          });
        }

        if (mapped.length === 0) {
          // Headerless CSV fallback: treat rows as positional columns
          Papa.parse<string[]>(file, {
            header: false,
            skipEmptyLines: true,
            complete: (rawRes) => {
              const knownDepts = new Set(
                Object.values(activeDeptMap).map((d) => d.trim().toUpperCase())
              );
              const fallbackMapped: ParsedStudentRow[] = [];
              const fallbackSeen = new Set<string>();
              for (const rowCells of rawRes.data) {
                const cells = rowCells.map((c) => String(c || "").trim()).filter(Boolean);
                const regIdx = cells.findIndex((c) => /^\d{12}$/.test(c));
                if (regIdx === -1) continue;
                const regNo = cells[regIdx];
                const name =
                  cells.find(
                    (c, idx) =>
                      idx !== regIdx &&
                      !/^\d{1,6}$/.test(c) &&
                      !knownDepts.has(c.toUpperCase())
                  ) || "";
                if (!name) continue;
                const parsed = parseRegisterNumber(regNo, activeDeptMap);
                if (!parsed) continue;
                const k = `${regNo}:${parsed.department}`;
                if (fallbackSeen.has(k)) continue;
                fallbackSeen.add(k);
                fallbackMapped.push({
                  regNo,
                  name: name.toUpperCase(),
                  department: parsed.department,
                  batchYear: parsed.batchYear,
                });
              }
              if (fallbackMapped.length === 0) {
                showBanner(
                  "error",
                  "No valid rows found. Ensure CSV has Name and 12-digit Reg No columns."
                );
                return;
              }
              setParsedRows(fallbackMapped);
              showBanner(
                "success",
                `Parsed ${fallbackMapped.length} student row(s) from headerless CSV.`
              );
            },
            error: () => showBanner("error", "Failed to parse CSV file."),
          });
          return;
        }
        setParsedRows(mapped);
        const notes = [`Parsed ${mapped.length} unique CSV row(s)`];
        if (invalidCount > 0) notes.push(`${invalidCount} skipped`);
        if (dupCount > 0) notes.push(`${dupCount} duplicate(s)`);
        if (unmappedDeptCount > 0) notes.push(`${unmappedDeptCount} unmapped dept(s)`);
        showBanner("success", notes.join(" · ") + ".");
      },
      error: () => showBanner("error", "Failed to parse CSV file."),
    });
  };

  const requestImportStudents = () => {
    if (parsedRows.length === 0) return;
    const rowsSnapshot = [...parsedRows];
    setConfirmState({
      title: "Confirm Bulk Student Import",
      description: `Import ${rowsSnapshot.length} student record(s) into the Student database? Existing duplicates will be skipped.`,
      confirmLabel: `Import ${rowsSnapshot.length} Students`,
      onConfirm: async () => {
        const CHUNK = 500;
        let totalImported = 0;
        let totalSkipped = 0;
        let committedOffset = 0;
        setImportProgress({ done: 0, total: rowsSnapshot.length });
        try {
          for (let offset = 0; offset < rowsSnapshot.length; offset += CHUNK) {
            const chunk = rowsSnapshot.slice(offset, offset + CHUNK);
            const data = await apiFetch<{
              importedCount?: number;
              submittedCount?: number;
              skippedCount?: number;
            }>("/api/admin/students", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ students: chunk }),
              timeoutMs: 25000,
            });
            const chunkImported = data.importedCount ?? 0;
            const chunkSkipped =
              data.skippedCount ?? Math.max(0, (data.submittedCount ?? chunk.length) - chunkImported);
            totalImported += chunkImported;
            totalSkipped += chunkSkipped;
            committedOffset = offset + chunk.length;
            if (mountedRef.current) {
              setImportProgress({
                done: Math.min(rowsSnapshot.length, committedOffset),
                total: rowsSnapshot.length,
              });
            }
          }
          showBanner(
            "success",
            `Imported ${totalImported} new student(s) (${totalSkipped} duplicates skipped).`
          );
          setParsedRows([]);
          setExcelPasteText("");
          await loadPanelData(true);
        } catch (err) {
          if (err instanceof ApiFetchError && err.redirected) return;
          if (committedOffset > 0) {
            setParsedRows(rowsSnapshot.slice(committedOffset));
            void loadPanelData(true);
            showBanner(
              "error",
              `Imported ${totalImported} rows before error at row ${committedOffset + 1}: ${
                err instanceof Error ? err.message : "Bulk import failed."
              }`
            );
          } else {
            showBanner(
              "error",
              err instanceof Error ? err.message : "Bulk import failed."
            );
          }
        } finally {
          if (mountedRef.current) setImportProgress(null);
        }
      },
    });
  };

  // Tab 2: Users
  const requestCreateUser = (e: React.FormEvent) => {
    e.preventDefault();
    const uname = newUsername.trim();
    if (uname.length < 2 || uname.length > 64) {
      showBanner("error", "Username must be 2–64 characters.");
      return;
    }
    const minPwdLen = newRole === "SUPER_ADMIN" ? 8 : 6;
    if (!newPassword.trim() || newPassword.length < minPwdLen) {
      showBanner(
        "error",
        `Password must be at least ${minPwdLen} non-whitespace characters for ${newRole}.`
      );
      return;
    }
    const roleSnapshot = newRole;
    const deptSnapshot = newRole === "STAFF" ? newDept : null;
    setConfirmState({
      title: "Confirm Account Creation",
      description: `Create ${roleSnapshot} account "${uname}"${
        roleSnapshot === "STAFF" ? ` for ${deptSnapshot} department` : ""
      }?`,
      confirmLabel: "Create Account",
      onConfirm: async () => {
        try {
          const data = await apiFetch<{ user: UserRow }>("/api/admin/users", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              username: uname,
              password: newPassword,
              role: roleSnapshot,
              department: deptSnapshot,
            }),
            timeoutMs: 12000,
          });
          showBanner("success", `User "${data.user.username}" created.`);
          setNewUsername("");
          setNewPassword("");
          if (roleSnapshot === "DEAN") {
            setNewRole("SECURITY");
          }
          await loadPanelData(true);
        } catch (err) {
          if (err instanceof ApiFetchError && err.redirected) return;
          showBanner(
            "error",
            err instanceof Error ? err.message : "Failed to create user."
          );
        }
      },
    });
  };

  const requestResetPassword = (u: UserRow) => {
    const minPwdLen = u.role === "SUPER_ADMIN" ? 8 : 6;
    if (!resetPasswordVal.trim() || resetPasswordVal.length < minPwdLen) {
      showBanner(
        "error",
        `Password must be at least ${minPwdLen} characters for ${u.role}.`
      );
      return;
    }
    const nextPwd = resetPasswordVal;
    setConfirmState({
      title: "Confirm Password Reset",
      description: `Reset the login password for "${u.username}" (${u.role})? Existing login sessions for this user will be revoked.`,
      confirmLabel: "Reset Password",
      onConfirm: async () => {
        try {
          await apiFetch("/api/admin/users", {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ id: u.id, password: nextPwd }),
            timeoutMs: 12000,
          });
          showBanner("success", `Password reset for "${u.username}".`);
          setResetUserId(null);
          setResetPasswordVal("");
          await loadPanelData(true);
        } catch (err) {
          if (err instanceof ApiFetchError && err.redirected) return;
          showBanner(
            "error",
            err instanceof Error ? err.message : "Failed to reset password."
          );
        }
      },
    });
  };

  const requestDeleteUser = (u: UserRow) => {
    setConfirmState({
      title: "Delete Staff Account",
      description: `Permanently delete user "${u.username}" (${u.role})? They will immediately lose access.`,
      confirmLabel: "Yes, Delete User",
      destructive: true,
      onConfirm: async () => {
        try {
          await apiFetch(`/api/admin/users?id=${encodeURIComponent(u.id)}`, {
            method: "DELETE",
            timeoutMs: 12000,
          });
          showBanner("success", `Deleted user "${u.username}".`);
          await loadPanelData(true);
        } catch (err) {
          if (err instanceof ApiFetchError && err.redirected) return;
          showBanner(
            "error",
            err instanceof Error ? err.message : "Failed to delete user."
          );
        }
      },
    });
  };

  // Tab 3: Session Revocation Actions
  const requestRevokeSession = (s: ActiveSessionRow) => {
    setConfirmState({
      title: "Revoke Device Access",
      description: `Immediately invalidate the session key for "${s.username}" (${s.role}) on ${s.deviceName} [${s.ipAddress}]? That device will be logged out at once.`,
      confirmLabel: "Revoke Key",
      destructive: true,
      onConfirm: async () => {
        try {
          await apiFetch(
            `/api/admin/sessions?id=${encodeURIComponent(s.id)}`,
            { method: "DELETE", timeoutMs: 12000 }
          );
          showBanner(
            "success",
            `Revoked access for "${s.username}" on ${s.deviceName}.`
          );
          await loadPanelData(true);
        } catch (err) {
          if (err instanceof ApiFetchError && err.redirected) return;
          showBanner(
            "error",
            err instanceof Error ? err.message : "Failed to revoke session."
          );
        }
      },
    });
  };

  const requestRevokeOtherSessions = () => {
    setConfirmState({
      title: "Sign Out All Other Devices",
      description:
        "Immediately revoke every active login session across the college except your current browser device?",
      confirmLabel: "Revoke All Others",
      destructive: true,
      onConfirm: async () => {
        try {
          const data = await apiFetch<{ revokedCount?: number }>(
            "/api/admin/sessions",
            { method: "POST", timeoutMs: 12000 }
          );
          showBanner(
            "success",
            `Revoked ${data.revokedCount ?? 0} other active session(s).`
          );
          await loadPanelData(true);
        } catch (err) {
          if (err instanceof ApiFetchError && err.redirected) return;
          showBanner(
            "error",
            err instanceof Error ? err.message : "Failed to revoke sessions."
          );
        }
      },
    });
  };

  // Tab 4: Database Explorer (Contextual Queries)
  const executeDbQuery = useCallback(
    async (overrides?: {
      table?: DbTableName;
      department?: string;
      batchYear?: string;
      dateKey?: string;
      role?: string;
      search?: string;
    }) => {
      dbAbortRef.current?.abort();
      const controller = new AbortController();
      dbAbortRef.current = controller;

      const t = overrides?.table ?? dbTable;
      const deptVal = overrides?.department ?? dbDept;
      const batchVal = overrides?.batchYear ?? dbBatch;
      const dateVal = overrides?.dateKey ?? dbDateKey;
      const roleVal = overrides?.role ?? dbRole;
      const searchVal = overrides?.search ?? dbSearch;

      setDbError("");
      setDbLoading(true);
      setDbEditIndex(null);
      try {
        const params = new URLSearchParams({
          table: t,
          ...(deptVal !== "ALL" ? { department: deptVal } : {}),
          ...(batchVal.trim() ? { batchYear: batchVal.trim() } : {}),
          ...(dateVal.trim() ? { dateKey: dateVal.trim() } : {}),
          ...(roleVal !== "ALL" ? { role: roleVal } : {}),
          ...(searchVal.trim() ? { search: searchVal.trim() } : {}),
        });
        const data = await apiFetch<{
          rows?: Array<Record<string, unknown>>;
          hasMore?: boolean;
        }>(`/api/admin/db?${params.toString()}`, {
          signal: controller.signal,
          timeoutMs: 12000,
        });
        if (!mountedRef.current || controller.signal.aborted) return;
        setDbRows(data.rows || []);
        setDbHasMore(Boolean(data.hasMore));
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") return;
        if (err instanceof ApiFetchError && err.redirected) return;
        if (mountedRef.current) {
          setDbRows([]);
          setDbHasMore(false);
          setDbError(
            err instanceof Error ? err.message : "Apply a filter to view records."
          );
        }
      } finally {
        if (mountedRef.current && !controller.signal.aborted) {
          setDbLoading(false);
        }
      }
    },
    [dbTable, dbDept, dbBatch, dbDateKey, dbRole, dbSearch]
  );

  const runDbFilterQuery = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    await executeDbQuery();
  };

  const handleDbTableChange = (nextTable: DbTableName) => {
    setDbTable(nextTable);
    setDbRows([]);
    setDbHasMore(false);
    setDbError("");
    setDbEditIndex(null);

    const todayKey = getISTParts().dateKey;
    const nextDept =
      nextTable === "Student" ||
      nextTable === "GraduatedStudent" ||
      nextTable === "LateEntry" ||
      nextTable === "User" ||
      nextTable === "Department"
        ? dbDept
        : "ALL";
    const nextBatch =
      nextTable === "Student" || nextTable === "GraduatedStudent"
        ? dbBatch
        : "";
    const nextDate = nextTable === "LateEntry" ? todayKey : "";
    const nextRole = nextTable === "User" ? dbRole : "ALL";

    setDbDept(nextDept);
    setDbBatch(nextBatch);
    setDbDateKey(nextDate);
    setDbRole(nextRole);
    setDbSearch("");

    if (
      nextTable === "AuditLog" ||
      nextTable === "Department" ||
      nextTable === "Tenant" ||
      nextTable === "User" ||
      nextTable === "LateEntry"
    ) {
      void executeDbQuery({
        table: nextTable,
        department: nextDept,
        batchYear: nextBatch,
        dateKey: nextDate,
        role: nextRole,
        search: "",
      });
    }
  };

  const requestDbSaveEdit = (row: Record<string, unknown>) => {
    const maxBatchYear = getISTParts().year + 1;
    if (dbTable === "Student") {
      const cleanName = String(dbEditDraft.name ?? row.name ?? "").trim();
      if (!cleanName) {
        showBanner("error", "Student name cannot be empty.");
        return;
      }
      const rawBatch = String(dbEditDraft.batchYear ?? row.batchYear ?? "").trim();
      const batchNum = Number(rawBatch);
      if (
        !rawBatch ||
        !Number.isInteger(batchNum) ||
        batchNum < 2000 ||
        batchNum > maxBatchYear
      ) {
        showBanner(
          "error",
          `Batch Year must be an integer between 2000 and ${maxBatchYear}.`
        );
        return;
      }
    }
    if (dbTable === "LateEntry") {
      const cleanStudent = String(
        dbEditDraft.studentName ?? row.studentName ?? ""
      ).trim();
      const cleanDept = String(
        dbEditDraft.department ?? row.department ?? ""
      ).trim();
      if (!cleanStudent || !cleanDept) {
        showBanner("error", "Student Name and Department cannot be empty.");
        return;
      }
      const rawMins = String(
        dbEditDraft.minutesLate ?? row.minutesLate ?? ""
      ).trim();
      const minsNum = Number(rawMins);
      if (!rawMins || !Number.isInteger(minsNum) || minsNum < 0 || minsNum > 1440) {
        showBanner(
          "error",
          "Minutes Late must be an integer between 0 and 1440."
        );
        return;
      }
    }
    if (dbTable === "Department") {
      const cleanDept = String(dbEditDraft.name ?? row.name ?? "").trim();
      if (!cleanDept || cleanDept.length > 24) {
        showBanner("error", "Department name must be 1–24 characters.");
        return;
      }
    }

    const draftSnapshot = { ...dbEditDraft };
    const tableSnapshot = dbTable;

    setConfirmState({
      title: `Update ${tableSnapshot} Record`,
      description: `Apply edits to this ${tableSnapshot} record? This change is logged in the Audit Trail.`,
      confirmLabel: "Save Record",
      onConfirm: async () => {
        try {
          const payload: Record<string, unknown> = { ...row, ...draftSnapshot };
          if (tableSnapshot === "Department" && payload.isActive !== undefined) {
            payload.isActive = payload.isActive === "true" || payload.isActive === true;
          }
          await apiFetch("/api/admin/db", {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ table: tableSnapshot, payload }),
            timeoutMs: 12000,
          });
          showBanner("success", `Updated ${tableSnapshot} record.`);
          setDbEditIndex(null);
          await executeDbQuery({ table: tableSnapshot });
          await loadPanelData(true);
        } catch (err) {
          if (err instanceof ApiFetchError && err.redirected) return;
          showBanner(
            "error",
            err instanceof Error ? err.message : "Update failed."
          );
        }
      },
    });
  };

  const requestDbDelete = (row: Record<string, unknown>) => {
    const key: Record<string, string> = {};
    if (row.id) key.id = String(row.id);
    if (row.regNo) key.regNo = String(row.regNo);
    if (row.department) key.department = String(row.department);
    if (row.code) key.code = String(row.code);

    const tableSnapshot = dbTable;
    setConfirmState({
      title: `Delete ${tableSnapshot} Record`,
      description: `Permanently delete this record from ${tableSnapshot}? This cannot be undone.`,
      confirmLabel: "Yes, Delete",
      destructive: true,
      onConfirm: async () => {
        try {
          await apiFetch("/api/admin/db", {
            method: "DELETE",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ table: tableSnapshot, key }),
            timeoutMs: 12000,
          });
          showBanner("success", `Deleted record from ${tableSnapshot}.`);
          await executeDbQuery({ table: tableSnapshot });
          await loadPanelData(true);
        } catch (err) {
          if (err instanceof ApiFetchError && err.redirected) return;
          showBanner(
            "error",
            err instanceof Error ? err.message : "Delete failed."
          );
        }
      },
    });
  };

  // Tab 5: Settings & Passed-Out Batches
  const handleAddDeptRow = () => {
    const code = newCodeInput.trim();
    const name = newDeptNameInput.trim().toUpperCase();
    if (!/^\d{3}$/.test(code) || !name) {
      showBanner(
        "error",
        "Enter a 3-digit department code (e.g. 105) and name (e.g. EEE)."
      );
      return;
    }
    if (deptRows.some((r) => r.code.trim() === code)) {
      showBanner("error", `Department code ${code} already exists.`);
      return;
    }
    settingsDirtyRef.current = true;
    setDeptRows((prev) => [...prev, { uid: nextDeptUid(), code, name }]);
    setNewCodeInput("");
    setNewDeptNameInput("");
  };

  const requestSaveSettings = (e: React.FormEvent) => {
    e.preventDefault();
    const seenCodes = new Set<string>();
    const seenNames = new Set<string>();
    const mapToSave: Record<string, string> = {};
    const pendingCode = newCodeInput.trim();
    const pendingName = newDeptNameInput.trim().toUpperCase();
    const rowsToProcess = [...deptRows];

    if (pendingCode || pendingName) {
      if (!/^\d{3}$/.test(pendingCode) || !pendingName) {
        showBanner(
          "error",
          "Finish or clear the pending Department Code & Name inputs before saving."
        );
        return;
      }
      rowsToProcess.push({
        uid: nextDeptUid(),
        code: pendingCode,
        name: pendingName,
      });
    }

    for (const row of rowsToProcess) {
      const code = row.code.trim();
      const name = row.name.trim().toUpperCase();
      if (!code && !name) continue;
      if (!/^\d{3}$/.test(code) || !name || name.length > 24) {
        showBanner(
          "error",
          "All department rows must have a 3-digit code and 1–24 char name."
        );
        return;
      }
      if (seenCodes.has(code)) {
        showBanner("error", `Duplicate department code "${code}" found.`);
        return;
      }
      if (seenNames.has(name)) {
        showBanner("error", `Duplicate department name "${name}" found.`);
        return;
      }
      seenCodes.add(code);
      seenNames.add(name);
      mapToSave[code] = name;
    }

    if (Object.keys(mapToSave).length === 0) {
      showBanner("error", "Add at least one department mapping.");
      return;
    }

    const cleanName = collegeName.trim();
    if (!cleanName || cleanName.length > 120) {
      showBanner("error", "College Name must be 1–120 characters.");
      return;
    }
    const cleanCutoff = cutoffTime;
    const includedPending = Boolean(pendingCode && pendingName);
    setConfirmState({
      title: "Confirm College Settings Update",
      description: `Save cutoff time (${cleanCutoff}), college name ("${cleanName}"), and ${
        Object.keys(mapToSave).length
      } department mappings?`,
      confirmLabel: "Save Settings",
      onConfirm: async () => {
        try {
          await apiFetch("/api/admin/settings", {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              collegeName: cleanName,
              cutoffTime: cleanCutoff,
              deptMapJson: mapToSave,
            }),
            timeoutMs: 12000,
          });
          settingsDirtyRef.current = false;
          if (includedPending) {
            setDeptRows(rowsToProcess);
            setNewCodeInput("");
            setNewDeptNameInput("");
          }
          onSettingsChangeRef.current?.({
            collegeName: cleanName,
            cutoffTime: cleanCutoff,
            deptMap: mapToSave,
          });
          const cached = readSwrCache<AdminOverviewData>("admin:overview");
          if (cached) {
            writeSwrCache("admin:overview", {
              ...cached,
              settings: {
                collegeName: cleanName,
                cutoffTime: cleanCutoff,
                deptMap: mapToSave,
              },
            });
          }
          showBanner("success", "College settings & department codes saved.");
          await loadPanelData(true);
        } catch (err) {
          if (err instanceof ApiFetchError && err.redirected) return;
          showBanner(
            "error",
            err instanceof Error ? err.message : "Failed to save settings."
          );
        }
      },
    });
  };

  const requestArchiveBatch = (b: BatchCount) => {
    setConfirmState({
      title: `Mark ${b.batchYear} Batch as Passed Out?`,
      description: `Move all ${b.count} active student(s) from the ${b.batchYear} batch into the GraduatedStudent archive table?`,
      confirmLabel: "Archive Passed-Out Batch",
      onConfirm: async () => {
        try {
          const data = await apiFetch<{ archivedCount?: number }>(
            "/api/admin/students/archive-batch",
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ batchYear: b.batchYear }),
              timeoutMs: 25000,
            }
          );
          showBanner(
            "success",
            `Archived ${data.archivedCount ?? 0} passed-out students from ${b.batchYear} batch.`
          );
          await loadPanelData(true);
        } catch (err) {
          if (err instanceof ApiFetchError && err.redirected) return;
          showBanner(
            "error",
            err instanceof Error ? err.message : "Archive failed."
          );
        }
      },
    });
  };

  const requestRestoreBatch = (b: BatchCount) => {
    setConfirmState({
      title: `Restore ${b.batchYear} Batch?`,
      description: `Restore ${b.count} student(s) from ${b.batchYear} back into the active Student table?`,
      confirmLabel: "Restore Batch",
      onConfirm: async () => {
        try {
          const data = await apiFetch<{ restoredCount?: number }>(
            "/api/admin/students/restore-batch",
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ batchYear: b.batchYear }),
              timeoutMs: 25000,
            }
          );
          showBanner(
            "success",
            `Restored ${data.restoredCount ?? 0} students from ${b.batchYear} batch.`
          );
          await loadPanelData(true);
        } catch (err) {
          if (err instanceof ApiFetchError && err.redirected) return;
          showBanner(
            "error",
            err instanceof Error ? err.message : "Restore failed."
          );
        }
      },
    });
  };

  const requestPurgeOldRecords = () => {
    setConfirmState({
      title: "Confirm Annual Purge (> 1 Year)",
      description:
        "Permanently delete all LateEntry records older than 365 days? Export Master CSV from Dean View first. This cannot be undone.",
      confirmLabel: "Yes, Purge Old Records",
      destructive: true,
      onConfirm: async () => {
        try {
          const data = await apiFetch<{ deletedCount?: number }>(
            "/api/admin/settings",
            { method: "DELETE", timeoutMs: 20000 }
          );
          showBanner(
            "success",
            `Purged ${data.deletedCount ?? 0} records older than 1 year.`
          );
          await loadPanelData(true);
        } catch (err) {
          if (err instanceof ApiFetchError && err.redirected) return;
          showBanner(
            "error",
            err instanceof Error ? err.message : "Purge failed."
          );
        }
      },
    });
  };

  const canEditDbTable =
    dbTable === "Student" || dbTable === "LateEntry" || dbTable === "Department";
  const canDeleteDbTable =
    dbTable === "Student" ||
    dbTable === "GraduatedStudent" ||
    dbTable === "LateEntry" ||
    dbTable === "User" ||
    dbTable === "Department";

  const dbColumns =
    dbRows.length > 0
      ? Object.keys(dbRows[0]).filter((k) => k !== "passwordHash")
      : [];

  const roleBadgeClass = (role: UserRole) => {
    switch (role) {
      case "SUPER_ADMIN":
        return "border-[#A78BFA]/40 bg-[#A78BFA]/15 text-[#C4B5FD]";
      case "DEAN":
        return "border-[#38BDF8]/40 bg-[#38BDF8]/15 text-[#7DD3FC]";
      case "STAFF":
        return "border-[#22D3EE]/40 bg-[#22D3EE]/15 text-[#67E8F9]";
      case "SECURITY":
      default:
        return "border-[#FBBF24]/40 bg-[#FBBF24]/15 text-[#FDE68A]";
    }
  };

  return (
    <main className="mx-auto max-w-[1200px] px-4 py-6 sm:px-6 space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[#F8FAFC]">
            Super Admin Control Panel
          </h1>
          <p className="mt-0.5 text-xs text-[#94A3B8]">
            Student directory, access control, device sessions &amp; campus settings
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void loadPanelData(false)}
            className="btn-white inline-flex h-8 items-center gap-1.5 px-3 text-xs"
            title="Refresh data"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${panelRefreshing ? "animate-spin" : ""}`}
            />
            <span className="hidden sm:inline">Refresh</span>
          </button>
          {studentCount !== null && (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-[#22D3EE]/35 bg-[#22D3EE]/15 px-3 py-1 text-xs font-mono font-medium text-[#67E8F9]">
              <span className="h-1.5 w-1.5 rounded-full bg-[#22D3EE]" />
              {studentCount.toLocaleString()} Active Students
            </span>
          )}
        </div>
      </div>

      {banner && (
        <div
          className={`flex items-center gap-2 rounded-xl border px-4 py-3 text-xs font-medium backdrop-blur-md ${
            banner.type === "success"
              ? "border-[#34D399]/35 bg-[#34D399]/15 text-[#6EE7B7]"
              : "border-[#FB7185]/35 bg-[#FB7185]/15 text-[#FDA4AF]"
          }`}
        >
          {banner.type === "success" ? (
            <CheckCircle2 className="h-4 w-4 text-[#34D399] shrink-0" />
          ) : (
            <AlertTriangle className="h-4 w-4 text-[#FB7185] shrink-0" />
          )}
          <span>{banner.text}</span>
        </div>
      )}

      <div className="bw-card bg-[#151F38]/90 border-white/[0.12] flex w-full flex-wrap gap-1 p-1 sm:inline-flex sm:w-auto">
        {[
          { id: "students" as const, icon: Upload, label: "Student Upload" },
          { id: "users" as const, icon: Users, label: "Staff & Users" },
          {
            id: "sessions" as const,
            icon: Laptop,
            label: `Devices (${sessions.length})`,
          },
          { id: "database" as const, icon: Database, label: "Database Explorer" },
          { id: "settings" as const, icon: Settings, label: "Settings & Archive" },
        ].map(({ id, icon: Icon, label }) => (
          <button
            key={id}
            type="button"
            onClick={() => setActiveTab(id)}
            className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium transition-all ${
              activeTab === id
                ? "bg-[#7C3AED] text-white shadow-[0_0_0_1px_rgba(167,139,250,0.45),0_4px_14px_rgba(124,58,237,0.35)]"
                : "text-[#94A3B8] hover:bg-white/[0.06] hover:text-[#F8FAFC]"
            }`}
          >
            <Icon className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">{label}</span>
          </button>
        ))}
      </div>

      {activeTab === "students" && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
            <div className="bw-card bg-[#151F38]/90 border-white/[0.12] lg:col-span-7 p-5 space-y-3">
              <div className="flex items-center gap-2.5">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[#A78BFA]/35 bg-[#A78BFA]/15 text-[#A78BFA]">
                  <ClipboardPaste className="h-4 w-4" />
                </div>
                <div>
                  <h2 className="text-sm font-semibold text-[#F8FAFC]">
                    Copy &amp; Paste from Excel (Name &amp; Register No)
                  </h2>
                  <p className="text-xs text-[#94A3B8]">
                    Supports 2 or more columns (ignores serial numbers &amp; headers automatically)
                  </p>
                </div>
              </div>

              <textarea
                rows={7}
                value={excelPasteText}
                onChange={(e) => setExcelPasteText(e.target.value)}
                placeholder={`SRINIVASAN V\t950024104006\nHEMA S\t950024104002`}
                className="bw-input bg-[#101930]/90 border-white/[0.14] focus:border-[#A78BFA] focus:bg-[#151F38] w-full p-3 font-mono text-xs"
              />

              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs text-[#94A3B8]">
                  Auto-detects Department &amp; Batch Year from 12-digit Reg No
                </span>
                <button
                  type="button"
                  onClick={handleParseExcelPaste}
                  disabled={!excelPasteText.trim()}
                  className="btn-black h-10 px-4 text-xs"
                >
                  Parse Pasted Rows
                </button>
              </div>
            </div>

            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragActive(true);
              }}
              onDragLeave={() => setDragActive(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragActive(false);
                const file = e.dataTransfer.files?.[0];
                if (file) handleCsvFile(file);
              }}
              className={`bw-card bg-[#151F38]/90 lg:col-span-5 flex flex-col items-center justify-center border-2 border-dashed p-8 text-center transition-colors ${
                dragActive
                  ? "border-[#A78BFA] bg-[#A78BFA]/10"
                  : "border-white/[0.14] hover:border-white/[0.24]"
              }`}
            >
              <div
                className={`mb-3 flex h-12 w-12 items-center justify-center rounded-xl border ${
                  dragActive
                    ? "border-[#A78BFA]/45 bg-[#A78BFA]/20 text-[#C4B5FD]"
                    : "border-white/[0.12] bg-[#1B2744]/70 text-[#CBD5E1]"
                }`}
              >
                <Upload className="h-6 w-6" />
              </div>
              <p className="text-sm font-medium text-[#F8FAFC]">
                Or drag &amp; drop CSV file
              </p>
              <p className="mt-1 text-xs text-[#94A3B8]">
                Columns:{" "}
                <code className="rounded border border-white/[0.12] bg-[#1B2744]/80 px-1.5 py-0.5 font-mono text-[#CBD5E1]">
                  reg_no,name
                </code>
              </p>
              <label className="btn-white mt-4 inline-flex h-10 cursor-pointer items-center px-4 text-xs">
                <span>Choose CSV File</span>
                <input
                  ref={csvFileInputRef}
                  type="file"
                  accept=".csv,text/csv"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) handleCsvFile(file);
                    if (csvFileInputRef.current) {
                      csvFileInputRef.current.value = "";
                    }
                  }}
                />
              </label>
            </div>
          </div>

          {parsedRows.length > 0 && (
            <div className="bw-card bg-[#151F38]/90 border-white/[0.12] overflow-hidden">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.12] px-4 py-3.5">
                <div>
                  <h2 className="text-sm font-semibold text-[#F8FAFC]">
                    Preview (First 5 of {parsedRows.length} rows)
                  </h2>
                  <p className="text-xs text-[#94A3B8]">
                    {importProgress
                      ? `Uploading ${importProgress.done} / ${importProgress.total} students...`
                      : "Department & Batch Year auto-detected (chunked 500/batch)"}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={Boolean(importProgress)}
                    onClick={() => setParsedRows([])}
                    className="btn-white h-9 px-3 text-xs"
                  >
                    Clear
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(importProgress)}
                    onClick={requestImportStudents}
                    className="btn-black h-9 px-4 text-xs"
                  >
                    {importProgress
                      ? `Importing (${importProgress.done}/${importProgress.total})...`
                      : `Import ${parsedRows.length} to Database`}
                  </button>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-[13px]">
                  <thead>
                    <tr className="border-b border-white/[0.12] bg-[#121B33]/85 text-[#94A3B8]">
                      <th className="px-4 py-2.5 font-medium">Register No</th>
                      <th className="px-4 py-2.5 font-medium">Name</th>
                      <th className="px-4 py-2.5 font-medium">Department</th>
                      <th className="px-4 py-2.5 font-medium">Batch Year</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/[0.08]">
                    {parsedRows.slice(0, 5).map((r) => (
                      <tr
                        key={`${r.regNo}:${r.department}`}
                        className="hover:bg-white/[0.06]"
                      >
                        <td className="px-4 py-2.5 font-mono font-medium text-[#F8FAFC]">
                          {r.regNo}
                        </td>
                        <td className="px-4 py-2.5 font-medium text-[#F8FAFC]">
                          {r.name}
                        </td>
                        <td className="px-4 py-2.5 text-[#CBD5E1]">
                          {r.department}
                        </td>
                        <td className="px-4 py-2.5 font-mono text-[#94A3B8]">
                          {r.batchYear}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {activeTab === "users" && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          <form
            onSubmit={requestCreateUser}
            className="bw-card bg-[#151F38]/90 border-white/[0.12] lg:col-span-4 p-5 space-y-3 self-start"
          >
            <div className="flex items-center gap-2">
              <div className="flex h-7 w-7 items-center justify-center rounded-lg border border-[#A78BFA]/35 bg-[#A78BFA]/15 text-[#A78BFA]">
                <Plus className="h-3.5 w-3.5" />
              </div>
              <h2 className="text-sm font-semibold text-[#F8FAFC]">
                Create Staff Account
              </h2>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-[#CBD5E1]">
                Username
              </label>
              <input
                type="text"
                required
                value={newUsername}
                onChange={(e) => setNewUsername(e.target.value)}
                placeholder="e.g. gate1 or staff_cse"
                className="bw-input bg-[#101930]/90 border-white/[0.14] focus:border-[#A78BFA] focus:bg-[#151F38] h-10 w-full px-3 text-xs"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-[#CBD5E1]">
                Password
              </label>
              <PasswordInput
                required
                minLength={newRole === "SUPER_ADMIN" ? 8 : 6}
                value={newPassword}
                onChange={setNewPassword}
                className="bw-input bg-[#101930]/90 border-white/[0.14] focus:border-[#A78BFA] focus:bg-[#151F38] h-10 w-full pr-10 text-xs"
                placeholder={
                  newRole === "SUPER_ADMIN"
                    ? "Minimum 8 characters"
                    : "Minimum 6 characters"
                }
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-[#CBD5E1]">
                Role
              </label>
              <select
                value={newRole}
                onChange={(e) => setNewRole(e.target.value as UserRole)}
                className="bw-input bg-[#101930]/90 border-white/[0.14] focus:border-[#A78BFA] focus:bg-[#151F38] h-10 w-full px-3 text-xs"
              >
                <option value="SECURITY">SECURITY (Gate Scanner)</option>
                <option value="STAFF">STAFF (Department Late Comers)</option>
                <option value="DEAN" disabled={hasDean}>
                  {hasDean
                    ? "DEAN (1 Max — Already Assigned)"
                    : "DEAN (College-Wide View — 1 Max)"}
                </option>
                <option value="SUPER_ADMIN">SUPER_ADMIN</option>
              </select>
            </div>

            {newRole === "STAFF" && (
              <div>
                <label className="mb-1 block text-xs font-medium text-[#CBD5E1]">
                  Department
                </label>
                <select
                  value={newDept}
                  onChange={(e) => setNewDept(e.target.value)}
                  className="bw-input bg-[#101930]/90 border-white/[0.14] focus:border-[#A78BFA] focus:bg-[#151F38] h-10 w-full px-3 text-xs"
                >
                  {deptOptions.map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <button type="submit" className="btn-black h-10 w-full text-xs">
              Create User
            </button>
          </form>

          <div className="bw-card bg-[#151F38]/90 border-white/[0.12] lg:col-span-8 overflow-hidden">
            <div className="border-b border-white/[0.12] px-4 py-3.5">
              <h2 className="text-sm font-semibold text-[#F8FAFC]">
                Existing Accounts ({users.length})
              </h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-[13px]">
                <thead>
                  <tr className="border-b border-white/[0.12] bg-[#121B33]/85 text-[#94A3B8]">
                    <th className="px-4 py-2.5 font-medium">Username</th>
                    <th className="px-4 py-2.5 font-medium">Role</th>
                    <th className="px-4 py-2.5 font-medium">Department</th>
                    <th className="px-4 py-2.5 font-medium text-right">
                      Actions
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.08]">
                  {users.map((u) => (
                    <tr key={u.id} className="hover:bg-white/[0.06]">
                      <td className="px-4 py-3 font-mono font-medium text-[#F8FAFC]">
                        {u.username}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`rounded-md border px-2 py-0.5 text-xs font-medium ${roleBadgeClass(
                            u.role
                          )}`}
                        >
                          {u.role}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-[#94A3B8]">
                        {u.department || "—"}
                      </td>
                      <td className="px-4 py-3 text-right">
                        {resetUserId === u.id ? (
                          <form
                            onSubmit={(e) => {
                              e.preventDefault();
                              requestResetPassword(u);
                            }}
                            className="inline-flex items-center gap-1.5"
                          >
                            <div className="w-36">
                              <PasswordInput
                                required
                                minLength={u.role === "SUPER_ADMIN" ? 8 : 6}
                                value={resetPasswordVal}
                                onChange={setResetPasswordVal}
                                placeholder="New password"
                                className="bw-input bg-[#101930]/90 border-white/[0.14] focus:border-[#A78BFA] focus:bg-[#151F38] h-8 w-full text-xs"
                              />
                            </div>
                            <button
                              type="submit"
                              className="btn-black h-8 px-2.5 text-xs"
                            >
                              Save
                            </button>
                            <button
                              type="button"
                              onClick={() => setResetUserId(null)}
                              className="h-8 px-1 text-[#94A3B8] hover:text-[#F8FAFC]"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </form>
                        ) : (
                          <div className="inline-flex items-center gap-2.5">
                            <button
                              type="button"
                              onClick={() => {
                                setResetUserId(u.id);
                                setResetPasswordVal("");
                              }}
                              className="inline-flex items-center gap-1 text-[#CBD5E1] transition-colors hover:text-[#F8FAFC]"
                            >
                              <KeyRound className="h-3.5 w-3.5 text-[#38BDF8]" />
                              <span>Reset</span>
                            </button>
                            {u.username !== currentUsername && (
                              <button
                                type="button"
                                onClick={() => requestDeleteUser(u)}
                                className="inline-flex items-center gap-1 text-[#FB7185] transition-colors hover:text-[#FDA4AF]"
                                title="Delete user"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {activeTab === "sessions" && (
        <div className="bw-card bg-[#151F38]/90 border-white/[0.12] overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.12] px-4 py-3.5">
            <div>
              <h2 className="text-sm font-semibold text-[#F8FAFC]">
                Active Logged-In Devices ({sessions.length})
              </h2>
              <p className="text-xs text-[#94A3B8]">
                Inspect active login keys and immediately revoke access from any
                unrecognized or unauthorized device
              </p>
            </div>
            {sessions.filter((s) => !s.isCurrent).length > 0 && (
              <button
                type="button"
                onClick={requestRevokeOtherSessions}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#FB7185]/35 bg-[#FB7185]/15 px-3 text-xs font-medium text-[#FDA4AF] transition-colors hover:bg-[#FB7185]/25"
              >
                <ShieldOff className="h-3.5 w-3.5" />
                <span>Sign Out All Other Devices</span>
              </button>
            )}
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-[13px]">
              <thead>
                <tr className="border-b border-white/[0.12] bg-[#121B33]/85 text-[#94A3B8]">
                  <th className="px-4 py-3 font-medium">Account</th>
                  <th className="px-4 py-3 font-medium">Device / Browser</th>
                  <th className="px-4 py-3 font-medium">IP Address</th>
                  <th className="px-4 py-3 font-medium">Last Active (IST)</th>
                  <th className="px-4 py-3 font-medium text-right">
                    Access Key
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.08]">
                {sessions.length === 0 ? (
                  <tr>
                    <td
                      colSpan={5}
                      className="px-4 py-8 text-center text-xs text-[#94A3B8]"
                    >
                      No active device sessions recorded yet.
                    </td>
                  </tr>
                ) : (
                  sessions.map((s) => {
                    const isMobile = /Android|iPhone|iPad/i.test(s.deviceName);
                    return (
                      <tr key={s.id} className="hover:bg-white/[0.06]">
                        <td className="px-4 py-3">
                          <div className="font-mono font-medium text-[#F8FAFC]">
                            {s.username}
                          </div>
                          <div className="mt-0.5 text-xs text-[#94A3B8]">
                            {s.role}
                            {s.department ? ` · ${s.department}` : ""}
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-2 font-medium text-[#F8FAFC]">
                            {isMobile ? (
                              <Smartphone className="h-4 w-4 text-[#22D3EE] shrink-0" />
                            ) : (
                              <Laptop className="h-4 w-4 text-[#38BDF8] shrink-0" />
                            )}
                            <span>{s.deviceName}</span>
                            {s.isCurrent && (
                              <span className="rounded-full border border-[#34D399]/35 bg-[#34D399]/15 px-2 py-0.5 text-[11px] font-medium text-[#6EE7B7]">
                                This Device
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 font-mono text-xs text-[#CBD5E1]">
                          {s.ipAddress}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 font-mono text-xs text-[#94A3B8]">
                          {formatISTDateTime(s.lastSeenAt)}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 text-right">
                          {s.isCurrent ? (
                            <span className="text-xs font-medium text-[#34D399]">
                              Active
                            </span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => requestRevokeSession(s)}
                              className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#FB7185]/35 bg-[#FB7185]/15 px-2.5 text-xs font-medium text-[#FDA4AF] transition-colors hover:bg-[#FB7185]/25"
                            >
                              <ShieldOff className="h-3.5 w-3.5" />
                              <span>Revoke Key</span>
                            </button>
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
      )}

      {activeTab === "database" && (
        <div className="space-y-4">
          <form onSubmit={runDbFilterQuery} className="bw-card bg-[#151F38]/90 border-white/[0.12] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-[#F8FAFC]">
                  Database Explorer
                </h2>
                <p className="text-xs text-[#94A3B8]">
                  {dbTable === "AuditLog"
                    ? "Immutable activity history (latest 100 entries, read-only)"
                    : dbTable === "Tenant"
                    ? "Active campus profile and code mappings"
                    : dbTable === "User" || dbTable === "Department"
                    ? "Select optional filters to inspect records"
                    : "Apply at least one filter below to query records cleanly"}
                </p>
              </div>
              <button
                type="submit"
                disabled={dbLoading}
                className="btn-black inline-flex h-9 items-center gap-1.5 px-4 text-xs"
              >
                <Search className="h-3.5 w-3.5" />
                <span>{dbLoading ? "Loading..." : "Query Records"}</span>
              </button>
            </div>

            <div className="flex flex-wrap items-end gap-2.5">
              <div className="min-w-[190px] flex-1 sm:flex-none sm:w-52">
                <label className="mb-1 block text-xs font-medium text-[#94A3B8]">
                  Table
                </label>
                <select
                  value={dbTable}
                  onChange={(e) =>
                    handleDbTableChange(e.target.value as DbTableName)
                  }
                  className="bw-input bg-[#101930]/90 border-white/[0.14] focus:border-[#A78BFA] focus:bg-[#151F38] h-9 w-full px-2.5 text-xs font-medium"
                >
                  <option value="Student">Students</option>
                  <option value="GraduatedStudent">Passed-Out Students</option>
                  <option value="LateEntry">Late Entries</option>
                  <option value="User">Staff &amp; Accounts</option>
                  <option value="Department">Departments</option>
                  <option value="AuditLog">Activity &amp; Audit Log</option>
                  <option value="Tenant">Campus Profile</option>
                </select>
              </div>

              {(dbTable === "Student" ||
                dbTable === "GraduatedStudent" ||
                dbTable === "LateEntry" ||
                dbTable === "User" ||
                dbTable === "Department") && (
                <div className="min-w-[160px] flex-1 sm:flex-none sm:w-44">
                  <label className="mb-1 block text-xs font-medium text-[#94A3B8]">
                    Department
                  </label>
                  <select
                    value={dbDept}
                    onChange={(e) => setDbDept(e.target.value)}
                    className="bw-input bg-[#101930]/90 border-white/[0.14] focus:border-[#A78BFA] focus:bg-[#151F38] h-9 w-full px-2.5 text-xs"
                  >
                    <option value="ALL">All Departments</option>
                    {deptOptions.map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {(dbTable === "Student" || dbTable === "GraduatedStudent") && (
                <div className="min-w-[120px] flex-1 sm:flex-none sm:w-32">
                  <label className="mb-1 block text-xs font-medium text-[#94A3B8]">
                    Batch Year
                  </label>
                  <input
                    type="number"
                    min={2000}
                    max={2100}
                    value={dbBatch}
                    onChange={(e) => setDbBatch(e.target.value)}
                    placeholder="e.g. 2024"
                    className="bw-input bg-[#101930]/90 border-white/[0.14] focus:border-[#A78BFA] focus:bg-[#151F38] h-9 w-full px-2.5 font-mono text-xs"
                  />
                </div>
              )}

              {dbTable === "LateEntry" && (
                <div className="min-w-[150px] flex-1 sm:flex-none sm:w-40">
                  <label className="mb-1 block text-xs font-medium text-[#94A3B8]">
                    Date
                  </label>
                  <input
                    type="date"
                    value={dbDateKey}
                    onChange={(e) => setDbDateKey(e.target.value)}
                    className="bw-input bg-[#101930]/90 border-white/[0.14] focus:border-[#A78BFA] focus:bg-[#151F38] h-9 w-full px-2.5 font-mono text-xs"
                  />
                </div>
              )}

              {dbTable === "User" && (
                <div className="min-w-[150px] flex-1 sm:flex-none sm:w-40">
                  <label className="mb-1 block text-xs font-medium text-[#94A3B8]">
                    Role
                  </label>
                  <select
                    value={dbRole}
                    onChange={(e) => setDbRole(e.target.value)}
                    className="bw-input bg-[#101930]/90 border-white/[0.14] focus:border-[#A78BFA] focus:bg-[#151F38] h-9 w-full px-2.5 text-xs"
                  >
                    <option value="ALL">All Roles</option>
                    <option value="SECURITY">SECURITY</option>
                    <option value="STAFF">STAFF</option>
                    <option value="DEAN">DEAN</option>
                    <option value="SUPER_ADMIN">SUPER_ADMIN</option>
                  </select>
                </div>
              )}

              {dbTable !== "Tenant" && (
                <div className="min-w-[180px] flex-1">
                  <label className="mb-1 block text-xs font-medium text-[#94A3B8]">
                    Search Keyword
                  </label>
                  <input
                    type="text"
                    value={dbSearch}
                    onChange={(e) => setDbSearch(e.target.value)}
                    placeholder={
                      dbTable === "AuditLog"
                        ? "Search actor or action..."
                        : dbTable === "User"
                        ? "Search username..."
                        : "Reg No, Name..."
                    }
                    className="bw-input bg-[#101930]/90 border-white/[0.14] focus:border-[#A78BFA] focus:bg-[#151F38] h-9 w-full px-2.5 text-xs"
                  />
                </div>
              )}
            </div>

            {dbError && (
              <p className="rounded-lg border border-[#FBBF24]/35 bg-[#FBBF24]/15 px-3 py-2 text-xs font-medium text-[#FDE68A]">
                {dbError}
              </p>
            )}
            {dbHasMore && (
              <p className="rounded-lg border border-[#FBBF24]/35 bg-[#FBBF24]/15 px-3 py-2 text-xs font-medium text-[#FDE68A]">
                Showing the first {dbRows.length} matching records. Additional rows exist — narrow your filters to see specific entries.
              </p>
            )}
          </form>

          <div className="bw-card bg-[#151F38]/90 border-white/[0.12] overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-[13px]">
                <thead>
                  <tr className="border-b border-white/[0.12] bg-[#121B33]/85 text-[#94A3B8]">
                    {dbColumns.length === 0 ? (
                      <th className="px-4 py-3 font-medium">Results</th>
                    ) : (
                      <>
                        {dbColumns.map((col) => (
                          <th key={col} className="px-4 py-3 font-medium">
                            {col}
                          </th>
                        ))}
                        <th className="px-4 py-3 font-medium text-right">
                          Actions
                        </th>
                      </>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.08]">
                  {dbRows.length === 0 ? (
                    <tr>
                      <td
                        colSpan={Math.max(1, dbColumns.length + 1)}
                        className="px-4 py-10 text-center text-xs text-[#94A3B8]"
                      >
                        {dbTable === "Student" ||
                        dbTable === "GraduatedStudent"
                          ? "Select filters above and click \"Query Records\" to view rows."
                          : "No matching records found."}
                      </td>
                    </tr>
                  ) : (
                    dbRows.map((row, idx) => {
                      const isEditing = dbEditIndex === idx;
                      const isOwnUserRow =
                        dbTable === "User" &&
                        String(row.username || "") === currentUsername;

                      return (
                        <tr key={idx} className="hover:bg-white/[0.06]">
                          {dbColumns.map((col) => {
                            const val = row[col];
                            const editableField =
                              isEditing &&
                              ((dbTable === "Student" &&
                                (col === "name" || col === "batchYear")) ||
                                (dbTable === "LateEntry" &&
                                  (col === "studentName" ||
                                    col === "department" ||
                                    col === "minutesLate")) ||
                                (dbTable === "Department" &&
                                  (col === "name" || col === "isActive")));

                            const isNumericCol =
                              col === "batchYear" || col === "minutesLate";
                            const isTimeCol =
                              col === "timestamp" ||
                              col === "createdAt" ||
                              col === "updatedAt" ||
                              col === "expiresAt" ||
                              col === "lastSeenAt" ||
                              col === "graduatedAt";

                            return (
                              <td
                                key={col}
                                className="max-w-[260px] truncate px-4 py-2.5 font-mono text-xs text-[#CBD5E1]"
                              >
                                {editableField ? (
                                  dbTable === "Department" &&
                                  col === "isActive" ? (
                                    <select
                                      value={dbEditDraft[col] ?? "true"}
                                      onChange={(e) =>
                                        setDbEditDraft((prev) => ({
                                          ...prev,
                                          [col]: e.target.value,
                                        }))
                                      }
                                      className="bw-input bg-[#101930]/90 border-white/[0.14] focus:border-[#A78BFA] focus:bg-[#151F38] h-7 min-w-[90px] w-full px-2 text-xs"
                                    >
                                      <option value="true">true</option>
                                      <option value="false">false</option>
                                    </select>
                                  ) : (
                                    <input
                                      type={isNumericCol ? "number" : "text"}
                                      min={
                                        col === "batchYear"
                                          ? 2000
                                          : col === "minutesLate"
                                          ? 0
                                          : undefined
                                      }
                                      max={
                                        col === "batchYear"
                                          ? 2100
                                          : col === "minutesLate"
                                          ? 1440
                                          : undefined
                                      }
                                      value={dbEditDraft[col] ?? ""}
                                      onChange={(e) =>
                                        setDbEditDraft((prev) => ({
                                          ...prev,
                                          [col]: e.target.value,
                                        }))
                                      }
                                      className="bw-input bg-[#101930]/90 border-white/[0.14] focus:border-[#A78BFA] focus:bg-[#151F38] h-7 min-w-[110px] w-full px-2 text-xs"
                                    />
                                  )
                                ) : col === "minutesLate" &&
                                  typeof val === "number" ? (
                                  formatLateDuration(val)
                                ) : col === "entryReason" &&
                                  typeof val === "string" ? (
                                  formatEntryReason(val)
                                ) : isTimeCol && val ? (
                                  formatISTDateTime(val)
                                ) : typeof val === "object" && val !== null ? (
                                  JSON.stringify(val)
                                ) : (
                                  String(val ?? "—")
                                )}
                              </td>
                            );
                          })}
                          <td className="whitespace-nowrap px-4 py-2.5 text-right">
                            {isEditing ? (
                              <div className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => requestDbSaveEdit(row)}
                                  className="btn-black inline-flex h-7 w-7 items-center justify-center"
                                  title="Save row"
                                >
                                  <Check className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setDbEditIndex(null)}
                                  className="btn-white inline-flex h-7 w-7 items-center justify-center"
                                  title="Cancel edit"
                                >
                                  <X className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            ) : (
                              <div className="inline-flex items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => setInspectRow(row)}
                                  className="text-[#94A3B8] transition-colors hover:text-[#F8FAFC]"
                                  title="View full row details"
                                >
                                  <Eye className="h-3.5 w-3.5" />
                                </button>
                                {canEditDbTable && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setDbEditIndex(idx);
                                      const draft: Record<string, string> = {};
                                      for (const k of dbColumns) {
                                        draft[k] = String(row[k] ?? "");
                                      }
                                      setDbEditDraft(draft);
                                    }}
                                    className="text-[#94A3B8] transition-colors hover:text-[#A78BFA]"
                                    title="Edit row"
                                  >
                                    <Pencil className="h-3.5 w-3.5" />
                                  </button>
                                )}
                                {canDeleteDbTable && !isOwnUserRow && (
                                  <button
                                    type="button"
                                    onClick={() => requestDbDelete(row)}
                                    className="text-[#FB7185] transition-colors hover:text-[#FDA4AF]"
                                    title="Delete row"
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
                                  </button>
                                )}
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
        </div>
      )}

      {activeTab === "settings" && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
            <form
              onSubmit={requestSaveSettings}
              className="bw-card bg-[#151F38]/90 border-white/[0.12] lg:col-span-7 p-5 space-y-5"
            >
              <div>
                <h2 className="text-sm font-semibold text-[#F8FAFC]">
                  College Configuration
                </h2>
                <p className="mt-0.5 text-xs text-[#94A3B8]">
                  Campus settings and Register No department codes
                </p>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-[#CBD5E1]">
                    College Name
                  </label>
                  <input
                    type="text"
                    required
                    value={collegeName}
                    onChange={(e) => {
                      settingsDirtyRef.current = true;
                      setCollegeName(e.target.value);
                    }}
                    className="bw-input bg-[#101930]/90 border-white/[0.14] focus:border-[#A78BFA] focus:bg-[#151F38] h-10 w-full px-3 text-xs"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-[#CBD5E1]">
                    Morning Cutoff Time (IST)
                  </label>
                  <input
                    type="time"
                    required
                    value={cutoffTime}
                    onChange={(e) => {
                      settingsDirtyRef.current = true;
                      setCutoffTime(e.target.value);
                    }}
                    className="bw-input bg-[#101930]/90 border-white/[0.14] focus:border-[#A78BFA] focus:bg-[#151F38] h-10 w-full px-3 font-mono text-xs"
                  />
                </div>
              </div>

              <div className="space-y-2.5">
                <label className="block text-xs font-medium text-[#CBD5E1]">
                  Department Code Mapping
                </label>

                <div className="glass-subcard bg-[#1B2744]/70 border-white/[0.12] divide-y divide-white/[0.08] overflow-hidden">
                  <div className="grid grid-cols-12 bg-[#121B33]/85 px-3 py-2 text-xs font-medium text-[#94A3B8]">
                    <span className="col-span-4">3-Digit Code</span>
                    <span className="col-span-6">Department Name</span>
                    <span className="col-span-2 text-right">Remove</span>
                  </div>

                  {deptRows.map((row, idx) => (
                    <div
                      key={row.uid}
                      className="grid grid-cols-12 items-center gap-2 px-3 py-2 transition-colors hover:bg-white/[0.06]"
                    >
                      <input
                        type="text"
                        maxLength={3}
                        value={row.code}
                        onChange={(e) => {
                          settingsDirtyRef.current = true;
                          setDeptRows((prev) =>
                            prev.map((r, i) =>
                              i === idx ? { ...r, code: e.target.value } : r
                            )
                          );
                        }}
                        className="bw-input bg-[#101930]/90 border-white/[0.14] focus:border-[#A78BFA] focus:bg-[#151F38] col-span-4 h-8 px-2.5 font-mono text-xs"
                      />
                      <input
                        type="text"
                        value={row.name}
                        onChange={(e) => {
                          settingsDirtyRef.current = true;
                          setDeptRows((prev) =>
                            prev.map((r, i) =>
                              i === idx
                                ? { ...r, name: e.target.value.toUpperCase() }
                                : r
                            )
                          );
                        }}
                        className="bw-input bg-[#101930]/90 border-white/[0.14] focus:border-[#A78BFA] focus:bg-[#151F38] col-span-6 h-8 px-2.5 text-xs uppercase"
                      />
                      <div className="col-span-2 flex justify-end">
                        <button
                          type="button"
                          onClick={() => {
                            settingsDirtyRef.current = true;
                            setDeptRows((prev) =>
                              prev.filter((_, i) => i !== idx)
                            );
                          }}
                          className="rounded p-1 text-[#94A3B8] transition-colors hover:bg-[#FB7185]/15 hover:text-[#FB7185]"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}

                  <div className="grid grid-cols-12 items-center gap-2 bg-[#121B33]/85 px-3 py-2.5">
                    <input
                      type="text"
                      maxLength={3}
                      value={newCodeInput}
                      onChange={(e) => setNewCodeInput(e.target.value)}
                      placeholder="Code (105)"
                      className="bw-input bg-[#101930]/90 border-white/[0.14] focus:border-[#A78BFA] focus:bg-[#151F38] col-span-4 h-8 px-2.5 font-mono text-xs"
                    />
                    <input
                      type="text"
                      value={newDeptNameInput}
                      onChange={(e) => setNewDeptNameInput(e.target.value)}
                      placeholder="Dept (EEE)"
                      className="bw-input bg-[#101930]/90 border-white/[0.14] focus:border-[#A78BFA] focus:bg-[#151F38] col-span-5 h-8 px-2.5 text-xs uppercase"
                    />
                    <div className="col-span-3 flex justify-end">
                      <button
                        type="button"
                        onClick={handleAddDeptRow}
                        className="btn-white inline-flex h-8 shrink-0 items-center gap-1 px-2.5 text-xs"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        <span>Add</span>
                      </button>
                    </div>
                  </div>
                </div>
              </div>

              <button type="submit" className="btn-black h-10 px-5 text-xs">
                Save Settings
              </button>
            </form>

            <div className="lg:col-span-5 space-y-4">
              <div className="bw-card bg-[#151F38]/90 border-white/[0.12] p-5 space-y-3">
                <div className="flex items-center gap-2">
                  <div className="flex h-7 w-7 items-center justify-center rounded-lg border border-[#38BDF8]/35 bg-[#38BDF8]/15 text-[#38BDF8]">
                    <Archive className="h-3.5 w-3.5" />
                  </div>
                  <h2 className="text-sm font-semibold text-[#F8FAFC]">
                    Passed-Out Students (One-Click Batch Archive)
                  </h2>
                </div>
                <p className="text-xs leading-relaxed text-[#94A3B8]">
                  Archive an entire passed-out batch into{" "}
                  <code className="rounded border border-white/[0.12] bg-[#1B2744]/80 px-1.5 py-0.5 font-mono text-[#CBD5E1]">
                    GraduatedStudent
                  </code>{" "}
                  in one click, or restore an archived batch if needed.
                </p>

                <div className="space-y-2">
                  {activeBatches.length === 0 ? (
                    <p className="text-xs text-[#94A3B8]">
                      No active batches found.
                    </p>
                  ) : (
                    activeBatches.map((b) => (
                      <div
                        key={b.batchYear}
                        className="glass-subcard bg-[#1B2744]/70 border-white/[0.12] flex items-center justify-between px-3 py-2"
                      >
                        <div>
                          <span className="font-mono text-xs font-semibold text-[#F8FAFC]">
                            {b.batchYear} Batch
                          </span>
                          <span className="ml-2 text-xs text-[#94A3B8]">
                            ({b.count} active)
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => requestArchiveBatch(b)}
                          className="btn-white min-h-8 h-auto shrink-0 px-3 py-1.5 text-xs"
                        >
                          Mark Passed Out
                        </button>
                      </div>
                    ))
                  )}
                </div>

                {graduatedBatches.length > 0 && (
                  <div className="pt-2 border-t border-white/[0.12] space-y-2">
                    <span className="block text-xs font-medium text-[#94A3B8]">
                      Archived / Passed-Out Batches
                    </span>
                    {graduatedBatches.map((b) => (
                      <div
                        key={b.batchYear}
                        className="glass-subcard bg-[#1B2744]/70 border-white/[0.12] flex items-center justify-between px-3 py-2"
                      >
                        <div>
                          <span className="font-mono text-xs font-medium text-[#F8FAFC]">
                            {b.batchYear} Batch
                          </span>
                          <span className="ml-2 text-xs text-[#94A3B8]">
                            ({b.count} archived)
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => requestRestoreBatch(b)}
                          className="btn-white inline-flex h-8 items-center gap-1 px-2.5 text-xs"
                        >
                          <RotateCcw className="h-3 w-3" />
                          <span>Restore</span>
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="bw-card bg-[#151F38]/90 border-[#FB7185]/35 p-5 space-y-3">
                <h2 className="text-sm font-semibold text-[#FB7185]">
                  Annual Archive &amp; Purge
                </h2>
                <p className="text-xs leading-relaxed text-[#94A3B8]">
                  Permanently remove late attendance records older than 1 year
                  (365 days). Export your master CSV from Dean View first.
                </p>
                <button
                  type="button"
                  onClick={requestPurgeOldRecords}
                  className="inline-flex h-10 items-center gap-2 rounded-lg border border-[#FB7185]/35 bg-[#FB7185]/15 px-4 text-xs font-medium text-[#FDA4AF] transition-colors hover:bg-[#FB7185]/25"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>Purge Records (&gt; 1 Year)</span>
                </button>
              </div>
            </div>
          </div>

          <div className="bw-card bg-[#151F38]/90 border-white/[0.12] overflow-hidden">
            <div className="border-b border-white/[0.12] px-4 py-3">
              <h2 className="text-sm font-semibold text-[#F8FAFC]">
                Audit Trail (Latest 50 Activity Events)
              </h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-[13px]">
                <thead>
                  <tr className="border-b border-white/[0.12] bg-[#121B33]/85 text-[#94A3B8]">
                    <th className="px-4 py-2.5 font-medium">Actor</th>
                    <th className="px-4 py-2.5 font-medium">Action</th>
                    <th className="px-4 py-2.5 font-medium">What Happened</th>
                    <th className="px-4 py-2.5 font-medium text-right">
                      Time (IST)
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.08]">
                  {auditLogs.length === 0 ? (
                    <tr>
                      <td
                        colSpan={4}
                        className="px-4 py-6 text-center text-xs text-[#94A3B8]"
                      >
                        No audit events recorded yet.
                      </td>
                    </tr>
                  ) : (
                    auditLogs.map((log) => (
                      <tr key={log.id} className="hover:bg-white/[0.06]">
                        <td className="whitespace-nowrap px-4 py-2.5 font-mono font-medium text-[#F8FAFC]">
                          {log.actorUsername}
                        </td>
                        <td className="whitespace-nowrap px-4 py-2.5 font-mono text-xs text-[#94A3B8]">
                          <span className="rounded border border-white/[0.12] bg-[#1B2744]/70 px-2 py-0.5 text-[#CBD5E1]">
                            {log.action}
                          </span>
                        </td>
                        <td className="px-4 py-2.5 text-[#CBD5E1]">
                          {log.details?.summary ||
                            `${log.action} on ${log.targetType}${
                              log.targetId ? ` (${log.targetId})` : ""
                            }`}
                        </td>
                        <td className="whitespace-nowrap px-4 py-2.5 text-right font-mono text-xs text-[#94A3B8]">
                          {formatISTDateTime(log.createdAt)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {inspectRow && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#070B14]/70 backdrop-blur-md p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setInspectRow(null);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            className="bw-card bg-[#151F38]/95 border-white/[0.14] w-full max-w-lg p-5 space-y-3 max-h-[85vh] flex flex-col"
          >
            <div className="flex items-center justify-between border-b border-white/[0.12] pb-3">
              <h3 className="text-sm font-semibold text-[#F8FAFC]">
                {dbTable} Record Details
              </h3>
              <button
                type="button"
                onClick={() => setInspectRow(null)}
                className="rounded p-1 text-[#94A3B8] transition-colors hover:bg-white/[0.08] hover:text-[#F8FAFC]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="overflow-y-auto space-y-2.5 pr-1">
              {Object.entries(inspectRow)
                .filter(([k]) => k !== "passwordHash")
                .map(([key, val]) => (
                  <div key={key} className="glass-subcard bg-[#1B2744]/70 border-white/[0.12] p-2.5">
                    <span className="block text-[11px] font-medium text-[#94A3B8]">
                      {key}
                    </span>
                    <pre className="mt-1 whitespace-pre-wrap break-all font-mono text-xs text-[#F8FAFC]">
                      {typeof val === "object" && val !== null
                        ? JSON.stringify(val, null, 2)
                        : String(val ?? "—")}
                    </pre>
                  </div>
                ))}
            </div>
          </div>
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
