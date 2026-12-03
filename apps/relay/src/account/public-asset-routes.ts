import { createHash, timingSafeEqual } from "node:crypto";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { CLIENT_IP_HEADER } from "../contracts.js";
import type { RelayLogger } from "../contracts.js";
import {
  MAX_MANIFEST_FILES,
  MAX_UPLOAD_ASSET_BYTES,
  PublicAssetUploadError,
  type PublicAssetStore,
} from "../gate/public-asset-store.js";
import { jsonError } from "../net/http-helpers.js";
import { createTokenBucketRateLimiter } from "../rate-limit.js";

const BASE_PATH = "/api/internal/public-assets";

const MANIFEST_BODY_LIMIT_BYTES = 512 * 1024;

const AUTH_FAILURE_RATE_LIMIT = {
  limit: 20,
  periodMs: 60_000,
} as const;

const missingRequestSchema = z.object({
  files: z.array(z.string()).max(MAX_MANIFEST_FILES),
});

const manifestRequestSchema = z.object({
  entryAsset: z.string(),
  files: z.array(z.string()).max(MAX_MANIFEST_FILES),
});

export interface PublicAssetUploadAppInput {
  readonly store: PublicAssetStore;
  readonly uploadToken: string;
  readonly now: () => number;
  readonly log: RelayLogger;
  readonly maxFileBytes?: number;
}

function sha256Digest(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

function bearerTokenMatches(
  authorizationHeader: string | undefined,
  expectedToken: string,
): boolean {
  if (authorizationHeader === undefined) return false;

  const match = /^Bearer\s+(\S+)$/iu.exec(authorizationHeader.trim());

  if (match === null || match[1] === undefined) return false;

  return timingSafeEqual(
    sha256Digest(match[1]),
    sha256Digest(expectedToken),
  );
}

function uploadErrorResponse(c: Context, error: PublicAssetUploadError): Response {
  if (error.code === "file-too-large") {
    return c.json({ error: error.code }, 413);
  }

  if (error.code === "missing-assets") {
    return c.json(
      { error: error.code, missing: error.missing ?? [] },
      400,
    );
  }

  return c.json({ error: error.code }, 400);
}

export function createPublicAssetUploadApp(
  input: PublicAssetUploadAppInput,
): Hono {
  const app = new Hono();
  const maxFileBytes = input.maxFileBytes ?? MAX_UPLOAD_ASSET_BYTES;

  const authFailuresPerIp = createTokenBucketRateLimiter(
    AUTH_FAILURE_RATE_LIMIT,
    input.now,
  );

  app.use(`${BASE_PATH}/*`, async (c, next) => {
    c.header("cache-control", "no-store");
    c.header("x-content-type-options", "nosniff");
    c.header("referrer-policy", "no-referrer");

    if (!bearerTokenMatches(c.req.header("authorization"), input.uploadToken)) {
      const clientIp = c.req.header(CLIENT_IP_HEADER) ?? "unknown";
      const rateLimit = await authFailuresPerIp.limit({ key: clientIp });

      if (!rateLimit.success) {
        return jsonError("rate-limited", 429);
      }

      c.header("www-authenticate", "Bearer");

      return c.json({ error: "unauthorized" }, 401);
    }

    await next();
  });

  app.post(
    `${BASE_PATH}/missing`,
    bodyLimit({
      maxSize: MANIFEST_BODY_LIMIT_BYTES,
      onError: () => jsonError("payload-too-large", 413),
    }),
    async (c) => {
      let body: unknown;

      try {
        body = await c.req.json();
      } catch {
        return jsonError("invalid-json", 400);
      }

      const parsed = missingRequestSchema.safeParse(body);

      if (!parsed.success) {
        return jsonError("invalid-request", 400);
      }

      try {
        const uniqueCount = new Set(parsed.data.files).size;
        const missing = input.store.missingFiles(parsed.data.files);

        return c.json({
          missing,
          present: uniqueCount - missing.length,
          manifestCount: input.store.manifestCount(),
        });
      } catch (error) {
        if (error instanceof PublicAssetUploadError) {
          return uploadErrorResponse(c, error);
        }

        throw error;
      }
    },
  );

  app.put(
    `${BASE_PATH}/files/:filename`,
    bodyLimit({
      maxSize: maxFileBytes,
      onError: () => jsonError("payload-too-large", 413),
    }),
    async (c) => {
      const precompressedHeader = c.req
        .header("x-omnyo-precompressed")
        ?.trim()
        .toLowerCase();

      if (
        precompressedHeader !== undefined &&
        precompressedHeader !== "" &&
        precompressedHeader !== "br"
      ) {
        return jsonError("unsupported-encoding", 400);
      }

      const precompressed = precompressedHeader === "br" ? "br" : null;
      const bytes = new Uint8Array(await c.req.arrayBuffer());

      try {
        const result = input.store.stageFile({
          filename: c.req.param("filename"),
          bytes,
          precompressed,
        });

        return c.json({ ok: true, ...result });
      } catch (error) {
        if (error instanceof PublicAssetUploadError) {
          return uploadErrorResponse(c, error);
        }

        throw error;
      }
    },
  );

  app.post(
    `${BASE_PATH}/manifests`,
    bodyLimit({
      maxSize: MANIFEST_BODY_LIMIT_BYTES,
      onError: () => jsonError("payload-too-large", 413),
    }),
    async (c) => {
      let body: unknown;

      try {
        body = await c.req.json();
      } catch {
        return jsonError("invalid-manifest", 400);
      }

      const parsed = manifestRequestSchema.safeParse(body);

      if (!parsed.success) {
        return jsonError("invalid-manifest", 400);
      }

      try {
        const result = input.store.commitManifest(parsed.data);

        input.log.info("public_assets.manifest_committed", result);

        return c.json({ ok: true, ...result });
      } catch (error) {
        if (error instanceof PublicAssetUploadError) {
          return uploadErrorResponse(c, error);
        }

        throw error;
      }
    },
  );

  return app;
}
