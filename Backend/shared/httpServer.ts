import http from "node:http";
import { AuthUser, UserRole, verifyAuthToken } from "./authMiddleware";

try {
  // Node 20.12+ / 24 native .env loader (zero external dependency)
  process.loadEnvFile?.();
} catch {
  // Ignore if .env is not present (e.g., cloud env vars)
}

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

async function resolveUser(
  headers: http.IncomingHttpHeaders
): Promise<AuthUser | null> {
  // Always prefer cryptographic JWT bearer verification
  const authHeader = headers["authorization"];
  if (typeof authHeader === "string" && authHeader.startsWith("Bearer ")) {
    const verified = await verifyAuthToken(authHeader.slice(7));
    if (verified) return verified;
  }

  const userId = headers["x-user-id"];
  const username = headers["x-user-name"];
  const role = headers["x-user-role"];
  const department = headers["x-user-dept"];
  const tenantIdHeader = headers["x-tenant-id"];
  const tenantSlugHeader = headers["x-tenant-slug"];
  const sessionIdHeader = headers["x-session-id"];

  if (
    typeof userId === "string" &&
    typeof username === "string" &&
    typeof role === "string" &&
    typeof sessionIdHeader === "string" &&
    sessionIdHeader.trim()
  ) {
    const parsedRole = role as UserRole;
    const tenantId =
      typeof tenantIdHeader === "string" && tenantIdHeader.trim()
        ? tenantIdHeader.trim()
        : null;
    const tenantSlug =
      typeof tenantSlugHeader === "string" && tenantSlugHeader.trim()
        ? tenantSlugHeader.trim()
        : null;

    if (parsedRole !== "CEO" && !tenantId) return null;
    if (parsedRole === "CEO" && tenantId !== null) return null;

    return {
      userId,
      username,
      role: parsedRole,
      department:
        typeof department === "string" && department ? department : null,
      tenantId,
      tenantSlug,
      sessionId: sessionIdHeader.trim(),
    };
  }
  return null;
}

function readJsonBody(
  req: http.IncomingMessage
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf-8").trim();
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw) as Record<string, unknown>);
      } catch {
        reject(new ServiceError("Invalid JSON body", 400));
      }
    });
    req.on("error", reject);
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
    const method = (req.method || "GET").toUpperCase();
    const url = new URL(req.url || "/", `http://localhost:${defaultPort}`);
    const path = url.pathname;

    if (method === "GET" && path === "/health") {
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
      const user = await resolveUser(req.headers);

      // Shared DRY RBAC enforcement at the microservice boundary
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
      const statusCode =
        err instanceof ServiceError ? err.statusCode : 500;
      const extra = err instanceof ServiceError ? err.extra || {} : {};
      const message =
        err instanceof Error ? err.message : "Internal microservice error";

      res.statusCode = statusCode;
      res.end(JSON.stringify({ error: message, ...extra }));
    }
  });

  return {
    route,
    start: (port = defaultPort) => {
      server.listen(port, () => {
        console.log(`[${serviceName}] listening on http://localhost:${port}`);
      });
    },
  };
}
