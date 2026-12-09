import {
  buildSentryDebugIdSnippet,
  deriveDebugId,
  injectDebugIdIntoMapJson,
} from "./prepare-web-sourcemaps.mjs";

export function deriveDebugId(content: string | Uint8Array): string;

export function buildSentryDebugIdSnippet(
  jsContent: string,
  debugId: string,
): string;

export function injectDebugIdIntoMapJson(
  mapRaw: string,
  debugId: string,
): string;

export function prepareWebSourcemaps(args: {
  distDir?: string;
  sourcemapsDir?: string;
}): Promise<{
  injectedCount: number;
  totalMapCount: number;
  sourcemapsDir: string;
}>;
