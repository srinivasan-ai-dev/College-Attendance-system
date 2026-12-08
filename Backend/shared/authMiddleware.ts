import { SignJWT, jwtVerify } from "jose";

export type UserRole = "CEO" | "SECURITY" | "STAFF" | "DEAN" | "SUPER_ADMIN";

export interface AuthUser {
  userId: string;
  username: string;
  role: UserRole;
  department: string | null;
  tenantId: string | null;
  tenantSlug: string | null;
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
  return new TextEncoder().encode(
    process.env.JWT_SECRET ||
      "gatepass-au-fallback-dev-secret-change-in-production"
  );
}

export async function signAuthToken(payload: AuthUser): Promise<string> {
  if (payload.role === "CEO" && payload.tenantId !== null) {
    throw new Error("CEO token cannot carry a tenantId");
  }
  if (payload.role !== "CEO" && (!payload.tenantId || !payload.tenantId.trim())) {
    throw new Error("Non-CEO token must carry a valid tenantId");
  }

  return new SignJWT({ ...payload })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("30d")
    .sign(getJwtSecret());
}

export async function verifyAuthToken(token: string): Promise<AuthUser | null> {
  try {
    const { payload } = await jwtVerify(token, getJwtSecret());
    if (
      typeof payload.userId !== "string" ||
      typeof payload.username !== "string" ||
      typeof payload.role !== "string" ||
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

    // Enforce strict tenant isolation invariants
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
    };
  } catch {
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
  if (pathname === "/api/auth/logout") return true;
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
  return true;
}

export function hasRole(user: AuthUser | null, allowed?: UserRole[]): boolean {
  if (!user) return false;
  if (!allowed || allowed.length === 0) return true;
  return allowed.includes(user.role);
}
