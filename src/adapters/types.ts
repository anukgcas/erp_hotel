// Interfaces to everything outside the hotel. Real implementations are plugged in when access is provided;
// until then the mocks (database-backed so they behave the same in every process) are used.

export type OtaAvailability = { externalRoomId: string; date: string; available: number; rate: string | null; closed: boolean };
export type OtaEvent = {
  id: string; type: "NEW" | "MODIFY" | "CANCEL"; externalRef: string; externalRoomId: string;
  guest: { name: string; phone?: string; email?: string }; checkIn: string; checkOut: string; rooms: number; adults?: number;
};
export interface OtaAdapter {
  pushAvailability(channelCode: string, items: OtaAvailability[]): Promise<void>;
  pullEvents(channelCode: string): Promise<OtaEvent[]>;
  ack(channelCode: string, ids: string[]): Promise<void>;
}
export interface WhatsAppAdapter {
  sendTemplate(to: string, template: string, vars: Record<string, string>): Promise<{ id: string }>;
}
export interface PaymentGateway {
  charge(i: { amount: string; method: "UPI" | "CARD"; reference: string }): Promise<{ ref: string; status: "SUCCESS" | "FAILED" }>;
}
// The custom-built attendance device. Devices that push punches use /api/biometric/punch; devices we must ask use pullPunches.
export type RawPunch = { deviceUserId: string; at: string };
export interface BiometricAdapter {
  pullPunches(deviceCode: string, since: Date): Promise<RawPunch[]>;
}
export class NotConfiguredError extends Error {
  constructor(what: string) { super(`${what} is not connected yet (real access has not been provided)`); }
}
