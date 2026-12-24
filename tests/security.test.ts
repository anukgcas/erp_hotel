import { describe, it, expect, beforeAll } from "vitest";
import { prisma } from "@/core/db";
import { login, logout, userFromToken } from "@/core/auth";
import { can, requirePermission, ForbiddenError } from "@/core/rbac";
import { audit, verifyChain } from "@/core/audit";
import { setSetting, getSetting, coerceSetting } from "@/core/settings";
import { money } from "@/core/money";
import { makeUser, reload, uname, PW } from "./helpers";

describe("money", () => {
  it("is exact, not floating point", () => {
    expect(money("0.1").plus(money("0.2")).toString()).toBe("0.3");
    expect(0.1 + 0.2).not.toBe(0.3);
  });
});

describe("login and RBAC", () => {
  beforeAll(async () => { await makeUser("fd1", ["front_desk"]); await makeUser("adm1", ["admin"]); });

  it("logs in, resolves the user, and logs out", async () => {
    const r = await login(uname("fd1"), PW);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect((await userFromToken(r.token))?.username).toBe(uname("fd1"));
    await logout(r.token);
    expect(await userFromToken(r.token)).toBeNull();
  });
  it("rejects a wrong password and locks after 5 failures", async () => {
    await makeUser("lock1", ["employee"]);
    for (let i = 0; i < 5; i++) expect((await login(uname("lock1"), "nope")).ok).toBe(false);
    expect((await login(uname("lock1"), PW)).ok).toBe(false); // locked even with the right password
  });
  it("server-side guard blocks missing permissions", async () => {
    const fd = await reload("fd1");
    expect(can(fd, "rooms:view")).toBe(true);
    expect(() => requirePermission(fd, "staff:salary:view")).toThrow(ForbiddenError);
    expect(() => requirePermission(null, "rooms:view")).toThrow(ForbiddenError);
    const adm = await reload("adm1");
    expect(() => requirePermission(adm, "staff:salary:view")).not.toThrow();
  });
  it("deactivated users cannot log in", async () => {
    await makeUser("gone1", ["employee"]);
    await prisma.user.update({ where: { username: uname("gone1") }, data: { active: false } });
    expect((await login(uname("gone1"), PW)).ok).toBe(false);
  });
});

describe("activity log", () => {
  it("chains hashes and verifies clean", async () => {
    await prisma.$transaction(async (tx) => {
      await audit(tx, { id: "u", name: "U" }, { action: "t.a", entity: "T", entityId: "1", newValue: { a: 1 } });
      await audit(tx, { id: "u", name: "U" }, { action: "t.b", entity: "T", entityId: "1", oldValue: { a: 1 }, newValue: { a: 2 } });
    });
    expect(await verifyChain(prisma)).toBeNull();
    const last = await prisma.activityLog.findMany({ orderBy: { id: "desc" }, take: 2 });
    expect(last[0].prevHash).toBe(last[1].hash);
    expect(last[0].hash).toHaveLength(64);
  });
  it("refuses UPDATE, DELETE and TRUNCATE", async () => {
    await expect(prisma.$executeRaw`UPDATE "ActivityLog" SET action = 'x'`).rejects.toThrow(/append-only/);
    await expect(prisma.$executeRaw`DELETE FROM "ActivityLog"`).rejects.toThrow(/append-only/);
    await expect(prisma.$executeRawUnsafe(`TRUNCATE "ActivityLog"`)).rejects.toThrow(/append-only/);
  });
  it("detects tampering (checked on a private temp copy of the log)", async () => {
    await prisma.$transaction(async (tx) => {
      // A temp table shadows the real one for this transaction only; it has no triggers, so it can be altered.
      await tx.$executeRawUnsafe(`CREATE TEMP TABLE "ActivityLog" (LIKE public."ActivityLog" INCLUDING DEFAULTS) ON COMMIT DROP`);
      await tx.$executeRawUnsafe(`INSERT INTO pg_temp."ActivityLog" SELECT * FROM public."ActivityLog"`);
      expect(await verifyChain(tx)).toBeNull();
      await tx.$executeRawUnsafe(`UPDATE pg_temp."ActivityLog" SET "newValue" = '{"a":999}' WHERE id = (SELECT max(id) FROM pg_temp."ActivityLog")`);
      expect(await verifyChain(tx)).not.toBeNull();
    });
  });
});

describe("settings", () => {
  it("validates, stores, and keeps history with who changed it", async () => {
    expect(coerceSetting("frontoffice.checkin_time", "25:00").ok).toBe(false);
    expect(coerceSetting("tax.rates", "{bad").ok).toBe(false);
    const actor = { id: "a1", name: "Admin" };
    await setSetting(actor, "frontoffice.checkin_time", "14:00");
    await setSetting(actor, "frontoffice.checkin_time", "13:00");
    expect(await getSetting("frontoffice.checkin_time")).toBe("13:00");
    const h = (await prisma.settingHistory.findMany({ where: { key: "frontoffice.checkin_time" }, orderBy: { id: "asc" } })).slice(-2);
    expect(h.map((x) => x.newValue)).toEqual(["14:00", "13:00"]);
    expect(h[1].oldValue).toBe("14:00");
    await expect(prisma.settingHistory.deleteMany()).rejects.toThrow(/append-only/);
  });
  it("unset settings read as not configured (no invented rules)", async () => {
    expect(await getSetting("liquor.min_age")).toBeNull();
  });
});
