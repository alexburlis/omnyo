import type {
  FileThumbnailMode,
  FileThumbnailQuery,
  ProjectAttachmentContentQuery,
  ThreadHostFileQuery,
} from "@omnyo/server-contract";
import type { EnvironmentFilePreviewSource } from "@omnyo/client-core";
import { apiClient, toRelativeUrl } from "./api-server";

const FAST_INLINE_RASTER_EXT_PATTERN = /\.(?:avif|jpe?g|png|webp)$/iu;

export interface FastInlineImageSources {
  src: string;
  srcSet: string;
  sizes?: string;
}

function isThumbnailSupportedPath(path: string | null): boolean {
  return path !== null && FAST_INLINE_RASTER_EXT_PATTERN.test(path);
}

function withThumbnailParams(
  baseUrl: URL,
  width: string,
  mode: FileThumbnailMode,
): string {
  const next = new URL(baseUrl.toString());
  next.searchParams.set("thumbnailWidth", width);
  next.searchParams.set("thumbnailMode", mode);

  return `${next.pathname}${next.search}`;
}

function supportsFastThumbnailUrl(url: URL): boolean {
  const { pathname, searchParams } = url;

  if (searchParams.has("thumbnailWidth")) return false;

  if (/^\/api\/v1\/projects\/[^/]+\/attachments\/content$/u.test(pathname)) {
    return isThumbnailSupportedPath(searchParams.get("path"));
  }

  if (
    /^\/api\/v1\/(?:threads\/[^/]+\/(?:host-files|thread-storage\/files)|environments\/[^/]+\/files|hosts\/[^/]+\/files|projects\/[^/]+\/(?:hosts\/[^/]+\/)?files|file-previews\/[^/]+)\/.+$/u.test(
      pathname,
    )
  ) {
    return isThumbnailSupportedPath(pathname);
  }

  return false;
}

export function buildFastInlineImageSources(
  originalUrl: string,
  variant: "markdown" | "card" | "tile",
): FastInlineImageSources | null {
  if (!originalUrl.startsWith("/") || originalUrl.startsWith("//")) {
    return null;
  }

  let parsed: URL;

  try {
    parsed = new URL(originalUrl, "http://omnyo.local");
  } catch {
    return null;
  }

  if (!supportsFastThumbnailUrl(parsed)) {
    return null;
  }

  if (variant === "markdown") {
    return {
      src: withThumbnailParams(parsed, "640", "fast"),
      srcSet: [
        `${withThumbnailParams(parsed, "320", "fast")} 320w`,
        `${withThumbnailParams(parsed, "640", "fast")} 640w`,
        `${withThumbnailParams(parsed, "960", "fast")} 960w`,
        `${withThumbnailParams(parsed, "1280", "fast")} 1280w`,
      ].join(", "),
      sizes: "(max-width: 640px) 100vw, 720px",
    };
  }

  if (variant === "card") {
    return {
      src: withThumbnailParams(parsed, "640", "fast"),
      srcSet: [
        `${withThumbnailParams(parsed, "320", "fast")} 1x`,
        `${withThumbnailParams(parsed, "640", "fast")} 2x`,
        `${withThumbnailParams(parsed, "960", "fast")} 3x`,
      ].join(", "),
    };
  }

  return {
    src: withThumbnailParams(parsed, "160", "fast"),
    srcSet: [
      `${withThumbnailParams(parsed, "160", "fast")} 1x`,
      `${withThumbnailParams(parsed, "320", "fast")} 2x`,
      `${withThumbnailParams(parsed, "640", "fast")} 4x`,
    ].join(", "),
  };
}

export function buildFastLightboxImageUrl(originalUrl: string): string {
  if (!originalUrl.startsWith("/") || originalUrl.startsWith("//")) {
    return originalUrl;
  }

  let parsed: URL;

  try {
    parsed = new URL(originalUrl, "http://omnyo.local");
  } catch {
    return originalUrl;
  }

  if (!supportsFastThumbnailUrl(parsed)) {
    return originalUrl;
  }

  return withThumbnailParams(parsed, "2048", "fast");
}

