import { randomUUID, type KeyObject } from "node:crypto";
// oxlint-disable-next-line no-restricted-imports -- Owns coordinator-local public update receipts.
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { gunzip } from "node:zlib";
import { hostArtifactVerificationKeys } from "@omnyo/host-daemon-contract/host-artifact-signature";
import {
  fetchHotAsset,
  fetchHotManifest,
  hotCommit,
  hotDigest,
  hotMessage,
  type PublicHotAsset,
  type PublicHotManifest,
} from "@omnyo/host-daemon-contract/public-hot-update";
import { webBuildSchema } from "@omnyo/server-contract";
import { z } from "zod";
import type { PluginService } from "../plugins/plugin-service.js";
import type { WebUpdateService } from "./web-update.js";

const decompress = promisify(gunzip);

const activationRetryDelays = [5 * 60_000, 15 * 60_000] as const;

const receiptSchema = z.strictObject({
  sequence: z.number().int().positive(),
  digest: z.string().length(64),
  plugins: z.record(
    z.string(),
    z.discriminatedUnion("status", [
      z.strictObject({
        status: z.literal("active"),
        digest: z.string(),
        artifact: z.string(),
      }),
      z.strictObject({
        status: z.literal("failed"),
        digest: z.string(),
        attempts: z.number().int().positive(),
        retryAt: z.number().int().nonnegative().nullable(),
      }),
    ]),
  ),
});

type Receipt = z.infer<typeof receiptSchema>;

const pluginPayload = z.strictObject({
  files: z
    .array(
      z.strictObject({
        path: z.string(),
        base64: z.string(),
        sha256: z.string().length(64),
      }),
    )
    .min(1)
    .max(4096),
});

const webPayload = z.strictObject({
  build: webBuildSchema,
  contents: z.array(z.string()),
});

interface Dependencies {
  dataDir: string;
  webUpdate: WebUpdateService;
  pluginService: Pick<PluginService, "applyPublicBuiltinUpdate">;
  pluginArtifact: (id: string) => string | null;
  blocked: () => boolean;
  warn: (error: unknown) => void;
}

async function readReceipt(path: string) {
  try {
    return receiptSchema.parse(JSON.parse(await readFile(path, "utf8")));
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return null;
    throw error;
  }
}

async function saveReceipt(path: string, receipt: Receipt) {
  const pending = path + "." + randomUUID();

  try {
    await writeFile(pending, JSON.stringify(receipt), {
      flag: "wx",
      mode: 0o600,
      flush: true,
    });
    await rename(pending, path);
  } finally {
    await rm(pending, { force: true });
  }
}

async function readPayload(
  ref: PublicHotAsset,
  signal: AbortSignal,
  maxOutputLength: number,
): Promise<unknown> {
  const bytes = await fetchHotAsset(ref, signal);
  const raw = await decompress(bytes, { maxOutputLength });
  signal.throwIfAborted();

  return JSON.parse(raw.toString("utf8"));
}

async function activateWeb(
  deps: Dependencies,
  manifest: PublicHotManifest,
  expectedActive: string | null,
  signal: AbortSignal,
) {
  const ref = manifest.web;

  if (!ref) return;

  const { build, contents } = webPayload.parse(
    await readPayload(ref, signal, 360 * 1024 * 1024),
  );

  if (
    build.compatibilityHash !== manifest.compatibilityHash ||
    build.sourceCommit !== ref.sourceCommit ||
    build.files.length !== contents.length
  )
    throw new Error("Hot interface build does not match signed manifest");

  if (deps.blocked()) return;
  const { webUpdate } = deps;

  const { uploadId, missingPaths } = await webUpdate.begin(
    { build, expectedActive },
    signal,
  );

  const missing = new Set(missingPaths);

  try {
    for (const [index, file] of build.files.entries()) {
      if (!missing.has(file.path)) continue;
      signal.throwIfAborted();
      await webUpdate.upload({
        uploadId,
        path: file.path,
        content: contents[index]!,
      });
    }

    signal.throwIfAborted();

    if (deps.blocked()) throw new Error("Hot interface activation paused");
    await webUpdate.apply({ uploadId, expectedActive });
  } catch (error) {
    await webUpdate.abort(uploadId);
    throw error;
  }
}

