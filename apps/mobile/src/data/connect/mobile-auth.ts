import {
  MOBILE_AUTH_CALLBACK_URI,
  buildMobileSignInUrl,
  exchangeMobileAuthCode,
  parseMobileSignInCallback,
  type MobileAccountSession,
} from "@omnyo/connect-client";
import { isSupportedRelayApex } from "@/lib/profiles/supported-relay";

const BASE64URL_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

export function encodeBase64Url(bytes: Uint8Array): string {
  let output = "";

  for (let index = 0; index < bytes.length; index += 3) {
    const b0 = bytes[index] ?? 0;
    const b1 = index + 1 < bytes.length ? (bytes[index + 1] ?? 0) : 0;
    const b2 = index + 2 < bytes.length ? (bytes[index + 2] ?? 0) : 0;

    output += BASE64URL_ALPHABET[b0 >> 2]!;
    output += BASE64URL_ALPHABET[((b0 & 0x03) << 4) | (b1 >> 4)]!;

    if (index + 1 < bytes.length) {
      output += BASE64URL_ALPHABET[((b1 & 0x0f) << 2) | (b2 >> 6)]!;
    }

    if (index + 2 < bytes.length) {
      output += BASE64URL_ALPHABET[b2 & 0x3f]!;
    }
  }

  return output;
}

export interface MobilePkceCryptoDeps {
  randomBytes(byteCount: number): Promise<Uint8Array> | Uint8Array;
  sha256(value: string): Promise<Uint8Array> | Uint8Array;
}

export interface MobilePkceRequest {
  codeVerifier: string;
  codeChallenge: string;
  state: string;
}

export async function createPkceRequest(
  cryptoDeps: MobilePkceCryptoDeps,
): Promise<MobilePkceRequest> {
  const [verifierBytes, stateBytes] = await Promise.all([
    cryptoDeps.randomBytes(32),
    cryptoDeps.randomBytes(24),
  ]);

  const codeVerifier = encodeBase64Url(verifierBytes);
  const state = encodeBase64Url(stateBytes);
  const codeChallenge = encodeBase64Url(await cryptoDeps.sha256(codeVerifier));

  return { codeVerifier, codeChallenge, state };
}

export type MobileOpenAuthSession = (
  url: string,
  redirectUrl: string,
) => Promise<{ type: "success"; url: string } | { type: string }>;

export type MobileConnectSignInResult =
  | { status: "cancelled" }
  | { status: "signed-in"; apexUrl: string; session: MobileAccountSession };

export async function runMobileConnectSignIn(args: {
  apexUrl: string;
  deviceName?: string;
  openAuthSession: MobileOpenAuthSession;
  crypto: MobilePkceCryptoDeps;
  fetchImpl?: typeof fetch;
}): Promise<MobileConnectSignInResult> {
  if (!isSupportedRelayApex(args.apexUrl)) {
    throw new Error(
      "Omnyo Connect account sign-in is only supported on omnyo.link",
    );
  }

  const normalizedApex = new URL(args.apexUrl).origin;

  const { codeVerifier, codeChallenge, state } = await createPkceRequest(
    args.crypto,
  );

  const startUrl = buildMobileSignInUrl({
    apexUrl: normalizedApex,
    codeChallenge,
    state,
  });

  const browserResult = await args.openAuthSession(
    startUrl,
    MOBILE_AUTH_CALLBACK_URI,
  );

  if (browserResult.type !== "success" || !("url" in browserResult)) {
    return { status: "cancelled" };
  }

  const callback = parseMobileSignInCallback(browserResult.url, state);

  if (!callback.ok) {
    throw new Error(
      callback.reason === "state_mismatch"
        ? "Omnyo Connect sign-in state did not match. Try signing in again."
        : callback.reason === "missing_code"
          ? "Omnyo Connect did not return a sign-in code. Try again."
          : "Omnyo Connect returned an invalid sign-in callback.",
    );
  }

  const session = await exchangeMobileAuthCode(
    {
      apexUrl: normalizedApex,
      code: callback.code,
      codeVerifier,
      deviceName: args.deviceName,
    },
    args.fetchImpl,
  );

  return { status: "signed-in", apexUrl: normalizedApex, session };
}
