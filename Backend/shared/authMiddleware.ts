import { SignJWT, jwtVerify } from "jose";

export type UserRole = "SECURITY" | "STAFF" | "DEAN" | "SUPER_ADMIN";

export interface AuthUser {
  userId: string;
  username: string;
  role: UserRole;
  department: string | null;
}

export const AUTH_COOKIE_NAME = "auth_token";

function getJwtSecret(): Uint8Array {
  return new TextEncoder().encode(
    process.env.JWT_SECRET ||
      "gatepass-au-fallback-dev-secret-change-in-production"
  );
}

export async function signAuthToken(payload: AuthUser): Promise<string> {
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
      typeof payload.userId === "string" &&
      typeof payload.username === "string" &&
      typeof payload.role === "string"
    ) {
      return {
        userId: payload.userId,
        username: payload.username,
        role: payload.role as UserRole,
        department:
          typeof payload.department === "string" ? payload.department : null,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function getHomeRouteForRole(role: UserRole): string {
  switch (role) {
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
