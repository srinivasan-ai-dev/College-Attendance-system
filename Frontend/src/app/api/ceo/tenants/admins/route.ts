import { NextRequest } from "next/server";
import { ceoService } from "@backend/services/ceo.service";
import { callService, parseJsonObject, requireApiAuth } from "@/lib/gateway";

export async function GET(request: NextRequest) {
  const auth = await requireApiAuth(request, ["CEO"]);
  if ("error" in auth) return auth.error;

  const tenantId = request.nextUrl.searchParams.get("tenantId") || "";
  return callService(
    {
      service: "ceo",
      path: `/tenants/admins?tenantId=${encodeURIComponent(tenantId)}`,
      method: "GET",
      user: auth.user,
      token: auth.token,
    },
    async () => ({
      status: 200,
      data: { admins: await ceoService.listTenantAdmins(tenantId) },
    })
  );
}

export async function POST(request: NextRequest) {
  const auth = await requireApiAuth(request, ["CEO"]);
  if ("error" in auth) return auth.error;

  const parsed = await parseJsonObject(request);
  if ("error" in parsed) return parsed.error;
  const body = parsed.body;
  return callService(
    {
      service: "ceo",
      path: "/tenants/reset-admin",
      method: "POST",
      user: auth.user,
      token: auth.token,
      body,
    },
    async () => ({
      status: 200,
      data: await ceoService.resetTenantAdminPassword(
        auth.user.username,
        typeof body.tenantId === "string" ? body.tenantId : "",
        typeof body.userId === "string" ? body.userId : "",
        typeof body.password === "string" ? body.password : ""
      ),
    })
  );
}