function encodePathSegments(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

function encodeHostFilePath(absolutePath: string): string {
  return encodePathSegments(
    absolutePath.replace(/\\/gu, "/").replace(/^\/+/u, ""),
  );
}

interface PathClassificationArgs {
  path: string;
}

const WINDOWS_ABSOLUTE_PATH_PATTERN = /^[a-zA-Z]:[\\/]/u;

const URL_SCHEME_PATTERN = /^[a-zA-Z][a-zA-Z0-9+.-]*:/u;

export function isAbsoluteLocalPath({ path }: PathClassificationArgs): boolean {
  return path.startsWith("/") || WINDOWS_ABSOLUTE_PATH_PATTERN.test(path);
}

export function isProjectAttachmentPath({
  path,
}: PathClassificationArgs): boolean {
  return (
    path.length > 0 &&
    !path.startsWith("\\") &&
    !isAbsoluteLocalPath({ path }) &&
    !URL_SCHEME_PATTERN.test(path)
  );
}

export function buildProjectAttachmentContentUrl(
  projectId: string,
  path: string,
  thumbnailWidth?: ProjectAttachmentContentQuery["thumbnailWidth"],
  thumbnailMode?: ProjectAttachmentContentQuery["thumbnailMode"],
): string {
  return toRelativeUrl(
    apiClient.projects[":id"].attachments.content.$url({
      param: { id: projectId },
      query: {
        path,
        thumbnailWidth,
        ...(thumbnailMode === undefined ? {} : { thumbnailMode }),
      },
    }),
  );
}

export function buildProjectFileContentUrl(
  projectId: string,
  path: string,
  routing: { environmentId: string | null; hostId: string | null },
): string {
  if (routing.environmentId !== null) {
    return buildEnvironmentFileContentUrl(
      routing.environmentId,
      { kind: "working-tree" },
      path,
    );
  }

  const filePath = encodePathSegments(path);

  return toRelativeUrl(
    routing.hostId === null
      ? apiClient.projects[":id"].files[":filePath{.+}"].$url({
          param: { id: projectId, filePath },
        })
      : apiClient.projects[":id"].hosts[":hostId"].files[":filePath{.+}"].$url({
          param: { id: projectId, hostId: routing.hostId, filePath },
        }),
  );
}

export function buildEnvironmentFileContentUrl(
  environmentId: string,
  source: EnvironmentFilePreviewSource,
  path: string,
): string {
  const filePath = encodePathSegments(path);

  if (source.kind === "working-tree") {
    return toRelativeUrl(
      apiClient.environments[":id"].files[":filePath{.+}"].$url({
        param: { id: environmentId, filePath },
      }),
    );
  }

  return toRelativeUrl(
    apiClient.environments[":id"].revisions[":ref"].files[":filePath{.+}"].$url(
      {
        param: {
          id: environmentId,
          ref: source.kind === "head" ? "HEAD" : source.ref,
          filePath,
        },
      },
    ),
  );
}

export function buildThreadStorageRawContentUrl(
  threadId: string,
  path: string,
  thumbnail?: FileThumbnailQuery,
): string {
  return toRelativeUrl(
    apiClient.threads[":id"]["thread-storage"].files[":filePath{.+}"].$url({
      param: { id: threadId, filePath: encodePathSegments(path) },
      ...(thumbnail === undefined ? {} : { query: thumbnail }),
    }),
  );
}

export function buildThreadHostFileContentUrl(
  threadId: string,
  absolutePath: string,
  thumbnailWidth?: ThreadHostFileQuery["thumbnailWidth"],
  thumbnailMode?: ThreadHostFileQuery["thumbnailMode"],
): string {
  return toRelativeUrl(
    apiClient.threads[":id"]["host-files"][":filePath{.+}"].$url({
      param: { id: threadId, filePath: encodeHostFilePath(absolutePath) },
      query: {
        thumbnailWidth,
        ...(thumbnailMode === undefined ? {} : { thumbnailMode }),
      },
    }),
  );
}

export function buildHostFileContentUrl(
  hostId: string,
  absolutePath: string,
): string {
  return toRelativeUrl(
    apiClient.hosts[":id"].files[":filePath{.+}"].$url({
      param: { id: hostId, filePath: encodeHostFilePath(absolutePath) },
    }),
  );
}
