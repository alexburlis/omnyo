import { z } from "zod";

export const safeAreaInsetsSchema = z
  .object({
    top: z.number().nonnegative(),
    right: z.number().nonnegative(),
    bottom: z.number().nonnegative(),
    left: z.number().nonnegative(),
  })
  .strict();

export type SafeAreaInsets = z.infer<typeof safeAreaInsetsSchema>;

export const nativeFontScaleSchema = z.number().min(0.5).max(4);

export const NATIVE_CAPABILITIES = [
  "haptic",
  "badge",
  "share",
  "open-external",
  "safe-area",
  "open-native",
  "keep-awake",
  "refresh-auth",
  "bot-access",
  "open-settings",
  "share-file",
  "font-scale",
  "confirm-prompt",
  "connect-sign-in",
  "appearance",
  "keyboard",
] as const;

export const nativeCapabilitySchema = z.enum(NATIVE_CAPABILITIES);

export type NativeCapability = z.infer<typeof nativeCapabilitySchema>;

export const nativeShellHandshakeSchema = z
  .object({
    bridgeVersion: z.number().int().positive(),
    appVersion: z.string().min(1),
    appBuild: z.string().min(1).max(40).optional(),
    androidVersionCode: z.number().int().positive().optional(),
    platform: z.enum(["ios", "android"]),
    profileMode: z.enum(["direct", "connect"]),
    secureContext: z.boolean(),
    safeArea: safeAreaInsetsSchema,
    fontScale: nativeFontScaleSchema.optional(),
    capabilities: z.array(nativeCapabilitySchema).readonly(),
  })
  .strict();

export type NativeShellHandshake = z.infer<typeof nativeShellHandshakeSchema>;

export function parseNativeShellHandshake(
  value: unknown,
): NativeShellHandshake | null {
  const parsed = nativeShellHandshakeSchema.safeParse(value);

  return parsed.success ? parsed.data : null;
}
