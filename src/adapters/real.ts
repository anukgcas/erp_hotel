import { NotConfiguredError, type OtaAdapter, type WhatsAppAdapter, type PaymentGateway, type BiometricAdapter } from "./types";

// Placeholders: filled in when OTA / WhatsApp Business API / Razorpay or Cashfree access is provided.
const nc = (w: string) => () => { throw new NotConfiguredError(w); };
export const realOta: OtaAdapter = { pushAvailability: nc("Travel-website connection") as any, pullEvents: nc("Travel-website connection") as any, ack: nc("Travel-website connection") as any };
export const realWhatsApp: WhatsAppAdapter = { sendTemplate: nc("WhatsApp Business API") as any };
export const realGateway: PaymentGateway = { charge: nc("Payment gateway") as any };
export const realBiometric: BiometricAdapter = { pullPunches: nc("Attendance device") as any };
