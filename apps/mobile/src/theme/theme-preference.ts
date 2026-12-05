import {
  bridgeAppearancePayloadSchema,
  type BridgeAppearancePayload,
} from "@omnyo/client-core/mobile-bridge";

export type ThemeMode = BridgeAppearancePayload["scheme"];

export const LAST_APPEARANCE_STORAGE_KEY = "omnyo.appearance.last";

export interface ThemePreferenceStorage {
  getString(key: string): string | undefined;
  set(key: string, value: string): void;
}

export function readLastAppearance(
  storage: ThemePreferenceStorage,
): BridgeAppearancePayload | null {
  const stored = storage.getString(LAST_APPEARANCE_STORAGE_KEY);

  if (stored === undefined) return null;

  try {
    const parsed = bridgeAppearancePayloadSchema.safeParse(JSON.parse(stored));

    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function writeLastAppearance(
  storage: ThemePreferenceStorage,
  appearance: BridgeAppearancePayload,
): void {
  storage.set(LAST_APPEARANCE_STORAGE_KEY, JSON.stringify(appearance));
}

export function resolveNativeScheme(
  appearance: BridgeAppearancePayload | null,
): ThemeMode | "unspecified" {
  const preference = appearance?.preference;

  return preference === undefined || preference === "system"
    ? "unspecified"
    : preference;
}

export function resolveThemeMode(
  appearance: BridgeAppearancePayload | null,
  systemScheme: string | null | undefined,
): ThemeMode {
  if (appearance !== null && appearance.preference !== "system")
    return appearance.scheme;

  return systemScheme === "dark" ? "dark" : "light";
}