export async function checkPublicHotUpdate(
  deps: Dependencies,
  signal: AbortSignal,
  keys: readonly KeyObject[] = hostArtifactVerificationKeys(),
) {
  if (deps.blocked()) return;
  const status = await deps.webUpdate.status();

  if (
    !status.supported ||
    !status.packagedSourceCommit ||
    !status.compatibilityHash
  )
    return;
  const base = hotCommit.parse(status.packagedSourceCommit);
  const manifest = await fetchHotManifest(base, keys, signal);

  if (!manifest) return;

  if (manifest.compatibilityHash !== status.compatibilityHash)
    throw new Error("Incompatible public hot update");
  const path = join(deps.dataDir, "public-hot-" + base + ".json");
  const previous = await readReceipt(path);
  const digest = hotDigest(hotMessage(manifest));

  if (
    previous &&
    (previous.sequence > manifest.sequence ||
      (previous.sequence === manifest.sequence && previous.digest !== digest))
  )
    throw new Error("Stale or conflicting public hot update");
  signal.throwIfAborted();

  if (deps.blocked()) return;

  const receipt: Receipt = {
    sequence: manifest.sequence,
    digest,
    plugins: previous?.plugins ?? {},
  };

  if (previous?.digest !== digest) await saveReceipt(path, receipt);

  for (const plugin of manifest.plugins) {
    if (deps.blocked()) return;
    const artifact = deps.pluginArtifact(plugin.id);
    const last = receipt.plugins[plugin.id];

    if (artifact === null) continue;
    const same = last?.digest === plugin.digest ? last : undefined;

    if (same?.status === "active" && same.artifact === artifact) continue;

    if (
      same?.status === "failed" &&
      (same.retryAt === null || Date.now() < same.retryAt)
    )
      continue;

    let payload: z.infer<typeof pluginPayload>;

    try {
      payload = pluginPayload.parse(
        await readPayload(plugin, signal, 48 * 1024 * 1024),
      );
    } catch (error) {
      signal.throwIfAborted();
      deps.warn(
        new Error("Cannot fetch public plugin " + plugin.id, { cause: error }),
      );
      continue;
    }

    if (deps.blocked()) return;

    try {
      const result = await deps.pluginService.applyPublicBuiltinUpdate(
        plugin.id,
        payload,
      );

      if (result === "deferred" || result === "skipped") continue;
      const active = deps.pluginArtifact(plugin.id);

      if (active === null) continue;
      receipt.plugins[plugin.id] = {
        status: "active",
        digest: plugin.digest,
        artifact: active,
      };
    } catch (error) {
      signal.throwIfAborted();
      const attempts = (same?.status === "failed" ? same.attempts : 0) + 1;
      const delay = activationRetryDelays[attempts - 1];
      receipt.plugins[plugin.id] = {
        status: "failed",
        digest: plugin.digest,
        attempts,
        retryAt: delay === undefined ? null : Date.now() + delay,
      };
      deps.warn(
        new Error("Cannot activate public plugin " + plugin.id, {
          cause: error,
        }),
      );
    }

    await saveReceipt(path, receipt);
  }

  if (
    manifest.web &&
    manifest.web.sourceCommit !== status.active?.sourceCommit &&
    !deps.blocked()
  ) {
    await activateWeb(deps, manifest, status.active?.id ?? null, signal);
  }
}

export function startPublicHotUpdates(deps: Dependencies) {
  const controller = new AbortController();
  let current: Promise<void> | undefined;

  const poll = () => {
    if (controller.signal.aborted || current) return;
    current = checkPublicHotUpdate(deps, controller.signal)
      .catch((error: unknown) => {
        if (!controller.signal.aborted) deps.warn(error);
      })
      .finally(() => {
        current = undefined;
      });
  };

  const initial = setTimeout(poll, Math.floor(Math.random() * 10_000));

  const interval = setInterval(
    poll,
    5 * 60_000 + Math.floor(Math.random() * 15_000),
  );

  initial.unref();
  interval.unref();

  return async () => {
    clearTimeout(initial);
    clearInterval(interval);
    controller.abort();
    await current;
  };
}
