"use client";

import { useCallback, useEffect, useState } from "react";
import {
  Building2,
  Plus,
  Search,
  CheckCircle2,
  AlertTriangle,
  Copy,
  Power,
  KeyRound,
  Pencil,
  Trash2,
  Users,
  GraduationCap,
  Activity,
  RefreshCw,
  ShieldAlert,
  X,
} from "lucide-react";
import { ConfirmModal } from "@/features/shared/ConfirmModal";
import { PasswordInput } from "@/features/shared/PasswordInput";

interface TenantRow {
  id: string;
  slug: string;
  name: string;
  cutoffTime: string;
  plan: string;
  maxStudents: number;
  maxUsers: number;
  isActive: boolean;
  isExpired: boolean;
  expiresAt: string | null;
  createdAt: string;
  counts: {
    users: number;
    students: number;
    graduatedStudents: number;
    totalEntries: number;
    todayEntries: number;
  };
}

interface PlatformSummary {
  totalTenants: number;
  activeTenants: number;
  totalStudents: number;
  totalUsers: number;
  todayScans: number;
  totalScans: number;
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

interface TenantAdminRow {
  id: string;
  username: string;
  role: string;
  createdAt: string;
}

const PLAN_PRESETS: Record<
  string,
  { maxStudents: number; maxUsers: number }
> = {
  FREE: { maxStudents: 500, maxUsers: 10 },
  STANDARD: { maxStudents: 10000, maxUsers: 50 },
  ENTERPRISE: { maxStudents: 50000, maxUsers: 250 },
};

function slugifyName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 30);
}

