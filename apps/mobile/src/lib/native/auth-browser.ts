import * as Crypto from "expo-crypto";
import * as WebBrowser from "expo-web-browser";
import type { MobilePkceCryptoDeps } from "@/data/connect";

export type AuthSessionBrowserResult =
  | { type: "success"; url: string }
  | { type: "cancel" };

export async function nativeOpenAuthSession(
  url: string,
  redirectUrl: string,
): Promise<AuthSessionBrowserResult> {
  const result = await WebBrowser.openAuthSessionAsync(url, redirectUrl, {
    preferEphemeralSession: false,
  });

  return result.type === "success"
    ? { type: "success", url: result.url }
    : { type: "cancel" };
}

export const nativePkceCrypto: MobilePkceCryptoDeps = {
  randomBytes: (byteCount) => Crypto.getRandomBytesAsync(byteCount),
  sha256: async (value) =>
    new Uint8Array(
      await Crypto.digest(
        Crypto.CryptoDigestAlgorithm.SHA256,
        new TextEncoder().encode(value),
      ),
    ),
};
