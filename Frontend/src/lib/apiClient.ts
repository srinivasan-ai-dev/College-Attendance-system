"use client";

import { del, keys } from "idb-keyval";

const SCANNER_SW_CACHE = "gatepass-scanner-v5";
const SWR_PREFIX = "gatepass_swr_";
let authRedirectStarted = false;

export function readSwrCache<T>(key: string, maxAgeMs = 120_000): T | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(`${SWR_PREFIX}${key}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { savedAt?: number; data?: T };
    if (
      typeof parsed.savedAt !== "number" ||
      Date.now() - parsed.savedAt > maxAgeMs ||
      parsed.data === undefined
    ) {
      return null;
    }
    return parsed.data;
  } catch {
    return null;
  }
}

export function writeSwrCache<T>(key: string, data: T): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(
      `${SWR_PREFIX}${key}`,
      JSON.stringify({ savedAt: Date.now(), data })
    );
  } catch {
    // Ignore storage quota errors
  }
}

export async function purgeClientAuthCaches(options?: {
  keepOfflineQueue?: boolean;
}): Promise<void> {
  const keepOfflineQueue = options?.keepOfflineQueue ?? true;

  try {
    if (typeof window !== "undefined") {
      const toRemove: string[] = [];
      for (let i = 0; i < window.sessionStorage.length; i++) {
        const key = window.sessionStorage.key(i);
        if (key && key.startsWith(SWR_PREFIX)) {
          toRemove.push(key);
        }
      }
      for (const key of toRemove) {
        window.sessionStorage.removeItem(key);
      }
    }
  } catch {
    // Ignore sessionStorage errors
  }

  try {
    if (typeof window !== "undefined" && "caches" in window) {
      await window.caches.delete(SCANNER_SW_CACHE);
    }
    if (typeof navigator !== "undefined" && navigator.serviceWorker?.controller) {
      navigator.serviceWorker.controller.postMessage({
        type: "PURGE_AUTH_CACHES",
      });
    }
  } catch {
    // Ignore CacheStorage errors
  }

  try {
    const allKeys = await keys();
    const toDelete = allKeys.filter((k) => {
      if (typeof k !== "string") return false;
      if (
        k.startsWith("gatepass_students_") ||
        k.startsWith("gatepass_config_") ||
        k.startsWith("gatepass_today_")
      ) {
        return true;
      }
      if (!keepOfflineQueue && k.startsWith("gatepass_offline_queue_")) {
        return true;
      }
      return false;
    });
    await Promise.all(toDelete.map((k) => del(k)));
  } catch {
    // Ignore IndexedDB errors
  }
}

export class ApiFetchError extends Error {
  status: number;
  code?: string;
  redirected: boolean;
  data?: unknown;

  constructor(
    message: string,
    status: number,
    code?: string,
    redirected = false,
    data?: unknown
  ) {
    super(message);
    this.name = "ApiFetchError";
    this.status = status;
    this.code = code;
    this.redirected = redirected;
    this.data = data;
  }
}

export interface ApiFetchOptions extends RequestInit {
  timeoutMs?: number;
  skipAuthRedirect?: boolean;
}

export async function apiFetch<T = Record<string, unknown>>(
  input: RequestInfo | URL,
  options: ApiFetchOptions = {}
): Promise<T> {
  const { timeoutMs = 15000, skipAuthRedirect = false, signal, ...init } = options;

  const controller = new AbortController();
  let timedOut = false;
  let timerId: number | null = null;

  const onExternalAbort = () => {
    controller.abort();
  };

  if (signal) {
    if (signal.aborted) {
      controller.abort();
    } else {
      signal.addEventListener("abort", onExternalAbort, { once: true });
    }
  }

  if (timeoutMs > 0 && typeof window !== "undefined") {
    timerId = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
  }

  let res: Response;
  try {
    res = await fetch(input, {
      cache: "no-store",
      credentials: "same-origin",
      ...init,
      signal: controller.signal,
    });
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError" && timedOut) {
      throw new ApiFetchError("Request timed out.", 504, "TIMEOUT");
    }
    throw err;
  } finally {
    if (timerId !== null && typeof window !== "undefined") {
      window.clearTimeout(timerId);
    }
    if (signal) {
      signal.removeEventListener("abort", onExternalAbort);
    }
  }

  const rawText = await res.text();
  let parsed: Record<string, unknown> = {};
  if (rawText) {
    try {
      const json = JSON.parse(rawText) as unknown;
      if (json && typeof json === "object" && !Array.isArray(json)) {
        parsed = json as Record<string, unknown>;
      }
    } catch {
      parsed = {};
    }
  }

  const errorMessage =
    typeof parsed.error === "string" && parsed.error.trim()
      ? parsed.error.trim()
      : res.statusText || `Request failed (${res.status})`;

  if (res.status === 401) {
    if (
      !skipAuthRedirect &&
      typeof window !== "undefined" &&
      window.location.pathname !== "/login"
    ) {
      if (!authRedirectStarted) {
        authRedirectStarted = true;
        await purgeClientAuthCaches({ keepOfflineQueue: true });
        window.location.replace("/login?reason=revoked");
      }
      throw new ApiFetchError(errorMessage, 401, "AUTH_REVOKED", true, parsed);
    }
    throw new ApiFetchError(errorMessage, 401, "AUTH_REVOKED", false, parsed);
  }

  if (
    res.status === 403 &&
    /suspend|expired|campus portal|invalid campus/i.test(errorMessage)
  ) {
    if (
      !skipAuthRedirect &&
      typeof window !== "undefined" &&
      window.location.pathname !== "/login"
    ) {
      if (!authRedirectStarted) {
        authRedirectStarted = true;
        await purgeClientAuthCaches({ keepOfflineQueue: true });
        window.location.replace("/login?reason=suspended");
      }
      throw new ApiFetchError(errorMessage, 403, "TENANT_SUSPENDED", true, parsed);
    }
    throw new ApiFetchError(errorMessage, 403, "TENANT_SUSPENDED", false, parsed);
  }

  if (!res.ok) {
    throw new ApiFetchError(errorMessage, res.status, undefined, false, parsed);
  }

  return parsed as T;
}
