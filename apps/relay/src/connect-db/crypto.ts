import { createHash } from "node:crypto";

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );

  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export function sha256HexSync(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}
