"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { LogOut, ShieldCheck } from "lucide-react";
import { useState } from "react";
import type { UserRole } from "@backend/shared/authMiddleware";
import { purgeClientAuthCaches } from "@/lib/apiClient";

interface TopNavProps {
  username: string;
  role: UserRole;
  department?: string | null;
  collegeName?: string;
  activeRoute?: string;
  onSelectAdminRoute?: (href: string) => void;
}

const ADMIN_LINKS = [
  { href: "/admin", label: "Admin" },
  { href: "/dean", label: "Dean View" },
  { href: "/dashboard", label: "Staff View" },
  { href: "/scan", label: "Scanner" },
];

export function TopNav({
  username,
  role,
  department,
  collegeName = "GatePass AU",
  activeRoute,
  onSelectAdminRoute,
}: TopNavProps) {
  const pathname = usePathname();
  const currentRoute = activeRoute ?? pathname;
  const [loggingOut, setLoggingOut] = useState(false);

  const handleLogout = async () => {
    setLoggingOut(true);
    try {
      await fetch("/api/auth/logout", {
        method: "POST",
        credentials: "same-origin",
        signal: AbortSignal.timeout(2500),
      }).catch(() => {});
    } finally {
      await purgeClientAuthCaches({ keepOfflineQueue: true });
      window.location.replace("/login");
    }
  };

  const roleLabel =
    role === "CEO"
      ? "CEO · PLATFORM"
      : role === "STAFF" && department
      ? `STAFF · ${department}`
      : role.replace("_", " ");

  const title = role === "CEO" ? "GatePass Platform" : collegeName;

  return (
    <header className="sticky top-0 z-30 border-b border-white/[0.12] bg-[#0B1120]/75 backdrop-blur-xl">
      <div className="mx-auto flex h-14 max-w-[1200px] items-center justify-between px-4 sm:px-6">
        <div className="flex items-center gap-3 min-w-0">
          <img
            src="/logo.jpg"
            alt="GatePass AU Logo"
            className="h-8 w-8 shrink-0 rounded-lg border border-white/[0.14] bg-[#151F38]/80 object-cover"
          />
          <div className="min-w-0">
            <span className="block truncate text-sm font-semibold tracking-tight text-[#F8FAFC]">
              {title}
            </span>
          </div>

          {role === "SUPER_ADMIN" && (
            <nav className="hidden md:flex items-center gap-1 ml-3 border-l border-white/[0.12] pl-3">
              {ADMIN_LINKS.map((item) => {
                const isActive = currentRoute === item.href;
                const cls = `whitespace-nowrap rounded-md px-2.5 py-1.5 text-xs font-medium transition-all duration-150 ${
                  isActive
                    ? "bg-[#7C3AED] text-white shadow-[0_0_12px_rgba(124,58,237,0.4)]"
                    : "text-[#94A3B8] hover:text-[#F8FAFC] hover:bg-white/[0.08]"
                }`;
                return onSelectAdminRoute ? (
                  <button
                    key={item.href}
                    type="button"
                    onClick={() => onSelectAdminRoute(item.href)}
                    className={cls}
                  >
                    {item.label}
                  </button>
                ) : (
                  <Link key={item.href} href={item.href} className={cls}>
                    {item.label}
                  </Link>
                );
              })}
            </nav>
          )}
        </div>

        <div className="flex items-center gap-2 sm:gap-3 shrink-0">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-white/[0.14] bg-[#151F38]/80 px-2.5 py-1 text-xs font-medium text-[#F8FAFC] backdrop-blur-md">
            <ShieldCheck
              className={`h-3.5 w-3.5 ${
                role === "CEO" ? "text-[#38BDF8]" : "text-[#A78BFA]"
              }`}
            />
            <span className="hidden sm:inline text-[#94A3B8]">{username} ·</span>
            <span>{roleLabel}</span>
          </span>

          <button
            type="button"
            onClick={handleLogout}
            disabled={loggingOut}
            className="btn-white inline-flex h-9 items-center gap-1.5 px-3 text-xs"
            title="Sign out"
          >
            <LogOut className="h-3.5 w-3.5 text-[#94A3B8]" />
            <span className="hidden sm:inline">
              {loggingOut ? "Signing out..." : "Logout"}
            </span>
          </button>
        </div>
      </div>

      {role === "SUPER_ADMIN" && (
        <nav className="grid grid-cols-4 md:hidden gap-1 border-t border-white/[0.12] bg-[#0B1120]/85 px-3 py-1.5 backdrop-blur-xl">
          {ADMIN_LINKS.map((item) => {
            const isActive = currentRoute === item.href;
            const cls = `truncate text-center rounded-md py-1.5 text-xs font-medium transition-all duration-150 ${
              isActive
                ? "bg-[#7C3AED] text-white shadow-[0_0_10px_rgba(124,58,237,0.35)]"
                : "text-[#94A3B8] hover:text-[#F8FAFC] hover:bg-white/[0.08]"
            }`;
            return onSelectAdminRoute ? (
              <button
                key={item.href}
                type="button"
                onClick={() => onSelectAdminRoute(item.href)}
                className={cls}
              >
                {item.label}
              </button>
            ) : (
              <Link key={item.href} href={item.href} className={cls}>
                {item.label}
              </Link>
            );
          })}
        </nav>
      )}
    </header>
  );
}
