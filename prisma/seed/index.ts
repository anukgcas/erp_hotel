import { PrismaClient } from "@prisma/client";
import { seedBase } from "./base";
import { seedDemo } from "./demo";
import { hashPassword } from "../../src/core/auth";

const db = new PrismaClient();
async function main() {
  await seedBase(db);
  const demo = process.argv.includes("--demo");
  if (demo) await seedDemo(db);
  else if ((await db.user.count()) === 0) {
    const pw = process.env.ADMIN_PASSWORD;
    if (!pw) throw new Error("Set ADMIN_PASSWORD to create the first admin user");
    const role = await db.role.findUniqueOrThrow({ where: { key: "admin" } });
    await db.user.create({ data: { username: "admin", name: "Administrator", passwordHash: hashPassword(pw), mustChangePassword: true, roles: { create: [{ roleId: role.id }] } } });
    console.log("Created user 'admin' (must change password at first login).");
  }
  console.log("Seed complete" + (demo ? " (with SAMPLE data)" : ""));
}
main().finally(() => db.$disconnect());
