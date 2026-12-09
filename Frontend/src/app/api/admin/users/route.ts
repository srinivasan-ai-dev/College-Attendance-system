import { NextRequest } from "next/server";
import { Role } from "@prisma/client";
import { adminService } from "@backend/services/admin.service";
import { callService, parseJsonObject, requireApiAuth } from "@/lib/gateway";

export async function GET(request: NextRequest) {
  const auth = await requireApiAuth(request, ["SUPER_ADMIN"]);
  if ("error" in auth) return auth.error;

  return callService(
    {
      service: "admin",
      path: "/users",
      method: "GET",
      user: auth.user,
      token: auth.token,
    },
    async () => ({
      status: 200,
      data: { users: await adminService.listUsers(auth.user.tenantId!) },
    })
  );
}

export async function POST(request: NextRequest) {
  const auth = await requireApiAuth(request, ["SUPER_ADMIN"]);
  if ("error" in auth) return auth.error;

  const parsed = await parseJsonObject(request);
  if ("error" in parsed) return parsed.error;
  const body = parsed.body;
  return callService(
    {
      service: "admin",
      path: "/users",
      method: "POST",
      user: auth.user,
      token: auth.token,
      body,
    },
    async () => ({
      status: 201,
      data: {
        user: await adminService.createUser(
          auth.user.tenantId!,
          auth.user.username,
          {
            username: typeof body.username === "string" ? body.username : "",
            password: typeof body.password === "string" ? body.password : "",
            role: typeof body.role === "string" ? (body.role as Role) : ("" as Role),
            department:
              typeof body.department === "string" ? body.department : null,
          }
        ),
      },
    })
  );
}

export async function PATCH(request: NextRequest) {
  const auth = await requireApiAuth(request, ["SUPER_ADMIN"]);
  if ("error" in auth) return auth.error;

  const parsed = await parseJsonObject(request);
  if ("error" in parsed) return parsed.error;
  const body = parsed.body;
  return callService(
    {
      service: "admin",
      path: "/users",
      method: "PATCH",
      user: auth.user,
      token: auth.token,
      body,
    },
    async () => {
      await adminService.resetUserPassword(
        auth.user.tenantId!,
        auth.user.username,
        typeof body.id === "string" ? body.id : "",
        typeof body.password === "string" ? body.password : ""
      );
      return { status: 200, data: { ok: true } };
    }
  );
}

export async function DELETE(request: NextRequest) {
  const auth = await requireApiAuth(request, ["SUPER_ADMIN"]);
  if ("error" in auth) return auth.error;

  const id = request.nextUrl.searchParams.get("id") || "";
  return callService(
    {
      service: "admin",
      path: `/users?id=${encodeURIComponent(id)}`,
      method: "DELETE",
      user: auth.user,
      token: auth.token,
    },
    async () => {
      await adminService.deleteUser(
        auth.user.tenantId!,
        auth.user.username,
        id,
        auth.user.userId
      );
      return { status: 200, data: { ok: true } };
    }
  );
}
