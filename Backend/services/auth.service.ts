import bcrypt from "bcryptjs";
import { Role } from "@prisma/client";
import { prisma } from "../../Database/client";
import {
  getHomeRouteForRole,
  signAuthToken,
  UserRole,
} from "../shared/authMiddleware";
import { ServiceError } from "../shared/httpServer";

export const authService = {
  async authenticate(
    usernameRaw: string,
    password: string,
    tenantSlugRaw?: string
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
        throw new ServiceError(
          `Multiple accounts use '${username}'. Enter your College Code (or 'platform' for CEO).`,
          400
        );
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
        throw new ServiceError("User is not linked to a valid college", 403);
      }
      if (!matchedUser.tenant.isActive) {
        throw new ServiceError(
          "This college workspace is suspended. Contact platform administrator.",
          403
        );
      }
      if (
        matchedUser.tenant.expiresAt &&
        matchedUser.tenant.expiresAt.getTime() <= Date.now()
      ) {
        throw new ServiceError(
          "This college subscription has expired. Contact platform administrator.",
          403
        );
      }
    }

    const role = matchedUser.role as UserRole;
    const token = await signAuthToken({
      userId: matchedUser.id,
      username: matchedUser.username,
      role,
      department: matchedUser.department,
      tenantId: matchedUser.tenantId,
      tenantSlug: matchedUser.tenant?.slug ?? null,
    });

    return {
      token,
      user: {
        id: matchedUser.id,
        username: matchedUser.username,
        role,
        department: matchedUser.department,
        tenantId: matchedUser.tenantId,
        tenantSlug: matchedUser.tenant?.slug ?? null,
      },
      redirectTo: getHomeRouteForRole(role),
    };
  },
};
