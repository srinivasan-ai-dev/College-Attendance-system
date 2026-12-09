import bcrypt from "bcryptjs";
import { Role } from "@prisma/client";
import { invalidateSessionCache, prisma } from "../../Database/client";
import {
  getHomeRouteForRole,
  parseDeviceName,
  signAuthToken,
  UserRole,
} from "../shared/authMiddleware";
import { ServiceError } from "../shared/httpServer";

export interface LoginClientMeta {
  userAgent?: string | null;
  ipAddress?: string | null;
}

export const authService = {
  async authenticate(
    usernameRaw: string,
    password: string,
    tenantSlugRaw?: string,
    meta?: LoginClientMeta
  ) {
    const username = usernameRaw.trim();
    const slug = (tenantSlugRaw || "").trim().toLowerCase();

    if (!username || !password) {
      throw new ServiceError("Username and password are required", 400);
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

    if (slug === "platform" || slug === "ceo") {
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

    const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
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

    const role = matchedUser.role as UserRole;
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

  async revokeCurrentSession(sessionId?: string | null) {
    if (!sessionId) return;
    await prisma.session
      .updateMany({
        where: { id: sessionId, revokedAt: null },
        data: { revokedAt: new Date() },
      })
      .catch(() => {});
    invalidateSessionCache(sessionId);
  },
};
