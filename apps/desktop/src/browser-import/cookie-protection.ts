import { createHash } from "node:crypto";
import type { Cookie } from "electron";
import { z } from "zod";
import type { DesktopBrowserCookieSyncSource } from "@omnyo/host-daemon-contract";
import type { ImportedCookie } from "./cookie-database.js";

export interface ComparisonVault {
  seal(text: string): Promise<string | null>;
  open(sealed: string): Promise<string | null>;
}

const proofSchema = z
  .object({
    owner: z.string(),
    entries: z.array(
      z.tuple([z.string(), z.string().regex(/^[0-9a-f]{64}$/u)]),
    ),
  })
  .strict();

export function owner(source: DesktopBrowserCookieSyncSource | null) {
  return source === null
    ? null
    : JSON.stringify([source.sourceId, source.sourceProfileDirectory]);
}

export async function restoreComparisons(
  vault: ComparisonVault | undefined,
  source: DesktopBrowserCookieSyncSource | null,
  sealed: string | undefined,
): Promise<Map<string, string>> {
  if (vault && source && sealed) {
    try {
      const text = await vault.open(sealed);

      if (text) {
        const saved = proofSchema.parse(JSON.parse(text));

        if (saved.owner === owner(source)) return new Map(saved.entries);
      }
    } catch {}
  }

  return new Map();
}

export async function sealComparisons(
  vault: ComparisonVault | undefined,
  source: DesktopBrowserCookieSyncSource | null,
  proofs: Map<string, string>,
) {
  if (!vault || !source || proofs.size === 0) return undefined;

  return (
    (await vault.seal(
      JSON.stringify({ owner: owner(source), entries: [...proofs] }),
    )) ?? undefined
  );
}

export function cookieKey(cookie: ImportedCookie): string {
  return JSON.stringify([
    cookie.domain ?? new URL(cookie.url).hostname,
    cookie.path,
    cookie.name,
  ]);
}

export function comparison(cookie: Cookie | ImportedCookie): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        cookie.value,
        cookie.secure,
        cookie.httpOnly,
        cookie.sameSite,
        cookie.expirationDate,
      ]),
    )
    .digest("hex");
}

type Decision = "allow" | "unchanged" | "protect";

export function localDecision(
  key: string,
  previous: ReadonlySet<string>,
  proofs: ReadonlyMap<string, string>,
  candidates: Cookie[],
  incoming: ImportedCookie | null,
): Decision {
  const matches = candidates.filter(
    (item) => JSON.stringify([item.domain, item.path, item.name]) === key,
  );

  if (candidates.some((item) => !item.domain || !item.path)) return "protect";

  if (incoming === null && candidates.length !== 1) return "protect";

  if (!previous.has(key))
    return matches.length === 0 && incoming !== null ? "allow" : "protect";
  const prior = proofs.get(key);

  if (!prior || matches.length !== 1 || comparison(matches[0]) !== prior)
    return "protect";

  if (incoming !== null && comparison(incoming) === prior) return "unchanged";

  return "allow";
}
