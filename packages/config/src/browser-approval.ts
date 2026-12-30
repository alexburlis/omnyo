import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";

export const browserApprovalPath = "/_omnyo/auth/browser/v1/";

export type BrowserOwnerAction = "pending" | "decide";

export interface BrowserChallenge {
  origin: string;
  operation: BrowserOwnerAction;
  client: string;
  nonce: string;
  expires: number;
  digest: string;
}

export function browserDigest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function browserNonce(): string {
  return randomBytes(32).toString("hex");
}

export function equalBrowserProof(actual: string, expected: string): boolean {
  if (!/^[a-f0-9]{64}$/u.test(actual) || !/^[a-f0-9]{64}$/u.test(expected))
    return false;

  return timingSafeEqual(
    Buffer.from(actual, "hex"),
    Buffer.from(expected, "hex"),
  );
}

export function signBrowserOperation(
  token: string,
  purpose: "challenge" | "request" | "response",
  proof: BrowserChallenge,
  response = "",
): string {
  const mac = createHmac("sha256", token);

  const fields = [
    "omnyo-browser-v1",
    purpose,
    "POST",
    proof.origin,
    browserApprovalPath + proof.operation,
    proof.client,
    proof.nonce,
    String(proof.expires),
    proof.digest,
    browserDigest(response),
  ];

  for (const field of fields)
    mac.update(String(Buffer.byteLength(field)) + ":").update(field);

  return mac.digest("hex");
}
