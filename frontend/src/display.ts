// How the app looks on this device: text size and light or dark colors.

import { load, save } from "./storage";

export type TextSize = "normal" | "large" | "largest";
export type Theme = "system" | "light" | "dark";

export const TEXT_SIZES: TextSize[] = ["normal", "large", "largest"];
const DARK = "(prefers-color-scheme: dark)";

/** The phone asks for less movement. */
export const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

export const textSize = () => load<TextSize>("textSize", "normal");
export const theme = () => load<Theme>("theme", "system");

/** The stylesheet's dark rules follow the phone; a chosen theme turns them on or off. */
function applyTheme(choice: Theme) {
  document.documentElement.style.colorScheme = choice === "system" ? "" : choice;
  const media = choice === "system" ? DARK : choice === "dark" ? "all" : "not all";
  for (const sheet of document.styleSheets) {
    let rules: CSSRuleList;
    try {
      rules = sheet.cssRules;
    } catch {
      continue; // Another site's stylesheet can't be read.
    }
    for (const rule of rules) {
      if (!(rule instanceof CSSMediaRule)) continue;
      if (rule.media.mediaText === DARK) darkRules.add(rule);
      if (darkRules.has(rule)) rule.media.mediaText = media;
    }
  }
}
const darkRules = new WeakSet<CSSMediaRule>();

export function applyDisplay() {
  document.documentElement.dataset.text = textSize();
  applyTheme(theme());
}

export function setTextSize(size: TextSize) {
  save("textSize", size);
  applyDisplay();
}

export function setTheme(choice: Theme) {
  save("theme", choice);
  applyDisplay();
}
