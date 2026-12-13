import { createHmac, timingSafeEqual } from "node:crypto";
import type { PluginSecrets } from "@omnyo/plugin-sdk";
import { z } from "zod";
import {
  webhookMaxBytes,
  webhookToleranceSeconds,
} from "./bot-webhook-contract.js";

const keyVersion = z.int().positive();

export const signingKeys = z
  .strictObject({
    version: keyVersion,
    prior: z
      .strictObject({ version: keyVersion, until: z.int().positive() })
      .nullable(),
  })
  .refine((keys) => !keys.prior || keys.prior.version < keys.version);

type SigningKeys = z.infer<typeof signingKeys>;

async function readBody(request: Request) {
  const size = request.headers.get("content-length");

  if (size !== null && (!/^\d+$/u.test(size) || Number(size) > webhookMaxBytes))
    return null;
  const reader = request.body?.getReader();

  if (!reader) return Buffer.alloc(0);

  const buffer = Buffer.alloc(webhookMaxBytes);
  let length = 0;

  try {
    while (true) {
      const chunk = await reader.read();

      if (chunk.done) return buffer.subarray(0, length);

      if (chunk.value.byteLength > webhookMaxBytes - length) {
        await reader.cancel();

        return null;
      }

      buffer.set(chunk.value, length);
      length += chunk.value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
}

export function signingKey(value: string | undefined) {
  if (!value?.startsWith("whsec_") || value.length > 94) return null;
  const encoded = value.slice(6);
  const bytes = Buffer.from(encoded, "base64");

  if (
    bytes.length < 24 ||
    bytes.length > 64 ||
    bytes.toString("base64") !== encoded
  )
    return null;

  return bytes;
}

export async function verifyWebhook(
  request: Request,
  keySpace: string,
  keys: SigningKeys,
  secrets: Pick<PluginSecrets, "get">,
  now: () => number,
) {
  const headers = request.headers;

  if (
    !/^application\/json(?:\s*;\s*charset=utf-8)?$/iu.test(
      headers.get("content-type") ?? "",
    ) ||
    headers.has("content-encoding")
  )
    return { status: 415 } as const;

  const id = headers.get("webhook-id");
  const seconds = headers.get("webhook-timestamp");
  const signatures = headers.get("webhook-signature");

  if (
    !id ||
    !/^[A-Za-z0-9_-]{1,256}$/u.test(id) ||
    !seconds ||
    !/^[1-9]\d{0,10}$/u.test(seconds) ||
    !signatures ||
    signatures.length > 1024
  )
    return { status: 401 } as const;

  const fresh = (at: number) =>
    Math.abs(Math.floor(at / 1000) - Number(seconds)) <=
    webhookToleranceSeconds;

  if (!fresh(now())) return { status: 401 } as const;

  const bytes = await readBody(request);

  if (!bytes) return { status: 413 } as const;

  const read = (version: number) =>
    secrets.get("webhooks/" + keySpace + "/" + version);

  const prior = keys.prior;

  const [current, previous] = await Promise.all([
    read(keys.version),
    prior && now() < prior.until ? read(prior.version) : undefined,
  ]);

  const at = now();

  if (!fresh(at)) return { status: 401 } as const;
  const active = signingKey(current);

  if (!active) return { status: 503 } as const;

  const candidates = signatures
    .split(" ")
    .filter((s) => /^v1,[A-Za-z0-9+/]{43}=$/u.test(s))
    .map((s) => Buffer.from(s.slice(3), "ascii"));

  function matches(key: Buffer, payload: Buffer) {
    const signed = createHmac("sha256", key)
      .update(id + "." + seconds + ".")
      .update(payload)
      .digest("base64");

    const expected = Buffer.from(signed, "ascii");

    return candidates.some((value) => timingSafeEqual(expected, value));
  }

  let validUntil = (Number(seconds) + webhookToleranceSeconds + 1) * 1000;

  if (!matches(active, bytes)) {
    if (!prior || at >= prior.until) return { status: 401 } as const;
    const old = signingKey(previous);

    if (!old) return { status: 503 } as const;

    if (!matches(old, bytes)) return { status: 401 } as const;
    validUntil = Math.min(validUntil, prior.until);
  }

  return { status: 200, id, bytes, validUntil } as const;
}
