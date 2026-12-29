import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { NextRequest, NextResponse } from "next/server";
import {
  AUTH_COOKIE_NAME,
  AuthUser,
  hasRole,
  UserRole,
  verifyAuthToken,
} from "@backend/shared/authMiddleware";
import { ServiceError } from "@backend/shared/httpServer";
import {
  CachedTenantConfig,
  getSessionAndTenantCached,
  isSessionActiveCached,
  isTenantActive,
} from "@db/client";

export const SERVICE_URLS = {
  auth: process.env.AUTH_SERVICE_URL || "",
  scanner: process.env.SCANNER_SERVICE_URL || "",
  analytics: process.env.ANALYTICS_SERVICE_URL || "",
  admin: process.env.ADMIN_SERVICE_URL || "",
  ceo: process.env.CEO_SERVICE_URL || "",
};

const MAX_JSON_BODY_BYTES = 2 * 1024 * 1024;
const circuitDownUntil = new Map<string, number>();

export function extractClientIp(request: NextRequest): string {
  if (process.env.VERCEL === "1") {
    const vercelIp = request.headers.get("x-vercel-forwarded-for");
    if (vercelIp) {
      const first = vercelIp.split(",")[0]?.trim();
      if (first) return first;
    }
  }
  const realIp = request.headers.get("x-real-ip")?.trim();
  if (realIp) return realIp;

  const xff = request.headers.get("x-forwarded-for");
  if (xff) {
    const parts = xff
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length > 0) return parts[parts.length - 1];
  }
  return "unknown";
}

export async function parseJsonObject(
  request: NextRequest,
  maxBytes = MAX_JSON_BODY_BYTES
): Promise<
  | { body: Record<string, unknown> }
  | { error: NextResponse }
> {
  const contentLength = Number(request.headers.get("content-length") || "0");
  if (contentLength > maxBytes) {
    return {
      error: NextResponse.json(
        { error: "Payload too large" },
        { status: 413 }
      ),
    };
  }

  try {
    const raw = await request.text();
    if (Buffer.byteLength(raw, "utf8") > maxBytes) {
      return {
        error: NextResponse.json(
          { error: "Payload too large" },
          { status: 413 }
        ),
      };
    }
    const trimmed = raw.trim();
    if (!trimmed) {
      return { body: {} };
    }
    const parsed = JSON.parse(trimmed) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {
        error: NextResponse.json(
          { error: "Request body must be a JSON object" },
          { status: 400 }
        ),
      };
    }
    return { body: parsed as Record<string, unknown> };
  } catch {
    return {
      error: NextResponse.json(
        { error: "Invalid JSON body" },
        { status: 400 }
      ),
    };
  }
}

export async function requireApiAuth(
  request: NextRequest,
  allowedRoles?: UserRole[]
): Promise<{ user: AuthUser; token: string } | { error: NextResponse }> {
  const token = request.cookies.get(AUTH_COOKIE_NAME)?.value;
  if (!token) {
    return {
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    };
  }

  const user = await verifyAuthToken(token);
  if (!user) {
    return {
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    };
  }

  if (!hasRole(user, allowedRoles)) {
    return {
      error: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
    };
  }

  const bypassCache =
    request.method !== "GET" ||
    request.nextUrl.pathname.startsWith("/api/admin/") ||
    request.nextUrl.pathname.startsWith("/api/ceo/");

  if (user.role === "CEO") {
    const sessionValid = await isSessionActiveCached(user.sessionId, {
      bypassCache,
    });
    if (!sessionValid) {
      return {
        error: NextResponse.json(
          { error: "Session revoked or expired. Please sign in again." },
          { status: 401 }
        ),
      };
    }
    return { user, token };
  }

  if (!user.tenantId) {
    return {
      error: NextResponse.json(
        { error: "Invalid campus session" },
        { status: 403 }
      ),
    };
  }

  const { sessionValid, config } = await getSessionAndTenantCached(
    user.sessionId,
    user.tenantId,
    { bypassCache }
  );

  if (!sessionValid) {
    return {
      error: NextResponse.json(
        { error: "Session revoked or expired. Please sign in again." },
        { status: 401 }
      ),
    };
  }

  if (!isTenantActive(config)) {
    return {
      error: NextResponse.json(
        {
          error:
            "This campus portal is temporarily suspended or expired.",
        },
        { status: 403 }
      ),
    };
  }

  return { user, token };
}

