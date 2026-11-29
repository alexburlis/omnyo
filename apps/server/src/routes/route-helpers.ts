import path from "node:path";
import {
  BRANCH_LIST_LIMIT_MAX,
  FILE_LIST_LIMIT_MAX,
  type PathListIncludeQueryValue,
} from "@omnyo/server-contract";
import type { Context, HonoRequest } from "hono";
import type { z } from "zod";
import { ApiError } from "../errors.js";
import { parseBoundedPositiveOptionalInteger } from "../services/lib/validation.js";

const FILE_LIST_LIMIT_DEFAULT = 1000;

const BRANCH_LIST_LIMIT_DEFAULT = 50;

export const WORKSPACE_PATH_LIST_INCLUDE_HIDDEN = true;

export const THREAD_STORAGE_PATH_LIST_INCLUDE_HIDDEN = false;

export const SKILL_PATH_LIST_INCLUDE_HIDDEN = false;

export const DEFAULT_PATH_LIST_EXCLUDE_NAMES: readonly string[] = [
  "node_modules",
  ".pnpm-store",
  ".claude/worktrees",
  ".venv",
  "venv",
  ".turbo",
  ".next",
  ".cache",
  "__pycache__",
  ".DS_Store",
];

export function parseFileListLimit(limit: string | undefined): number {
  return parseBoundedPositiveOptionalInteger({
    defaultValue: FILE_LIST_LIMIT_DEFAULT,
    max: FILE_LIST_LIMIT_MAX,
    name: "limit",
    value: limit,
  });
}

export function normalizeBranchQuery(
  query: string | undefined,
): string | undefined {
  const trimmed = query?.trim();

  return trimmed ? trimmed : undefined;
}

export function parseBranchListLimit(limit: string | undefined): number {
  return parseBoundedPositiveOptionalInteger({
    defaultValue: BRANCH_LIST_LIMIT_DEFAULT,
    max: BRANCH_LIST_LIMIT_MAX,
    name: "limit",
    value: limit,
  });
}

export async function readMultipartFormData(
  request: HonoRequest,
): Promise<FormData> {
  try {
    return await request.formData();
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;

    throw new ApiError(
      400,
      "invalid_request",
      "Request body is not valid multipart form data",
    );
  }
}

export function hashedAssetCacheControl(
  requestedHash: string | undefined,
  hash: string,
): string {
  return requestedHash === hash
    ? "public, max-age=31536000, immutable"
    : "no-store";
}

export function pluginImageResponse(
  context: Pick<Context, "body">,
  asset: { bytes: Uint8Array; contentType: string },
  cacheControl: string,
): Response {
  return context.body(new Uint8Array(asset.bytes), 200, {
    "content-type": asset.contentType,
    "x-content-type-options": "nosniff",
    "content-security-policy":
      "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'",
    "cache-control": cacheControl,
  });
}

export function parseSafeRelativeRoutePath(relativePath: string): {
  relativePath: string;
} {
  if (
    relativePath.length === 0 ||
    relativePath.includes("\0") ||
    relativePath.includes("\\") ||
    path.posix.isAbsolute(relativePath)
  ) {
    throw new ApiError(400, "invalid_path", "Invalid file path");
  }

  const segments = relativePath.split("/");

  if (
    segments.some(
      (segment) => segment.length === 0 || segment === "." || segment === "..",
    )
  ) {
    throw new ApiError(400, "invalid_path", "Invalid file path");
  }

  return { relativePath };
}

export function parsePathKindInclusion(args: {
  includeFiles: PathListIncludeQueryValue;
  includeDirectories: PathListIncludeQueryValue;
}): { includeFiles: boolean; includeDirectories: boolean } {
  const inclusion = {
    includeFiles: args.includeFiles === "true",
    includeDirectories: args.includeDirectories === "true",
  };

  if (!inclusion.includeFiles && !inclusion.includeDirectories) {
    throw new ApiError(
      400,
      "invalid_request",
      "At least one path kind must be included",
    );
  }

  return inclusion;
}

export async function parseJsonRequest<T>(
  context: Context,
  schema: z.ZodType<T>,
  options?: { maxBytes?: number; defaultValue?: unknown },
): Promise<{ success: true; data: T } | { success: false }> {
  let json: unknown;

  if (options?.maxBytes !== undefined) {
    const raw = await context.req.text();

    if (Buffer.byteLength(raw, "utf8") > options.maxBytes) {
      throw new ApiError(413, "payload_too_large", "Request body is too large");
    }

    if (raw.trim() === "" && options.defaultValue !== undefined) {
      json = options.defaultValue;
    } else {
      try {
        json = JSON.parse(raw);
      } catch {
        json = null;
      }
    }
  } else {
    json = await context.req.json().catch(() => null);

    if (json === null && options?.defaultValue !== undefined) {
      json = options.defaultValue;
    }
  }

  const parsed = schema.safeParse(json);

  return parsed.success
    ? { success: true, data: parsed.data }
    : { success: false };
}

export async function requireJsonRequest<T>(
  context: Context,
  schema: z.ZodType<T>,
  invalidMessage: string,
  maxBytes?: number,
): Promise<T> {
  const parsed = await parseJsonRequest(context, schema, { maxBytes });

  if (!parsed.success) {
    throw new ApiError(400, "invalid_request", invalidMessage);
  }

  return parsed.data;
}
