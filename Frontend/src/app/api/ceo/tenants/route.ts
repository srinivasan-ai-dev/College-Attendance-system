import { NextRequest } from "next/server";
import { ceoService } from "@backend/services/ceo.service";
import { callService, parseJsonObject, requireApiAuth } from "@/lib/gateway";

export async function POST(request: NextRequest) {
  const auth = await requireApiAuth(request, ["CEO"]);
  if ("error" in auth) return auth.error;

  const parsed = await parseJsonObject(request);
  if ("error" in parsed) return parsed.error;
  const body = parsed.body;
  return callService(
    {
      service: "ceo",
      path: "/tenants",
      method: "POST",
      user: auth.user,
      token: auth.token,
      body,
    },
    async () => ({
      status: 201,
      data: {
        tenant: await ceoService.createTenant(auth.user.username, {
          slug: typeof body.slug === "string" ? body.slug : "",
          name: typeof body.name === "string" ? body.name : "",
          cutoffTime:
            typeof body.cutoffTime === "string" ? body.cutoffTime : undefined,
          plan: typeof body.plan === "string" ? body.plan : undefined,
          maxStudents:
            typeof body.maxStudents === "number" ? body.maxStudents : undefined,
          maxUsers:
            typeof body.maxUsers === "number" ? body.maxUsers : undefined,
          expiresAt: typeof body.expiresAt === "string" ? body.expiresAt : null,
          deptMapJson:
            body.deptMapJson &&
            typeof body.deptMapJson === "object" &&
            !Array.isArray(body.deptMapJson)
              ? (body.deptMapJson as Record<string, string>)
              : undefined,
          adminUsername:
            typeof body.adminUsername === "string" ? body.adminUsername : "",
          adminPassword:
            typeof body.adminPassword === "string" ? body.adminPassword : "",
        }),
      },
    })
  );
}

export async function PATCH(request: NextRequest) {
  const auth = await requireApiAuth(request, ["CEO"]);
  if ("error" in auth) return auth.error;

  const parsed = await parseJsonObject(request);
  if ("error" in parsed) return parsed.error;
  const body = parsed.body;
  return callService(
    {
      service: "ceo",
      path: "/tenants",
      method: "PATCH",
      user: auth.user,
      token: auth.token,
      body,
    },
    async () => ({
      status: 200,
      data: {
        tenant: await ceoService.updateTenant(
          auth.user.username,
          typeof body.tenantId === "string" ? body.tenantId : "",
          {
            name: typeof body.name === "string" ? body.name : undefined,
            plan: typeof body.plan === "string" ? body.plan : undefined,
            maxStudents:
              typeof body.maxStudents === "number"
                ? body.maxStudents
                : undefined,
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
    })
  );
}

export async function DELETE(request: NextRequest) {
  const auth = await requireApiAuth(request, ["CEO"]);
  if ("error" in auth) return auth.error;

  const parsed = await parseJsonObject(request);
  if ("error" in parsed) return parsed.error;
  const body = parsed.body;
  return callService(
    {
      service: "ceo",
      path: "/tenants",
      method: "DELETE",
      user: auth.user,
      token: auth.token,
      body,
    },
    async () => ({
      status: 200,
      data: await ceoService.deleteTenant(
        auth.user.username,
        typeof body.tenantId === "string" ? body.tenantId : "",
        typeof body.confirmSlug === "string" ? body.confirmSlug : ""
      ),
    })
  );
}
