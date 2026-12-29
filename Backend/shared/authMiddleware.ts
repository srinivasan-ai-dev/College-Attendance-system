import { SignJWT, jwtVerify } from "jose";

export type UserRole = "CEO" | "SECURITY" | "STAFF" | "DEAN" | "SUPER_ADMIN";

export interface AuthUser {
  userId: string;
  username: string;
  role: UserRole;
  department: string | null;
  tenantId: string | null;
  tenantSlug: string | null;
  sessionId: string;
}

export const AUTH_COOKIE_NAME = "auth_token";
const VALID_ROLES = new Set<UserRole>([
  "CEO",
  "SECURITY",
  "STAFF",
  "DEAN",
  "SUPER_ADMIN",
]);

function getJwtSecret(): Uint8Array {
  const envSecret = process.env.JWT_SECRET?.trim();
  if (process.env.NODE_ENV === "production") {
    if (!envSecret || envSecret.length < 32) {
      throw new Error(
        "CRITICAL SECURITY ERROR: JWT_SECRET must be set to at least 32 characters in production."
      );
    }
    return new TextEncoder().encode(envSecret);
  }
  return new TextEncoder().encode(
    envSecret || "gatepass-au-fallback-dev-secret-change-in-production"
  );
}

export function safeCompareSecret(a?: string | null, b?: string | null): boolean {
  if (!a || !b) return false;
  const enc = new TextEncoder();
  const bufA = enc.encode(a);
  const bufB = enc.encode(b);
  const maxLen = Math.max(bufA.length, bufB.length);
  let diff = bufA.length ^ bufB.length;
  for (let i = 0; i < maxLen; i++) {
    diff |= (bufA[i] ?? 0) ^ (bufB[i] ?? 0);
  }
  return diff === 0;
}

export function getSessionTtlSeconds(role: UserRole): number {
  // 7 days (168h) for high-privilege roles, 30 days (720h) for operational staff/guards
  return role === "CEO" || role === "SUPER_ADMIN"
    ? 60 * 60 * 24 * 7
    : 60 * 60 * 24 * 30;
}

export function parseDeviceName(uaRaw?: string | null): string {
  const ua = (uaRaw || "").trim();
  if (!ua) return "Unknown Device";

  let browser = "Browser";
  if (/Edg\//i.test(ua)) browser = "Edge";
  else if (/OPR\/|Opera/i.test(ua)) browser = "Opera";
  else if (/SamsungBrowser/i.test(ua)) browser = "Samsung Internet";
  else if (/Chrome\//i.test(ua) && !/Edg\//i.test(ua)) browser = "Chrome";
  else if (/Firefox\//i.test(ua)) browser = "Firefox";
  else if (/Safari\//i.test(ua) && !/Chrome\//i.test(ua)) browser = "Safari";

  let os = "Unknown OS";
  if (/iPhone/i.test(ua)) os = "iPhone";
  else if (/iPad/i.test(ua)) os = "iPad";
  else if (/Android/i.test(ua)) os = "Android";
  else if (/Windows/i.test(ua)) os = "Windows";
  else if (/Mac OS X|Macintosh/i.test(ua)) os = "macOS";
  else if (/Linux/i.test(ua)) os = "Linux";

  return `${browser} on ${os}`;
}

export async function signAuthToken(payload: AuthUser): Promise<string> {
  if (payload.role === "CEO" && payload.tenantId !== null) {
    throw new Error("CEO token cannot carry a tenantId");
  }
  if (payload.role !== "CEO" && (!payload.tenantId || !payload.tenantId.trim())) {
    throw new Error("Non-CEO token must carry a valid tenantId");
  }
  if (!payload.sessionId || !payload.sessionId.trim()) {
    throw new Error("Auth token must carry a revocable sessionId");
  }

  const expiry =
    payload.role === "CEO" || payload.role === "SUPER_ADMIN" ? "7d" : "30d";

  return new SignJWT({ ...payload })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(expiry)
    .sign(getJwtSecret());
}

export async function verifyAuthToken(token: string): Promise<AuthUser | null> {
  try {
    const { payload } = await jwtVerify(token, getJwtSecret(), {
      algorithms: ["HS256"],
    });
    if (
      typeof payload.userId !== "string" ||
      typeof payload.username !== "string" ||
      typeof payload.role !== "string" ||
      typeof payload.sessionId !== "string" ||
      !payload.sessionId.trim() ||
      !VALID_ROLES.has(payload.role as UserRole)
    ) {
      return null;
    }

    const role = payload.role as UserRole;
    const tenantId =
      typeof payload.tenantId === "string" && payload.tenantId.trim()
        ? payload.tenantId.trim()
        : null;
    const tenantSlug =
      typeof payload.tenantSlug === "string" && payload.tenantSlug.trim()
        ? payload.tenantSlug.trim()
        : null;

    if (role === "CEO" && tenantId !== null) return null;
    if (role !== "CEO" && !tenantId) return null;

    return {
      userId: payload.userId,
      username: payload.username,
      role,
      department:
        typeof payload.department === "string" && payload.department
          ? payload.department
          : null,
      tenantId,
      tenantSlug,
      sessionId: payload.sessionId,
    };
  } catch (err) {
    if (
      err instanceof Error &&
      err.message.includes("CRITICAL SECURITY ERROR")
    ) {
      console.error(err.message);
      throw err;
    }
    return null;
  }
}

export function getHomeRouteForRole(role: UserRole): string {
  switch (role) {
    case "CEO":
      return "/ceo";
    case "SECURITY":
      return "/scan";
    case "STAFF":
      return "/dashboard";
    case "DEAN":
      return "/dean";
    case "SUPER_ADMIN":
      return "/admin";
    default:
      return "/login";
  }
}

export function isRoleAllowedOnPage(role: UserRole, pathname: string): boolean {
  if (role === "CEO") return pathname.startsWith("/ceo");
  if (role === "SECURITY") return pathname.startsWith("/scan");
  if (role === "STAFF") return pathname.startsWith("/dashboard");
  if (role === "DEAN") return pathname.startsWith("/dean");
  if (role === "SUPER_ADMIN") {
    return (
      pathname.startsWith("/admin") ||
      pathname.startsWith("/dean") ||
      pathname.startsWith("/dashboard") ||
      pathname.startsWith("/scan")
    );
  }
  return false;
}

export function isRoleAllowedOnApi(role: UserRole, pathname: string): boolean {
  if (
    pathname === "/api/auth/logout" ||
    pathname === "/api/auth/password" ||
    pathname === "/api/health"
  ) {
    return true;
  }
  if (pathname === "/api/ceo" || pathname.startsWith("/api/ceo/")) {
    return role === "CEO";
  }
  if (role === "CEO") {
    return false;
  }
  if (pathname.startsWith("/api/admin/")) return role === "SUPER_ADMIN";
  if (pathname.startsWith("/api/students/")) {
    return role === "SECURITY" || role === "SUPER_ADMIN";
  }
  if (pathname.startsWith("/api/attendance")) {
    return (
      role === "SECURITY" ||
      role === "STAFF" ||
      role === "DEAN" ||
      role === "SUPER_ADMIN"
    );
  }
  return false;
}

export function hasRole(user: AuthUser | null, allowed?: UserRole[]): boolean {
  if (!user) return false;
  if (!allowed || allowed.length === 0) return true;
  return allowed.includes(user.role);
}
