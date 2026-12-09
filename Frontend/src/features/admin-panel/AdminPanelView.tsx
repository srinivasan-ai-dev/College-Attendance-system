"use client";

import { useCallback, useEffect, useState } from "react";
import Papa from "papaparse";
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
} from "lucide-react";
import {
  DEFAULT_DEPT_MAP,
  formatEntryReason,
  formatLateDuration,
  getISTParts,
  parseRegisterNumber,
} from "@backend/shared/auParser";
import type { UserRole } from "@backend/shared/authMiddleware";
import { PasswordInput } from "@/features/shared/PasswordInput";
import { ConfirmModal } from "@/features/shared/ConfirmModal";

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

interface AdminPanelViewProps {
  initialCollegeName: string;
  initialCutoffTime: string;
  initialDeptMap: Record<string, string>;
  currentUsername: string;
}

type AdminTab = "students" | "users" | "sessions" | "database" | "settings";

export function AdminPanelView({
  initialCollegeName,
  initialCutoffTime,
  initialDeptMap,
  currentUsername,
}: AdminPanelViewProps) {
  const [activeTab, setActiveTab] = useState<AdminTab>("students");
  const [banner, setBanner] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  // Global confirmation modal for ALL sensitive actions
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
  const [studentCount, setStudentCount] = useState<number | null>(null);

  // Tab 2: Users
  const [users, setUsers] = useState<UserRow[]>([]);
  const [newUsername, setNewUsername] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [newRole, setNewRole] = useState<UserRole>("SECURITY");
  const [newDept, setNewDept] = useState("CSE");
  const [resetUserId, setResetUserId] = useState<string | null>(null);
  const [resetPasswordVal, setResetPasswordVal] = useState("");

  // Tab 3: Logged-In Devices & Sessions
  const [sessions, setSessions] = useState<ActiveSessionRow[]>([]);

  // Tab 4: Database Explorer (Contextual Filters)
  const [dbTable, setDbTable] = useState<DbTableName>("Student");
  const [dbDept, setDbDept] = useState("ALL");
  const [dbBatch, setDbBatch] = useState("");
  const [dbDateKey, setDbDateKey] = useState("");
  const [dbRole, setDbRole] = useState("ALL");
  const [dbSearch, setDbSearch] = useState("");
  const [dbRows, setDbRows] = useState<Array<Record<string, unknown>>>([]);
  const [dbLoading, setDbLoading] = useState(false);
  const [dbError, setDbError] = useState("");
  const [dbEditIndex, setDbEditIndex] = useState<number | null>(null);
  const [dbEditDraft, setDbEditDraft] = useState<Record<string, string>>({});

  // Tab 4: Settings, Passed-out Batches & Audit Log
  const [collegeName, setCollegeName] = useState(initialCollegeName);
  const [cutoffTime, setCutoffTime] = useState(initialCutoffTime);
  const [deptRows, setDeptRows] = useState<DeptMappingRow[]>(() =>
    Object.entries(initialDeptMap || DEFAULT_DEPT_MAP).map(([code, name]) => ({
      code,
      name,
    }))
  );
  const [newCodeInput, setNewCodeInput] = useState("");
  const [newDeptNameInput, setNewDeptNameInput] = useState("");
  const [activeBatches, setActiveBatches] = useState<BatchCount[]>([]);
  const [graduatedBatches, setGraduatedBatches] = useState<BatchCount[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogRow[]>([]);

  const activeDeptMap: Record<string, string> = {};
  for (const row of deptRows) {
    if (row.code.trim() && row.name.trim()) {
      activeDeptMap[row.code.trim()] = row.name.trim().toUpperCase();
    }
  }
  const deptOptions = Array.from(new Set(Object.values(activeDeptMap)));
  const hasDean = users.some((u) => u.role === "DEAN");

  const showBanner = (type: "success" | "error", text: string) => {
    setBanner({ type, text });
    setTimeout(() => setBanner(null), 4000);
  };

  const loadPanelData = useCallback(async () => {
    try {
      const [usersRes, sessionsRes, cacheRes, logsRes, batchesRes] =
        await Promise.all([
          fetch("/api/admin/users", { cache: "no-store" }),
          fetch("/api/admin/sessions", { cache: "no-store" }),
          fetch("/api/students/cache", { cache: "no-store" }),
          fetch("/api/admin/audit-logs", { cache: "no-store" }),
          fetch("/api/admin/students/batches", { cache: "no-store" }),
        ]);
      if (usersRes.ok) {
        const data = await usersRes.json();
        setUsers(data.users || []);
      }
      if (sessionsRes.ok) {
        const sessData = await sessionsRes.json();
        setSessions(sessData.sessions || []);
      }
      if (cacheRes.ok) {
        const cacheData = await cacheRes.json();
        setStudentCount(Object.keys(cacheData.students || {}).length);
      }
      if (logsRes.ok) {
        const logsData = await logsRes.json();
        setAuditLogs(logsData.logs || []);
      }
      if (batchesRes.ok) {
        const batchData = await batchesRes.json();
        setActiveBatches(batchData.activeBatches || []);
        setGraduatedBatches(batchData.graduatedBatches || []);
      }
    } catch {
      // Ignore
    }
  }, []);

  useEffect(() => {
    loadPanelData();
  }, [loadPanelData]);

  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === "visible") {
        loadPanelData();
      }
    };
    const interval = setInterval(refresh, 10000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [loadPanelData]);

  // Tab 1: Excel Paste & CSV
  const handleParseExcelPaste = () => {
    const lines = excelPasteText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    const mapped: ParsedStudentRow[] = [];
    for (const line of lines) {
      let colA = "";
      let colB = "";

      if (line.includes("\t")) {
        const parts = line.split("\t").map((p) => p.trim());
        colA = parts[0] || "";
        colB = parts[1] || "";
      } else if (line.includes(",")) {
        const parts = line.split(",").map((p) => p.trim());
        colA = parts[0] || "";
        colB = parts[1] || "";
      } else {
        const match12 = line.match(/(\d{12})/);
        if (match12) {
          colA = match12[1];
          colB = line.replace(match12[1], "").trim();
        }
      }

      let regNo = "";
      let name = "";
      if (/^\d{12}$/.test(colA)) {
        regNo = colA;
        name = colB;
      } else if (/^\d{12}$/.test(colB)) {
        regNo = colB;
        name = colA;
      } else {
        continue;
      }

      if (!name) continue;
      const parsed = parseRegisterNumber(regNo, activeDeptMap);
      if (!parsed) continue;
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
        "No valid 2-column rows detected. Paste rows with Name and 12-digit Register No."
      );
      return;
    }

    setParsedRows(mapped);
    showBanner(
      "success",
      `Parsed ${mapped.length} students. Review preview and click Import.`
    );
  };

  const handleCsvFile = (file: File) => {
    Papa.parse<Record<string, string>>(file, {
      header: true,
      skipEmptyLines: true,
      complete: (results) => {
        const mapped: ParsedStudentRow[] = [];
        for (const row of results.data) {
          const regNo = (
            row.reg_no ||
            row.regNo ||
            row.REGISTER_NO ||
            row["Reg no"] ||
            row["Reg No"] ||
            ""
          ).trim();
          const name = (row.name || row.NAME || row.Name || "").trim();
          if (!/^\d{12}$/.test(regNo) || !name) continue;
          const parsed = parseRegisterNumber(regNo, activeDeptMap);
          if (!parsed) continue;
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
            "No valid rows found. Ensure CSV has Name and 12-digit Reg No columns."
          );
          return;
        }
        setParsedRows(mapped);
      },
      error: () => showBanner("error", "Failed to parse CSV file."),
    });
  };

  const requestImportStudents = () => {
    if (parsedRows.length === 0) return;
    setConfirmState({
      title: "Confirm Bulk Student Import",
      description: `Import ${parsedRows.length} student record(s) into the Student database? Existing duplicates will be skipped.`,
      confirmLabel: `Import ${parsedRows.length} Students`,
      onConfirm: async () => {
        const res = await fetch("/api/admin/students", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ students: parsedRows }),
        });
        const data = await res.json();
        if (!res.ok) {
          showBanner("error", data.error || "Import failed");
          return;
        }
        showBanner(
          "success",
          `Imported ${data.importedCount ?? parsedRows.length} new students.`
        );
        setParsedRows([]);
        setExcelPasteText("");
        await loadPanelData();
      },
    });
  };

  // Tab 2: Users (with confirmations)
  const requestCreateUser = (e: React.FormEvent) => {
    e.preventDefault();
    const uname = newUsername.trim();
    setConfirmState({
      title: "Confirm Account Creation",
      description: `Create ${newRole} account "${uname}"${
        newRole === "STAFF" ? ` for ${newDept} department` : ""
      }?`,
      confirmLabel: "Create Account",
      onConfirm: async () => {
        const res = await fetch("/api/admin/users", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            username: uname,
            password: newPassword,
            role: newRole,
            department: newRole === "STAFF" ? newDept : null,
          }),
        });
        const data = await res.json();
        if (!res.ok) {
          showBanner("error", data.error || "Failed to create user");
          return;
        }
        showBanner("success", `User "${data.user.username}" created.`);
        setNewUsername("");
        setNewPassword("");
        await loadPanelData();
      },
    });
  };

  const requestResetPassword = (u: UserRow) => {
    if (!resetPasswordVal.trim() || resetPasswordVal.length < 6) {
      showBanner("error", "Password must be at least 6 characters.");
      return;
    }
    setConfirmState({
      title: "Confirm Password Reset",
      description: `Reset the login password for "${u.username}" (${u.role})?`,
      confirmLabel: "Reset Password",
      onConfirm: async () => {
        const res = await fetch("/api/admin/users", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: u.id, password: resetPasswordVal }),
        });
        if (res.ok) {
          showBanner("success", `Password reset for "${u.username}".`);
          setResetUserId(null);
          setResetPasswordVal("");
          await loadPanelData();
        } else {
          const data = await res.json();
          showBanner("error", data.error || "Failed to reset password");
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
        const res = await fetch(
          `/api/admin/users?id=${encodeURIComponent(u.id)}`,
          { method: "DELETE" }
        );
        if (res.ok) {
          showBanner("success", `Deleted user "${u.username}".`);
          await loadPanelData();
        } else {
          const data = await res.json();
          showBanner("error", data.error || "Failed to delete user");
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
        const res = await fetch(
          `/api/admin/sessions?id=${encodeURIComponent(s.id)}`,
          { method: "DELETE" }
        );
        if (res.ok) {
          showBanner(
            "success",
            `Revoked access for "${s.username}" on ${s.deviceName}.`
          );
          await loadPanelData();
        } else {
          const data = await res.json();
          showBanner("error", data.error || "Failed to revoke session");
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
        const res = await fetch("/api/admin/sessions", { method: "POST" });
        const data = await res.json();
        if (res.ok) {
          showBanner(
            "success",
            `Revoked ${data.revokedCount ?? 0} other active session(s).`
          );
          await loadPanelData();
        } else {
          showBanner("error", data.error || "Failed to revoke sessions");
        }
      },
    });
  };

  // Tab 4: Database Explorer (Contextual Queries)
  const executeDbQuery = async (overrides?: {
    table?: DbTableName;
    department?: string;
    batchYear?: string;
    dateKey?: string;
    role?: string;
    search?: string;
  }) => {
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
      const res = await fetch(`/api/admin/db?${params.toString()}`, {
        cache: "no-store",
      });
      const data = await res.json();
      if (!res.ok) {
        setDbRows([]);
        setDbError(data.error || "Apply a filter to view records.");
        return;
      }
      setDbRows(data.rows || []);
    } finally {
      setDbLoading(false);
    }
  };

  const runDbFilterQuery = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    await executeDbQuery();
  };

  const handleDbTableChange = (nextTable: DbTableName) => {
    setDbTable(nextTable);
    setDbRows([]);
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

    if (
      nextTable === "AuditLog" ||
      nextTable === "Department" ||
      nextTable === "Tenant" ||
      nextTable === "User" ||
      nextTable === "LateEntry"
    ) {
      executeDbQuery({
        table: nextTable,
        department: nextDept,
        batchYear: nextBatch,
        dateKey: nextDate,
        role: nextRole,
        search: dbSearch,
      });
    }
  };

  const requestDbSaveEdit = (row: Record<string, unknown>) => {
    setConfirmState({
      title: `Update ${dbTable} Record`,
      description: `Apply edits to this ${dbTable} record? This change is logged in the Audit Trail.`,
      confirmLabel: "Save Record",
      onConfirm: async () => {
        const payload = { ...row, ...dbEditDraft };
        const res = await fetch("/api/admin/db", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ table: dbTable, payload }),
        });
        const data = await res.json();
        if (!res.ok) {
          showBanner("error", data.error || "Update failed");
          return;
        }
        showBanner("success", `Updated ${dbTable} record.`);
        setDbEditIndex(null);
        await runDbFilterQuery();
        await loadPanelData();
      },
    });
  };

  const requestDbDelete = (row: Record<string, unknown>) => {
    const key: Record<string, string> = {};
    if (row.id) key.id = String(row.id);
    if (row.regNo) key.regNo = String(row.regNo);
    if (row.department) key.department = String(row.department);
    if (row.code) key.code = String(row.code);

    setConfirmState({
      title: `Delete ${dbTable} Record`,
      description: `Permanently delete this record from ${dbTable}? This cannot be undone.`,
      confirmLabel: "Yes, Delete",
      destructive: true,
      onConfirm: async () => {
        const res = await fetch("/api/admin/db", {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ table: dbTable, key }),
        });
        const data = await res.json();
        if (!res.ok) {
          showBanner("error", data.error || "Delete failed");
          return;
        }
        showBanner("success", `Deleted record from ${dbTable}.`);
        await runDbFilterQuery();
        await loadPanelData();
      },
    });
  };

  // Tab 4: Settings & Passed-Out Batches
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
    if (deptRows.some((r) => r.code === code)) {
      showBanner("error", `Department code ${code} already exists.`);
      return;
    }
    setDeptRows((prev) => [...prev, { code, name }]);
    setNewCodeInput("");
    setNewDeptNameInput("");
  };

  const requestSaveSettings = (e: React.FormEvent) => {
    e.preventDefault();
    if (Object.keys(activeDeptMap).length === 0) {
      showBanner("error", "Add at least one department mapping.");
      return;
    }
    setConfirmState({
      title: "Confirm College Settings Update",
      description: `Save cutoff time (${cutoffTime}), college name ("${collegeName.trim()}"), and ${
        Object.keys(activeDeptMap).length
      } department mappings?`,
      confirmLabel: "Save Settings",
      onConfirm: async () => {
        const res = await fetch("/api/admin/settings", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            collegeName: collegeName.trim(),
            cutoffTime,
            deptMapJson: activeDeptMap,
          }),
        });
        const data = await res.json();
        if (!res.ok) {
          showBanner("error", data.error || "Failed to save settings");
          return;
        }
        showBanner("success", "College settings & department codes saved.");
        await loadPanelData();
      },
    });
  };

  const requestArchiveBatch = (b: BatchCount) => {
    setConfirmState({
      title: `Mark ${b.batchYear} Batch as Passed Out?`,
      description: `Move all ${b.count} active student(s) from the ${b.batchYear} batch into the GraduatedStudent archive table?`,
      confirmLabel: "Archive Passed-Out Batch",
      onConfirm: async () => {
        const res = await fetch("/api/admin/students/archive-batch", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ batchYear: b.batchYear }),
        });
        const data = await res.json();
        if (res.ok) {
          showBanner(
            "success",
            `Archived ${data.archivedCount ?? 0} passed-out students from ${b.batchYear} batch.`
          );
          await loadPanelData();
        } else {
          showBanner("error", data.error || "Archive failed");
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
        const res = await fetch("/api/admin/students/restore-batch", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ batchYear: b.batchYear }),
        });
        const data = await res.json();
        if (res.ok) {
          showBanner(
            "success",
            `Restored ${data.restoredCount ?? 0} students from ${b.batchYear} batch.`
          );
          await loadPanelData();
        } else {
          showBanner("error", data.error || "Restore failed");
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
        const res = await fetch("/api/admin/settings", { method: "DELETE" });
        const data = await res.json();
        if (res.ok) {
          showBanner(
            "success",
            `Purged ${data.deletedCount ?? 0} records older than 1 year.`
          );
          await loadPanelData();
        } else {
          showBanner("error", data.error || "Purge failed");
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

  return (
    <main className="mx-auto max-w-[1200px] px-4 py-6 sm:px-6 space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[#09090B]">
            Super Admin Control Panel
          </h1>
          <p className="mt-0.5 text-xs text-[#3F3F46]">
            Student directory, access control, device sessions &amp; campus settings
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => loadPanelData()}
            className="btn-white inline-flex h-8 items-center gap-1.5 px-3 text-xs"
            title="Refresh data"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Refresh</span>
          </button>
          {studentCount !== null && (
            <span className="rounded-full border border-[#E5E7EB] bg-white px-3 py-1 text-xs font-mono font-medium text-[#09090B]">
              {studentCount} Active Students
            </span>
          )}
        </div>
      </div>

      {banner && (
        <div
          className={`flex items-center gap-2 rounded-xl border px-4 py-3 text-xs font-medium ${
            banner.type === "success"
              ? "border-emerald-200 bg-emerald-50 text-emerald-900"
              : "border-red-200 bg-red-50 text-red-900"
          }`}
        >
          {banner.type === "success" ? (
            <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
          ) : (
            <AlertTriangle className="h-4 w-4 text-red-600 shrink-0" />
          )}
          <span>{banner.text}</span>
        </div>
      )}

      {/* Tabs */}
      <div className="bw-card grid w-full grid-cols-2 gap-1 p-1 sm:inline-flex sm:w-auto">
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
                ? "bg-[#09090B] text-white"
                : "text-[#3F3F46] hover:text-[#09090B]"
            }`}
          >
            <Icon className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">{label}</span>
          </button>
        ))}
      </div>

      {/* Tab 1: Bulk Student Upload */}
      {activeTab === "students" && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
            <div className="bw-card lg:col-span-7 p-5 space-y-3">
              <div className="flex items-center gap-2.5">
                <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-[#E5E7EB] bg-[#FAFAFA] text-[#09090B]">
                  <ClipboardPaste className="h-4 w-4" />
                </div>
                <div>
                  <h2 className="text-sm font-semibold text-[#09090B]">
                    Copy &amp; Paste from Excel (Name &amp; Register No)
                  </h2>
                  <p className="text-xs text-[#3F3F46]">
                    Select your 2 columns in Excel/Sheets and paste below
                  </p>
                </div>
              </div>

              <textarea
                rows={7}
                value={excelPasteText}
                onChange={(e) => setExcelPasteText(e.target.value)}
                placeholder={`SRINIVASAN V\t950024104006\nHEMA S\t950024104002`}
                className="bw-input w-full p-3 font-mono text-xs"
              />

              <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-[#3F3F46]">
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
              className={`bw-card lg:col-span-5 flex flex-col items-center justify-center border-2 border-dashed p-8 text-center ${
                dragActive ? "border-[#09090B] bg-[#FAFAFA]" : "border-[#E5E7EB]"
              }`}
            >
              <Upload className="mb-3 h-8 w-8 text-[#3F3F46]" />
              <p className="text-sm font-medium text-[#09090B]">
                Or drag &amp; drop CSV file
              </p>
              <p className="mt-1 text-xs text-[#3F3F46]">
                Columns:{" "}
                <code className="font-mono text-[#09090B]">reg_no,name</code>
              </p>
              <label className="btn-white mt-4 inline-flex h-10 cursor-pointer items-center px-4 text-xs">
                <span>Choose CSV File</span>
                <input
                  type="file"
                  accept=".csv,text/csv"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) handleCsvFile(file);
                  }}
                />
              </label>
            </div>
          </div>

          {parsedRows.length > 0 && (
            <div className="bw-card overflow-hidden">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E5E7EB] px-4 py-3.5">
                <div>
                  <h2 className="text-sm font-semibold text-[#09090B]">
                    Preview (First 5 of {parsedRows.length} rows)
                  </h2>
                  <p className="text-xs text-[#3F3F46]">
                    Department &amp; Batch Year auto-detected
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setParsedRows([])}
                    className="btn-white h-9 px-3 text-xs"
                  >
                    Clear
                  </button>
                  <button
                    type="button"
                    onClick={requestImportStudents}
                    className="btn-black h-9 px-4 text-xs"
                  >
                    Import {parsedRows.length} to Database
                  </button>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-[13px]">
                  <thead>
                    <tr className="border-b border-[#E5E7EB] bg-[#FAFAFA] text-[#3F3F46]">
                      <th className="px-4 py-2.5 font-medium">Register No</th>
                      <th className="px-4 py-2.5 font-medium">Name</th>
                      <th className="px-4 py-2.5 font-medium">Department</th>
                      <th className="px-4 py-2.5 font-medium">Batch Year</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E5E7EB]">
                    {parsedRows.slice(0, 5).map((r) => (
                      <tr key={r.regNo}>
                        <td className="px-4 py-2.5 font-mono font-medium text-[#09090B]">
                          {r.regNo}
                        </td>
                        <td className="px-4 py-2.5 font-medium text-[#09090B]">
                          {r.name}
                        </td>
                        <td className="px-4 py-2.5">{r.department}</td>
                        <td className="px-4 py-2.5 font-mono">{r.batchYear}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Tab 2: User & Role Management */}
      {activeTab === "users" && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          <form
            onSubmit={requestCreateUser}
            className="bw-card lg:col-span-4 p-5 space-y-3 self-start"
          >
            <div className="flex items-center gap-2">
              <Plus className="h-4 w-4 text-[#09090B]" />
              <h2 className="text-sm font-semibold text-[#09090B]">
                Create Staff Account
              </h2>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-[#09090B]">
                Username
              </label>
              <input
                type="text"
                required
                value={newUsername}
                onChange={(e) => setNewUsername(e.target.value)}
                placeholder="e.g. gate1 or staff_cse"
                className="bw-input h-10 w-full px-3 text-xs"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-[#09090B]">
                Password
              </label>
              <PasswordInput
                required
                minLength={6}
                value={newPassword}
                onChange={setNewPassword}
                placeholder="Minimum 6 characters"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-[#09090B]">
                Role
              </label>
              <select
                value={newRole}
                onChange={(e) => setNewRole(e.target.value as UserRole)}
                className="bw-input h-10 w-full px-3 text-xs"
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
                <label className="mb-1 block text-xs font-medium text-[#09090B]">
                  Department
                </label>
                <select
                  value={newDept}
                  onChange={(e) => setNewDept(e.target.value)}
                  className="bw-input h-10 w-full px-3 text-xs"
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

          <div className="bw-card lg:col-span-8 overflow-hidden">
            <div className="border-b border-[#E5E7EB] px-4 py-3.5">
              <h2 className="text-sm font-semibold text-[#09090B]">
                Existing Accounts ({users.length})
              </h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-[13px]">
                <thead>
                  <tr className="border-b border-[#E5E7EB] bg-[#FAFAFA] text-[#3F3F46]">
                    <th className="px-4 py-2.5 font-medium">Username</th>
                    <th className="px-4 py-2.5 font-medium">Role</th>
                    <th className="px-4 py-2.5 font-medium">Department</th>
                    <th className="px-4 py-2.5 font-medium text-right">
                      Actions
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E5E7EB]">
                  {users.map((u) => (
                    <tr key={u.id}>
                      <td className="px-4 py-3 font-mono font-medium text-[#09090B]">
                        {u.username}
                      </td>
                      <td className="px-4 py-3">
                        <span className="rounded-md border border-[#E5E7EB] bg-[#FAFAFA] px-2 py-0.5 text-xs font-medium">
                          {u.role}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-[#3F3F46]">
                        {u.department || "—"}
                      </td>
                      <td className="px-4 py-3 text-right">
                        {resetUserId === u.id ? (
                          <div className="inline-flex items-center gap-1.5">
                            <div className="w-36">
                              <PasswordInput
                                value={resetPasswordVal}
                                onChange={setResetPasswordVal}
                                placeholder="New password"
                                className="bw-input h-8 w-full text-xs"
                              />
                            </div>
                            <button
                              type="button"
                              onClick={() => requestResetPassword(u)}
                              className="btn-black h-8 px-2.5 text-xs"
                            >
                              Save
                            </button>
                            <button
                              type="button"
                              onClick={() => setResetUserId(null)}
                              className="h-8 px-1 text-[#3F3F46]"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        ) : (
                          <div className="inline-flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                setResetUserId(u.id);
                                setResetPasswordVal("");
                              }}
                              className="inline-flex items-center gap-1 text-[#3F3F46] hover:text-[#09090B]"
                            >
                              <KeyRound className="h-3.5 w-3.5" />
                              <span>Reset</span>
                            </button>
                            {u.username !== currentUsername && (
                              <button
                                type="button"
                                onClick={() => requestDeleteUser(u)}
                                className="inline-flex items-center gap-1 text-red-600 hover:text-red-800"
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

      {/* Tab 3: Logged-In Devices & Remote Session Revocation */}
      {activeTab === "sessions" && (
        <div className="bw-card overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E5E7EB] px-4 py-3.5">
            <div>
              <h2 className="text-sm font-semibold text-[#09090B]">
                Active Logged-In Devices ({sessions.length})
              </h2>
              <p className="text-xs text-[#3F3F46]">
                Inspect active login keys and immediately revoke access from any
                unrecognized or unauthorized device
              </p>
            </div>
            {sessions.filter((s) => !s.isCurrent).length > 0 && (
              <button
                type="button"
                onClick={requestRevokeOtherSessions}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-red-200 bg-red-50 px-3 text-xs font-medium text-red-700 hover:bg-red-100"
              >
                <ShieldOff className="h-3.5 w-3.5" />
                <span>Sign Out All Other Devices</span>
              </button>
            )}
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-[13px]">
              <thead>
                <tr className="border-b border-[#E5E7EB] bg-[#FAFAFA] text-[#3F3F46]">
                  <th className="px-4 py-3 font-medium">Account</th>
                  <th className="px-4 py-3 font-medium">Device / Browser</th>
                  <th className="px-4 py-3 font-medium">IP Address</th>
                  <th className="px-4 py-3 font-medium">Last Active</th>
                  <th className="px-4 py-3 font-medium text-right">
                    Access Key
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E5E7EB]">
                {sessions.length === 0 ? (
                  <tr>
                    <td
                      colSpan={5}
                      className="px-4 py-8 text-center text-xs text-[#3F3F46]"
                    >
                      No active device sessions recorded yet.
                    </td>
                  </tr>
                ) : (
                  sessions.map((s) => {
                    const isMobile = /Android|iPhone|iPad/i.test(s.deviceName);
                    return (
                      <tr key={s.id} className="hover:bg-[#FAFAFA]">
                        <td className="px-4 py-3">
                          <div className="font-mono font-medium text-[#09090B]">
                            {s.username}
                          </div>
                          <div className="mt-0.5 text-xs text-[#3F3F46]">
                            {s.role}
                            {s.department ? ` · ${s.department}` : ""}
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-2 font-medium text-[#09090B]">
                            {isMobile ? (
                              <Smartphone className="h-4 w-4 text-[#3F3F46] shrink-0" />
                            ) : (
                              <Laptop className="h-4 w-4 text-[#3F3F46] shrink-0" />
                            )}
                            <span>{s.deviceName}</span>
                            {s.isCurrent && (
                              <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700">
                                This Device
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 font-mono text-xs text-[#3F3F46]">
                          {s.ipAddress}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 font-mono text-xs text-[#3F3F46]">
                          {new Date(s.lastSeenAt).toLocaleString()}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 text-right">
                          {s.isCurrent ? (
                            <span className="text-xs font-medium text-[#3F3F46]">
                              Active
                            </span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => requestRevokeSession(s)}
                              className="inline-flex h-8 items-center gap-1 rounded-lg border border-red-200 bg-red-50 px-2.5 text-xs font-medium text-red-700 hover:bg-red-100"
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

      {/* Tab 4: Database Explorer (Contextual Full DB Control) */}
      {activeTab === "database" && (
        <div className="space-y-4">
          <form onSubmit={runDbFilterQuery} className="bw-card p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-[#09090B]">
                  Database Explorer
                </h2>
                <p className="text-xs text-[#3F3F46]">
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
                <label className="mb-1 block text-xs font-medium text-[#3F3F46]">
                  Table
                </label>
                <select
                  value={dbTable}
                  onChange={(e) =>
                    handleDbTableChange(e.target.value as DbTableName)
                  }
                  className="bw-input h-9 w-full px-2.5 text-xs font-medium"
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
                  <label className="mb-1 block text-xs font-medium text-[#3F3F46]">
                    Department
                  </label>
                  <select
                    value={dbDept}
                    onChange={(e) => setDbDept(e.target.value)}
                    className="bw-input h-9 w-full px-2.5 text-xs"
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
                  <label className="mb-1 block text-xs font-medium text-[#3F3F46]">
                    Batch Year
                  </label>
                  <input
                    type="number"
                    value={dbBatch}
                    onChange={(e) => setDbBatch(e.target.value)}
                    placeholder="e.g. 2024"
                    className="bw-input h-9 w-full px-2.5 font-mono text-xs"
                  />
                </div>
              )}

              {dbTable === "LateEntry" && (
                <div className="min-w-[150px] flex-1 sm:flex-none sm:w-40">
                  <label className="mb-1 block text-xs font-medium text-[#3F3F46]">
                    Date
                  </label>
                  <input
                    type="date"
                    value={dbDateKey}
                    onChange={(e) => setDbDateKey(e.target.value)}
                    className="bw-input h-9 w-full px-2.5 font-mono text-xs"
                  />
                </div>
              )}

              {dbTable === "User" && (
                <div className="min-w-[150px] flex-1 sm:flex-none sm:w-40">
                  <label className="mb-1 block text-xs font-medium text-[#3F3F46]">
                    Role
                  </label>
                  <select
                    value={dbRole}
                    onChange={(e) => setDbRole(e.target.value)}
                    className="bw-input h-9 w-full px-2.5 text-xs"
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
                  <label className="mb-1 block text-xs font-medium text-[#3F3F46]">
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
                    className="bw-input h-9 w-full px-2.5 text-xs"
                  />
                </div>
              )}
            </div>

            {dbError && (
              <p className="text-xs font-medium text-amber-700">{dbError}</p>
            )}
          </form>

          <div className="bw-card overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-[13px]">
                <thead>
                  <tr className="border-b border-[#E5E7EB] bg-[#FAFAFA] text-[#3F3F46]">
                    {dbColumns.length === 0 ? (
                      <th className="px-4 py-3 font-medium">Results</th>
                    ) : (
                      <>
                        {dbColumns.map((col) => (
                          <th key={col} className="px-4 py-3 font-medium">
                            {col}
                          </th>
                        ))}
                        {(canEditDbTable || canDeleteDbTable) && (
                          <th className="px-4 py-3 font-medium text-right">
                            Actions
                          </th>
                        )}
                      </>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E5E7EB]">
                  {dbRows.length === 0 ? (
                    <tr>
                      <td className="px-4 py-10 text-center text-xs text-[#3F3F46]">
                        {dbTable === "Student" ||
                        dbTable === "GraduatedStudent"
                          ? "Select filters above and click \"Query Records\" to view rows."
                          : "No matching records found."}
                      </td>
                    </tr>
                  ) : (
                    dbRows.map((row, idx) => {
                      const isEditing = dbEditIndex === idx;
                      return (
                        <tr key={idx} className="hover:bg-[#FAFAFA]">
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
                                (dbTable === "Department" && col === "name"));

                            return (
                              <td
                                key={col}
                                className="max-w-[260px] truncate px-4 py-2.5 font-mono text-xs"
                              >
                                {editableField ? (
                                  <input
                                    type="text"
                                    value={dbEditDraft[col] ?? ""}
                                    onChange={(e) =>
                                      setDbEditDraft((prev) => ({
                                        ...prev,
                                        [col]: e.target.value,
                                      }))
                                    }
                                    className="bw-input h-7 w-full px-2 text-xs"
                                  />
                                ) : col === "minutesLate" &&
                                  typeof val === "number" ? (
                                  formatLateDuration(val)
                                ) : col === "entryReason" &&
                                  typeof val === "string" ? (
                                  formatEntryReason(val)
                                ) : typeof val === "object" && val !== null ? (
                                  JSON.stringify(val)
                                ) : (
                                  String(val ?? "—")
                                )}
                              </td>
                            );
                          })}
                          {(canEditDbTable || canDeleteDbTable) && (
                            <td className="whitespace-nowrap px-4 py-2.5 text-right">
                              {isEditing ? (
                                <div className="inline-flex items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() => requestDbSaveEdit(row)}
                                    className="btn-black inline-flex h-7 w-7 items-center justify-center"
                                  >
                                    <Check className="h-3.5 w-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setDbEditIndex(null)}
                                    className="btn-white inline-flex h-7 w-7 items-center justify-center"
                                  >
                                    <X className="h-3.5 w-3.5" />
                                  </button>
                                </div>
                              ) : (
                                <div className="inline-flex items-center gap-2">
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
                                      className="text-[#3F3F46] hover:text-[#09090B]"
                                      title="Edit row"
                                    >
                                      <Pencil className="h-3.5 w-3.5" />
                                    </button>
                                  )}
                                  {canDeleteDbTable && (
                                    <button
                                      type="button"
                                      onClick={() => requestDbDelete(row)}
                                      className="text-red-500 hover:text-red-700"
                                      title="Delete row"
                                    >
                                      <Trash2 className="h-3.5 w-3.5" />
                                    </button>
                                  )}
                                </div>
                              )}
                            </td>
                          )}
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

      {/* Tab 4: Settings, Passed-Out Students & Audit Log */}
      {activeTab === "settings" && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
            <form
              onSubmit={requestSaveSettings}
              className="bw-card lg:col-span-7 p-5 space-y-5"
            >
              <div>
                <h2 className="text-sm font-semibold text-[#09090B]">
                  College Configuration
                </h2>
                <p className="mt-0.5 text-xs text-[#3F3F46]">
                  Campus settings and Register No department codes
                </p>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-[#09090B]">
                    College Name
                  </label>
                  <input
                    type="text"
                    required
                    value={collegeName}
                    onChange={(e) => setCollegeName(e.target.value)}
                    className="bw-input h-10 w-full px-3 text-xs"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-[#09090B]">
                    Morning Cutoff Time (IST)
                  </label>
                  <input
                    type="time"
                    required
                    value={cutoffTime}
                    onChange={(e) => setCutoffTime(e.target.value)}
                    className="bw-input h-10 w-full px-3 font-mono text-xs"
                  />
                </div>
              </div>

              <div className="space-y-2.5">
                <label className="block text-xs font-medium text-[#09090B]">
                  Department Code Mapping
                </label>

                <div className="rounded-lg border border-[#E5E7EB] divide-y divide-[#E5E7EB] overflow-hidden">
                  <div className="grid grid-cols-12 bg-[#FAFAFA] px-3 py-2 text-xs font-medium text-[#3F3F46]">
                    <span className="col-span-4">3-Digit Code</span>
                    <span className="col-span-6">Department Name</span>
                    <span className="col-span-2 text-right">Remove</span>
                  </div>

                  {deptRows.map((row, idx) => (
                    <div
                      key={row.code}
                      className="grid grid-cols-12 items-center gap-2 px-3 py-2 bg-white"
                    >
                      <input
                        type="text"
                        maxLength={3}
                        value={row.code}
                        onChange={(e) =>
                          setDeptRows((prev) =>
                            prev.map((r, i) =>
                              i === idx ? { ...r, code: e.target.value } : r
                            )
                          )
                        }
                        className="bw-input col-span-4 h-8 px-2.5 font-mono text-xs"
                      />
                      <input
                        type="text"
                        value={row.name}
                        onChange={(e) =>
                          setDeptRows((prev) =>
                            prev.map((r, i) =>
                              i === idx
                                ? { ...r, name: e.target.value.toUpperCase() }
                                : r
                            )
                          )
                        }
                        className="bw-input col-span-6 h-8 px-2.5 text-xs uppercase"
                      />
                      <div className="col-span-2 flex justify-end">
                        <button
                          type="button"
                          onClick={() =>
                            setDeptRows((prev) =>
                              prev.filter((_, i) => i !== idx)
                            )
                          }
                          className="rounded p-1 text-[#3F3F46] hover:text-red-600"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}

                  <div className="grid grid-cols-12 items-center gap-2 bg-[#FAFAFA] px-3 py-2.5">
                    <input
                      type="text"
                      maxLength={3}
                      value={newCodeInput}
                      onChange={(e) => setNewCodeInput(e.target.value)}
                      placeholder="Code (105)"
                      className="bw-input col-span-4 h-8 bg-white px-2.5 font-mono text-xs"
                    />
                    <input
                      type="text"
                      value={newDeptNameInput}
                      onChange={(e) => setNewDeptNameInput(e.target.value)}
                      placeholder="Dept (EEE)"
                      className="bw-input col-span-6 h-8 bg-white px-2.5 text-xs uppercase"
                    />
                    <div className="col-span-2 flex justify-end">
                      <button
                        type="button"
                        onClick={handleAddDeptRow}
                        className="btn-white inline-flex h-8 items-center gap-1 px-2.5 text-xs"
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

            {/* Simpler Passed-Out Students Management + Purge */}
            <div className="lg:col-span-5 space-y-4">
              <div className="bw-card p-5 space-y-3">
                <div className="flex items-center gap-2">
                  <Archive className="h-4 w-4 text-[#09090B]" />
                  <h2 className="text-sm font-semibold text-[#09090B]">
                    Passed-Out Students (One-Click Batch Archive)
                  </h2>
                </div>
                <p className="text-xs leading-relaxed text-[#3F3F46]">
                  Archive an entire passed-out batch into{" "}
                  <code className="font-mono text-[#09090B]">
                    GraduatedStudent
                  </code>{" "}
                  in one click, or restore an archived batch if needed.
                </p>

                <div className="space-y-2">
                  {activeBatches.length === 0 ? (
                    <p className="text-xs text-[#3F3F46]">
                      No active batches found.
                    </p>
                  ) : (
                    activeBatches.map((b) => (
                      <div
                        key={b.batchYear}
                        className="flex items-center justify-between rounded-lg border border-[#E5E7EB] bg-[#FAFAFA] px-3 py-2"
                      >
                        <div>
                          <span className="font-mono text-xs font-semibold text-[#09090B]">
                            {b.batchYear} Batch
                          </span>
                          <span className="ml-2 text-xs text-[#3F3F46]">
                            ({b.count} active)
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => requestArchiveBatch(b)}
                          className="btn-white h-8 px-3 text-xs"
                        >
                          Mark Passed Out
                        </button>
                      </div>
                    ))
                  )}
                </div>

                {graduatedBatches.length > 0 && (
                  <div className="pt-2 border-t border-[#E5E7EB] space-y-2">
                    <span className="block text-xs font-medium text-[#3F3F46]">
                      Archived / Passed-Out Batches
                    </span>
                    {graduatedBatches.map((b) => (
                      <div
                        key={b.batchYear}
                        className="flex items-center justify-between rounded-lg border border-[#E5E7EB] bg-white px-3 py-2"
                      >
                        <div>
                          <span className="font-mono text-xs font-medium text-[#09090B]">
                            {b.batchYear} Batch
                          </span>
                          <span className="ml-2 text-xs text-[#3F3F46]">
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

              <div className="bw-card border-red-200 p-5 space-y-3">
                <h2 className="text-sm font-semibold text-red-700">
                  Annual Archive &amp; Purge
                </h2>
                <p className="text-xs leading-relaxed text-[#3F3F46]">
                  Permanently remove late attendance records older than 1 year
                  (365 days). Export your master CSV from Dean View first.
                </p>
                <button
                  type="button"
                  onClick={requestPurgeOldRecords}
                  className="inline-flex h-10 items-center gap-2 rounded-lg border border-red-300 bg-red-50 px-4 text-xs font-medium text-red-700 hover:bg-red-100"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>Purge Records (&gt; 1 Year)</span>
                </button>
              </div>
            </div>
          </div>

          {/* Clear Human-Readable Audit Trail */}
          <div className="bw-card overflow-hidden">
            <div className="border-b border-[#E5E7EB] px-4 py-3">
              <h2 className="text-sm font-semibold text-[#09090B]">
                Audit Trail (Clear Activity Log)
              </h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-[13px]">
                <thead>
                  <tr className="border-b border-[#E5E7EB] bg-[#FAFAFA] text-[#3F3F46]">
                    <th className="px-4 py-2.5 font-medium">Actor</th>
                    <th className="px-4 py-2.5 font-medium">Action</th>
                    <th className="px-4 py-2.5 font-medium">What Happened</th>
                    <th className="px-4 py-2.5 font-medium text-right">Time</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E5E7EB]">
                  {auditLogs.length === 0 ? (
                    <tr>
                      <td
                        colSpan={4}
                        className="px-4 py-6 text-center text-xs text-[#3F3F46]"
                      >
                        No audit events recorded yet.
                      </td>
                    </tr>
                  ) : (
                    auditLogs.map((log) => (
                      <tr key={log.id} className="hover:bg-[#FAFAFA]">
                        <td className="whitespace-nowrap px-4 py-2.5 font-mono font-medium text-[#09090B]">
                          {log.actorUsername}
                        </td>
                        <td className="whitespace-nowrap px-4 py-2.5 font-mono text-xs text-[#3F3F46]">
                          {log.action}
                        </td>
                        <td className="px-4 py-2.5 text-[#09090B]">
                          {log.details?.summary ||
                            `${log.action} on ${log.targetType}${
                              log.targetId ? ` (${log.targetId})` : ""
                            }`}
                        </td>
                        <td className="whitespace-nowrap px-4 py-2.5 text-right font-mono text-[#3F3F46]">
                          {new Date(log.createdAt).toLocaleString()}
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
