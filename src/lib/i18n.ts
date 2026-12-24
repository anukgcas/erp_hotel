import en from "@/i18n/messages/en.json";
import ta from "@/i18n/messages/ta.json";
import hi from "@/i18n/messages/hi.json";

const all: Record<string, Record<string, string>> = { en, ta, hi };
// Falls back to English for any missing key, so a half-translated language never shows blanks.
export const translator = (locale: string) => (k: keyof typeof en) => all[locale]?.[k] ?? en[k];
