import { prisma } from "../../src/core/db";
import { stats } from "./activity-lib";
import { partA } from "./activity-a";
import { partB } from "./activity-b";
(async () => { await partA(); await partB(); console.log("failures:", stats.failures); })().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
