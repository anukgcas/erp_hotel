import type { OtaAdapter, WhatsAppAdapter, PaymentGateway, BiometricAdapter } from "./types";
import { mockOta, mockWhatsApp, mockGateway, mockBiometric } from "./mock";
import { realOta, realWhatsApp, realGateway, realBiometric } from "./real";

export type Adapters = { ota: OtaAdapter; whatsapp: WhatsAppAdapter; gateway: PaymentGateway; biometric: BiometricAdapter };
let override: Partial<Adapters> | null = null;
export const setAdapters = (a: Partial<Adapters> | null) => { override = a; }; // tests

// ADAPTER_MODE=real switches to the real connections once they exist. Default is the mocks.
export function adapters(): Adapters {
  const real = process.env.ADAPTER_MODE === "real";
  return { ota: real ? realOta : mockOta, whatsapp: real ? realWhatsApp : mockWhatsApp, gateway: real ? realGateway : mockGateway, biometric: real ? realBiometric : mockBiometric, ...override };
}
