import { prisma } from "@/core/db";
import { getSetting } from "@/core/settings";
import type { OtaAdapter, OtaEvent, WhatsAppAdapter, PaymentGateway, BiometricAdapter, RawPunch } from "./types";

async function down(key: string) { return (await getSetting<string>(key)) === "true"; }

export const mockOta: OtaAdapter = {
  async pushAvailability(channelCode, items) {
    if (await down("dev.mock_ota_down")) throw new Error("OTA unreachable (simulated)");
    await prisma.mockExternal.create({ data: { system: "ota", direction: "OUT", target: channelCode, kind: "AVAILABILITY", payload: items as any } });
  },
  async pullEvents(channelCode) {
    if (await down("dev.mock_ota_down")) throw new Error("OTA unreachable (simulated)");
    const rows = await prisma.mockExternal.findMany({ where: { system: "ota", direction: "IN", target: channelCode, consumed: false }, orderBy: { id: "asc" } });
    return rows.map((r) => ({ ...(r.payload as any), id: String(r.id) }) as OtaEvent);
  },
  async ack(_c, ids) { await prisma.mockExternal.updateMany({ where: { id: { in: ids.map(BigInt) } }, data: { consumed: true } }); },
};

export const mockWhatsApp: WhatsAppAdapter = {
  async sendTemplate(to, template, vars) {
    if (await down("dev.mock_whatsapp_down")) throw new Error("WhatsApp unreachable (simulated)");
    const r = await prisma.mockExternal.create({ data: { system: "whatsapp", direction: "OUT", target: to, kind: template, payload: vars } });
    return { id: "mock-" + r.id };
  },
};

export const mockGateway: PaymentGateway = {
  async charge(i) {
    const r = await prisma.mockExternal.create({ data: { system: "gateway", direction: "OUT", target: i.method, kind: "CHARGE", payload: i as any } });
    return { ref: "mockpay-" + r.id, status: "SUCCESS" };
  },
};

export const mockBiometric: BiometricAdapter = {
  async pullPunches(deviceCode, since) {
    const rows = await prisma.mockExternal.findMany({ where: { system: "biometric", direction: "IN", target: deviceCode, consumed: false, at: { gte: since } }, orderBy: { id: "asc" } });
    await prisma.mockExternal.updateMany({ where: { id: { in: rows.map((r) => r.id) } }, data: { consumed: true } });
    return rows.map((r) => r.payload as RawPunch);
  },
};
