"use client";

import { useEffect, useState, FormEvent } from "react";
import { Lock, User, ArrowRight, AlertCircle, Building2 } from "lucide-react";
import { Shell } from "@/features/shared/Shell";
import { PasswordInput } from "@/features/shared/PasswordInput";
import { purgeClientAuthCaches } from "@/lib/apiClient";

const LAST_COLLEGE_KEY = "gatepass_last_college_slug";

export default function LoginPage() {
  const [tenantSlug, setTenantSlug] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const sp = new URLSearchParams(window.location.search);
    const collegeParam = sp.get("college")?.trim().toLowerCase();
    const reason = sp.get("reason");

    if (collegeParam) {
      setTenantSlug(collegeParam);
    } else if (reason !== "suspended") {
      try {
        const saved = window.localStorage.getItem(LAST_COLLEGE_KEY);
        if (saved) setTenantSlug(saved);
      } catch {
        // Ignore storage errors
      }
    }

    // Quietly wake DB compute while user enters credentials
    fetch("/api/health", { cache: "no-store" }).catch(() => {});

    if (reason === "revoked") {
      setError("Your device session was revoked or expired. Please sign in again.");
      void purgeClientAuthCaches({ keepOfflineQueue: true });
      fetch("/api/auth/logout", {
        method: "POST",
        credentials: "same-origin",
      }).catch(() => {});
    } else if (reason === "suspended") {
      setError(
        "This campus portal is temporarily unavailable. Contact your administrator."
      );
      setTenantSlug("");
      try {
        window.localStorage.removeItem(LAST_COLLEGE_KEY);
      } catch {
        // Ignore storage errors
      }
      void purgeClientAuthCaches({ keepOfflineQueue: true });
      fetch("/api/auth/logout", {
        method: "POST",
        credentials: "same-origin",
      }).catch(() => {});
    }
  }, []);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    setLoading(true);

    const cleanedSlug = tenantSlug.trim().toLowerCase();

    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          tenantSlug: cleanedSlug,
          username: username.trim(),
          password,
        }),
      });

      const raw = await res.text();
      let data: {
        error?: string;
        redirectTo?: string;
        user?: { tenantSlug?: string };
      } = {};
      if (raw) {
        try {
          data = JSON.parse(raw) as typeof data;
        } catch {
          data = {};
        }
      }

      if (!res.ok) {
        setError(data.error || `Sign in failed (${res.status}).`);
        setLoading(false);
        return;
      }

      try {
        if (cleanedSlug && cleanedSlug !== "platform" && cleanedSlug !== "ceo") {
          window.localStorage.setItem(LAST_COLLEGE_KEY, cleanedSlug);
        } else if (data.user?.tenantSlug) {
          window.localStorage.setItem(LAST_COLLEGE_KEY, data.user.tenantSlug);
        }
      } catch {
        // Ignore storage errors
      }

      await purgeClientAuthCaches({ keepOfflineQueue: true });
      window.location.assign(data.redirectTo || "/");
    } catch {
      setError("Network error. Please check your connection.");
      setLoading(false);
    }
  };

  return (
    <Shell>
      <main className="flex min-h-screen flex-col items-center justify-center px-4 py-8">
        <div className="w-full max-w-[380px]">
          <div className="mb-6 flex flex-col items-center text-center">
            <img
              src="/logo.jpg"
              alt="GatePass AU Logo"
              className="mb-3 h-14 w-14 rounded-2xl border border-white/[0.14] bg-[#151F38]/80 object-cover shadow-[0_10px_28px_rgba(2,6,23,0.45)]"
            />
            <h1 className="text-xl font-semibold tracking-tight text-[#F8FAFC]">
              GatePass AU
            </h1>
            <p className="mt-1 text-xs text-[#94A3B8]">
              Smart QR Late Attendance
            </p>
          </div>

          <div className="bw-card p-6">
            <form onSubmit={handleSubmit} className="space-y-4">
              {error && (
                <div className="flex items-center gap-2 rounded-lg border border-rose-500/30 bg-rose-500/15 px-3 py-2.5 text-xs font-medium text-rose-200">
                  <AlertCircle className="h-4 w-4 shrink-0 text-rose-400" />
                  <span>{error}</span>
                </div>
              )}

              <div>
                <div className="mb-1.5 flex items-center justify-between">
                  <label
                    htmlFor="tenantSlug"
                    className="block text-xs font-medium text-[#CBD5E1]"
                  >
                    Campus Code
                  </label>
                  {tenantSlug && (
                    <button
                      type="button"
                      onClick={() => {
                        setTenantSlug("");
                        try {
                          window.localStorage.removeItem(LAST_COLLEGE_KEY);
                        } catch {
                          // Ignore
                        }
                      }}
                      className="text-xs font-medium text-[#94A3B8] transition-colors hover:text-[#F8FAFC]"
                    >
                      Clear
                    </button>
                  )}
                </div>
                <div className="relative">
                  <Building2 className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#94A3B8]" />
                  <input
                    id="tenantSlug"
                    type="text"
                    autoCapitalize="none"
                    autoCorrect="off"
                    value={tenantSlug}
                    onChange={(e) => setTenantSlug(e.target.value)}
                    placeholder="e.g. au-tirunelveli"
                    className="bw-input h-11 w-full pl-9 pr-3 font-mono text-xs"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="username"
                  className="mb-1.5 block text-xs font-medium text-[#CBD5E1]"
                >
                  Username
                </label>
                <div className="relative">
                  <User className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#94A3B8]" />
                  <input
                    id="username"
                    type="text"
                    required
                    autoComplete="username"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="e.g. gate1, staff_cse, admin"
                    className="bw-input h-11 w-full pl-9 pr-3 text-sm"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="password"
                  className="mb-1.5 block text-xs font-medium text-[#CBD5E1]"
                >
                  Password
                </label>
                <PasswordInput
                  id="password"
                  required
                  autoComplete="current-password"
                  value={password}
                  onChange={setPassword}
                  placeholder="••••••••"
                  leftIcon={<Lock className="h-4 w-4" />}
                  className="bw-input h-11 w-full text-sm"
                />
              </div>

              <button
                type="submit"
                disabled={loading}
                className="btn-black flex h-11 w-full items-center justify-center gap-2 px-4 text-sm"
              >
                <span>{loading ? "Signing in..." : "Sign In"}</span>
                {!loading && <ArrowRight className="h-4 w-4" />}
              </button>
            </form>
          </div>

          <p className="mt-6 text-center text-xs text-[#94A3B8]">
            Authorized college personnel only.
          </p>
        </div>
      </main>
    </Shell>
  );
}
