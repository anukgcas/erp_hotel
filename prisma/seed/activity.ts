// SAMPLE ACTIVITY for the demo: a hotel that has been running for a while, so that no screen is empty.
// Everything goes through the same services the screens use, so the books, stock, approvals and alerts agree with each other.
// Run once, after the base and demo seeds:   npx tsx prisma/seed/activity.ts
import { prisma } from "../../src/core/db";
import { stats } from "./activity-lib";
import { partA } from "./activity-a";
import { partB } from "./activity-b";

async function main() {
  if (await prisma.setting.findUnique({ where: { key: "demo.activity_seeded" } })) { console.log("Sample activity is already loaded."); return; }
  console.log("Loading sample activity (this takes a few minutes)...");
  await partA(); await partB();
  await prisma.setting.create({ data: { key: "demo.activity_seeded", value: true } });
  console.log(stats.failures ? `Finished, but ${stats.failures} step(s) failed (see FAIL lines above).` : "Done. Sample activity loaded.");
}
main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
