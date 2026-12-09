import { NextRequest } from "next/server";
import { adminService, DbTableName } from "@backend/services/admin.service";
import { callService, parseJsonObject, requireApiAuth } from "@/lib/gateway";

export async function GET(request: NextRequest) {
  const auth = await requireApiAuth(request, ["SUPER_ADMIN"]);
  if ("error" in auth) return auth.error;

  const sp = request.nextUrl.searchParams;
  return callService(
    {
      service: "admin",
      path: `/db?${sp.toString()}`,
      method: "GET",
      user: auth.user,
      token: auth.token,
    },
    async () => ({
      status: 200,
      data: await adminService.queryDatabase(auth.user.tenantId!, {
        table: (sp.get("table") || "Student") as DbTableName,
        department: sp.get("department") || undefined,
        batchYear: sp.get("batchYear") || undefined,
        dateKey: sp.get("dateKey") || undefined,
        role: sp.get("role") || undefined,
        search: sp.get("search") || undefined,
      }),
    })
  );
}

export async function PATCH(request: NextRequest) {
  const auth = await requireApiAuth(request, ["SUPER_ADMIN"]);
  if ("error" in auth) return auth.error;

  const parsed = await parseJsonObject(request);
  if ("error" in parsed) return parsed.error;
  const body = parsed.body;
  const payload =
    body.payload && typeof body.payload === "object" && !Array.isArray(body.payload)
      ? (body.payload as Record<string, unknown>)
      : {};
  return callService(
    {
      service: "admin",
      path: "/db",
      method: "PATCH",
      user: auth.user,
      token: auth.token,
      body,
    },
    async () => ({
      status: 200,
      data: {
        row: await adminService.updateDbRecord(
          auth.user.tenantId!,
          auth.user.username,
          (typeof body.table === "string" ? body.table : "") as DbTableName,
          payload
        ),
      },
    })
  );
}

export async function DELETE(request: NextRequest) {
  const auth = await requireApiAuth(request, ["SUPER_ADMIN"]);
  if ("error" in auth) return auth.error;

  const parsed = await parseJsonObject(request);
  if ("error" in parsed) return parsed.error;
  const body = parsed.body;
  const key =
    body.key && typeof body.key === "object" && !Array.isArray(body.key)
      ? (body.key as Record<string, string>)
      : {};
  return callService(
    {
      service: "admin",
      path: "/db",
      method: "DELETE",
      user: auth.user,
      token: auth.token,
      body,
    },
    async () => ({
      status: 200,
      data: await adminService.deleteDbRecord(
        auth.user.tenantId!,
        auth.user.username,
        auth.user.userId,
        (typeof body.table === "string" ? body.table : "") as DbTableName,
        key
      ),
    })
  );
}