export async function requirePageSession(
  allowedRoles: Array<Exclude<UserRole, "CEO">>
): Promise<{ user: AuthUser & { tenantId: string }; config: CachedTenantConfig }> {
  const cookieStore = await cookies();
  const token = cookieStore.get(AUTH_COOKIE_NAME)?.value;
  if (!token) redirect("/login");

  const user = await verifyAuthToken(token);
  if (!user || !hasRole(user, allowedRoles) || !user.tenantId) {
    redirect("/login");
  }

  const { sessionValid, config } = await getSessionAndTenantCached(
    user.sessionId,
    user.tenantId,
    { bypassCache: true }
  );
  if (!sessionValid) {
    redirect("/login?reason=revoked");
  }

  if (!config || !isTenantActive(config)) {
    redirect("/login?reason=suspended");
  }

  return {
    user: user as AuthUser & { tenantId: string },
    config,
  };
}

export async function requireCeoSession(): Promise<{ user: AuthUser }> {
  const cookieStore = await cookies();
  const token = cookieStore.get(AUTH_COOKIE_NAME)?.value;
  if (!token) redirect("/login");

  const user = await verifyAuthToken(token);
  if (!user || user.role !== "CEO" || user.tenantId !== null) {
    redirect("/login");
  }

  const sessionValid = await isSessionActiveCached(user.sessionId, {
    bypassCache: true,
  });
  if (!sessionValid) {
    redirect("/login?reason=revoked");
  }

  return { user };
}

export async function callService<T>(
  options: {
    service: keyof typeof SERVICE_URLS;
    path: string;
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
    user?: AuthUser | null;
    token?: string;
    body?: unknown;
  },
  fallback: () => Promise<{ status?: number; data: T }>
): Promise<NextResponse> {
  const configuredUrl = SERVICE_URLS[options.service];
  const useExternalHttp =
    Boolean(configuredUrl) || process.env.USE_MICROSERVICES === "true";

  const downUntil = circuitDownUntil.get(options.service) || 0;

  if (useExternalHttp && Date.now() > downUntil) {
    const defaultPortMap: Record<keyof typeof SERVICE_URLS, number> = {
      auth: 4001,
      scanner: 4002,
      analytics: 4003,
      admin: 4004,
      ceo: 4005,
    };
    const baseUrl =
      configuredUrl || `http://127.0.0.1:${defaultPortMap[options.service]}`;
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (process.env.INTERNAL_SERVICE_SECRET) {
      headers["x-internal-gateway-secret"] =
        process.env.INTERNAL_SERVICE_SECRET;
    }
    if (options.token) {
      headers["Authorization"] = `Bearer ${options.token}`;
    }

    try {
      const res = await fetch(`${baseUrl}${options.path}`, {
        method: options.method,
        headers,
        body:
          options.method === "GET" || options.body === undefined
            ? undefined
            : JSON.stringify(options.body),
        cache: "no-store",
        signal: AbortSignal.timeout(5000),
      });

      const text = await res.text();
      let data: unknown = {};
      if (text) {
        try {
          data = JSON.parse(text);
        } catch {
          return NextResponse.json(
            { error: "Upstream service returned invalid response" },
            { status: 502, headers: { "Cache-Control": "no-store, private" } }
          );
        }
      }
      return NextResponse.json(data, {
        status: res.status,
        headers: { "Cache-Control": "no-store, private" },
      });
    } catch (err) {
      // Never double-execute non-GET mutations on timeout after HTTP dispatch
      const isTimeout =
        err instanceof Error &&
        (err.name === "TimeoutError" || err.name === "AbortError");
      if (isTimeout && options.method !== "GET") {
        return NextResponse.json(
          { error: "Upstream service timed out" },
          { status: 504, headers: { "Cache-Control": "no-store, private" } }
        );
      }
      circuitDownUntil.set(options.service, Date.now() + 5000);
    }
  }

  try {
    const result = await fallback();
    return NextResponse.json(result.data, {
      status: result.status ?? 200,
      headers: { "Cache-Control": "no-store, private" },
    });
  } catch (err) {
    if (err instanceof ServiceError) {
      return NextResponse.json(
        { error: err.message, ...(err.extra || {}) },
        {
          status: err.statusCode,
          headers: { "Cache-Control": "no-store, private" },
        }
      );
    }
    console.error(`[gateway:${options.service}]`, err);
    return NextResponse.json(
      { error: "Service request failed" },
      { status: 500, headers: { "Cache-Control": "no-store, private" } }
    );
  }
}
