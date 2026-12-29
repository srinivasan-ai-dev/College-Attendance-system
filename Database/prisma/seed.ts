import { PrismaClient, Role } from "@prisma/client";
import bcrypt from "bcryptjs";
import { applyHardeningConstraints } from "./harden-constraints";
import { ensurePartitionedStudentTable } from "./partitionStudents";

const prisma = new PrismaClient();

const DEFAULT_DEPT_MAP: Record<string, string> = {
  "104": "CSE",
  "106": "ECE",
  "135": "GEO",
  "243": "AI",
  "114": "MECH",
};

const REAL_STUDENTS: Array<[string, string]> = [
  ["950024104001", "SAKTHI SANKAR S"],
  ["950024104002", "HEMA S"],
  ["950024104003", "JANAKI SANGEETHA K"],
  ["950024104004", "AROCKIA JOYSTON M"],
  ["950024104005", "MAHESWARAN S"],
  ["950024104006", "SRINIVASAN V"],
  ["950024104007", "VIJAYALAKSHMI S"],
  ["950024104008", "NOORUL HUQ"],
  ["950024104009", "JEETHIGA T"],
  ["950024104010", "NITHISH KARTHIKEYAN M"],
  ["950024104011", "PRIYA DEVI A"],
  ["950024104012", "KEERTHI CHAWALA L G"],
  ["950024104013", "SUNDARI S"],
  ["950024104014", "JAYA SUBIKSHA R"],
  ["950024104015", "ASMIDHA K"],
  ["950024104016", "VISHNU PRIYA R"],
  ["950024104017", "MOHAMED JUVAIRIYA S S"],
  ["950024104018", "GOMATHI NATCHIAR D"],
  ["950024104019", "HEMA MANISHA A K"],
  ["950024104020", "BELAL S M"],
  ["950024104021", "SRIRAMA NARAYANAN S"],
  ["950024104023", "RAASHITHA BANU A"],
  ["950024104024", "BAVANA M"],
  ["950024104025", "MUTHUSELVI A"],
  ["950024104026", "ANITHA S"],
  ["950024104027", "SWATHI M"],
  ["950024104028", "SRI VARSHINI M"],
  ["950024104029", "UMA PARVATHY L"],
  ["950024104030", "JEBA JESYLI P"],
  ["950024104031", "GANESH KUMAR P"],
  ["950024104032", "MURUGAVISHAL B"],
  ["950024104033", "RAMYA DEVI K"],
  ["950024104034", "MARIRAJAN ROHITH K"],
  ["950024104035", "HARISHRAGAVAN M"],
  ["950024104036", "KARTHIKA P"],
  ["950024104037", "SARANYA S"],
  ["950024104038", "DHARSHINI G P"],
  ["950024104039", "BAHJATHUN MARLIYA A"],
  ["950024104041", "PALRAJ J"],
  ["950024104042", "MITRAJITH M"],
  ["950024104043", "KISHORE M"],
  ["950024104044", "LAVANYA A"],
  ["950024104045", "NETHRA K"],
  ["950024104047", "PRIYADHARSHINI S"],
  ["950024104048", "JEYANTHI A"],
  ["950024104050", "JEYA VIJITHA J"],
  ["950024104051", "PERARASU C"],
  ["950024104052", "MAHALAKSHMI C"],
  ["950024104053", "MADHAN KUMAR S"],
  ["950024104054", "NITHISHKANNAN S"],
  ["950024104055", "AAKASH A"],
  ["950024104056", "MUTHUSRIDEVI S"],
  ["950024104057", "ABINESHKUMAR K"],
  ["950024104301", "RAJESH A"],
  ["950024104302", "SAHI INSON N"],
  ["950024104303", "VIGNESH M"],
  ["950024104701", "AKASH R"],
  ["950024104702", "AJISHA C"],
  ["950024104703", "PON ABIKSHA M"],
  ["950024104705", "SUGIRTHA R"],
  ["950024104706", "MANIRAJA M"],
  ["950024104501", "JANSI A"],
];

async function main() {
  await ensurePartitionedStudentTable(prisma);
  await applyHardeningConstraints(prisma);

  const defaultSlug = "au-tirunelveli";
  const tenant = await prisma.tenant.upsert({
    where: { slug: defaultSlug },
    update: {},
    create: {
      slug: defaultSlug,
      name: "Anna University Regional Campus Tirunelveli",
      cutoffTime: "09:10",
      deptMapJson: DEFAULT_DEPT_MAP,
      plan: "ENTERPRISE",
      maxStudents: 50000,
      maxUsers: 200,
      isActive: true,
    },
  });

  for (const [code, name] of Object.entries(DEFAULT_DEPT_MAP)) {
    await prisma.department.upsert({
      where: { tenantId_code: { tenantId: tenant.id, code } },
      update: { name },
      create: { tenantId: tenant.id, code, name, isActive: true },
    });
  }

  // Platform CEO account (tenantId: null)
  const existingCeo = await prisma.user.findFirst({
    where: { role: Role.CEO, username: "ceo" },
  });
  if (!existingCeo) {
    const ceoPass = process.env.CEO_DEFAULT_PASSWORD || "Ceo@2026";
    const ceoHash = await bcrypt.hash(ceoPass, 10);
    await prisma.user.create({
      data: {
        tenantId: null,
        username: "ceo",
        passwordHash: ceoHash,
        role: Role.CEO,
        department: null,
      },
    });
  }

  // Default college admin
  const adminHash = await bcrypt.hash("Admin@123", 10);
  await prisma.user.upsert({
    where: { tenantId_username: { tenantId: tenant.id, username: "admin" } },
    update: {},
    create: {
      tenantId: tenant.id,
      username: "admin",
      passwordHash: adminHash,
      role: Role.SUPER_ADMIN,
      department: null,
    },
  });

  const studentRows = REAL_STUDENTS.map(([regNo, name]) => ({
    tenantId: tenant.id,
    regNo,
    name,
    department: "CSE",
    batchYear: 2024,
  }));

  await prisma.student.createMany({
    data: studentRows,
    skipDuplicates: true,
  });

  console.log(
    `Multi-tenant database seeded (CEO + tenant '${tenant.slug}' + ${studentRows.length} students).`
  );
}

main()
  .catch((e) => {
    console.error("Error seeding database:", e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
