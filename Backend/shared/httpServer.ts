import http from "node:http";
import {
  getSessionAndTenantCached,
  isSessionActiveCached,
  isTenantActive,
} from "../../Database/client";
import {
  AuthUser,
  safeCompareSecret,
  UserRole,
  verifyAuthToken,
} from "./authMiddleware";

try {
  process.loadEnvFile?.();
} catch {
  // Ignore if .env is not present (e.g., cloud env vars)
}

const MAX_BODY_BYTES = 2 * 1024 * 1024; // 2 MB strict request body cap

export class ServiceError extends Error {
  constructor(
    message: string,
    public statusCode: number,
    public extra?: Record<string, unknown>
  ) {
    super(message);
  }
}

export interface ServiceContext {
  method: string;
  path: string;
  query: URLSearchParams;
  body: Record<string, unknown>;
  user: AuthUser | null;
}

export type ServiceHandler = (
  ctx: ServiceContext
) => Promise<{ status?: number; data: unknown }>;

interface RouteDef {
  allowedRoles: UserRole[] | "PUBLIC";
  handler: ServiceHandler;
}

function verifyInternalGatewaySecret(
  headers: http.IncomingHttpHeaders
): boolean {
  const configured = process.env.INTERNAL_SERVICE_SECRET?.trim();
  if (!configured) {
    // Reject unauthenticated microservice traffic in production if shared secret is absent
    return process.env.NODE_ENV !== "production";
  }
  const presented = headers["x-internal-gateway-secret"];
  return typeof presented === "string" && safeCompareSecret(presented, configured);
}

async function resolveAuthenticatedUser(
  headers: http.IncomingHttpHeaders,
  method: string,
  path: string
): Promise<AuthUser | null> {
  // Never fall back to raw spoofable x-user-* headers — require cryptographic JWT
  const authHeader = headers["authorization"];
  if (typeof authHeader !== "string" || !authHeader.startsWith("Bearer ")) {
    return null;
  }

  const verified = await verifyAuthToken(authHeader.slice(7));
  if (!verified) return null;

  const bypassCache =
    method !== "GET" ||
    path.startsWith("/admin") ||
    path.startsWith("/ceo");

  if (verified.role === "CEO") {
    const sessionValid = await isSessionActiveCached(verified.sessionId, {
      bypassCache,
    });
    return sessionValid ? verified : null;
  }

  if (!verified.tenantId) return null;
  const { sessionValid, config } = await getSessionAndTenantCached(
    verified.sessionId,
    verified.tenantId,
    { bypassCache }
  );
  if (!sessionValid || !isTenantActive(config)) return null;

  return verified;
}

function readJsonBody(
  req: http.IncomingMessage
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    req.on("data", (chunk: Buffer) => {
      if (settled) return;
      totalBytes += chunk.length;
      if (totalBytes > MAX_BODY_BYTES) {
        settled = true;
        reject(new ServiceError("Payload too large", 413));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (settled) return;
      const raw = Buffer.concat(chunks).toString("utf-8").trim();
      if (!raw) return resolve({});
      try {
        const parsed = JSON.parse(raw) as unknown;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          reject(new ServiceError("Request body must be a JSON object", 400));
          return;
        }
        resolve(parsed as Record<string, unknown>);
      } catch {
        reject(new ServiceError("Invalid JSON body", 400));
      }
    });
    req.on("error", (err) => {
      if (!settled) reject(err);
    });
  });
}

export function createMicroservice(serviceName: string, defaultPort: number) {
  const routes = new Map<string, RouteDef>();

  const route = (
    method: string,
    path: string,
    allowedRoles: UserRole[] | "PUBLIC",
    handler: ServiceHandler
  ) => {
    routes.set(`${method.toUpperCase()} ${path}`, { allowedRoles, handler });
  };

  const server = http.createServer(async (req, res) => {
    res.setHeader("Content-Type", "application/json");
    res.setHeader("Cache-Control", "no-store, private");
    const method = (req.method || "GET").toUpperCase();
    let url: URL;
    try {
      url = new URL(req.url || "/", `http://localhost:${defaultPort}`);
    } catch {
      res.statusCode = 400;
      res.end(JSON.stringify({ error: "Malformed request URL" }));
      return;
    }
    const path = url.pathname;

    if (method === "GET" && path === "/health") {
      if (!verifyInternalGatewaySecret(req.headers)) {
        res.statusCode = 403;
        res.end(JSON.stringify({ error: "Forbidden" }));
        return;
      }
      res.statusCode = 200;
      res.end(
        JSON.stringify({
          service: serviceName,
          status: "ok",
          timestamp: new Date().toISOString(),
        })
      );
      return;
    }

    const def = routes.get(`${method} ${path}`);
    if (!def) {
      res.statusCode = 404;
      res.end(JSON.stringify({ error: `Route not found: ${method} ${path}` }));
      return;
    }

    try {
      if (!verifyInternalGatewaySecret(req.headers)) {
        throw new ServiceError("Forbidden internal gateway request", 403);
      }

      const user = await resolveAuthenticatedUser(req.headers, method, path);

      if (def.allowedRoles !== "PUBLIC") {
        if (!user) throw new ServiceError("Unauthorized", 401);
        if (!def.allowedRoles.includes(user.role)) {
          throw new ServiceError("Forbidden", 403);
        }
        if (user.role !== "CEO" && !user.tenantId) {
          throw new ServiceError("Tenant context required", 403);
        }
      }

      const body =
        method === "GET" || method === "HEAD" ? {} : await readJsonBody(req);
      const result = await def.handler({
        method,
        path,
        query: url.searchParams,
        body,
        user,
      });

      res.statusCode = result.status ?? 200;
      res.end(JSON.stringify(result.data));
    } catch (err: unknown) {
      if (err instanceof ServiceError) {
        res.statusCode = err.statusCode;
        res.end(
          JSON.stringify({ error: err.message, ...(err.extra || {}) })
        );
        return;
      }

      console.error(`[${serviceName}] Unhandled error:`, err);
      res.statusCode = 500;
      res.end(JSON.stringify({ error: "Internal microservice error" }));
    }
  });

  const host = process.env.SERVICE_HOST || "127.0.0.1";

  return {
    route,
    start: (port = defaultPort) => {
      server.listen(port, host, () => {
        console.log(`[${serviceName}] listening on http://${host}:${port}`);
      });
    },
  };
}
