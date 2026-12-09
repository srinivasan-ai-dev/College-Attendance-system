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
  "/api/auth/logout",
  "/api/health",
  "/manifest.json",
  "/icon-192.png",
  "/icon-512.png",
  "/apple-touch-icon.png",
  "/logo.jpg",
  "/sw.js",
];

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function isValidSameOrigin(request: NextRequest): boolean {
  const secFetchSite = request.headers.get("sec-fetch-site");
  if (secFetchSite === "cross-site") {
    return false;
  }

  const origin = request.headers.get("origin");
  if (!origin) {
    // Same-origin non-browser requests or browsers omitting Origin when safe
    return true;
  }

  const expectedHost = (
    request.headers.get("x-forwarded-host") ||
    request.headers.get("host") ||
    ""
  ).toLowerCase();

  if (!expectedHost) return false;
  try {
    const parsedOrigin = new URL(origin);
    return parsedOrigin.host.toLowerCase() === expectedHost;
  } catch {
    return false;
  }
}

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  if (
    pathname.startsWith("/_next") ||
    pathname === "/favicon.ico" ||
    pathname === "/icon.jpg"
  ) {
    return NextResponse.next();
  }

  // CSRF Origin & Sec-Fetch-Site protection on all mutating API requests
  if (pathname.startsWith("/api/") && MUTATING_METHODS.has(request.method)) {
    if (!isValidSameOrigin(request)) {
      return NextResponse.json(
        { error: "Cross-origin request forbidden" },
        { status: 403 }
      );
    }
  }

  const token = request.cookies.get(AUTH_COOKIE_NAME)?.value;
  const user = token ? await verifyAuthToken(token) : null;

  // Redirect already authenticated users off /login (unless forced out via ?reason=...)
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
    const res = NextResponse.next();
    res.headers.set("Cache-Control", "no-store, private");
    return res;
  }

  if (pathname === "/" || !isRoleAllowedOnPage(user.role, pathname)) {
    return NextResponse.redirect(
      new URL(getHomeRouteForRole(user.role), request.url)
    );
  }

  const res = NextResponse.next();
  res.headers.set("Cache-Control", "no-store, private");
  return res;
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|icon.jpg|icon-192.png|icon-512.png|apple-touch-icon.png|logo.jpg).*)",
  ],
};
