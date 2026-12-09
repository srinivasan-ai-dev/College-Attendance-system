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
  getTenantConfigCached,
  isSessionActiveCached,
  isTenantActive,
} from "@db/client";

export const SERVICE_URLS = {
  auth: process.env.AUTH_SERVICE_URL || "http://localhost:4001",
  scanner: process.env.SCANNER_SERVICE_URL || "http://localhost:4002",
  analytics: process.env.ANALYTICS_SERVICE_URL || "http://localhost:4003",
  admin: process.env.ADMIN_SERVICE_URL || "http://localhost:4004",
  ceo: process.env.CEO_SERVICE_URL || "http://localhost:4005",
};

const circuitDownUntil = new Map<string, number>();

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

  const sessionValid = await isSessionActiveCached(user.sessionId);
  if (!sessionValid) {
    return {
      error: NextResponse.json(
        { error: "Session revoked or expired. Please sign in again." },
        { status: 401 }
      ),
    };
  }

  if (user.role !== "CEO") {
    if (!user.tenantId) {
      return {
        error: NextResponse.json(
          { error: "Invalid campus session" },
          { status: 403 }
        ),
      };
    }

    const config = await getTenantConfigCached(user.tenantId);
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

  const sessionValid = await isSessionActiveCached(user.sessionId);
  if (!sessionValid) {
    redirect("/login?reason=revoked");
  }

  const config = await getTenantConfigCached(user.tenantId);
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

  const sessionValid = await isSessionActiveCached(user.sessionId);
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
  const baseUrl = SERVICE_URLS[options.service];
  const downUntil = circuitDownUntil.get(options.service) || 0;

  if (Date.now() > downUntil) {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (options.token) {
      headers["Authorization"] = `Bearer ${options.token}`;
    }
    if (options.user) {
      headers["x-user-id"] = options.user.userId;
      headers["x-user-name"] = options.user.username;
      headers["x-user-role"] = options.user.role;
      headers["x-session-id"] = options.user.sessionId;
      if (options.user.department) {
        headers["x-user-dept"] = options.user.department;
      }
      if (options.user.tenantId) {
        headers["x-tenant-id"] = options.user.tenantId;
      }
      if (options.user.tenantSlug) {
        headers["x-tenant-slug"] = options.user.tenantSlug;
      }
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
      const data = text ? JSON.parse(text) : {};
      return NextResponse.json(data, { status: res.status });
    } catch {
      circuitDownUntil.set(options.service, Date.now() + 5000);
    }
  }

  try {
    const result = await fallback();
    return NextResponse.json(result.data, { status: result.status ?? 200 });
  } catch (err) {
    if (err instanceof ServiceError) {
      return NextResponse.json(
        { error: err.message, ...(err.extra || {}) },
        { status: err.statusCode }
      );
    }
    console.error(`[gateway:${options.service}]`, err);
    return NextResponse.json(
      { error: "Service request failed" },
      { status: 500 }
    );
  }
}
