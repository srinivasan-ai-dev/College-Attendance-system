"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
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
  ShieldCheck,
  Laptop,
  Smartphone,
  ShieldOff,
  X,
} from "lucide-react";
import { getISTParts } from "@backend/shared/auParser";
import {
  ApiFetchError,
  apiFetch,
  readSwrCache,
  writeSwrCache,
} from "@/lib/apiClient";
import { ConfirmModal } from "@/features/shared/ConfirmModal";
import { PasswordInput } from "@/features/shared/PasswordInput";
import { usePortalBootstrap } from "@/features/shared/PortalBootstrap";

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

interface CeoSessionRow {
  id: string;
  deviceName: string;
  ipAddress: string;
  lastSeenAt: string;
  createdAt: string;
  expiresAt: string;
  isCurrent: boolean;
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

export interface CeoInitialData {
  summary: PlatformSummary;
  tenants: TenantRow[];
  auditLogs: AuditLogRow[];
  sessions: CeoSessionRow[];
}

export function CeoPanelView({
  currentUsername,
  initialData,
  expectServerStream = false,
}: {
  currentUsername: string;
  initialData?: CeoInitialData;
  expectServerStream?: boolean;
}) {
  const [summary, setSummary] = useState<PlatformSummary>(
    initialData?.summary || {
      totalTenants: 0,
      activeTenants: 0,
      totalStudents: 0,
      totalUsers: 0,
      todayScans: 0,
      totalScans: 0,
    }
  );
  const [tenants, setTenants] = useState<TenantRow[]>(initialData?.tenants || []);
  const [auditLogs, setAuditLogs] = useState<AuditLogRow[]>(
    initialData?.auditLogs || []
  );
  const [ceoSessions, setCeoSessions] = useState<CeoSessionRow[]>(
    initialData?.sessions || []
  );
  const [loading, setLoading] = useState(!initialData);
  const [search, setSearch] = useState("");
  const [activeTab, setActiveTab] = useState<
    "tenants" | "onboard" | "audit" | "account"
  >("tenants");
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
  const [modalError, setModalError] = useState("");

  // CEO Account Password Form
  const [currentPassword, setCurrentPassword] = useState("");
  const [nextCeoPassword, setNextCeoPassword] = useState("");
  const [confirmCeoPassword, setConfirmCeoPassword] = useState("");

  const mountedRef = useRef(true);
  const bannerTimerRef = useRef<number | null>(null);
  const overviewAbortRef = useRef<AbortController | null>(null);
  const adminsAbortRef = useRef<AbortController | null>(null);
  const portalBootstrap = usePortalBootstrap();
  const portalBootstrapRef = useRef(portalBootstrap);
  portalBootstrapRef.current = portalBootstrap;
  const streamConsumedRef = useRef(false);
  const skipInitialLoadRef = useRef(Boolean(initialData));

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      overviewAbortRef.current?.abort();
      adminsAbortRef.current?.abort();
      if (bannerTimerRef.current !== null) {
        window.clearTimeout(bannerTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if ((!editingTenant && !resetTenant && !deletingTenant) || confirmState) {
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (deletingTenant && !deletingBusy) setDeletingTenant(null);
        else if (editingTenant) setEditingTenant(null);
        else if (resetTenant) setResetTenant(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [editingTenant, resetTenant, deletingTenant, deletingBusy, confirmState]);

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

  const loadOverview = useCallback(
    async (silent = false) => {
      overviewAbortRef.current?.abort();
      const controller = new AbortController();
      overviewAbortRef.current = controller;

      if (!silent) setLoading(true);
      try {
        const [overviewData, sessionsData] = await Promise.all([
          apiFetch<{
            summary: PlatformSummary;
            tenants?: TenantRow[];
            auditLogs?: AuditLogRow[];
          }>("/api/ceo/overview", {
            signal: controller.signal,
            timeoutMs: 12000,
          }),
          apiFetch<{ sessions?: CeoSessionRow[] }>("/api/ceo/sessions", {
            signal: controller.signal,
            timeoutMs: 12000,
          }),
        ]);
        if (!mountedRef.current || controller.signal.aborted) return;
        const nextPayload: CeoInitialData = {
          summary: overviewData.summary,
          tenants: overviewData.tenants || [],
          auditLogs: overviewData.auditLogs || [],
          sessions: sessionsData.sessions || [],
        };
        setSummary(nextPayload.summary);
        setTenants(nextPayload.tenants);
        setAuditLogs(nextPayload.auditLogs);
        setCeoSessions(nextPayload.sessions);
        writeSwrCache("ceo:overview", nextPayload);
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") return;
        if (err instanceof ApiFetchError && err.redirected) return;
        if (!silent) {
          showBanner(
            "error",
            err instanceof Error ? err.message : "Failed to load platform data."
          );
        }
      } finally {
        if (mountedRef.current && !silent) {
          setLoading(false);
        }
      }
    },
    [showBanner]
  );

  const applyCeoData = useCallback((nextPayload: CeoInitialData) => {
    if (!mountedRef.current) return;
    setSummary(nextPayload.summary);
    setTenants(nextPayload.tenants || []);
    setAuditLogs(nextPayload.auditLogs || []);
    setCeoSessions(nextPayload.sessions || []);
    setLoading(false);
    writeSwrCache("ceo:overview", nextPayload);
  }, []);

  useLayoutEffect(() => {
    if (skipInitialLoadRef.current) {
      skipInitialLoadRef.current = false;
      if (initialData) writeSwrCache("ceo:overview", initialData);
      return;
    }
    const cached = readSwrCache<CeoInitialData>("ceo:overview");
    if (cached) {
      setSummary(cached.summary);
      setTenants(cached.tenants || []);
      setAuditLogs(cached.auditLogs || []);
      setCeoSessions(cached.sessions || []);
      setLoading(false);
    }

    const streamed = expectServerStream ? portalBootstrapRef.current?.ceoData : undefined;
    if (streamed && !streamConsumedRef.current) {
      streamConsumedRef.current = true;
      applyCeoData(streamed);
      return;
    }

    if (
      expectServerStream &&
      !streamConsumedRef.current &&
      !portalBootstrapRef.current?.failed.ceoData
    ) {
      return;
    }

    void loadOverview(Boolean(cached));
  }, [applyCeoData, expectServerStream, initialData, loadOverview]);

  useEffect(() => {
    if (!expectServerStream) return;
    const streamed = portalBootstrap?.ceoData;
    if (!streamed || streamConsumedRef.current) return;
    streamConsumedRef.current = true;
    applyCeoData(streamed);
  }, [applyCeoData, expectServerStream, portalBootstrap?.ceoData]);

  useEffect(() => {
    if (!expectServerStream || streamConsumedRef.current) return;
    if (portalBootstrap?.failed.ceoData) {
      streamConsumedRef.current = true;
      void loadOverview(Boolean(readSwrCache("ceo:overview")));
      return;
    }
    const timer = window.setTimeout(() => {
      if (!streamConsumedRef.current) {
        streamConsumedRef.current = true;
        void loadOverview(Boolean(readSwrCache("ceo:overview")));
      }
    }, 2500);
    return () => window.clearTimeout(timer);
  }, [expectServerStream, loadOverview, portalBootstrap?.failed.ceoData]);

  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === "visible") {
        void loadOverview(true);
      }
    };
    const interval = window.setInterval(refresh, 10000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(interval);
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
    const adminUser = newAdminUsername.trim();
    if (!/^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/.test(slug)) {
      showBanner(
        "error",
        "College Code must be 3–32 lowercase letters, digits, or hyphens."
      );
      return;
    }
    if (
      ["platform", "ceo", "admin", "api", "login", "scan", "dashboard", "dean"].includes(
        slug
      )
    ) {
      showBanner("error", `College Code "${slug}" is reserved.`);
      return;
    }
    if (name.length < 3 || adminUser.length < 2 || newAdminPassword.length < 8) {
      showBanner(
        "error",
        "Require College Name (>=3 chars), Admin Username (>=2 chars), and min 8-char password."
      );
      return;
    }

    setConfirmState({
      title: "Onboard New College Workspace",
      description: `Provision isolated workspace for "${name}" (code: ${slug}) on ${newPlan} plan (${newMaxStudents} max students, ${newMaxUsers} max users) with Super Admin "${newAdminUsername.trim()}"?`,
      confirmLabel: "Create College Workspace",
      onConfirm: async () => {
        try {
          const data = await apiFetch<{ tenant: TenantRow }>("/api/ceo/tenants", {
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
            timeoutMs: 15000,
          });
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
        } catch (err) {
          if (err instanceof ApiFetchError && err.redirected) return;
          showBanner(
            "error",
            err instanceof Error ? err.message : "Failed to provision college."
          );
        }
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
        try {
          await apiFetch("/api/ceo/tenants", {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ tenantId: t.id, isActive: nextActive }),
            timeoutMs: 12000,
          });
          showBanner(
            "success",
            `${nextActive ? "Activated" : "Suspended"} "${t.name}" (${t.slug}).`
          );
          await loadOverview(true);
        } catch (err) {
          if (err instanceof ApiFetchError && err.redirected) return;
          showBanner(
            "error",
            err instanceof Error ? err.message : "Failed to update college status."
          );
        }
      },
    });
  };

