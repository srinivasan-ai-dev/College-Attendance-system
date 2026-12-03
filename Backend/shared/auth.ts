import { SignJWT, jwtVerify } from "jose";

export type UserRole = "SECURITY" | "STAFF" | "DEAN" | "SUPER_ADMIN";

export interface JWTPayload {
  userId: string;
  username: string;
  role: UserRole;
  department: string | null;
}

export const AUTH_COOKIE_NAME = "auth_token";
export const JWT_EXPIRY = "7d";

function getJwtSecret(): Uint8Array {
  return new TextEncoder().encode(
    process.env.JWT_SECRET ||
      "gatepass-au-fallback-dev-secret-change-in-production"
  );
}

export async function signAuthToken(payload: JWTPayload): Promise<string> {
  return new SignJWT({ ...payload })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(JWT_EXPIRY)
    .sign(getJwtSecret());
}

export async function verifyAuthToken(
  token: string
): Promise<JWTPayload | null> {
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
