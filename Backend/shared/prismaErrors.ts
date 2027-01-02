import { Prisma } from "@prisma/client";
import { ServiceError } from "./httpServer";

/**
 * Maps known Prisma constraint / not-found errors into clean ServiceErrors
 * instead of leaking internal DB details as HTTP 500.
 */
export function mapPrismaError(
  err: unknown,
  context: { notFound?: string; conflict?: string } = {}
): never {
  if (err instanceof ServiceError) throw err;

  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    if (err.code === "P2025") {
      throw new ServiceError(context.notFound || "Record not found", 404);
    }
    if (err.code === "P2002") {
      throw new ServiceError(
        context.conflict || "Duplicate record conflict",
        409
      );
    }
    if (err.code === "P2003") {
      throw new ServiceError("Invalid referenced record", 400);
    }
    if (err.code === "P2004") {
      throw new ServiceError("Database validation constraint rejected input", 400);
    }
    if (err.code === "P2034") {
      throw new ServiceError(
        "Concurrent update conflict, please retry.",
        409
      );
    }
    if (err.code === "P2028") {
      throw new ServiceError(
        "Database busy handling concurrent requests, please retry.",
        503
      );
    }
  }

  throw err;
}
