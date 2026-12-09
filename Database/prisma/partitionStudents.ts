import { PrismaClient } from "@prisma/client";

const PARTITION_DEPARTMENTS = ["CSE", "ECE", "GEO", "AI", "MECH"];

/**
 * Atomically converts a flat "Student" table into a PostgreSQL LIST-partitioned table
 * split by department with multi-tenant composite PK ("tenantId", "regNo", "department").
 * Idempotent: safe to run repeatedly.
 */
export async function ensurePartitionedStudentTable(
  prisma: PrismaClient
): Promise<void> {
  const rows = await prisma.$queryRawUnsafe<Array<{ relkind: string }>>(`
    SELECT c.relkind::text AS relkind
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'Student'
    LIMIT 1;
  `);

  if (rows.length === 0) return;
  if (rows[0].relkind === "p") {
    return;
  }

  await prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS "Student_partitioned" (
        "tenantId" TEXT NOT NULL REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE,
        "regNo" TEXT NOT NULL,
        "name" TEXT NOT NULL,
        "department" TEXT NOT NULL,
        "batchYear" INTEGER NOT NULL,
        CONSTRAINT "Student_partitioned_pkey" PRIMARY KEY ("tenantId", "regNo", "department")
      ) PARTITION BY LIST ("department");
    `);

    for (const dept of PARTITION_DEPARTMENTS) {
      await tx.$executeRawUnsafe(`
        CREATE TABLE IF NOT EXISTS "Student_${dept}"
        PARTITION OF "Student_partitioned"
        FOR VALUES IN ('${dept}');
      `);
    }

    await tx.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS "Student_OTHER"
      PARTITION OF "Student_partitioned"
      DEFAULT;
    `);

    await tx.$executeRawUnsafe(`
      CREATE INDEX IF NOT EXISTS "Student_partitioned_tenantId_regNo_idx"
      ON "Student_partitioned" ("tenantId", "regNo");
    `);
    await tx.$executeRawUnsafe(`
      CREATE INDEX IF NOT EXISTS "Student_partitioned_tenantId_department_regNo_idx"
      ON "Student_partitioned" ("tenantId", "department", "regNo");
    `);
    await tx.$executeRawUnsafe(`
      CREATE INDEX IF NOT EXISTS "Student_partitioned_tenantId_batchYear_idx"
      ON "Student_partitioned" ("tenantId", "batchYear");
    `);

    await tx.$executeRawUnsafe(`
      INSERT INTO "Student_partitioned" ("tenantId", "regNo", "name", "department", "batchYear")
      SELECT "tenantId", "regNo", "name", "department", "batchYear" FROM "Student"
      ON CONFLICT DO NOTHING;
    `);

    await tx.$executeRawUnsafe(`DROP TABLE "Student";`);
    await tx.$executeRawUnsafe(
      `ALTER TABLE "Student_partitioned" RENAME TO "Student";`
    );
    await tx.$executeRawUnsafe(
      `ALTER INDEX "Student_partitioned_pkey" RENAME TO "Student_pkey";`
    );
    await tx.$executeRawUnsafe(
      `ALTER INDEX "Student_partitioned_tenantId_regNo_idx" RENAME TO "Student_tenantId_regNo_idx";`
    );
    await tx.$executeRawUnsafe(
      `ALTER INDEX "Student_partitioned_tenantId_department_regNo_idx" RENAME TO "Student_tenantId_department_regNo_idx";`
    );
    await tx.$executeRawUnsafe(
      `ALTER INDEX "Student_partitioned_tenantId_batchYear_idx" RENAME TO "Student_tenantId_batchYear_idx";`
    );
  });

  console.log(
    "Converted Student table into multi-tenant PostgreSQL LIST partitions atomically."
  );
}
