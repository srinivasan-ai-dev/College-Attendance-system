import { createMicroservice, ServiceError } from "../shared/httpServer";
import {
  checkLoginRateLimit,
  clearLoginRateLimit,
  recordFailedLogin,
} from "../shared/rateLimit";
import { authService } from "./auth.service";

const PORT = Number(process.env.AUTH_SERVICE_PORT || 4001);
const app = createMicroservice("auth-service", PORT);

app.route("POST", "/login", "PUBLIC", async ({ body }) => {
  const username = typeof body.username === "string" ? body.username : "";
  const password = typeof body.password === "string" ? body.password : "";
  const tenantSlug =
    typeof body.tenantSlug === "string" ? body.tenantSlug : undefined;
  const userAgent =
    typeof body.userAgent === "string" ? body.userAgent : undefined;
  const ipAddress =
    typeof body.ipAddress === "string" ? body.ipAddress : "microservice";

  const rawSlug = (tenantSlug || "").trim().toLowerCase();
  const normalizedSlug =
    rawSlug === "ceo" ? "platform" : rawSlug || "auto";
  const acctKey = `${normalizedSlug}:${username.trim().toLowerCase()}`;

  const rate = await checkLoginRateLimit(ipAddress, acctKey);
  if (!rate.allowed) {
    throw new ServiceError(
      `Too many failed login attempts. Try again in ${Math.ceil(
        rate.retryAfterSeconds / 60
      )} minute(s).`,
      429
    );
  }

  try {
    const data = await authService.authenticate(username, password, tenantSlug, {
      userAgent,
      ipAddress,
    });
    await clearLoginRateLimit(ipAddress, acctKey);
    return { status: 200, data };
  } catch (err) {
    if (
      err instanceof ServiceError &&
      (err.statusCode === 401 || err.statusCode === 403 || err.statusCode === 400)
    ) {
      await recordFailedLogin(ipAddress, acctKey);
    }
    throw err;
  }
});

app.route(
  "POST",
  "/password",
  ["CEO", "SECURITY", "STAFF", "DEAN", "SUPER_ADMIN"],
  async ({ body, user }) => ({
    status: 200,
    data: await authService.changeOwnPassword(
      user!.userId,
      user!.sessionId,
      user!.role,
      typeof body.currentPassword === "string" ? body.currentPassword : "",
      typeof body.newPassword === "string" ? body.newPassword : ""
    ),
  })
);

app.route("POST", "/logout", "PUBLIC", async ({ user }) => {
  if (user?.sessionId) {
    await authService.revokeCurrentSession(user.sessionId);
  }
  return { status: 200, data: { ok: true } };
});

app.start(PORT);
