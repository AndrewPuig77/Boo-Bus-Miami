import { load } from "./storage";

export const spanish =
  load<string>("language", navigator.language.startsWith("es") ? "es" : "en") === "es";
document.documentElement.lang = spanish ? "es" : "en";

export function tr(en: string, es: string) {
  return spanish ? es : en;
}
