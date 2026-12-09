import { Role } from "@prisma/client";
import { createMicroservice } from "../shared/httpServer";
import {
  adminService,
  DbTableName,
  StudentImportInput,
} from "./admin.service";

const PORT = Number(process.env.ADMIN_SERVICE_PORT || 4004);
const app = createMicroservice("admin-service", PORT);

app.route("POST", "/students", ["SUPER_ADMIN"], async ({ body, user }) => {
  if (!Array.isArray(body.students)) {
    return {
      status: 400,
      data: { error: "Expected an array of students." },
    };
  }
  return {
    status: 200,
    data: await adminService.bulkImportStudents(
      user!.tenantId!,
      body.students as StudentImportInput[],
      user!.username
    ),
  };
});

app.route(
  "POST",
  "/students/resolve",
  ["SUPER_ADMIN"],
  async ({ body, user }) => ({
    status: 200,
    data: await adminService.resolveUnregisteredStudent(
      user!.tenantId!,
      user!.username,
      {
        regNo: typeof body.regNo === "string" ? body.regNo : "",
        name: typeof body.name === "string" ? body.name : "",
        department:
          typeof body.department === "string" ? body.department : undefined,
      }
    ),
  })
);

app.route("GET", "/students/batches", ["SUPER_ADMIN"], async ({ user }) => ({
  status: 200,
  data: await adminService.getBatchSummaries(user!.tenantId!),
}));

app.route(
  "POST",
  "/students/archive-batch",
  ["SUPER_ADMIN"],
  async ({ body, user }) => ({
    status: 200,
    data: await adminService.archiveGraduatedBatch(
      user!.tenantId!,
      user!.username,
      Number(body.batchYear)
    ),
  })
);

app.route(
  "POST",
  "/students/restore-batch",
  ["SUPER_ADMIN"],
  async ({ body, user }) => ({
    status: 200,
    data: await adminService.restoreGraduatedBatch(
      user!.tenantId!,
      user!.username,
      Number(body.batchYear)
    ),
  })
);

app.route("GET", "/users", ["SUPER_ADMIN"], async ({ user }) => ({
  status: 200,
  data: { users: await adminService.listUsers(user!.tenantId!) },
}));

app.route("POST", "/users", ["SUPER_ADMIN"], async ({ body, user }) => ({
  status: 201,
  data: {
    user: await adminService.createUser(user!.tenantId!, user!.username, {
      username: typeof body.username === "string" ? body.username : "",
      password: typeof body.password === "string" ? body.password : "",
      role: body.role as Role,
      department:
        typeof body.department === "string" ? body.department : null,
    }),
  },
}));

app.route("PATCH", "/users", ["SUPER_ADMIN"], async ({ body, user }) => {
  await adminService.resetUserPassword(
    user!.tenantId!,
    user!.username,
    typeof body.id === "string" ? body.id : "",
    typeof body.password === "string" ? body.password : ""
  );
  return { status: 200, data: { ok: true } };
});

app.route("DELETE", "/users", ["SUPER_ADMIN"], async ({ query, user }) => {
  await adminService.deleteUser(
    user!.tenantId!,
    user!.username,
    query.get("id") || "",
    user!.userId
  );
  return { status: 200, data: { ok: true } };
});

app.route("PUT", "/settings", ["SUPER_ADMIN"], async ({ body, user }) => ({
  status: 200,
  data: {
    config: await adminService.updateSettings(user!.tenantId!, user!.username, {
      collegeName:
        typeof body.collegeName === "string" ? body.collegeName : undefined,
      cutoffTime:
        typeof body.cutoffTime === "string" ? body.cutoffTime : undefined,
      deptMapJson: body.deptMapJson as Record<string, string> | undefined,
    }),
  },
}));

app.route("DELETE", "/settings", ["SUPER_ADMIN"], async ({ user }) => ({
  status: 200,
  data: await adminService.purgeOldRecords(user!.tenantId!, user!.username),
}));

app.route("GET", "/audit-logs", ["SUPER_ADMIN"], async ({ user }) => ({
  status: 200,
  data: { logs: await adminService.listAuditLogs(user!.tenantId!, 50) },
}));

app.route("GET", "/sessions", ["SUPER_ADMIN"], async ({ user }) => ({
  status: 200,
  data: {
    sessions: await adminService.listActiveSessions(
      user!.tenantId!,
      user!.sessionId
    ),
  },
}));

app.route("DELETE", "/sessions", ["SUPER_ADMIN"], async ({ query, user }) => ({
  status: 200,
  data: await adminService.revokeSession(
    user!.tenantId!,
    user!.username,
    query.get("id") || ""
  ),
}));

app.route("POST", "/sessions/revoke-all", ["SUPER_ADMIN"], async ({ user }) => ({
  status: 200,
  data: await adminService.revokeAllOtherSessions(
    user!.tenantId!,
    user!.username,
    user!.sessionId
  ),
}));

app.route("GET", "/db", ["SUPER_ADMIN"], async ({ query, user }) => ({
  status: 200,
  data: await adminService.queryDatabase(user!.tenantId!, {
    table: (query.get("table") || "Student") as DbTableName,
    department: query.get("department") || undefined,
    batchYear: query.get("batchYear") || undefined,
    dateKey: query.get("dateKey") || undefined,
    role: query.get("role") || undefined,
    search: query.get("search") || undefined,
  }),
}));

app.route("PATCH", "/db", ["SUPER_ADMIN"], async ({ body, user }) => ({
  status: 200,
  data: {
    row: await adminService.updateDbRecord(
      user!.tenantId!,
      user!.username,
      body.table as DbTableName,
      (body.payload || {}) as Record<string, unknown>
    ),
  },
}));

app.route("DELETE", "/db", ["SUPER_ADMIN"], async ({ body, user }) => ({
  status: 200,
  data: await adminService.deleteDbRecord(
    user!.tenantId!,
    user!.username,
    user!.userId,
    body.table as DbTableName,
    (body.key || {}) as Record<string, string>
  ),
}));

app.route("GET", "/overview", ["SUPER_ADMIN"], async ({ user }) => ({
  status: 200,
  data: await adminService.getOverview(user!.tenantId!, user!.sessionId),
}));

app.start(PORT);
