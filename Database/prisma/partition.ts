import { PrismaClient } from "@prisma/client";

type SqlExecutor = Pick<PrismaClient, "$queryRawUnsafe" | "$executeRawUnsafe">;

/**
 * Ensures PostgreSQL `Student` is natively partitioned by `department`
 * with multi-tenant composite PK ("tenantId", "regNo", "department"),
 * preserving any existing rows safely inside an atomic transaction.
 */
export async function ensureStudentPartitions(
  prisma: PrismaClient,
  deptNames: string[]
): Promise<void> {
  const rel = await prisma.$queryRawUnsafe<Array<{ relkind: string }>>(
    `SELECT c.relkind::text AS relkind
     FROM pg_class c
     JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relname = 'Student'`
  );

  // Already partitioned ('p') -> ensure any new dept partition exists
  if (rel.length > 0 && rel[0].relkind === "p") {
    for (const dept of deptNames) {
      await createDeptPartition(prisma, dept);
    }
    return;
  }

  await prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(`
      DO $$
      BEGIN
        IF EXISTS (
          SELECT 1 FROM pg_class c
          JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relname = 'Student' AND c.relkind = 'r'
        ) THEN
          ALTER TABLE "Student" RENAME TO "Student_legacy_tmp";
        END IF;
      END $$;
    `);

    await tx.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS "Student" (
        "tenantId" TEXT NOT NULL REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE,
        "regNo" TEXT NOT NULL,
        "name" TEXT NOT NULL,
        "department" TEXT NOT NULL,
        "batchYear" INTEGER NOT NULL,
        CONSTRAINT "Student_pkey" PRIMARY KEY ("tenantId", "regNo", "department")
      ) PARTITION BY LIST ("department");
    `);

    await tx.$executeRawUnsafe(
      `CREATE INDEX IF NOT EXISTS "Student_tenantId_regNo_idx" ON "Student" ("tenantId", "regNo");`
    );
    await tx.$executeRawUnsafe(
      `CREATE INDEX IF NOT EXISTS "Student_tenantId_batchYear_idx" ON "Student" ("tenantId", "batchYear");`
    );
    await tx.$executeRawUnsafe(
      `CREATE INDEX IF NOT EXISTS "Student_tenantId_department_regNo_idx" ON "Student" ("tenantId", "department", "regNo");`
    );

    for (const dept of deptNames) {
      await createDeptPartitionInternal(tx, dept);
    }

    await tx.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS "Student_OTHER"
      PARTITION OF "Student" DEFAULT;
    `);

    await tx.$executeRawUnsafe(`
      DO $$
      BEGIN
        IF EXISTS (
          SELECT 1 FROM pg_class c
          JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relname = 'Student_legacy_tmp'
        ) THEN
          INSERT INTO "Student" ("tenantId", "regNo", "name", "department", "batchYear")
          SELECT "tenantId", "regNo", "name", "department", "batchYear" FROM "Student_legacy_tmp"
          ON CONFLICT ("tenantId", "regNo", "department") DO NOTHING;
          DROP TABLE "Student_legacy_tmp";
        END IF;
      END $$;
    `);
  });
}

async function createDeptPartitionInternal(
  db: SqlExecutor,
  deptName: string
): Promise<void> {
  const deptValue = deptName.trim().toUpperCase();
  const safeSuffix = deptValue.replace(/[^a-zA-Z0-9_]/g, "_");
  const safeSqlLiteral = deptValue.replace(/'/g, "''");
  const tableName = `Student_${safeSuffix}`;

  const exists = await db.$queryRawUnsafe<Array<{ exists: boolean }>>(
    `SELECT EXISTS (
      SELECT 1 FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname = $1
    ) AS exists`,
    tableName
  );
  if (exists[0]?.exists) return;

  for (const defaultName of ["Student_OTHER", "Student_DEFAULT"]) {
    const hasDefault = await db.$queryRawUnsafe<Array<{ exists: boolean }>>(
      `SELECT EXISTS (
        SELECT 1 FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relname = $1
      ) AS exists`,
      defaultName
    );

    if (hasDefault[0]?.exists) {
      const moved = await db.$queryRawUnsafe<
        Array<{
          tenantId: string;
          regNo: string;
          name: string;
          department: string;
          batchYear: number;
        }>
      >(
        `DELETE FROM "${defaultName}" WHERE "department" = $1 RETURNING "tenantId", "regNo", "name", "department", "batchYear"`,
        deptValue
      );
      await db.$executeRawUnsafe(
        `CREATE TABLE IF NOT EXISTS "${tableName}" PARTITION OF "Student" FOR VALUES IN ('${safeSqlLiteral}');`
      );
      for (const r of moved) {
        await db.$executeRawUnsafe(
          `INSERT INTO "Student" ("tenantId", "regNo", "name", "department", "batchYear") VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`,
          r.tenantId,
          r.regNo,
          r.name,
          r.department,
          r.batchYear
        );
      }
      return;
    }
  }

  await db.$executeRawUnsafe(
    `CREATE TABLE IF NOT EXISTS "${tableName}" PARTITION OF "Student" FOR VALUES IN ('${safeSqlLiteral}');`
  );
}

export async function createDeptPartition(
  prisma: PrismaClient,
  deptName: string
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await createDeptPartitionInternal(tx, deptName);
  });
}
