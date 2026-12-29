import bcrypt from "bcryptjs";
import { Role } from "@prisma/client";
import { invalidateSessionCache, prisma } from "../../Database/client";
import {
  getHomeRouteForRole,
  getSessionTtlSeconds,
  parseDeviceName,
  signAuthToken,
  UserRole,
} from "../shared/authMiddleware";
import { ServiceError } from "../shared/httpServer";
import {
  checkFixedWindowLimit,
  clearRateLimit,
  recordRateHit,
} from "../shared/rateLimit";

export interface LoginClientMeta {
  userAgent?: string | null;
  ipAddress?: string | null;
}

export function assertValidPasswordInput(
  password: unknown,
  minLength = 6
): string {
  if (typeof password !== "string" || !password.trim()) {
    throw new ServiceError("A non-empty password is required", 400);
  }
  if (password.length < minLength) {
    throw new ServiceError(
      `Password must be at least ${minLength} characters`,
      400
    );
  }
  if (Buffer.byteLength(password, "utf8") > 72) {
    throw new ServiceError(
      "Password must not exceed 72 UTF-8 bytes",
      400
    );
  }
  return password;
}

export const authService = {
  async authenticate(
    usernameRaw: string,
    password: string,
    tenantSlugRaw?: string,
    meta?: LoginClientMeta
  ) {
    const username = usernameRaw.trim();
    const rawSlug = (tenantSlugRaw || "").trim().toLowerCase();
    const slug = rawSlug === "ceo" ? "platform" : rawSlug;

    if (!username || typeof password !== "string" || !password) {
      throw new ServiceError("Username and password are required", 400);
    }
    if (Buffer.byteLength(password, "utf8") > 72) {
      throw new ServiceError("Invalid username or password", 401);
    }

    let matchedUser: {
      id: string;
      username: string;
      passwordHash: string;
      role: Role;
      department: string | null;
      tenantId: string | null;
      tenant: {
        id: string;
        slug: string;
        name: string;
        isActive: boolean;
        expiresAt: Date | null;
      } | null;
    } | null = null;

    if (slug === "platform") {
      matchedUser = await prisma.user.findFirst({
        where: { tenantId: null, role: Role.CEO, username },
        include: {
          tenant: {
            select: {
              id: true,
              slug: true,
              name: true,
              isActive: true,
              expiresAt: true,
            },
          },
        },
      });
    } else if (slug) {
      const tenant = await prisma.tenant.findUnique({ where: { slug } });
      if (tenant) {
        matchedUser = await prisma.user.findUnique({
          where: { tenantId_username: { tenantId: tenant.id, username } },
          include: {
            tenant: {
              select: {
                id: true,
                slug: true,
                name: true,
                isActive: true,
                expiresAt: true,
              },
            },
          },
        });
      }
    } else {
      const candidates = await prisma.user.findMany({
        where: { username },
        include: {
          tenant: {
            select: {
              id: true,
              slug: true,
              name: true,
              isActive: true,
              expiresAt: true,
            },
          },
        },
      });

      if (candidates.length > 1) {
        throw new ServiceError("Please enter your Campus Code to sign in.", 400);
      }
      matchedUser = candidates[0] || null;
    }

    if (!matchedUser) {
      throw new ServiceError("Invalid username or password", 401);
    }

    const isValid = await bcrypt.compare(password, matchedUser.passwordHash);
    if (!isValid) {
      throw new ServiceError("Invalid username or password", 401);
    }

    if (matchedUser.role !== Role.CEO) {
      if (!matchedUser.tenant) {
        throw new ServiceError("Account is not assigned to an active campus", 403);
      }
      if (!matchedUser.tenant.isActive) {
        throw new ServiceError(
          "This campus portal is temporarily suspended. Contact administrator.",
          403
        );
      }
      if (
        matchedUser.tenant.expiresAt &&
        matchedUser.tenant.expiresAt.getTime() <= Date.now()
      ) {
        throw new ServiceError(
          "This campus subscription has expired. Contact administrator.",
          403
        );
      }
    }

    const role = matchedUser.role as UserRole;
    const ttlSeconds = getSessionTtlSeconds(role);
    const expiresAt = new Date(Date.now() + ttlSeconds * 1000);

    const session = await prisma.session.create({
      data: {
        tenantId: matchedUser.tenantId,
        userId: matchedUser.id,
        deviceName: parseDeviceName(meta?.userAgent),
        userAgent: meta?.userAgent ? meta.userAgent.slice(0, 300) : null,
        ipAddress: meta?.ipAddress ? meta.ipAddress.slice(0, 64) : null,
        expiresAt,
      },
    });

    const token = await signAuthToken({
      userId: matchedUser.id,
      username: matchedUser.username,
      role,
      department: matchedUser.department,
      tenantId: matchedUser.tenantId,
      tenantSlug: matchedUser.tenant?.slug ?? null,
      sessionId: session.id,
    });

    return {
      token,
      maxAgeSeconds: ttlSeconds,
      user: {
        id: matchedUser.id,
        username: matchedUser.username,
        role,
        department: matchedUser.department,
        tenantSlug: matchedUser.tenant?.slug ?? null,
      },
      redirectTo: getHomeRouteForRole(role),
    };
  },

  async changeOwnPassword(
    userId: string,
    currentSessionId: string,
    role: UserRole,
    currentPassword: string,
    newPassword: string
  ) {
    if (
      typeof currentPassword !== "string" ||
      !currentPassword ||
      Buffer.byteLength(currentPassword, "utf8") > 72
    ) {
      throw new ServiceError("Current password is invalid", 400);
    }

    const minLen = role === "CEO" || role === "SUPER_ADMIN" ? 8 : 6;
    assertValidPasswordInput(newPassword, minLen);
    if (currentPassword === newPassword) {
      throw new ServiceError(
        "New password must differ from current password",
        400
      );
    }

    // Throttle failed current-password guesses per user
    const rateBucket = `pwdchg:${userId}`;
    const rate = await checkFixedWindowLimit(rateBucket, 8, 900);
    if (!rate.allowed) {
      throw new ServiceError(
        "Too many failed password attempts. Try again later.",
        429
      );
    }

    const dbUser = await prisma.user.findUnique({ where: { id: userId } });
    if (!dbUser) throw new ServiceError("Account not found", 404);

    const ok = await bcrypt.compare(currentPassword, dbUser.passwordHash);
    if (!ok) {
      await recordRateHit(rateBucket, 900);
      throw new ServiceError("Current password is incorrect", 401);
    }

    const passwordHash = await bcrypt.hash(newPassword, 10);

    const revokedIds = await prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: userId },
        data: { passwordHash },
      });
      const others = await tx.session.findMany({
        where: {
          userId,
          revokedAt: null,
          id: { not: currentSessionId },
        },
        select: { id: true },
      });
      if (others.length > 0) {
        await tx.session.updateMany({
          where: { id: { in: others.map((o) => o.id) } },
          data: { revokedAt: new Date() },
        });
      }
      await tx.auditLog.create({
        data: {
          tenantId: dbUser.tenantId,
          actorUsername: dbUser.username,
          action: "CHANGE_OWN_PASSWORD",
          targetType: "User",
          targetId: dbUser.username,
          details: {
            summary: `'${dbUser.username}' rotated password and signed out ${others.length} other session(s)`,
          },
        },
      });
      return others.map((o) => o.id);
    });

    await Promise.all([
      clearRateLimit(rateBucket).catch(() => {}),
      ...revokedIds.map((sid) => invalidateSessionCache(sid)),
    ]);

    return { ok: true, revokedOtherSessions: revokedIds.length };
  },

  async listOwnSessions(userId: string, currentSessionId: string) {
    const rows = await prisma.session.findMany({
      where: {
        userId,
        revokedAt: null,
        expiresAt: { gt: new Date() },
      },
      select: {
        id: true,
        deviceName: true,
        ipAddress: true,
        lastSeenAt: true,
        createdAt: true,
        expiresAt: true,
      },
      orderBy: { lastSeenAt: "desc" },
    });

    return rows.map((s) => ({
      id: s.id,
      deviceName: s.deviceName,
      ipAddress: s.ipAddress || "Unknown",
      lastSeenAt: s.lastSeenAt.toISOString(),
      createdAt: s.createdAt.toISOString(),
      expiresAt: s.expiresAt.toISOString(),
      isCurrent: s.id === currentSessionId,
    }));
  },

  async revokeOwnSession(userId: string, sessionId: string) {
    if (!sessionId) throw new ServiceError("Session id is required", 400);
    const updated = await prisma.session.updateMany({
      where: { id: sessionId, userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (updated.count === 0) {
      throw new ServiceError("Active session not found", 404);
    }
    await invalidateSessionCache(sessionId);
    return { ok: true };
  },

  async revokeCurrentSession(sessionId?: string | null) {
    if (!sessionId) return;
    await prisma.session
      .updateMany({
        where: { id: sessionId, revokedAt: null },
        data: { revokedAt: new Date() },
      })
      .catch(() => {});
    await invalidateSessionCache(sessionId);
  },
};
