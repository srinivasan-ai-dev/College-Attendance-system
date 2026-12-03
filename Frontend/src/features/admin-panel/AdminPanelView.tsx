"use client";

import { useCallback, useEffect, useState } from "react";
import Papa from "papaparse";
import {
  Upload,
  Users,
  Settings,
  Trash2,
  KeyRound,
  Plus,
  CheckCircle2,
  AlertTriangle,
  X,
  ClipboardPaste,
  Archive,
} from "lucide-react";
import {
  DEFAULT_DEPT_MAP,
  parseRegisterNumber,
} from "@backend/shared/auParser";
import type { UserRole } from "@backend/shared/authMiddleware";
import { PasswordInput } from "@/features/shared/PasswordInput";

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
  createdAt: string;
}

interface AdminPanelViewProps {
  initialCollegeName: string;
  initialCutoffTime: string;
  initialDeptMap: Record<string, string>;
  currentUsername: string;
}

type AdminTab = "students" | "users" | "settings";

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

  // Tab 1: Bulk Student Upload & Excel Paste
  const [excelPasteText, setExcelPasteText] = useState("");
  const [parsedRows, setParsedRows] = useState<ParsedStudentRow[]>([]);
  const [dragActive, setDragActive] = useState(false);
  const [importing, setImporting] = useState(false);
  const [studentCount, setStudentCount] = useState<number | null>(null);

  // Tab 2: Users
  const [users, setUsers] = useState<UserRow[]>([]);
  const [newUsername, setNewUsername] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [newRole, setNewRole] = useState<UserRole>("SECURITY");
  const [newDept, setNewDept] = useState("CSE");
  const [creatingUser, setCreatingUser] = useState(false);
  const [resetUserId, setResetUserId] = useState<string | null>(null);
  const [resetPasswordVal, setResetPasswordVal] = useState("");

  // Tab 3: Professional Settings, Department Mapping & Archive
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
  const [savingSettings, setSavingSettings] = useState(false);

  const [archiveBatchYear, setArchiveBatchYear] = useState("2022");
  const [archivingBatch, setArchivingBatch] = useState(false);
  const [purgeModalOpen, setPurgeModalOpen] = useState(false);
  const [purging, setPurging] = useState(false);
  const [auditLogs, setAuditLogs] = useState<AuditLogRow[]>([]);

  const activeDeptMap: Record<string, string> = {};
  for (const row of deptRows) {
    if (row.code.trim() && row.name.trim()) {
      activeDeptMap[row.code.trim()] = row.name.trim().toUpperCase();
    }
  }
  const deptOptions = Array.from(new Set(Object.values(activeDeptMap)));

  const showBanner = (type: "success" | "error", text: string) => {
    setBanner({ type, text });
    setTimeout(() => setBanner(null), 4000);
  };

  const loadPanelData = useCallback(async () => {
    try {
      const [usersRes, cacheRes, logsRes] = await Promise.all([
        fetch("/api/admin/users"),
        fetch("/api/students/cache"),
        fetch("/api/admin/audit-logs"),
      ]);
      if (usersRes.ok) {
        const data = await usersRes.json();
        setUsers(data.users || []);
      }
      if (cacheRes.ok) {
        const cacheData = await cacheRes.json();
        setStudentCount(Object.keys(cacheData.students || {}).length);
      }
      if (logsRes.ok) {
        const logsData = await logsRes.json();
        setAuditLogs(logsData.logs || []);
      }
    } catch {
      // Ignore
    }
  }, []);

  useEffect(() => {
    loadPanelData();
  }, [loadPanelData]);

  // Tab 1: Parse Excel 2-column paste (Name, Reg No)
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

  // Tab 1: CSV drag-and-drop (reg_no,name)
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

  const handleImportStudents = async () => {
    if (parsedRows.length === 0) return;
    setImporting(true);
    try {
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
        `Imported ${data.importedCount ?? parsedRows.length} new students to partitioned DB.`
      );
      setParsedRows([]);
      setExcelPasteText("");
      loadPanelData();
    } finally {
      setImporting(false);
    }
  };

  // Tab 2: Users
  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreatingUser(true);
    try {
      const res = await fetch("/api/admin/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: newUsername.trim(),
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
      loadPanelData();
    } finally {
      setCreatingUser(false);
    }
  };

  const handleResetPassword = async (id: string) => {
    if (!resetPasswordVal.trim()) return;
    const res = await fetch("/api/admin/users", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, password: resetPasswordVal }),
    });
    if (res.ok) {
      showBanner("success", "Password updated.");
      setResetUserId(null);
      setResetPasswordVal("");
      loadPanelData();
    } else {
      const data = await res.json();
      showBanner("error", data.error || "Failed to reset password");
    }
  };

  const handleDeleteUser = async (id: string, username: string) => {
    const res = await fetch(`/api/admin/users?id=${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
    if (res.ok) {
      showBanner("success", `Deleted user "${username}".`);
      loadPanelData();
    } else {
      const data = await res.json();
      showBanner("error", data.error || "Failed to delete user");
    }
  };

  // Tab 3: Department Mapping Builder + Settings
  const handleAddDeptRow = () => {
    const code = newCodeInput.trim();
    const name = newDeptNameInput.trim().toUpperCase();
    if (!/^\d{3}$/.test(code) || !name) {
      showBanner(
        "error",
        "Enter a 3-digit department code (e.g. 104) and department name (e.g. CSE)."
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

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (Object.keys(activeDeptMap).length === 0) {
      showBanner("error", "Add at least one department mapping.");
      return;
    }

    setSavingSettings(true);
    try {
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
      loadPanelData();
    } finally {
      setSavingSettings(false);
    }
  };

  const handleArchiveGraduatedBatch = async () => {
    const batch = parseInt(archiveBatchYear, 10);
    if (Number.isNaN(batch) || batch < 2000 || batch > 2100) {
      showBanner("error", "Enter a valid batch year (e.g. 2022).");
      return;
    }
    setArchivingBatch(true);
    try {
      const res = await fetch("/api/admin/students/archive-batch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ batchYear: batch }),
      });
      const data = await res.json();
      if (res.ok) {
        showBanner(
          "success",
          `Archived ${data.archivedCount ?? 0} students from ${batch} batch into GraduatedStudent.`
        );
        loadPanelData();
      } else {
        showBanner("error", data.error || "Batch archive failed");
      }
    } finally {
      setArchivingBatch(false);
    }
  };

  const handlePurgeOldRecords = async () => {
    setPurging(true);
    try {
      const res = await fetch("/api/admin/settings", { method: "DELETE" });
      const data = await res.json();
      if (res.ok) {
        showBanner(
          "success",
          `Purged ${data.deletedCount ?? 0} records older than 1 year.`
        );
        loadPanelData();
      } else {
        showBanner("error", data.error || "Purge failed");
      }
    } finally {
      setPurging(false);
      setPurgeModalOpen(false);
    }
  };

  return (
    <main className="mx-auto max-w-[1200px] px-4 py-6 sm:px-6 space-y-5">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[#09090B]">
            Super Admin Control Panel
          </h1>
          <p className="mt-0.5 text-xs text-[#71717A]">
            Manage student partitions, staff accounts, and college settings
          </p>
        </div>
        {studentCount !== null && (
          <span className="self-start rounded-full border border-[#E5E7EB] bg-white px-3 py-1 text-xs font-mono text-[#09090B]">
            {studentCount} Active Students
          </span>
        )}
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
      <div className="bw-card grid w-full grid-cols-3 gap-1 p-1 sm:inline-flex sm:w-auto">
        {[
          { id: "students" as const, icon: Upload, label: "Bulk Student Upload" },
          { id: "users" as const, icon: Users, label: "User & Role Management" },
          { id: "settings" as const, icon: Settings, label: "College Settings" },
        ].map(({ id, icon: Icon, label }) => (
          <button
            key={id}
            type="button"
            onClick={() => setActiveTab(id)}
            className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-2 py-2 text-[11px] font-medium transition-all sm:px-4 sm:text-xs ${
              activeTab === id
                ? "bg-[#09090B] text-white"
                : "text-[#71717A] hover:text-[#09090B]"
            }`}
          >
            <Icon className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">{label}</span>
          </button>
        ))}
      </div>

      {/* Tab 1: Bulk Student Upload + Excel 2-Column Copy-Paste */}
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
                  <p className="text-xs text-[#71717A]">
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
                <span className="text-[11px] text-[#71717A]">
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
              <Upload className="mb-3 h-8 w-8 text-[#71717A]" />
              <p className="text-sm font-medium text-[#09090B]">
                Or drag &amp; drop CSV file
              </p>
              <p className="mt-1 text-xs text-[#71717A]">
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
                  <p className="text-xs text-[#71717A]">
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
                    onClick={handleImportStudents}
                    disabled={importing}
                    className="btn-black h-9 px-4 text-xs"
                  >
                    {importing
                      ? "Importing..."
                      : `Import ${parsedRows.length} to Database`}
                  </button>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-[#E5E7EB] bg-[#FAFAFA] text-[#71717A]">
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
            onSubmit={handleCreateUser}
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
                <option value="DEAN">DEAN (College-Wide View)</option>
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

            <button
              type="submit"
              disabled={creatingUser}
              className="btn-black h-10 w-full text-xs"
            >
              {creatingUser ? "Creating..." : "Create User"}
            </button>
          </form>

          <div className="bw-card lg:col-span-8 overflow-hidden">
            <div className="border-b border-[#E5E7EB] px-4 py-3.5">
              <h2 className="text-sm font-semibold text-[#09090B]">
                Existing Accounts ({users.length})
              </h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-[#E5E7EB] bg-[#FAFAFA] text-[#71717A]">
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
                        <span className="rounded-md border border-[#E5E7EB] bg-[#FAFAFA] px-2 py-0.5 text-[11px] font-medium">
                          {u.role}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-[#71717A]">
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
                              onClick={() => handleResetPassword(u.id)}
                              className="btn-black h-8 px-2.5 text-[11px]"
                            >
                              Save
                            </button>
                            <button
                              type="button"
                              onClick={() => setResetUserId(null)}
                              className="h-8 px-1 text-[#71717A]"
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
                              className="inline-flex items-center gap-1 text-[#71717A] hover:text-[#09090B]"
                            >
                              <KeyRound className="h-3.5 w-3.5" />
                              <span>Reset</span>
                            </button>
                            {u.username !== currentUsername && (
                              <button
                                type="button"
                                onClick={() =>
                                  handleDeleteUser(u.id, u.username)
                                }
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

      {/* Tab 3: Professional College Settings (No JSON) & Archives */}
      {activeTab === "settings" && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
            <form
              onSubmit={handleSaveSettings}
              className="bw-card lg:col-span-7 p-5 space-y-5"
            >
              <div>
                <h2 className="text-sm font-semibold text-[#09090B]">
                  College Configuration
                </h2>
                <p className="mt-0.5 text-xs text-[#71717A]">
                  General campus settings and Register No department codes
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

              {/* Interactive Department Mapping Editor */}
              <div className="space-y-2.5">
                <label className="block text-xs font-medium text-[#09090B]">
                  Department Code Mapping
                </label>

                <div className="rounded-lg border border-[#E5E7EB] divide-y divide-[#E5E7EB] overflow-hidden">
                  <div className="grid grid-cols-12 bg-[#FAFAFA] px-3 py-2 text-[11px] font-medium text-[#71717A]">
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
                          className="rounded p-1 text-[#71717A] hover:text-red-600"
                          title="Remove department"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}

                  {/* Add new row */}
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

              <button
                type="submit"
                disabled={savingSettings}
                className="btn-black h-10 px-5 text-xs"
              >
                {savingSettings ? "Saving..." : "Save Settings"}
              </button>
            </form>

            <div className="lg:col-span-5 space-y-4">
              {/* Graduated Batch Archive */}
              <div className="bw-card p-5 space-y-3">
                <div className="flex items-center gap-2">
                  <Archive className="h-4 w-4 text-[#09090B]" />
                  <h2 className="text-sm font-semibold text-[#09090B]">
                    Archive Graduated Batch
                  </h2>
                </div>
                <p className="text-xs leading-relaxed text-[#71717A]">
                  Move a graduated batch from the active partitioned{" "}
                  <code className="font-mono text-[#09090B]">Student</code>{" "}
                  tables into{" "}
                  <code className="font-mono text-[#09090B]">
                    GraduatedStudent
                  </code>
                  .
                </p>
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    min={2010}
                    max={2099}
                    value={archiveBatchYear}
                    onChange={(e) => setArchiveBatchYear(e.target.value)}
                    className="bw-input h-10 w-28 px-3 font-mono text-xs"
                  />
                  <button
                    type="button"
                    onClick={handleArchiveGraduatedBatch}
                    disabled={archivingBatch}
                    className="btn-white h-10 px-4 text-xs"
                  >
                    {archivingBatch ? "Archiving..." : "Archive Batch"}
                  </button>
                </div>
              </div>

              {/* Annual Purge */}
              <div className="bw-card border-red-200 p-5 space-y-3">
                <h2 className="text-sm font-semibold text-red-700">
                  Annual Archive &amp; Purge
                </h2>
                <p className="text-xs leading-relaxed text-[#71717A]">
                  Permanently remove late attendance records older than 1 year
                  (365 days). Export your master CSV from Dean View first.
                </p>
                <button
                  type="button"
                  onClick={() => setPurgeModalOpen(true)}
                  className="inline-flex h-10 items-center gap-2 rounded-lg border border-red-300 bg-red-50 px-4 text-xs font-medium text-red-700 hover:bg-red-100"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>Purge Records (&gt; 1 Year)</span>
                </button>
              </div>
            </div>
          </div>

          {/* Audit Logs */}
          <div className="bw-card overflow-hidden">
            <div className="border-b border-[#E5E7EB] px-4 py-3">
              <h2 className="text-sm font-semibold text-[#09090B]">
                Recent Audit Trail
              </h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-[#E5E7EB] bg-[#FAFAFA] text-[#71717A]">
                    <th className="px-4 py-2.5 font-medium">Actor</th>
                    <th className="px-4 py-2.5 font-medium">Action</th>
                    <th className="px-4 py-2.5 font-medium">Target</th>
                    <th className="px-4 py-2.5 font-medium text-right">Time</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E5E7EB]">
                  {auditLogs.length === 0 ? (
                    <tr>
                      <td
                        colSpan={4}
                        className="px-4 py-6 text-center text-xs text-[#71717A]"
                      >
                        No audit events recorded yet.
                      </td>
                    </tr>
                  ) : (
                    auditLogs.map((log) => (
                      <tr key={log.id}>
                        <td className="px-4 py-2.5 font-mono font-medium">
                          {log.actorUsername}
                        </td>
                        <td className="px-4 py-2.5 font-mono text-[#09090B]">
                          {log.action}
                        </td>
                        <td className="px-4 py-2.5 text-[#71717A]">
                          {log.targetType}
                          {log.targetId ? ` (${log.targetId})` : ""}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono text-[#71717A]">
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

      {purgeModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm p-4">
          <div className="bw-card w-full max-w-sm p-5 space-y-4 shadow-lg">
            <h3 className="text-sm font-semibold text-[#09090B]">
              Confirm Annual Purge
            </h3>
            <p className="text-xs text-[#71717A]">
              This will permanently delete all{" "}
              <code className="font-mono text-[#09090B]">LateEntry</code>{" "}
              records older than 365 days. This action cannot be undone.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPurgeModalOpen(false)}
                className="btn-white h-9 px-3 text-xs"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handlePurgeOldRecords}
                disabled={purging}
                className="h-9 rounded-lg bg-red-600 px-3 text-xs font-medium text-white hover:bg-red-700 disabled:opacity-50"
              >
                {purging ? "Purging..." : "Yes, Purge"}
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
