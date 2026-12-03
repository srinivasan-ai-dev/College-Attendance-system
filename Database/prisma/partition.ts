import { PrismaClient } from "@prisma/client";

/**
 * Ensures PostgreSQL `Student` is natively partitioned by `department`
 * (`Student_CSE`, `Student_ECE`, `Student_GEO`, `Student_AI`, `Student_MECH`, `Student_DEFAULT`),
 * preserving any existing rows safely.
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

  // Convert standard table to partitioned table atomically without losing rows
  await prisma.$executeRawUnsafe(`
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

  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "Student" (
      "regNo" TEXT NOT NULL,
      "name" TEXT NOT NULL,
      "department" TEXT NOT NULL,
      "batchYear" INTEGER NOT NULL,
      PRIMARY KEY ("regNo", "department")
    ) PARTITION BY LIST ("department");
  `);

  await prisma.$executeRawUnsafe(
    `CREATE INDEX IF NOT EXISTS "Student_regNo_idx" ON "Student" ("regNo");`
  );
  await prisma.$executeRawUnsafe(
    `CREATE INDEX IF NOT EXISTS "Student_batchYear_idx" ON "Student" ("batchYear");`
  );

  for (const dept of deptNames) {
    await createDeptPartition(prisma, dept);
  }

  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "Student_DEFAULT"
    PARTITION OF "Student" DEFAULT;
  `);

  // Migrate rows from legacy table if present
  await prisma.$executeRawUnsafe(`
    DO $$
    BEGIN
      IF EXISTS (
        SELECT 1 FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relname = 'Student_legacy_tmp'
      ) THEN
        INSERT INTO "Student" ("regNo", "name", "department", "batchYear")
        SELECT "regNo", "name", "department", "batchYear" FROM "Student_legacy_tmp"
        ON CONFLICT ("regNo", "department") DO NOTHING;
        DROP TABLE "Student_legacy_tmp";
      END IF;
    END $$;
  `);
}

export async function createDeptPartition(
  prisma: PrismaClient,
  deptName: string
): Promise<void> {
  const safeSuffix = deptName.replace(/[^a-zA-Z0-9_]/g, "_").toUpperCase();
  const safeVal = deptName.replace(/'/g, "''").toUpperCase();
  const tableName = `Student_${safeSuffix}`;

  // Note: cannot attach a new list partition if DEFAULT already contains rows for that value
  const exists = await prisma.$queryRawUnsafe<Array<{ exists: boolean }>>(
    `SELECT EXISTS (
      SELECT 1 FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname = $1
    ) AS exists`,
    tableName
  );
  if (exists[0]?.exists) return;

  // Move any matching rows out of Student_DEFAULT temporarily if needed
  const hasDefault = await prisma.$queryRawUnsafe<Array<{ exists: boolean }>>(
    `SELECT EXISTS (
      SELECT 1 FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname = 'Student_DEFAULT'
    ) AS exists`
  );

  if (hasDefault[0]?.exists) {
    const moved = await prisma.$queryRawUnsafe<
      Array<{ regNo: string; name: string; department: string; batchYear: number }>
    >(
      `DELETE FROM "Student_DEFAULT" WHERE "department" = $1 RETURNING "regNo", "name", "department", "batchYear"`,
      safeVal
    );
    await prisma.$executeRawUnsafe(
      `CREATE TABLE IF NOT EXISTS "${tableName}" PARTITION OF "Student" FOR VALUES IN ('${safeVal}');`
    );
    for (const r of moved) {
      await prisma.$executeRawUnsafe(
        `INSERT INTO "Student" ("regNo", "name", "department", "batchYear") VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
        r.regNo,
        r.name,
        r.department,
        r.batchYear
      );
    }
  } else {
    await prisma.$executeRawUnsafe(
      `CREATE TABLE IF NOT EXISTS "${tableName}" PARTITION OF "Student" FOR VALUES IN ('${safeVal}');`
    );
  }
}
