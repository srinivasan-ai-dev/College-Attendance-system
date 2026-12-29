import { pathToFileURL } from "node:url";
import { PrismaClient } from "@prisma/client";

try {
  process.loadEnvFile?.();
} catch {
  // Ignore if injected via environment
}

export async function applyHardeningConstraints(client: PrismaClient) {
  console.log("Applying PostgreSQL multi-tenant engine constraints...");

  // 1. Prevent duplicate CEO usernames when tenantId IS NULL (PostgreSQL NULL != NULL workaround)
  await client.$executeRawUnsafe(`
    CREATE UNIQUE INDEX IF NOT EXISTS "User_null_tenant_username_key"
    ON "User" ("username")
    WHERE "tenantId" IS NULL;
  `);

  // 2. Enforce strictly 1 DEAN account per tenant at the database engine level
  await client.$executeRawUnsafe(`
    CREATE UNIQUE INDEX IF NOT EXISTS "User_one_dean_per_tenant_key"
    ON "User" ("tenantId")
    WHERE "role" = 'DEAN'::"Role";
  `);

  // 3. Enforce invariant: CEO must have tenantId NULL, all other roles must have tenantId NOT NULL
  await client.$executeRawUnsafe(`
    DO $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'User_tenant_role_check'
      ) THEN
        ALTER TABLE "User"
        ADD CONSTRAINT "User_tenant_role_check"
        CHECK (
          ("role" = 'CEO'::"Role" AND "tenantId" IS NULL)
          OR ("role" <> 'CEO'::"Role" AND "tenantId" IS NOT NULL)
        );
      END IF;
    END $$;
  `);

  console.log("Database security & uniqueness constraints applied.");
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const prisma = new PrismaClient();
  applyHardeningConstraints(prisma)
    .catch((err) => {
      console.error("Failed to harden DB constraints:", err);
      process.exit(1);
    })
    .finally(async () => {
      await prisma.$disconnect();
    });
}
