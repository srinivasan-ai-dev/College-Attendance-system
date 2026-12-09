import { createMicroservice } from "../shared/httpServer";
import { authService } from "./auth.service";
import { ceoService } from "./ceo.service";

const PORT = Number(process.env.CEO_SERVICE_PORT || 4005);
const app = createMicroservice("ceo-service", PORT);

app.route("GET", "/overview", ["CEO"], async () => ({
  status: 200,
  data: await ceoService.getPlatformOverview(),
}));

app.route("GET", "/sessions", ["CEO"], async ({ user }) => ({
  status: 200,
  data: {
    sessions: await authService.listOwnSessions(user!.userId, user!.sessionId),
  },
}));

app.route("DELETE", "/sessions", ["CEO"], async ({ query, user }) => ({
  status: 200,
  data: await authService.revokeOwnSession(user!.userId, query.get("id") || ""),
}));

app.route("POST", "/tenants", ["CEO"], async ({ body, user }) => ({
  status: 201,
  data: {
    tenant: await ceoService.createTenant(user!.username, {
      slug: typeof body.slug === "string" ? body.slug : "",
      name: typeof body.name === "string" ? body.name : "",
      cutoffTime:
        typeof body.cutoffTime === "string" ? body.cutoffTime : undefined,
      plan: typeof body.plan === "string" ? body.plan : undefined,
      maxStudents:
        typeof body.maxStudents === "number" ? body.maxStudents : undefined,
      maxUsers: typeof body.maxUsers === "number" ? body.maxUsers : undefined,
      expiresAt: typeof body.expiresAt === "string" ? body.expiresAt : null,
      deptMapJson:
        body.deptMapJson && typeof body.deptMapJson === "object"
          ? (body.deptMapJson as Record<string, string>)
          : undefined,
      adminUsername:
        typeof body.adminUsername === "string" ? body.adminUsername : "",
      adminPassword:
        typeof body.adminPassword === "string" ? body.adminPassword : "",
    }),
  },
}));

app.route("PATCH", "/tenants", ["CEO"], async ({ body, user }) => ({
  status: 200,
  data: {
    tenant: await ceoService.updateTenant(
      user!.username,
      typeof body.tenantId === "string" ? body.tenantId : "",
      {
        name: typeof body.name === "string" ? body.name : undefined,
        plan: typeof body.plan === "string" ? body.plan : undefined,
        maxStudents:
          typeof body.maxStudents === "number" ? body.maxStudents : undefined,
        maxUsers:
          typeof body.maxUsers === "number" ? body.maxUsers : undefined,
        isActive:
          typeof body.isActive === "boolean" ? body.isActive : undefined,
        expiresAt:
          body.expiresAt === null || typeof body.expiresAt === "string"
            ? (body.expiresAt as string | null)
            : undefined,
        cutoffTime:
          typeof body.cutoffTime === "string" ? body.cutoffTime : undefined,
      }
    ),
  },
}));

app.route("DELETE", "/tenants", ["CEO"], async ({ body, user }) => ({
  status: 200,
  data: await ceoService.deleteTenant(
    user!.username,
    typeof body.tenantId === "string" ? body.tenantId : "",
    typeof body.confirmSlug === "string" ? body.confirmSlug : ""
  ),
}));

app.route("GET", "/tenants/admins", ["CEO"], async ({ query }) => ({
  status: 200,
  data: {
    admins: await ceoService.listTenantAdmins(query.get("tenantId") || ""),
  },
}));

app.route("POST", "/tenants/reset-admin", ["CEO"], async ({ body, user }) => ({
  status: 200,
  data: await ceoService.resetTenantAdminPassword(
    user!.username,
    typeof body.tenantId === "string" ? body.tenantId : "",
    typeof body.userId === "string" ? body.userId : "",
    typeof body.password === "string" ? body.password : ""
  ),
}));

app.start(PORT);
