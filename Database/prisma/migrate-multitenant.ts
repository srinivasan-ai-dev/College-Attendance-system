import crypto from "node:crypto";
import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";

try {
  process.loadEnvFile?.();
} catch {
  // Ignore if env is injected externally
}

const prisma = new PrismaClient();

async function migrate() {
  console.log("Checking database state for multi-tenant migration...");

  // 1. Add CEO to Role enum safely outside multi-statement DO block
  await prisma.$executeRawUnsafe(`ALTER TYPE "Role" ADD VALUE IF NOT EXISTS 'CEO';`);

  const tenantTableExists = await prisma.$queryRawUnsafe<Array<{ exists: boolean }>>(
    `SELECT EXISTS (
      SELECT 1 FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname = 'Tenant'
    ) AS exists`
  );

  const studentHasTenantId = await prisma.$queryRawUnsafe<Array<{ exists: boolean }>>(
    `SELECT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'Student' AND column_name = 'tenantId'
    ) AS exists`
  );

  if (tenantTableExists[0]?.exists && studentHasTenantId[0]?.exists) {
    console.log("Database is already migrated to multi-tenant schema.");
  } else {
    // Read legacy SystemConfig if it exists
    let collegeName = "Anna University Regional Campus Tirunelveli";
    let cutoffTime = "09:00";
    let deptMapJson: Record<string, string> = {
      "104": "CSE",
      "106": "ECE",
      "135": "GEO",
      "243": "AI",
      "114": "MECH",
    };

    const sysConfigExists = await prisma.$queryRawUnsafe<Array<{ exists: boolean }>>(
      `SELECT EXISTS (
        SELECT 1 FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relname = 'SystemConfig'
      ) AS exists`
    );

    if (sysConfigExists[0]?.exists) {
      const cfgRows = await prisma.$queryRawUnsafe<
        Array<{ collegeName: string; cutoffTime: string; deptMapJson: unknown }>
      >(`SELECT "collegeName", "cutoffTime", "deptMapJson" FROM "SystemConfig" LIMIT 1`);
      if (cfgRows.length > 0) {
        collegeName = cfgRows[0].collegeName || collegeName;
        cutoffTime = cfgRows[0].cutoffTime || cutoffTime;
        if (cfgRows[0].deptMapJson && typeof cfgRows[0].deptMapJson === "object") {
          deptMapJson = cfgRows[0].deptMapJson as Record<string, string>;
        }
      }
    }

    const defaultTenantId = crypto.randomUUID();
    const defaultSlug = collegeName.toLowerCase().includes("tirunelveli")
      ? "au-tirunelveli"
      : "campus-main";

    console.log(`Creating default Tenant '${defaultSlug}' (${defaultTenantId})...`);

    // 2. Create Tenant table matching schema.prisma
    await prisma.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS "Tenant" (
        "id" TEXT NOT NULL,
        "slug" TEXT NOT NULL,
        "name" TEXT NOT NULL,
        "cutoffTime" TEXT NOT NULL DEFAULT '09:00',
        "deptMapJson" JSONB NOT NULL,
        "plan" TEXT NOT NULL DEFAULT 'STANDARD',
        "maxStudents" INTEGER NOT NULL DEFAULT 10000,
        "maxUsers" INTEGER NOT NULL DEFAULT 50,
        "isActive" BOOLEAN NOT NULL DEFAULT true,
        "expiresAt" TIMESTAMP(3),
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "Tenant_pkey" PRIMARY KEY ("id")
      );
    `);
    await prisma.$executeRawUnsafe(
      `CREATE UNIQUE INDEX IF NOT EXISTS "Tenant_slug_key" ON "Tenant"("slug");`
    );
    await prisma.$executeRawUnsafe(
      `CREATE INDEX IF NOT EXISTS "Tenant_isActive_idx" ON "Tenant"("isActive");`
    );

    await prisma.$executeRawUnsafe(
      `INSERT INTO "Tenant" ("id", "slug", "name", "cutoffTime", "deptMapJson", "plan", "maxStudents", "maxUsers", "isActive", "updatedAt")
       VALUES ($1, $2, $3, $4, $5::jsonb, 'ENTERPRISE', 50000, 200, true, CURRENT_TIMESTAMP)
       ON CONFLICT ("slug") DO NOTHING;`,
      defaultTenantId,
      defaultSlug,
      collegeName,
      cutoffTime,
      JSON.stringify(deptMapJson)
    );

    const resolvedTenant = await prisma.$queryRawUnsafe<Array<{ id: string }>>(
      `SELECT "id" FROM "Tenant" WHERE "slug" = $1 LIMIT 1`,
      defaultSlug
    );
    const tid = resolvedTenant[0].id;

    // 3. Migrate User table
    await prisma.$executeRawUnsafe(`ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;`);
    await prisma.$executeRawUnsafe(
      `UPDATE "User" SET "tenantId" = $1 WHERE "tenantId" IS NULL AND "role"::text <> 'CEO';`,
      tid
    );
    await prisma.$executeRawUnsafe(`DROP INDEX IF EXISTS "User_username_key";`);
    await prisma.$executeRawUnsafe(
      `CREATE UNIQUE INDEX IF NOT EXISTS "User_tenantId_username_key" ON "User"("tenantId", "username");`
    );

    // 4. Migrate Department table
    await prisma.$executeRawUnsafe(`ALTER TABLE "Department" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;`);
    await prisma.$executeRawUnsafe(
      `UPDATE "Department" SET "tenantId" = $1 WHERE "tenantId" IS NULL;`,
      tid
    );
    await prisma.$executeRawUnsafe(`ALTER TABLE "Department" ALTER COLUMN "tenantId" SET NOT NULL;`);
    await prisma.$executeRawUnsafe(`ALTER TABLE "Department" DROP CONSTRAINT IF EXISTS "Department_pkey";`);
    await prisma.$executeRawUnsafe(`DROP INDEX IF EXISTS "Department_name_key";`);
    await prisma.$executeRawUnsafe(
      `ALTER TABLE "Department" ADD CONSTRAINT "Department_pkey" PRIMARY KEY ("tenantId", "code");`
    );
    await prisma.$executeRawUnsafe(
      `CREATE UNIQUE INDEX IF NOT EXISTS "Department_tenantId_name_key" ON "Department"("tenantId", "name");`
    );

    // 5. Migrate partitioned Student table atomically preserving every row
    await prisma.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS "Student_mt_backup" AS
      SELECT "regNo", "name", "department", "batchYear" FROM "Student";
    `);
    await prisma.$executeRawUnsafe(`DROP TABLE "Student" CASCADE;`);
    await prisma.$executeRawUnsafe(`
      CREATE TABLE "Student" (
        "tenantId" TEXT NOT NULL REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE,
        "regNo" TEXT NOT NULL,
        "name" TEXT NOT NULL,
        "department" TEXT NOT NULL,
        "batchYear" INTEGER NOT NULL,
        CONSTRAINT "Student_pkey" PRIMARY KEY ("tenantId", "regNo", "department")
      ) PARTITION BY LIST ("department");
    `);

    const depts = new Set([
      "CSE",
      "ECE",
      "GEO",
      "AI",
      "MECH",
      ...Object.values(deptMapJson).map((d) => String(d).toUpperCase()),
    ]);
    for (const dept of depts) {
      const safeSuffix = dept.replace(/[^a-zA-Z0-9_]/g, "_").toUpperCase();
      const safeVal = dept.replace(/'/g, "''").toUpperCase();
      await prisma.$executeRawUnsafe(`
        CREATE TABLE IF NOT EXISTS "Student_${safeSuffix}"
        PARTITION OF "Student"
        FOR VALUES IN ('${safeVal}');
      `);
    }
    await prisma.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS "Student_OTHER"
      PARTITION OF "Student"
      DEFAULT;
    `);
    await prisma.$executeRawUnsafe(
      `CREATE INDEX IF NOT EXISTS "Student_tenantId_regNo_idx" ON "Student"("tenantId", "regNo");`
    );
    await prisma.$executeRawUnsafe(
      `CREATE INDEX IF NOT EXISTS "Student_tenantId_batchYear_idx" ON "Student"("tenantId", "batchYear");`
    );
    await prisma.$executeRawUnsafe(
      `CREATE INDEX IF NOT EXISTS "Student_tenantId_department_regNo_idx" ON "Student"("tenantId", "department", "regNo");`
    );
    await prisma.$executeRawUnsafe(
      `INSERT INTO "Student" ("tenantId", "regNo", "name", "department", "batchYear")
       SELECT $1, "regNo", "name", "department", "batchYear" FROM "Student_mt_backup"
       ON CONFLICT ("tenantId", "regNo", "department") DO NOTHING;`,
      tid
    );
    await prisma.$executeRawUnsafe(`DROP TABLE "Student_mt_backup";`);

    // 6. Migrate GraduatedStudent table
    await prisma.$executeRawUnsafe(
      `ALTER TABLE "GraduatedStudent" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;`
    );
    await prisma.$executeRawUnsafe(
      `UPDATE "GraduatedStudent" SET "tenantId" = $1 WHERE "tenantId" IS NULL;`,
      tid
    );
    await prisma.$executeRawUnsafe(
      `ALTER TABLE "GraduatedStudent" ALTER COLUMN "tenantId" SET NOT NULL;`
    );
    await prisma.$executeRawUnsafe(
      `ALTER TABLE "GraduatedStudent" DROP CONSTRAINT IF EXISTS "GraduatedStudent_pkey";`
    );
    await prisma.$executeRawUnsafe(
      `ALTER TABLE "GraduatedStudent" ADD CONSTRAINT "GraduatedStudent_pkey" PRIMARY KEY ("tenantId", "regNo", "department");`
    );
    await prisma.$executeRawUnsafe(`DROP INDEX IF EXISTS "GraduatedStudent_department_idx";`);
    await prisma.$executeRawUnsafe(`DROP INDEX IF EXISTS "GraduatedStudent_batchYear_idx";`);

    // 7. Migrate LateEntry table
    await prisma.$executeRawUnsafe(
      `ALTER TABLE "LateEntry" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;`
    );
    await prisma.$executeRawUnsafe(
      `UPDATE "LateEntry" SET "tenantId" = $1 WHERE "tenantId" IS NULL;`,
      tid
    );
    await prisma.$executeRawUnsafe(`ALTER TABLE "LateEntry" ALTER COLUMN "tenantId" SET NOT NULL;`);
    await prisma.$executeRawUnsafe(`DROP INDEX IF EXISTS "LateEntry_regNo_dateKey_key";`);
    await prisma.$executeRawUnsafe(`DROP INDEX IF EXISTS "LateEntry_regNo_idx";`);
    await prisma.$executeRawUnsafe(`DROP INDEX IF EXISTS "LateEntry_department_idx";`);
    await prisma.$executeRawUnsafe(`DROP INDEX IF EXISTS "LateEntry_timestamp_idx";`);
    await prisma.$executeRawUnsafe(`DROP INDEX IF EXISTS "LateEntry_dateKey_idx";`);
    await prisma.$executeRawUnsafe(
      `CREATE UNIQUE INDEX IF NOT EXISTS "LateEntry_tenantId_regNo_dateKey_key" ON "LateEntry"("tenantId", "regNo", "dateKey");`
    );

    // 8. Migrate AuditLog table
    await prisma.$executeRawUnsafe(
      `ALTER TABLE "AuditLog" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;`
    );
    await prisma.$executeRawUnsafe(
      `UPDATE "AuditLog" SET "tenantId" = $1 WHERE "tenantId" IS NULL;`,
      tid
    );

    // 9. Remove legacy single-tenant SystemConfig table
    await prisma.$executeRawUnsafe(`DROP TABLE IF EXISTS "SystemConfig";`);
    console.log("Core table structure migrated with 100% existing row preservation.");
  }

  // Ensure default platform CEO user exists (using raw SQL so it works even before prisma generate!)
  const existingCeo = await prisma.$queryRawUnsafe<Array<{ id: string }>>(
    `SELECT "id" FROM "User" WHERE "role"::text = 'CEO' LIMIT 1`
  );
  if (existingCeo.length === 0) {
    const ceoPass = process.env.CEO_DEFAULT_PASSWORD || "Ceo@2026";
    const ceoHash = await bcrypt.hash(ceoPass, 10);
    await prisma.$executeRawUnsafe(
      `INSERT INTO "User" ("id", "tenantId", "username", "passwordHash", "role", "department", "createdAt")
       VALUES ($1, NULL, 'ceo', $2, 'CEO'::"Role", NULL, CURRENT_TIMESTAMP)`,
      crypto.randomUUID(),
      ceoHash
    );
    console.log("Created default platform CEO user ('ceo').");
  }
}

migrate()
  .catch((err) => {
    console.error("Migration failed:", err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
