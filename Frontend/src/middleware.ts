import { NextRequest, NextResponse } from "next/server";
import {
  AUTH_COOKIE_NAME,
  getHomeRouteForRole,
  isRoleAllowedOnApi,
  isRoleAllowedOnPage,
  verifyAuthToken,
} from "@backend/shared/authMiddleware";

const PUBLIC_PATHS = [
  "/login",
  "/api/auth/login",
  "/api/health",
  "/manifest.json",
  "/icon-192.png",
  "/icon-512.png",
  "/apple-touch-icon.png",
  "/logo.jpg",
  "/sw.js",
];

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  if (
    pathname.startsWith("/_next") ||
    pathname === "/favicon.ico" ||
    pathname === "/icon.jpg"
  ) {
    return NextResponse.next();
  }

  const token = request.cookies.get(AUTH_COOKIE_NAME)?.value;
  const user = token ? await verifyAuthToken(token) : null;

  // If already logged in and visiting /login (unless forced out via ?reason=...), redirect to home screen
  if (
    pathname === "/login" &&
    user &&
    !request.nextUrl.searchParams.has("reason")
  ) {
    return NextResponse.redirect(
      new URL(getHomeRouteForRole(user.role), request.url)
    );
  }

  if (PUBLIC_PATHS.some((p) => pathname === p || pathname.startsWith(p + "/"))) {
    return NextResponse.next();
  }

  if (!user) {
    if (pathname.startsWith("/api/")) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    return NextResponse.redirect(new URL("/login", request.url));
  }

  if (pathname.startsWith("/api/")) {
    if (!isRoleAllowedOnApi(user.role, pathname)) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    return NextResponse.next();
  }

  if (pathname === "/" || !isRoleAllowedOnPage(user.role, pathname)) {
    return NextResponse.redirect(
      new URL(getHomeRouteForRole(user.role), request.url)
    );
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|icon.jpg|icon-192.png|icon-512.png|apple-touch-icon.png|logo.jpg).*)",
  ],
};
