"use client";

import { useState, FormEvent } from "react";
import { Lock, User, ArrowRight, AlertCircle } from "lucide-react";
import { Shell } from "@/features/shared/Shell";
import { PasswordInput } from "@/features/shared/PasswordInput";

export default function LoginPage() {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    setLoading(true);

    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: username.trim(), password }),
      });

      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Invalid credentials");
        setLoading(false);
        return;
      }

      // Full navigation ensures the fresh HttpOnly auth_token cookie is sent cleanly without router.refresh() race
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
              className="mb-3 h-14 w-14 rounded-2xl border border-[#E5E7EB] object-cover shadow-sm"
            />
            <h1 className="text-xl font-semibold tracking-tight text-[#09090B]">
              GatePass AU
            </h1>
            <p className="mt-1 text-xs text-[#71717A]">
              Anna University Regional Campus · Late Attendance
            </p>
          </div>

          <div className="bw-card p-6">
            <form onSubmit={handleSubmit} className="space-y-4">
              {error && (
                <div className="flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-xs font-medium text-red-700">
                  <AlertCircle className="h-4 w-4 shrink-0" />
                  <span>{error}</span>
                </div>
              )}

              <div>
                <label
                  htmlFor="username"
                  className="mb-1.5 block text-xs font-medium text-[#09090B]"
                >
                  Username
                </label>
                <div className="relative">
                  <User className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#71717A]" />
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
                  className="mb-1.5 block text-xs font-medium text-[#09090B]"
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

          <p className="mt-6 text-center text-[11px] text-[#71717A]">
            Authorized college personnel only.
          </p>
        </div>
      </main>
    </Shell>
  );
}
