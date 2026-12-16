import type { LocationLevel } from "../detect/types";
import type { Caution, Mode } from "./review";

export interface Settings {
  mode: Mode; caution: Caution; preview: boolean; location: LocationLevel;
  numbered: boolean; brackets: boolean; labels: Record<string, string>;
  always: string[]; never: string[]; saveMapping: boolean; pictures: boolean;
}
export const DEFAULTS: Settings = { mode: "auto", caution: "balanced", preview: true, location: "addresses", numbered: true, brackets: true, labels: {}, always: [], never: [], saveMapping: false, pictures: true };
const KEY = "anonymizer.settings.v1";

/** Settings (never documents) are kept in this browser so the next visit starts the same way. */
export function loadSettings(): Settings {
  try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) ?? "{}") }; } catch { return { ...DEFAULTS }; }
}
export function saveSettings(s: Settings): void { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* storage blocked: settings last until the page closes */ } }
export function clearSettings(): void { try { localStorage.removeItem(KEY); } catch { /* nothing saved */ } }