  const openEditModal = (t: TenantRow) => {
    setModalError("");
    setEditingTenant(t);
    setEditName(t.name);
    setEditPlan(t.plan);
    setEditMaxStudents(t.maxStudents);
    setEditMaxUsers(t.maxUsers);
    setEditCutoff(t.cutoffTime);
    setEditExpiresAt(
      t.expiresAt ? getISTParts(new Date(t.expiresAt)).dateKey : ""
    );
  };

  const requestSaveEditTenant = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingTenant) return;
    setModalError("");
    const target = editingTenant;
    const payload = {
      tenantId: target.id,
      name: editName.trim(),
      plan: editPlan,
      maxStudents: Number(editMaxStudents),
      maxUsers: Number(editMaxUsers),
      cutoffTime: editCutoff,
      expiresAt: editExpiresAt ? editExpiresAt : null,
    };

    setConfirmState({
      title: "Update College Plan & Quotas",
      description: `Apply updated plan (${payload.plan}), student quota (${payload.maxStudents}), user quota (${payload.maxUsers}), and settings to "${target.name}" (${target.slug})?`,
      confirmLabel: "Save Changes",
      onConfirm: async () => {
        try {
          await apiFetch("/api/ceo/tenants", {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
            timeoutMs: 12000,
          });
          setEditingTenant(null);
          showBanner("success", `Updated "${target.name}" (${target.slug}).`);
          await loadOverview(true);
        } catch (err) {
          if (err instanceof ApiFetchError && err.redirected) return;
          setModalError(err instanceof Error ? err.message : "Update failed.");
        }
      },
    });
  };

  const openSupportResetModal = async (t: TenantRow) => {
    adminsAbortRef.current?.abort();
    const controller = new AbortController();
    adminsAbortRef.current = controller;

    setModalError("");
    setResetTenant(t);
    setResetNewPassword("");
    setTenantAdmins([]);
    setSelectedAdminId("");
    setLoadingAdmins(true);
    try {
      const data = await apiFetch<{ admins?: TenantAdminRow[] }>(
        `/api/ceo/tenants/admins?tenantId=${encodeURIComponent(t.id)}`,
        { signal: controller.signal, timeoutMs: 12000 }
      );
      if (!mountedRef.current || controller.signal.aborted) return;
      const admins = data.admins || [];
      setTenantAdmins(admins);
      if (admins.length > 0) setSelectedAdminId(admins[0].id);
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") return;
      if (err instanceof ApiFetchError && err.redirected) return;
      setModalError(
        err instanceof Error ? err.message : "Failed to load college admins."
      );
    } finally {
      if (mountedRef.current && !controller.signal.aborted) {
        setLoadingAdmins(false);
      }
    }
  };

  const requestResetAdminPassword = (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetTenant) return;
    setModalError("");
    const targetUser = tenantAdmins.find((a) => a.id === selectedAdminId);
    const minLen = targetUser?.role === "SUPER_ADMIN" ? 8 : 6;
    if (!selectedAdminId || resetNewPassword.length < minLen) {
      setModalError(
        `Select an Admin/Dean account and enter min ${minLen}-char password.`
      );
      return;
    }
    const t = resetTenant;
    const adminId = selectedAdminId;
    const pwd = resetNewPassword;

    setConfirmState({
      title: "Confirm Emergency Password Reset",
      description: `Reset password for ${targetUser?.role || "Admin"} "${
        targetUser?.username || ""
      }" at "${t.name}" (${t.slug})? All existing sessions for that user will be revoked.`,
      confirmLabel: "Reset Password",
      destructive: true,
      onConfirm: async () => {
        try {
          await apiFetch("/api/ceo/tenants/admins", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              tenantId: t.id,
              userId: adminId,
              password: pwd,
            }),
            timeoutMs: 12000,
          });
          setResetTenant(null);
          setResetNewPassword("");
          showBanner(
            "success",
            `Password reset for "${targetUser?.username}" (${t.slug}).`
          );
          await loadOverview(true);
        } catch (err) {
          if (err instanceof ApiFetchError && err.redirected) return;
          setModalError(
            err instanceof Error ? err.message : "Password reset failed."
          );
        }
      },
    });
  };

  const handleConfirmDeleteTenant = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deletingTenant) return;
    setModalError("");
    setDeletingBusy(true);
    try {
      await apiFetch("/api/ceo/tenants", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tenantId: deletingTenant.id,
          confirmSlug: deleteConfirmSlug.trim().toLowerCase(),
        }),
        timeoutMs: 25000,
      });
      showBanner(
        "success",
        `Permanently deleted "${deletingTenant.name}" (${deletingTenant.slug}).`
      );
      setDeletingTenant(null);
      setDeleteConfirmSlug("");
      await loadOverview(true);
    } catch (err) {
      if (err instanceof ApiFetchError && err.redirected) return;
      setModalError(err instanceof Error ? err.message : "Delete failed.");
    } finally {
      if (mountedRef.current) setDeletingBusy(false);
    }
  };

  const requestChangeCeoPassword = (e: React.FormEvent) => {
    e.preventDefault();
    if (nextCeoPassword.length < 8) {
      showBanner("error", "New CEO password must be at least 8 characters.");
      return;
    }
    if (nextCeoPassword !== confirmCeoPassword) {
      showBanner("error", "New password and confirmation do not match.");
      return;
    }
    const currPwd = currentPassword;
    const nextPwd = nextCeoPassword;

    setConfirmState({
      title: "Update CEO Password",
      description:
        "Changing your password will immediately sign out all other active CEO device sessions. Continue?",
      confirmLabel: "Change Password",
      destructive: true,
      onConfirm: async () => {
        try {
          await apiFetch("/api/auth/password", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              currentPassword: currPwd,
              newPassword: nextPwd,
            }),
            timeoutMs: 12000,
          });
          setCurrentPassword("");
          setNextCeoPassword("");
          setConfirmCeoPassword("");
          showBanner(
            "success",
            "CEO password updated and other device sessions revoked."
          );
          await loadOverview(true);
        } catch (err) {
          if (err instanceof ApiFetchError && err.redirected) return;
          showBanner(
            "error",
            err instanceof Error ? err.message : "Password change failed."
          );
        }
      },
    });
  };

  const requestRevokeCeoSession = (s: CeoSessionRow) => {
    setConfirmState({
      title: "Revoke CEO Session",
      description: `Revoke CEO access key on ${s.deviceName} [${s.ipAddress}]? That device will be logged out immediately.`,
      confirmLabel: "Revoke Session",
      destructive: true,
      onConfirm: async () => {
        try {
          await apiFetch(`/api/ceo/sessions?id=${encodeURIComponent(s.id)}`, {
            method: "DELETE",
            timeoutMs: 12000,
          });
          showBanner("success", `Revoked CEO session on ${s.deviceName}.`);
          await loadOverview(true);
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

  const handleCopyLoginUrl = async (slug: string) => {
    const url = `${window.location.origin}/login?college=${encodeURIComponent(
      slug
    )}`;
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error("Clipboard API unavailable");
      }
      await navigator.clipboard.writeText(url);
      showBanner("success", `Copied login URL for ${slug}`);
    } catch {
      showBanner(
        "error",
        `Clipboard blocked — manual URL: /login?college=${slug}`
      );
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

  const planBadgeClass = (plan: string) => {
    switch (plan) {
      case "ENTERPRISE":
        return "border-[#A78BFA]/40 bg-[#A78BFA]/15 text-[#C4B5FD]";
      case "STANDARD":
        return "border-[#38BDF8]/40 bg-[#38BDF8]/15 text-[#7DD3FC]";
      default:
        return "border-white/[0.14] bg-[#1B2744]/70 text-[#CBD5E1]";
    }
  };

  return (
    <main className="mx-auto max-w-[1200px] px-4 py-6 sm:px-6 space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[#F8FAFC]">
            Platform CEO Control Center
          </h1>
          <p className="mt-0.5 text-xs text-[#94A3B8]">
            Multi-tenant college onboarding, quotas, suspension controls &amp;
            platform audit · Signed in as{" "}
            <span className="font-mono font-medium text-[#F8FAFC]">
              {currentUsername}
            </span>
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadOverview(false)}
          className="btn-white self-start inline-flex h-9 items-center gap-1.5 px-3 text-xs"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          <span>Refresh</span>
        </button>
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

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="bw-card bg-[#151F38]/90 border-white/[0.12] p-4">
          <div className="flex items-center justify-between text-xs text-[#94A3B8]">
            <span>Colleges</span>
            <Building2 className="h-4 w-4 text-[#A78BFA]" />
          </div>
          <p className="mt-2 font-mono text-2xl font-semibold text-[#F8FAFC]">
            {summary.activeTenants}
            <span className="text-sm font-normal text-[#94A3B8]">
              {" "}
              / {summary.totalTenants}
            </span>
          </p>
          <p className="mt-0.5 text-xs text-[#94A3B8]">Active workspaces</p>
        </div>

        <div className="bw-card bg-[#151F38]/90 border-white/[0.12] p-4">
          <div className="flex items-center justify-between text-xs text-[#94A3B8]">
            <span>Total Students</span>
            <GraduationCap className="h-4 w-4 text-[#38BDF8]" />
          </div>
          <p className="mt-2 font-mono text-2xl font-semibold text-[#F8FAFC]">
            {summary.totalStudents.toLocaleString()}
          </p>
          <p className="mt-0.5 text-xs text-[#94A3B8]">Across all tenants</p>
        </div>

        <div className="bw-card bg-[#151F38]/90 border-white/[0.12] p-4">
          <div className="flex items-center justify-between text-xs text-[#94A3B8]">
            <span>Platform Users</span>
            <Users className="h-4 w-4 text-[#22D3EE]" />
          </div>
          <p className="mt-2 font-mono text-2xl font-semibold text-[#F8FAFC]">
            {summary.totalUsers}
          </p>
          <p className="mt-0.5 text-xs text-[#94A3B8]">Admins, Staff &amp; Guards</p>
        </div>

        <div className="bw-card bg-[#151F38]/90 border-white/[0.12] p-4">
          <div className="flex items-center justify-between text-xs text-[#94A3B8]">
            <span>Scans Today</span>
            <Activity className="h-4 w-4 text-[#34D399]" />
          </div>
          <p className="mt-2 font-mono text-2xl font-semibold text-[#F8FAFC]">
            {summary.todayScans}
          </p>
          <p className="mt-0.5 text-xs text-[#94A3B8]">
            {summary.totalScans.toLocaleString()} all-time
          </p>
        </div>
      </div>

      <div className="bw-card bg-[#151F38]/90 border-white/[0.12] flex w-full flex-wrap gap-1 p-1 sm:inline-flex sm:w-auto">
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
          {
            id: "account" as const,
            icon: ShieldCheck,
            label: `Account & Security (${ceoSessions.length})`,
          },
        ].map(({ id, icon: Icon, label }) => (
          <button
            key={id}
            type="button"
            onClick={() => setActiveTab(id)}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium transition-all ${
              activeTab === id
                ? "bg-[#7C3AED] text-white shadow-[0_0_0_1px_rgba(167,139,250,0.45),0_4px_14px_rgba(124,58,237,0.35)]"
                : "text-[#94A3B8] hover:bg-white/[0.06] hover:text-[#F8FAFC]"
            }`}
          >
            <Icon className="h-3.5 w-3.5" />
            <span>{label}</span>
          </button>
        ))}
      </div>

      {activeTab === "tenants" && (
        <div className="bw-card bg-[#151F38]/90 border-white/[0.12] overflow-hidden">
          <div className="flex flex-col gap-3 border-b border-white/[0.12] px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="text-sm font-semibold text-[#F8FAFC]">
                Registered Colleges (Privacy-Isolated)
              </h2>
              <p className="text-xs text-[#94A3B8]">
                Aggregate counts &amp; lifecycle management only — student PII
                stays isolated inside each campus
              </p>
            </div>
            <div className="relative w-full sm:w-64">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#94A3B8]" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search college or slug..."
                className="bw-input bg-[#101930]/90 border-white/[0.14] focus:border-[#A78BFA] focus:bg-[#151F38] h-9 w-full pl-8 pr-3 text-xs"
              />
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-[13px]">
              <thead>
                <tr className="border-b border-white/[0.12] bg-[#121B33]/85 text-[#94A3B8]">
                  <th className="px-4 py-3 font-medium">College &amp; Code</th>
                  <th className="px-4 py-3 font-medium">Plan &amp; Quotas</th>
                  <th className="px-4 py-3 font-medium">Activity</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                  <th className="px-4 py-3 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.08]">
                {loading ? (
                  <tr>
                    <td
                      colSpan={5}
                      className="px-4 py-10 text-center text-xs text-[#94A3B8]"
                    >
                      Loading colleges...
                    </td>
                  </tr>
                ) : filteredTenants.length === 0 ? (
                  <tr>
                    <td
                      colSpan={5}
                      className="px-4 py-10 text-center text-xs text-[#94A3B8]"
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
                      <tr key={t.id} className="hover:bg-white/[0.06]">
                        <td className="px-4 py-3">
                          <div className="font-semibold text-[#F8FAFC]">
                            {t.name}
                          </div>
                          <div className="mt-1 flex items-center gap-2">
                            <code className="rounded border border-white/[0.12] bg-[#1B2744]/80 px-1.5 py-0.5 font-mono text-xs text-[#CBD5E1]">
                              {t.slug}
                            </code>
                            <button
                              type="button"
                              onClick={() => void handleCopyLoginUrl(t.slug)}
                              className="inline-flex items-center gap-1 text-xs text-[#94A3B8] transition-colors hover:text-[#F8FAFC]"
                              title="Copy college login URL"
                            >
                              <Copy className="h-3 w-3" />
                              <span>Copy URL</span>
                            </button>
                          </div>
                        </td>

                        <td className="px-4 py-3">
                          <span
                            className={`rounded-md border px-2 py-0.5 font-mono text-xs font-medium ${planBadgeClass(
                              t.plan
                            )}`}
                          >
                            {t.plan}
                          </span>
                          <div className="mt-1 font-mono text-xs text-[#94A3B8]">
                            {t.counts.students.toLocaleString()} /{" "}
                            {t.maxStudents.toLocaleString()} students
                          </div>
                          <div className="font-mono text-xs text-[#94A3B8]">
                            {t.counts.users} / {t.maxUsers} users
                          </div>
                        </td>

                        <td className="px-4 py-3 font-mono text-xs text-[#F8FAFC]">
                          <div>{t.counts.todayEntries} today</div>
                          <div className="text-[#94A3B8]">
                            {t.counts.totalEntries} total scans
                          </div>
                          {t.expiresAt && (
                            <div className="text-[#94A3B8]">
                              Exp: {t.expiresAt.slice(0, 10)}
                            </div>
                          )}
                        </td>

                        <td className="px-4 py-3">
                          <span
                            className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium ${
                              statusLabel === "Active"
                                ? "border-[#34D399]/35 bg-[#34D399]/15 text-[#6EE7B7]"
                                : "border-[#FB7185]/35 bg-[#FB7185]/15 text-[#FDA4AF]"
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
                              onClick={() => void openSupportResetModal(t)}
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
                                  ? "border-[#FBBF24]/35 bg-[#FBBF24]/15 text-[#FDE68A] hover:bg-[#FBBF24]/25"
                                  : "border-[#34D399]/35 bg-[#34D399]/15 text-[#6EE7B7] hover:bg-[#34D399]/25"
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
                                setModalError("");
                                setDeletingTenant(t);
                                setDeleteConfirmSlug("");
                              }}
                              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#FB7185]/35 bg-[#FB7185]/15 text-[#FB7185] transition-colors hover:bg-[#FB7185]/25 hover:text-[#FDA4AF]"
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

      {activeTab === "onboard" && (
        <form
          onSubmit={requestCreateTenant}
          className="bw-card bg-[#151F38]/90 border-white/[0.12] max-w-2xl p-6 space-y-5"
        >
          <div>
            <h2 className="text-sm font-semibold text-[#F8FAFC]">
              Provision New College Workspace
            </h2>
            <p className="mt-0.5 text-xs text-[#94A3B8]">
              Creates an isolated tenant row, default AU department mappings,
              and its initial College Super Admin account
            </p>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-[#CBD5E1]">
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
                className="bw-input bg-[#101930]/90 border-white/[0.14] focus:border-[#A78BFA] focus:bg-[#151F38] h-10 w-full px-3 text-xs"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-[#CBD5E1]">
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
                className="bw-input bg-[#101930]/90 border-white/[0.14] focus:border-[#A78BFA] focus:bg-[#151F38] h-10 w-full px-3 font-mono text-xs"
              />
              {newSlug && (
                <p className="mt-1 font-mono text-xs text-[#94A3B8]">
                  URL: /login?college={newSlug.trim().toLowerCase()}
                </p>
              )}
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-[#CBD5E1]">
                Subscription Plan
              </label>
              <select
                value={newPlan}
                onChange={(e) => handlePlanChange(e.target.value)}
                className="bw-input bg-[#101930]/90 border-white/[0.14] focus:border-[#A78BFA] focus:bg-[#151F38] h-10 w-full px-3 text-xs"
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
              <label className="mb-1 block text-xs font-medium text-[#CBD5E1]">
                Default Morning Cutoff (IST)
              </label>
              <input
                type="time"
                required
                value={newCutoff}
                onChange={(e) => setNewCutoff(e.target.value)}
                className="bw-input bg-[#101930]/90 border-white/[0.14] focus:border-[#A78BFA] focus:bg-[#151F38] h-10 w-full px-3 font-mono text-xs"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-[#CBD5E1]">
                Max Active Students Quota
              </label>
              <input
                type="number"
                min={10}
                required
                value={newMaxStudents}
                onChange={(e) => setNewMaxStudents(Number(e.target.value))}
                className="bw-input bg-[#101930]/90 border-white/[0.14] focus:border-[#A78BFA] focus:bg-[#151F38] h-10 w-full px-3 font-mono text-xs"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-[#CBD5E1]">
                Max Staff/Scanner Users Quota
              </label>
              <input
                type="number"
                min={2}
                required
                value={newMaxUsers}
                onChange={(e) => setNewMaxUsers(Number(e.target.value))}
                className="bw-input bg-[#101930]/90 border-white/[0.14] focus:border-[#A78BFA] focus:bg-[#151F38] h-10 w-full px-3 font-mono text-xs"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="mb-1 block text-xs font-medium text-[#CBD5E1]">
                Subscription Expiry Date (Optional)
              </label>
              <input
                type="date"
                value={newExpiresAt}
                onChange={(e) => setNewExpiresAt(e.target.value)}
                className="bw-input bg-[#101930]/90 border-white/[0.14] focus:border-[#A78BFA] focus:bg-[#151F38] h-10 w-full px-3 font-mono text-xs sm:w-64"
              />
            </div>
          </div>

          <div className="border-t border-white/[0.12] pt-4 space-y-3">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[#94A3B8]">
              Initial College Super Admin Credentials
            </h3>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-[#CBD5E1]">
                  Admin Username *
                </label>
                <input
                  type="text"
                  required
                  value={newAdminUsername}
                  onChange={(e) => setNewAdminUsername(e.target.value)}
                  placeholder="admin"
                  className="bw-input bg-[#101930]/90 border-white/[0.14] focus:border-[#A78BFA] focus:bg-[#151F38] h-10 w-full px-3 font-mono text-xs"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-[#CBD5E1]">
                  Admin Password *
                </label>
                <PasswordInput
                  required
                  value={newAdminPassword}
                  onChange={setNewAdminPassword}
                  minLength={8}
                  className="bw-input bg-[#101930]/90 border-white/[0.14] focus:border-[#A78BFA] focus:bg-[#151F38] h-10 w-full pr-10 text-xs"
                  placeholder="Minimum 8 characters"
                />
              </div>
            </div>
          </div>

          <button type="submit" className="btn-black h-10 px-5 text-xs">
            Onboard College
          </button>
        </form>
      )}

      {activeTab === "audit" && (
        <div className="bw-card bg-[#151F38]/90 border-white/[0.12] overflow-hidden">
          <div className="border-b border-white/[0.12] px-4 py-3.5">
            <h2 className="text-sm font-semibold text-[#F8FAFC]">
              Platform CEO Audit Log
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
                      className="px-4 py-8 text-center text-xs text-[#94A3B8]"
                    >
                      No platform audit events recorded yet.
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
                          `${log.action} (${log.targetId || log.targetType})`}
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
      )}

      {activeTab === "account" && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          <form
            onSubmit={requestChangeCeoPassword}
            className="bw-card bg-[#151F38]/90 border-white/[0.12] lg:col-span-5 p-5 space-y-4 self-start"
          >
            <div>
              <h2 className="text-sm font-semibold text-[#F8FAFC]">
                Change CEO Password
              </h2>
              <p className="mt-0.5 text-xs text-[#94A3B8]">
                Updating your password automatically revokes all other active CEO device keys.
              </p>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-[#CBD5E1]">
                Current Password
              </label>
              <PasswordInput
                required
                autoComplete="current-password"
                value={currentPassword}
                onChange={setCurrentPassword}
                className="bw-input bg-[#101930]/90 border-white/[0.14] focus:border-[#A78BFA] focus:bg-[#151F38] h-10 w-full pr-10 text-xs"
                placeholder="Enter current password"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-[#CBD5E1]">
                New Password (8–72 chars)
              </label>
              <PasswordInput
                required
                minLength={8}
                autoComplete="new-password"
                value={nextCeoPassword}
                onChange={setNextCeoPassword}
                className="bw-input bg-[#101930]/90 border-white/[0.14] focus:border-[#A78BFA] focus:bg-[#151F38] h-10 w-full pr-10 text-xs"
                placeholder="Enter strong new password"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-[#CBD5E1]">
                Confirm New Password
              </label>
              <PasswordInput
                required
                minLength={8}
                autoComplete="new-password"
                value={confirmCeoPassword}
                onChange={setConfirmCeoPassword}
                className="bw-input bg-[#101930]/90 border-white/[0.14] focus:border-[#A78BFA] focus:bg-[#151F38] h-10 w-full pr-10 text-xs"
                placeholder="Re-enter new password"
              />
            </div>

            <button type="submit" className="btn-black h-10 w-full text-xs">
              Update CEO Password
            </button>
          </form>

          <div className="bw-card bg-[#151F38]/90 border-white/[0.12] lg:col-span-7 overflow-hidden">
            <div className="border-b border-white/[0.12] px-4 py-3.5">
              <h2 className="text-sm font-semibold text-[#F8FAFC]">
                Active CEO Device Sessions ({ceoSessions.length})
              </h2>
              <p className="text-xs text-[#94A3B8]">
                Inspect and revoke active CEO keys across browsers and devices
              </p>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-[13px]">
                <thead>
                  <tr className="border-b border-white/[0.12] bg-[#121B33]/85 text-[#94A3B8]">
                    <th className="px-4 py-3 font-medium">Device</th>
                    <th className="px-4 py-3 font-medium">IP Address</th>
                    <th className="px-4 py-3 font-medium">Last Active (IST)</th>
                    <th className="px-4 py-3 font-medium text-right">Key</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.08]">
                  {ceoSessions.length === 0 ? (
                    <tr>
                      <td
                        colSpan={4}
                        className="px-4 py-8 text-center text-xs text-[#94A3B8]"
                      >
                        No active CEO sessions found.
                      </td>
                    </tr>
                  ) : (
                    ceoSessions.map((s) => {
                      const isMobile = /Android|iPhone|iPad/i.test(s.deviceName);
                      return (
                        <tr key={s.id} className="hover:bg-white/[0.06]">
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
                                onClick={() => requestRevokeCeoSession(s)}
                                className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#FB7185]/35 bg-[#FB7185]/15 px-2.5 text-xs font-medium text-[#FDA4AF] transition-colors hover:bg-[#FB7185]/25"
                              >
                                <ShieldOff className="h-3.5 w-3.5" />
                                <span>Revoke</span>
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
        </div>
      )}

      {editingTenant && !confirmState && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#070B14]/70 p-4 backdrop-blur-md"
          onClick={(e) => {
            if (e.target === e.currentTarget) setEditingTenant(null);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            className="bw-card bg-[#151F38]/95 border-white/[0.14] w-full max-w-md p-6"
          >
            <div className="mb-4 flex items-center justify-between">
              <h3 className="text-base font-semibold text-[#F8FAFC]">
                Edit {editingTenant.slug}
              </h3>
              <button
                type="button"
                onClick={() => setEditingTenant(null)}
                className="rounded-md p-1 text-[#94A3B8] transition-colors hover:bg-white/[0.08] hover:text-[#F8FAFC]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            {modalError && (
              <div className="mb-3 rounded-lg border border-[#FB7185]/35 bg-[#FB7185]/15 px-3 py-2 text-xs font-medium text-[#FDA4AF]">
                {modalError}
              </div>
            )}
            <form onSubmit={requestSaveEditTenant} className="space-y-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-[#CBD5E1]">
                  College Name
                </label>
                <input
                  type="text"
                  required
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  className="bw-input bg-[#101930]/90 border-white/[0.14] focus:border-[#A78BFA] focus:bg-[#151F38] h-10 w-full px-3 text-xs"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-xs font-medium text-[#CBD5E1]">
                    Plan
                  </label>
                  <select
                    value={editPlan}
                    onChange={(e) => setEditPlan(e.target.value)}
                    className="bw-input bg-[#101930]/90 border-white/[0.14] focus:border-[#A78BFA] focus:bg-[#151F38] h-10 w-full px-3 text-xs"
                  >
                    <option value="FREE">FREE</option>
                    <option value="STANDARD">STANDARD</option>
                    <option value="ENTERPRISE">ENTERPRISE</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-[#CBD5E1]">
                    Cutoff (IST)
                  </label>
                  <input
                    type="time"
                    value={editCutoff}
                    onChange={(e) => setEditCutoff(e.target.value)}
                    className="bw-input bg-[#101930]/90 border-white/[0.14] focus:border-[#A78BFA] focus:bg-[#151F38] h-10 w-full px-3 font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-[#CBD5E1]">
                    Max Students
                  </label>
                  <input
                    type="number"
                    min={10}
                    value={editMaxStudents}
                    onChange={(e) => setEditMaxStudents(Number(e.target.value))}
                    className="bw-input bg-[#101930]/90 border-white/[0.14] focus:border-[#A78BFA] focus:bg-[#151F38] h-10 w-full px-3 font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-[#CBD5E1]">
                    Max Users
                  </label>
                  <input
                    type="number"
                    min={2}
                    value={editMaxUsers}
                    onChange={(e) => setEditMaxUsers(Number(e.target.value))}
                    className="bw-input bg-[#101930]/90 border-white/[0.14] focus:border-[#A78BFA] focus:bg-[#151F38] h-10 w-full px-3 font-mono text-xs"
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-[#CBD5E1]">
                  Subscription Expiry (blank = no expiry)
                </label>
                <input
                  type="date"
                  value={editExpiresAt}
                  onChange={(e) => setEditExpiresAt(e.target.value)}
                  className="bw-input bg-[#101930]/90 border-white/[0.14] focus:border-[#A78BFA] focus:bg-[#151F38] h-10 w-full px-3 font-mono text-xs"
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

      {resetTenant && !confirmState && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#070B14]/70 p-4 backdrop-blur-md"
          onClick={(e) => {
            if (e.target === e.currentTarget) setResetTenant(null);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            className="bw-card bg-[#151F38]/95 border-white/[0.14] w-full max-w-md p-6"
          >
            <div className="mb-4 flex items-center justify-between">
              <h3 className="text-base font-semibold text-[#F8FAFC]">
                Support Reset · {resetTenant.slug}
              </h3>
              <button
                type="button"
                onClick={() => setResetTenant(null)}
                className="rounded-md p-1 text-[#94A3B8] transition-colors hover:bg-white/[0.08] hover:text-[#F8FAFC]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            {modalError && (
              <div className="mb-3 rounded-lg border border-[#FB7185]/35 bg-[#FB7185]/15 px-3 py-2 text-xs font-medium text-[#FDA4AF]">
                {modalError}
              </div>
            )}
            {loadingAdmins ? (
              <p className="py-4 text-xs text-[#94A3B8]">
                Loading college admin &amp; dean accounts...
              </p>
            ) : tenantAdmins.length === 0 ? (
              <p className="py-4 text-xs text-[#94A3B8]">
                No Super Admin or Dean accounts found for this college.
              </p>
            ) : (
              <form onSubmit={requestResetAdminPassword} className="space-y-3">
                <div>
                  <label className="mb-1 block text-xs font-medium text-[#CBD5E1]">
                    Select Admin / Dean Account
                  </label>
                  <select
                    value={selectedAdminId}
                    onChange={(e) => setSelectedAdminId(e.target.value)}
                    className="bw-input bg-[#101930]/90 border-white/[0.14] focus:border-[#A78BFA] focus:bg-[#151F38] h-10 w-full px-3 font-mono text-xs"
                  >
                    {tenantAdmins.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.username} ({a.role})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-[#CBD5E1]">
                    New Password (min 6 chars)
                  </label>
                  <PasswordInput
                    required
                    minLength={6}
                    value={resetNewPassword}
                    onChange={setResetNewPassword}
                    className="bw-input bg-[#101930]/90 border-white/[0.14] focus:border-[#A78BFA] focus:bg-[#151F38] h-10 w-full pr-10 text-xs"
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

      {deletingTenant && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#070B14]/70 p-4 backdrop-blur-md"
          onClick={(e) => {
            if (!deletingBusy && e.target === e.currentTarget) {
              setDeletingTenant(null);
            }
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            className="bw-card bg-[#151F38]/95 border-[#FB7185]/35 w-full max-w-md p-6"
          >
            <div className="mb-3 flex items-center justify-between">
              <h3 className="text-base font-semibold text-[#FB7185]">
                Delete College Permanently
              </h3>
              <button
                type="button"
                disabled={deletingBusy}
                onClick={() => setDeletingTenant(null)}
                className="rounded-md p-1 text-[#94A3B8] transition-colors hover:bg-white/[0.08] hover:text-[#F8FAFC]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="text-xs leading-relaxed text-[#94A3B8]">
              This will permanently wipe{" "}
              <strong className="text-[#F8FAFC]">{deletingTenant.name}</strong>{" "}
              along with all {deletingTenant.counts.students} students,{" "}
              {deletingTenant.counts.users} users, and{" "}
              {deletingTenant.counts.totalEntries} late entries.
            </p>
            {modalError && (
              <div className="mt-3 rounded-lg border border-[#FB7185]/35 bg-[#FB7185]/15 px-3 py-2 text-xs font-medium text-[#FDA4AF]">
                {modalError}
              </div>
            )}
            <form onSubmit={handleConfirmDeleteTenant} className="mt-4 space-y-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-[#CBD5E1]">
                  Type{" "}
                  <code className="font-mono font-semibold text-[#FB7185]">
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
                  className="bw-input bg-[#101930]/90 border-white/[0.14] focus:border-[#A78BFA] focus:bg-[#151F38] h-10 w-full px-3 font-mono text-xs"
                />
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  disabled={deletingBusy}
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
                  className="inline-flex h-9 items-center rounded-lg bg-rose-600 px-4 text-xs font-medium text-white transition-colors hover:bg-rose-500 disabled:opacity-50"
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
