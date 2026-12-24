import { describe, it, expect, beforeAll } from "vitest";
import Decimal from "decimal.js";
import { prisma } from "@/core/db";
import { requestApproval, decide, pendingFor, registerApprovalHandler, ApprovalError } from "@/core/approvals";
import { setPolicyLevels } from "@/modules/masterdata";
import { makeUser, reload } from "./helpers";

let desk: any, owner: any, acct: any, owner2: any;
const T = "test.discount";

beforeAll(async () => {
  desk = await makeUser("ap_desk", ["front_desk"]);
  owner = await makeUser("ap_owner", ["owner"]);
  owner2 = await makeUser("ap_owner2", ["owner"]);
  acct = await makeUser("ap_acct", ["accountant"]);
  await prisma.approvalPolicy.upsert({ where: { actionType: T }, create: { actionType: T, name: "Test" }, update: {} });
  // Tiered: always accountant; owner too when amount >= 5000.
  await setPolicyLevels({ id: owner.id, name: "o" }, T, true, [
    { minAmount: null, approverRoleKey: "accountant" },
    { minAmount: "5000", approverRoleKey: "owner" },
  ]);
});

describe("approval engine", () => {
  it("fails closed when there is no policy", async () => {
    await expect(requestApproval(desk, { actionType: "no.such.thing", reason: "x" })).rejects.toThrow(/No active approval policy/);
  });
  it("small amount needs one level only", async () => {
    const r = await requestApproval(desk, { actionType: T, reason: "regular guest", amount: new Decimal("1000") });
    expect(r.steps).toHaveLength(1);
    expect(await decide(acct, r.id, "APPROVED", "ok")).toBe("APPROVED");
  });
  it("large amount needs two levels in order", async () => {
    const r = await requestApproval(desk, { actionType: T, reason: "big", amount: new Decimal("7500.50") });
    expect(r.steps.map((s) => s.approverRoleKey)).toEqual(["accountant", "owner"]);
    await expect(decide(owner, r.id, "APPROVED", "")).rejects.toThrow(/accountant/); // wrong order
    expect(await decide(acct, r.id, "APPROVED", "")).toBe("PENDING");
    expect(await decide(owner, r.id, "APPROVED", "")).toBe("APPROVED");
  });
  it("nobody approves their own request (service and database both refuse)", async () => {
    const r = await requestApproval(owner, { actionType: T, reason: "mine", amount: new Decimal("5000") });
    const mine = await makeUser("ap_both", ["accountant", "owner"]);
    const r2 = await requestApproval(mine, { actionType: T, reason: "mine", amount: new Decimal("10") });
    await expect(decide(mine, r2.id, "APPROVED", "")).rejects.toThrow(/own request/);
    // Bypass the service: the trigger must still stop it.
    const step = (await prisma.approvalStep.findFirst({ where: { requestId: r2.id } }))!;
    await expect(prisma.approvalStep.update({ where: { id: step.id }, data: { status: "APPROVED", decidedById: mine.id } })).rejects.toThrow(/own request/);
    expect(r.status).toBe("PENDING");
  });
  it("one person cannot satisfy two levels", async () => {
    const both = await makeUser("ap_two", ["accountant", "owner"]);
    const r = await requestApproval(desk, { actionType: T, reason: "big", amount: new Decimal("9000") });
    await decide(both, r.id, "APPROVED", "");
    await expect(decide(both, r.id, "APPROVED", "")).rejects.toThrow(/already decided/);
    expect(await decide(owner2, r.id, "APPROVED", "")).toBe("APPROVED");
  });
  it("rejection needs a reason, stops the request, and cannot be reopened", async () => {
    const r = await requestApproval(desk, { actionType: T, reason: "big", amount: new Decimal("9000") });
    await expect(decide(acct, r.id, "REJECTED", "")).rejects.toThrow(/reason/);
    expect(await decide(acct, r.id, "REJECTED", "not justified")).toBe("REJECTED");
    await expect(decide(owner, r.id, "APPROVED", "")).rejects.toThrow(ApprovalError);
    const steps = await prisma.approvalStep.findMany({ where: { requestId: r.id }, orderBy: { level: "asc" } });
    expect(steps.map((s) => s.status)).toEqual(["REJECTED", "CANCELLED"]);
    await expect(prisma.approvalStep.update({ where: { id: steps[0].id }, data: { status: "APPROVED", decidedById: owner.id } })).rejects.toThrow(/cannot be changed/);
  });
  it("only the right role sees it in the inbox, and the action runs only after final approval", async () => {
    let ran: string | null = null;
    registerApprovalHandler(T, async (_tx, req) => { ran = req.id; });
    const r = await requestApproval(desk, { actionType: T, reason: "x", amount: new Decimal("20") });
    expect((await pendingFor(acct)).some((x) => x.id === r.id)).toBe(true);
    expect((await pendingFor(owner)).some((x) => x.id === r.id)).toBe(false);
    expect((await pendingFor(await reload("ap_desk"))).some((x) => x.id === r.id)).toBe(false);
    expect(ran).toBeNull();
    await decide(acct, r.id, "APPROVED", "");
    expect(ran).toBe(r.id);
  });
  it("approval trail is in the activity log", async () => {
    const n = await prisma.activityLog.count({ where: { entity: "ApprovalRequest", action: { startsWith: "approval." } } });
    expect(n).toBeGreaterThan(5);
  });
});