export function CeoPanelView({ currentUsername }: { currentUsername: string }) {
  const [summary, setSummary] = useState<PlatformSummary>({
    totalTenants: 0,
    activeTenants: 0,
    totalStudents: 0,
    totalUsers: 0,
    todayScans: 0,
    totalScans: 0,
  });
  const [tenants, setTenants] = useState<TenantRow[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [activeTab, setActiveTab] = useState<"tenants" | "onboard" | "audit">(
    "tenants"
  );
  const [banner, setBanner] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  // Confirm Modal state
  const [confirmState, setConfirmState] = useState<{
    title: string;
    description: string;
    confirmLabel: string;
    destructive?: boolean;
    onConfirm: () => Promise<void>;
  } | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  // Create Tenant Form
  const [newName, setNewName] = useState("");
  const [newSlug, setNewSlug] = useState("");
  const [slugTouched, setSlugTouched] = useState(false);
  const [newCutoff, setNewCutoff] = useState("09:00");
  const [newPlan, setNewPlan] = useState("STANDARD");
  const [newMaxStudents, setNewMaxStudents] = useState(10000);
  const [newMaxUsers, setNewMaxUsers] = useState(50);
  const [newExpiresAt, setNewExpiresAt] = useState("");
  const [newAdminUsername, setNewAdminUsername] = useState("admin");
  const [newAdminPassword, setNewAdminPassword] = useState("");

  // Edit Tenant Modal
  const [editingTenant, setEditingTenant] = useState<TenantRow | null>(null);
  const [editName, setEditName] = useState("");
  const [editPlan, setEditPlan] = useState("STANDARD");
  const [editMaxStudents, setEditMaxStudents] = useState(10000);
  const [editMaxUsers, setEditMaxUsers] = useState(50);
  const [editCutoff, setEditCutoff] = useState("09:00");
  const [editExpiresAt, setEditExpiresAt] = useState("");

  // Support Password Reset Modal
  const [resetTenant, setResetTenant] = useState<TenantRow | null>(null);
  const [tenantAdmins, setTenantAdmins] = useState<TenantAdminRow[]>([]);
  const [selectedAdminId, setSelectedAdminId] = useState("");
  const [resetNewPassword, setResetNewPassword] = useState("");
  const [loadingAdmins, setLoadingAdmins] = useState(false);

  // Delete Tenant Modal (explicit slug confirmation)
  const [deletingTenant, setDeletingTenant] = useState<TenantRow | null>(null);
  const [deleteConfirmSlug, setDeleteConfirmSlug] = useState("");
  const [deletingBusy, setDeletingBusy] = useState(false);

  const showBanner = (type: "success" | "error", text: string) => {
    setBanner({ type, text });
    setTimeout(() => setBanner(null), 4500);
  };

  const loadOverview = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await fetch("/api/ceo/overview", { cache: "no-store" });
      if (res.ok) {
        const data = await res.json();
        setSummary(data.summary);
        setTenants(data.tenants || []);
        setAuditLogs(data.auditLogs || []);
      }
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadOverview(false);
  }, [loadOverview]);

  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === "visible") {
        loadOverview(true);
      }
    };
    const interval = setInterval(refresh, 10000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [loadOverview]);

  const handlePlanChange = (plan: string) => {
    setNewPlan(plan);
    const preset = PLAN_PRESETS[plan];
    if (preset) {
      setNewMaxStudents(preset.maxStudents);
      setNewMaxUsers(preset.maxUsers);
    }
  };

  const requestCreateTenant = (e: React.FormEvent) => {
    e.preventDefault();
    const slug = newSlug.trim().toLowerCase();
    const name = newName.trim();
    if (!slug || !name || !newAdminUsername.trim() || newAdminPassword.length < 6) {
      showBanner(
        "error",
        "Complete all required college & initial Super Admin fields (min 6-char password)."
      );
      return;
    }

    setConfirmState({
      title: "Onboard New College Workspace",
      description: `Provision isolated workspace for "${name}" (code: ${slug}) on ${newPlan} plan (${newMaxStudents} max students, ${newMaxUsers} max users) with Super Admin "${newAdminUsername.trim()}"?`,
      confirmLabel: "Create College Workspace",
      onConfirm: async () => {
        const res = await fetch("/api/ceo/tenants", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name,
            slug,
            cutoffTime: newCutoff,
            plan: newPlan,
            maxStudents: Number(newMaxStudents),
            maxUsers: Number(newMaxUsers),
            expiresAt: newExpiresAt ? newExpiresAt : null,
            adminUsername: newAdminUsername.trim(),
            adminPassword: newAdminPassword,
          }),
        });
        const data = await res.json();
        if (!res.ok) {
          showBanner("error", data.error || "Failed to provision college");
          return;
        }
        showBanner(
          "success",
          `Onboarded "${data.tenant.name}" (Code: ${data.tenant.slug}).`
        );
        setNewName("");
        setNewSlug("");
        setSlugTouched(false);
        setNewAdminPassword("");
        setNewExpiresAt("");
        setActiveTab("tenants");
        await loadOverview(true);
      },
    });
  };

  const requestToggleActive = (t: TenantRow) => {
    const nextActive = !t.isActive;
    setConfirmState({
      title: nextActive ? "Activate College Workspace" : "Suspend College Workspace",
      description: nextActive
        ? `Restore access for "${t.name}" (${t.slug})? Staff, Dean, Security scanners, and Admin logins will immediately resume.`
        : `Suspend access for "${t.name}" (${t.slug})? All users in this college will be blocked from signing in or syncing scans immediately.`,
      confirmLabel: nextActive ? "Activate College" : "Suspend College",
      destructive: !nextActive,
      onConfirm: async () => {
        const res = await fetch("/api/ceo/tenants", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ tenantId: t.id, isActive: nextActive }),
        });
        const data = await res.json();
        if (!res.ok) {
          showBanner("error", data.error || "Failed to update college status");
          return;
        }
        showBanner(
          "success",
          `${nextActive ? "Activated" : "Suspended"} "${t.name}" (${t.slug}).`
        );
        await loadOverview(true);
      },
    });
  };

  const openEditModal = (t: TenantRow) => {
    setEditingTenant(t);
    setEditName(t.name);
    setEditPlan(t.plan);
    setEditMaxStudents(t.maxStudents);
    setEditMaxUsers(t.maxUsers);
    setEditCutoff(t.cutoffTime);
    setEditExpiresAt(t.expiresAt ? t.expiresAt.slice(0, 10) : "");
  };

  const requestSaveEditTenant = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingTenant) return;
    const target = editingTenant;
    setEditingTenant(null);

    setConfirmState({
      title: "Update College Plan & Quotas",
      description: `Apply updated plan (${editPlan}), student quota (${editMaxStudents}), user quota (${editMaxUsers}), and settings to "${target.name}" (${target.slug})?`,
      confirmLabel: "Save Changes",
      onConfirm: async () => {
        const res = await fetch("/api/ceo/tenants", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            tenantId: target.id,
            name: editName.trim(),
            plan: editPlan,
            maxStudents: Number(editMaxStudents),
            maxUsers: Number(editMaxUsers),
            cutoffTime: editCutoff,
            expiresAt: editExpiresAt ? editExpiresAt : null,
          }),
        });
        const data = await res.json();
        if (!res.ok) {
          showBanner("error", data.error || "Update failed");
          return;
        }
        showBanner("success", `Updated "${target.name}" (${target.slug}).`);
        await loadOverview(true);
      },
    });
  };

  const openSupportResetModal = async (t: TenantRow) => {
    setResetTenant(t);
    setResetNewPassword("");
    setTenantAdmins([]);
    setSelectedAdminId("");
    setLoadingAdmins(true);
    try {
      const res = await fetch(
        `/api/ceo/tenants/admins?tenantId=${encodeURIComponent(t.id)}`,
        { cache: "no-store" }
      );
      if (res.ok) {
        const data = await res.json();
        const admins: TenantAdminRow[] = data.admins || [];
        setTenantAdmins(admins);
        if (admins.length > 0) setSelectedAdminId(admins[0].id);
      }
    } finally {
      setLoadingAdmins(false);
    }
  };

  const requestResetAdminPassword = (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetTenant || !selectedAdminId || resetNewPassword.length < 6) {
      showBanner("error", "Select an Admin/Dean account and enter min 6-char password.");
      return;
    }
    const t = resetTenant;
    const targetUser = tenantAdmins.find((a) => a.id === selectedAdminId);
    const pwd = resetNewPassword;
    setResetTenant(null);

    setConfirmState({
      title: "Confirm Emergency Password Reset",
      description: `Reset password for ${targetUser?.role || "Admin"} "${
        targetUser?.username || ""
      }" at "${t.name}" (${t.slug})? This event is recorded in both Platform and College Audit Logs.`,
      confirmLabel: "Reset Password",
      destructive: true,
      onConfirm: async () => {
        const res = await fetch("/api/ceo/tenants/admins", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            tenantId: t.id,
            userId: selectedAdminId,
            password: pwd,
          }),
        });
        const data = await res.json();
        if (!res.ok) {
          showBanner("error", data.error || "Password reset failed");
          return;
        }
        showBanner(
          "success",
          `Password reset for "${targetUser?.username}" (${t.slug}).`
        );
        await loadOverview(true);
      },
    });
  };

  const handleConfirmDeleteTenant = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deletingTenant) return;
    setDeletingBusy(true);
    try {
      const res = await fetch("/api/ceo/tenants", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tenantId: deletingTenant.id,
          confirmSlug: deleteConfirmSlug.trim().toLowerCase(),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        showBanner("error", data.error || "Delete failed");
        return;
      }
      showBanner(
        "success",
        `Permanently deleted "${deletingTenant.name}" (${deletingTenant.slug}).`
      );
      setDeletingTenant(null);
      setDeleteConfirmSlug("");
      await loadOverview(true);
    } finally {
      setDeletingBusy(false);
    }
  };

  const filteredTenants = tenants.filter((t) => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      t.name.toLowerCase().includes(q) ||
      t.slug.toLowerCase().includes(q) ||
      t.plan.toLowerCase().includes(q)
    );
  });

  return (
    <main className="mx-auto max-w-[1200px] px-4 py-6 sm:px-6 space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[#09090B]">
            Platform CEO Control Center
          </h1>
          <p className="mt-0.5 text-xs text-[#3F3F46]">
            Multi-tenant college onboarding, quotas, suspension controls &amp;
            platform audit · Signed in as{" "}
            <span className="font-mono font-medium text-[#09090B]">
              {currentUsername}
            </span>
          </p>
        </div>

        <button
          type="button"
          onClick={() => loadOverview(false)}
          className="btn-white self-start inline-flex h-9 items-center gap-1.5 px-3 text-xs"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          <span>Refresh</span>
        </button>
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

      {/* Platform KPIs */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="bw-card p-4">
          <div className="flex items-center justify-between text-xs text-[#3F3F46]">
            <span>Colleges</span>
            <Building2 className="h-4 w-4 text-[#3F3F46]" />
          </div>
          <p className="mt-2 font-mono text-2xl font-semibold text-[#09090B]">
            {summary.activeTenants}
            <span className="text-sm font-normal text-[#3F3F46]">
              {" "}
              / {summary.totalTenants}
            </span>
          </p>
          <p className="mt-0.5 text-xs text-[#3F3F46]">Active workspaces</p>
        </div>

        <div className="bw-card p-4">
          <div className="flex items-center justify-between text-xs text-[#3F3F46]">
            <span>Total Students</span>
            <GraduationCap className="h-4 w-4 text-[#3F3F46]" />
          </div>
          <p className="mt-2 font-mono text-2xl font-semibold text-[#09090B]">
            {summary.totalStudents.toLocaleString()}
          </p>
          <p className="mt-0.5 text-xs text-[#3F3F46]">Across all tenants</p>
        </div>

        <div className="bw-card p-4">
          <div className="flex items-center justify-between text-xs text-[#3F3F46]">
            <span>Platform Users</span>
            <Users className="h-4 w-4 text-[#3F3F46]" />
          </div>
          <p className="mt-2 font-mono text-2xl font-semibold text-[#09090B]">
            {summary.totalUsers}
          </p>
          <p className="mt-0.5 text-xs text-[#3F3F46]">Admins, Staff &amp; Guards</p>
        </div>

        <div className="bw-card p-4">
          <div className="flex items-center justify-between text-xs text-[#3F3F46]">
            <span>Scans Today</span>
            <Activity className="h-4 w-4 text-[#3F3F46]" />
          </div>
          <p className="mt-2 font-mono text-2xl font-semibold text-[#09090B]">
            {summary.todayScans}
          </p>
          <p className="mt-0.5 text-xs text-[#3F3F46]">
            {summary.totalScans.toLocaleString()} all-time
          </p>
        </div>
      </div>

      {/* Navigation Tabs */}
      <div className="bw-card inline-flex flex-wrap gap-1 p-1">
        {[
          {
            id: "tenants" as const,
            icon: Building2,
            label: `Colleges (${tenants.length})`,
          },
          {
            id: "onboard" as const,
            icon: Plus,
            label: "Onboard College",
          },
          {
            id: "audit" as const,
            icon: ShieldAlert,
            label: "Platform Audit Log",
          },
        ].map(({ id, icon: Icon, label }) => (
          <button
            key={id}
            type="button"
            onClick={() => setActiveTab(id)}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium transition-all ${
              activeTab === id
                ? "bg-[#09090B] text-white"
                : "text-[#3F3F46] hover:text-[#09090B]"
            }`}
          >
            <Icon className="h-3.5 w-3.5" />
            <span>{label}</span>
          </button>
        ))}
      </div>

      {/* Tab 1: Colleges List */}
      {activeTab === "tenants" && (
        <div className="bw-card overflow-hidden">
          <div className="flex flex-col gap-3 border-b border-[#E5E7EB] px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="text-sm font-semibold text-[#09090B]">
                Registered Colleges (Privacy-Isolated)
              </h2>
              <p className="text-xs text-[#3F3F46]">
                Aggregate counts &amp; lifecycle management only — student PII
                stays isolated inside each campus
              </p>
            </div>
            <div className="relative w-full sm:w-64">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#3F3F46]" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search college or slug..."
                className="bw-input h-9 w-full pl-8 pr-3 text-xs"
              />
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-[13px]">
              <thead>
                <tr className="border-b border-[#E5E7EB] bg-[#FAFAFA] text-[#3F3F46]">
                  <th className="px-4 py-3 font-medium">College &amp; Code</th>
                  <th className="px-4 py-3 font-medium">Plan &amp; Quotas</th>
                  <th className="px-4 py-3 font-medium">Activity</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                  <th className="px-4 py-3 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E5E7EB]">
                {loading ? (
                  <tr>
                    <td
                      colSpan={5}
                      className="px-4 py-10 text-center text-xs text-[#3F3F46]"
                    >
                      Loading colleges...
                    </td>
                  </tr>
                ) : filteredTenants.length === 0 ? (
                  <tr>
                    <td
                      colSpan={5}
                      className="px-4 py-10 text-center text-xs text-[#3F3F46]"
                    >
                      No colleges match your filter.
                    </td>
                  </tr>
                ) : (
                  filteredTenants.map((t) => {
                    const statusLabel = !t.isActive
                      ? "Suspended"
                      : t.isExpired
                      ? "Expired"
                      : "Active";
                    return (
                      <tr key={t.id} className="hover:bg-[#FAFAFA]">
                        <td className="px-4 py-3">
                          <div className="font-semibold text-[#09090B]">
                            {t.name}
                          </div>
                          <div className="mt-1 flex items-center gap-2">
                            <code className="rounded border border-[#E5E7EB] bg-[#FAFAFA] px-1.5 py-0.5 font-mono text-xs text-[#09090B]">
                              {t.slug}
                            </code>
                            <button
                              type="button"
                              onClick={() => {
                                const url = `${window.location.origin}/login?college=${encodeURIComponent(
                                  t.slug
                                )}`;
                                navigator.clipboard?.writeText(url).catch(() => {});
                                showBanner(
                                  "success",
                                  `Copied login URL for ${t.slug}`
                                );
                              }}
                              className="inline-flex items-center gap-1 text-xs text-[#3F3F46] hover:text-[#09090B]"
                              title="Copy college login URL"
                            >
                              <Copy className="h-3 w-3" />
                              <span>Copy URL</span>
                            </button>
                          </div>
                        </td>

                        <td className="px-4 py-3">
                          <span className="rounded-md border border-[#E5E7EB] bg-[#FAFAFA] px-2 py-0.5 font-mono text-xs font-medium text-[#09090B]">
                            {t.plan}
                          </span>
                          <div className="mt-1 font-mono text-xs text-[#3F3F46]">
                            {t.counts.students.toLocaleString()} /{" "}
                            {t.maxStudents.toLocaleString()} students
                          </div>
                          <div className="font-mono text-xs text-[#3F3F46]">
                            {t.counts.users} / {t.maxUsers} users
                          </div>
                        </td>

                        <td className="px-4 py-3 font-mono text-xs text-[#09090B]">
                          <div>{t.counts.todayEntries} today</div>
                          <div className="text-[#3F3F46]">
                            {t.counts.totalEntries} total scans
                          </div>
                          {t.expiresAt && (
                            <div className="text-[#3F3F46]">
                              Exp: {t.expiresAt.slice(0, 10)}
                            </div>
                          )}
                        </td>

                        <td className="px-4 py-3">
                          <span
                            className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium ${
                              statusLabel === "Active"
                                ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                                : "border-red-200 bg-red-50 text-red-800"
                            }`}
                          >
                            {statusLabel}
                          </span>
                        </td>

                        <td className="whitespace-nowrap px-4 py-3 text-right">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => openEditModal(t)}
                              className="btn-white inline-flex h-8 items-center gap-1 px-2.5 text-xs"
                              title="Edit plan & quotas"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                              <span className="hidden lg:inline">Edit</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => openSupportResetModal(t)}
                              className="btn-white inline-flex h-8 items-center gap-1 px-2.5 text-xs"
                              title="Reset College Admin / Dean password"
                            >
                              <KeyRound className="h-3.5 w-3.5" />
                              <span className="hidden lg:inline">Support</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => requestToggleActive(t)}
                              className={`inline-flex h-8 items-center gap-1 rounded-lg border px-2.5 text-xs font-medium transition-colors ${
                                t.isActive
                                  ? "border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100"
                                  : "border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100"
                              }`}
                              title={t.isActive ? "Suspend college" : "Activate college"}
                            >
                              <Power className="h-3.5 w-3.5" />
                              <span className="hidden sm:inline">
                                {t.isActive ? "Suspend" : "Activate"}
                              </span>
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setDeletingTenant(t);
                                setDeleteConfirmSlug("");
                              }}
                              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-red-200 bg-red-50 text-red-600 hover:bg-red-100"
                              title="Delete college workspace"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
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

      {/* Tab 2: Onboard College */}
      {activeTab === "onboard" && (
        <form
          onSubmit={requestCreateTenant}
          className="bw-card max-w-2xl p-6 space-y-5"
        >
          <div>
            <h2 className="text-sm font-semibold text-[#09090B]">
              Provision New College Workspace
            </h2>
            <p className="mt-0.5 text-xs text-[#3F3F46]">
              Creates an isolated tenant row, default AU department mappings,
              and its initial College Super Admin account
            </p>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-[#09090B]">
                College Name *
              </label>
              <input
                type="text"
                required
                value={newName}
                onChange={(e) => {
                  const val = e.target.value;
                  setNewName(val);
                  if (!slugTouched) setNewSlug(slugifyName(val));
                }}
                placeholder="e.g. PSG College of Technology"
                className="bw-input h-10 w-full px-3 text-xs"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-[#09090B]">
                College Code / Slug *
              </label>
              <input
                type="text"
                required
                value={newSlug}
                onChange={(e) => {
                  setSlugTouched(true);
                  setNewSlug(e.target.value.toLowerCase());
                }}
                placeholder="e.g. psg-tech"
                className="bw-input h-10 w-full px-3 font-mono text-xs"
              />
              {newSlug && (
                <p className="mt-1 font-mono text-xs text-[#3F3F46]">
                  URL: /login?college={newSlug.trim().toLowerCase()}
                </p>
              )}
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-[#09090B]">
                Subscription Plan
              </label>
              <select
                value={newPlan}
                onChange={(e) => handlePlanChange(e.target.value)}
                className="bw-input h-10 w-full px-3 text-xs"
              >
                <option value="FREE">FREE (500 students / 10 users)</option>
                <option value="STANDARD">
                  STANDARD (10,000 students / 50 users)
                </option>
                <option value="ENTERPRISE">
                  ENTERPRISE (50,000 students / 250 users)
                </option>
              </select>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-[#09090B]">
                Default Morning Cutoff (IST)
              </label>
              <input
                type="time"
                required
                value={newCutoff}
                onChange={(e) => setNewCutoff(e.target.value)}
                className="bw-input h-10 w-full px-3 font-mono text-xs"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-[#09090B]">
                Max Active Students Quota
              </label>
              <input
                type="number"
                min={10}
                required
                value={newMaxStudents}
                onChange={(e) => setNewMaxStudents(Number(e.target.value))}
                className="bw-input h-10 w-full px-3 font-mono text-xs"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-[#09090B]">
                Max Staff/Scanner Users Quota
              </label>
              <input
                type="number"
                min={2}
                required
                value={newMaxUsers}
                onChange={(e) => setNewMaxUsers(Number(e.target.value))}
                className="bw-input h-10 w-full px-3 font-mono text-xs"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="mb-1 block text-xs font-medium text-[#09090B]">
                Subscription Expiry Date (Optional)
              </label>
              <input
                type="date"
                value={newExpiresAt}
                onChange={(e) => setNewExpiresAt(e.target.value)}
                className="bw-input h-10 w-full px-3 font-mono text-xs sm:w-64"
              />
            </div>
          </div>

          <div className="border-t border-[#E5E7EB] pt-4 space-y-3">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[#3F3F46]">
              Initial College Super Admin Credentials
            </h3>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-[#09090B]">
                  Admin Username *
                </label>
                <input
                  type="text"
                  required
                  value={newAdminUsername}
                  onChange={(e) => setNewAdminUsername(e.target.value)}
                  placeholder="admin"
                  className="bw-input h-10 w-full px-3 font-mono text-xs"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-[#09090B]">
                  Admin Password *
                </label>
                <PasswordInput
                  required
                  minLength={6}
                  value={newAdminPassword}
                  onChange={setNewAdminPassword}
                  placeholder="Minimum 6 characters"
                />
              </div>
            </div>
          </div>

          <button type="submit" className="btn-black h-10 px-5 text-xs">
            Onboard College
          </button>
        </form>
      )}

      {/* Tab 3: Platform Audit Log */}
      {activeTab === "audit" && (
        <div className="bw-card overflow-hidden">
          <div className="border-b border-[#E5E7EB] px-4 py-3.5">
            <h2 className="text-sm font-semibold text-[#09090B]">
              Platform CEO Audit Log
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
                      className="px-4 py-8 text-center text-xs text-[#3F3F46]"
                    >
                      No platform audit events recorded yet.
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
                          `${log.action} (${log.targetId || log.targetType})`}
                      </td>
                      <td className="whitespace-nowrap px-4 py-2.5 text-right font-mono text-xs text-[#3F3F46]">
                        {new Date(log.createdAt).toLocaleString()}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Edit Plan & Quotas Modal */}
      {editingTenant && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-xs">
          <div className="bw-card w-full max-w-md p-6">
            <div className="mb-4 flex items-center justify-between">
              <h3 className="text-base font-semibold text-[#09090B]">
                Edit {editingTenant.slug}
              </h3>
              <button
                type="button"
                onClick={() => setEditingTenant(null)}
                className="rounded-md p-1 text-[#3F3F46] hover:bg-[#FAFAFA]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={requestSaveEditTenant} className="space-y-3">
              <div>
                <label className="mb-1 block text-xs font-medium">
                  College Name
                </label>
                <input
                  type="text"
                  required
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  className="bw-input h-10 w-full px-3 text-xs"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-xs font-medium">Plan</label>
                  <select
                    value={editPlan}
                    onChange={(e) => setEditPlan(e.target.value)}
                    className="bw-input h-10 w-full px-3 text-xs"
                  >
                    <option value="FREE">FREE</option>
                    <option value="STANDARD">STANDARD</option>
                    <option value="ENTERPRISE">ENTERPRISE</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium">
                    Cutoff (IST)
                  </label>
                  <input
                    type="time"
                    value={editCutoff}
                    onChange={(e) => setEditCutoff(e.target.value)}
                    className="bw-input h-10 w-full px-3 font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium">
                    Max Students
                  </label>
                  <input
                    type="number"
                    min={10}
                    value={editMaxStudents}
                    onChange={(e) => setEditMaxStudents(Number(e.target.value))}
                    className="bw-input h-10 w-full px-3 font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium">
                    Max Users
                  </label>
                  <input
                    type="number"
                    min={2}
                    value={editMaxUsers}
                    onChange={(e) => setEditMaxUsers(Number(e.target.value))}
                    className="bw-input h-10 w-full px-3 font-mono text-xs"
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium">
                  Subscription Expiry (blank = no expiry)
                </label>
                <input
                  type="date"
                  value={editExpiresAt}
                  onChange={(e) => setEditExpiresAt(e.target.value)}
                  className="bw-input h-10 w-full px-3 font-mono text-xs"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditingTenant(null)}
                  className="btn-white h-9 px-4 text-xs"
                >
                  Cancel
                </button>
                <button type="submit" className="btn-black h-9 px-4 text-xs">
                  Save Changes
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Support: Reset College Admin Password Modal */}
      {resetTenant && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-xs">
          <div className="bw-card w-full max-w-md p-6">
            <div className="mb-4 flex items-center justify-between">
              <h3 className="text-base font-semibold text-[#09090B]">
                Support Reset · {resetTenant.slug}
              </h3>
              <button
                type="button"
                onClick={() => setResetTenant(null)}
                className="rounded-md p-1 text-[#3F3F46] hover:bg-[#FAFAFA]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            {loadingAdmins ? (
              <p className="py-4 text-xs text-[#3F3F46]">
                Loading college admin &amp; dean accounts...
              </p>
            ) : tenantAdmins.length === 0 ? (
              <p className="py-4 text-xs text-[#3F3F46]">
                No Super Admin or Dean accounts found for this college.
              </p>
            ) : (
              <form onSubmit={requestResetAdminPassword} className="space-y-3">
                <div>
                  <label className="mb-1 block text-xs font-medium">
                    Select Admin / Dean Account
                  </label>
                  <select
                    value={selectedAdminId}
                    onChange={(e) => setSelectedAdminId(e.target.value)}
                    className="bw-input h-10 w-full px-3 font-mono text-xs"
                  >
                    {tenantAdmins.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.username} ({a.role})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium">
                    New Password (min 6 chars)
                  </label>
                  <PasswordInput
                    required
                    minLength={6}
                    value={resetNewPassword}
                    onChange={setResetNewPassword}
                    placeholder="Enter temporary password"
                  />
                </div>
                <div className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setResetTenant(null)}
                    className="btn-white h-9 px-4 text-xs"
                  >
                    Cancel
                  </button>
                  <button type="submit" className="btn-black h-9 px-4 text-xs">
                    Reset Password
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      {/* Delete Tenant Confirmation Modal (type slug to confirm) */}
      {deletingTenant && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-xs">
          <div className="bw-card border-red-200 w-full max-w-md p-6">
            <div className="mb-3 flex items-center justify-between">
              <h3 className="text-base font-semibold text-red-700">
                Delete College Permanently
              </h3>
              <button
                type="button"
                onClick={() => setDeletingTenant(null)}
                className="rounded-md p-1 text-[#3F3F46] hover:bg-[#FAFAFA]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="text-xs leading-relaxed text-[#3F3F46]">
              This will permanently wipe{" "}
              <strong className="text-[#09090B]">{deletingTenant.name}</strong>{" "}
              along with all {deletingTenant.counts.students} students,{" "}
              {deletingTenant.counts.users} users, and{" "}
              {deletingTenant.counts.totalEntries} late entries.
            </p>
            <form onSubmit={handleConfirmDeleteTenant} className="mt-4 space-y-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-[#09090B]">
                  Type{" "}
                  <code className="font-mono font-semibold text-red-700">
                    {deletingTenant.slug}
                  </code>{" "}
                  to confirm:
                </label>
                <input
                  type="text"
                  required
                  value={deleteConfirmSlug}
                  onChange={(e) => setDeleteConfirmSlug(e.target.value)}
                  placeholder={deletingTenant.slug}
                  className="bw-input h-10 w-full px-3 font-mono text-xs"
                />
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setDeletingTenant(null)}
                  className="btn-white h-9 px-4 text-xs"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={
                    deletingBusy ||
                    deleteConfirmSlug.trim().toLowerCase() !==
                      deletingTenant.slug.toLowerCase()
                  }
                  className="inline-flex h-9 items-center rounded-lg bg-red-600 px-4 text-xs font-medium text-white hover:bg-red-700 disabled:opacity-50"
                >
                  {deletingBusy ? "Deleting..." : "Permanently Delete"}
                </button>
              </div>
            </form>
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
