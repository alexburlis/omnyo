import type { TimelineRow } from "@omnyo/server-contract";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { visit } from "unist-util-visit";
import { normalizeLocalFileMarkdownLinks } from "@/components/ui/markdown-local-file-link-normalize";
import { resolveMarkdownLocalFileTarget } from "@/components/ui/markdown-local-file-link";
import {
  buildFastInlineImageSources,
  buildThreadHostFileContentUrl,
  type FastInlineImageSources,
} from "./file-content-urls";
import { userAttachmentThumbnailSources } from "./user-attachment-images";
import {
  MAX_THUMBNAIL_BYTES,
  canStoreThreadThumbnail,
  readThreadThumbnail,
  storeThreadThumbnail,
  associateThreadThumbnailRows,
} from "./enrolled-thumbnail-store";

export { retainEnrolledChatThumbnails } from "./enrolled-thumbnail-store";

interface ThumbnailBatch {
  threadId: string;
  projectId: string;
  workspaceRootPath?: string;
  rows: readonly TimelineRow[];
  scope: string;
  signal: AbortSignal;
}

const MAX_PER_THREAD = 4;

const parser = unified().use(remarkParse);

const raster = /\.(?:jpg|jpeg|png|avif|webp)$/iu;

const widths = new Set(["160", "320", "640", "960", "1280"]);

function allowedUrl(
  src: string,
  threadId: string,
  projectId: string,
): URL | null {
  if (!src.startsWith("/api/v1/") || /[\\\s#]/u.test(src)) return null;
  const url = new URL(src, window.location.origin);

  if (url.origin !== window.location.origin) return null;

  const projectRoute =
    url.pathname ===
    `/api/v1/projects/${encodeURIComponent(projectId)}/attachments/content`;

  const threadRoute = url.pathname.startsWith(
    `/api/v1/threads/${encodeURIComponent(threadId)}/host-files/`,
  );

  if (!projectRoute && !threadRoute) return null;
  const path = projectRoute ? url.searchParams.get("path") : url.pathname;

  if (!path || !raster.test(path)) return null;

  if (
    projectRoute &&
    (path.startsWith("/") ||
      path.includes("\\") ||
      path.split("/").some((segment) => segment === ".." || segment === "."))
  )
    return null;

  const permitted = projectRoute
    ? ["path", "thumbnailWidth", "thumbnailMode"]
    : ["thumbnailWidth", "thumbnailMode"];

  for (const key of url.searchParams.keys()) {
    if (!permitted.includes(key) || url.searchParams.getAll(key).length !== 1)
      return null;
  }

  const width = url.searchParams.get("thumbnailWidth");
  const mode = url.searchParams.get("thumbnailMode");

  return width === null
    ? mode === null
      ? url
      : null
    : widths.has(width) && mode === "fast"
      ? url
      : null;
}

function markdownSource(
  raw: string,
  batch: ThumbnailBatch,
): FastInlineImageSources | null {
  let source = raw;

  if (!raw.startsWith("/api/")) {
    if (
      !raster.test(raw) ||
      raw.startsWith("//") ||
      (/^[a-z]+:/iu.test(raw) && !/^[a-z]:[\\/]/iu.test(raw))
    )
      return null;
    const root = batch.workspaceRootPath;

    const file = resolveMarkdownLocalFileTarget(
      raw,
      { kind: "trusted-host" },
      root ? { baseDir: root, rootPath: root } : undefined,
    );

    if (!file) return null;
    source = buildThreadHostFileContentUrl(batch.threadId, file.link.path);
  }

  const route = allowedUrl(source, batch.threadId, batch.projectId);

  if (!route) return null;

  return (
    buildFastInlineImageSources(source, "markdown") ??
    (route.searchParams.has("thumbnailWidth")
      ? { src: source, srcSet: "" }
      : null)
  );
}

interface PlannedThreadThumbnail extends FastInlineImageSources {
  rowIds: string[];
}

export function planThreadThumbnails(
  batch: ThumbnailBatch,
): PlannedThreadThumbnail[] {
  const result = new Map<string, PlannedThreadThumbnail>();
  let textBudget = 64 * 1024;

  const add = (sources: FastInlineImageSources | null, rowId: string): void => {
    if (!sources) return;
    const existing = result.get(sources.src);

    if (existing) {
      if (!existing.rowIds.includes(rowId)) existing.rowIds.push(rowId);
    } else if (result.size < MAX_PER_THREAD)
      result.set(sources.src, { ...sources, rowIds: [rowId] });
  };

  const remaining = batch.rows.slice(-16);
  const seen = new Set<string>();

  while (remaining.length && seen.size < 64) {
    const row = remaining.pop();

    if (!row || row.threadId !== batch.threadId || seen.has(row.id)) continue;
    seen.add(row.id);

    if (row.kind === "turn" && row.children) {
      remaining.push(...row.children.slice(-16));
      continue;
    }

    if (row.kind !== "conversation") continue;

    for (const path of row.attachments?.localImagePaths.slice(
      0,
      MAX_PER_THREAD,
    ) ?? []) {
      if (raster.test(path) && !path.startsWith("//")) {
        const sources = userAttachmentThumbnailSources(
          path,
          batch.projectId,
          batch.threadId,
        );

        if (sources && allowedUrl(sources.src, batch.threadId, batch.projectId))
          add(sources, row.id);
      }
    }

    for (const path of row.attachments?.imageUrls.slice(0, MAX_PER_THREAD) ??
      []) {
      const route = allowedUrl(path, batch.threadId, batch.projectId);

      if (route?.searchParams.has("thumbnailWidth"))
        add({ src: path, srcSet: "" }, row.id);
    }

    if (!row.text.includes("![") || row.text.length > textBudget) continue;
    textBudget -= row.text.length;
    const tree = parser.parse(normalizeLocalFileMarkdownLinks(row.text));
    const definitions = new Map<string, string>();
    visit(tree, "definition", (node) => {
      if (!definitions.has(node.identifier))
        definitions.set(node.identifier, node.url);
    });
    visit(tree, (node) => {
      const src =
        node.type === "image"
          ? node.url
          : node.type === "imageReference"
            ? definitions.get(node.identifier)
            : undefined;

      if (src) add(markdownSource(src, batch), row.id);
    });
  }

  return Array.from(result.values());
}

function selectVariant(sources: FastInlineImageSources): string {
  if (!sources.srcSet) return sources.src;

  const candidates = sources.srcSet.split(", ").map((candidate) => {
    const index = candidate.lastIndexOf(" ");

    return {
      url: candidate.slice(0, index),
      width: parseInt(candidate.slice(index + 1), 10),
    };
  });

  const cssWidth = sources.sizes
    ? window.innerWidth <= 640
      ? window.innerWidth
      : 720
    : 1;

  const wanted = cssWidth * (window.devicePixelRatio || 1);

  return (
    (
      candidates.find((candidate) => candidate.width >= wanted) ??
      candidates.at(-1)
    )?.url ?? sources.src
  );
}

async function synchronizeOne(
  batch: ThumbnailBatch,
  sources: PlannedThreadThumbnail,
): Promise<void> {
  const current = () =>
    !batch.signal.aborted &&
    canStoreThreadThumbnail(batch.scope, batch.threadId);

  if (!current()) return;

  if (readThreadThumbnail(batch.threadId, sources.src)) {
    associateThreadThumbnailRows(batch.threadId, sources.src, sources.rowIds);

    return;
  }

  const url = selectVariant(sources);
  const route = allowedUrl(url, batch.threadId, batch.projectId);

  if (!route?.searchParams.has("thumbnailWidth")) return;

  const response = await fetch(url, {
    signal: batch.signal,
    cache: "no-store",
    redirect: "error",
    credentials: "same-origin",
  });

  const mime = response.headers
    .get("content-type")
    ?.split(";")[0]
    ?.toLowerCase();

  if (
    !response.ok ||
    !mime ||
    !["image/webp", "image/png", "image/jpeg", "image/avif"].includes(mime) ||
    Number(response.headers.get("content-length")) > MAX_THUMBNAIL_BYTES ||
    !current()
  ) {
    await response.body?.cancel();

    return;
  }

  const reader = response.body?.getReader();

  if (!reader) return;
  const parts: ArrayBuffer[] = [];
  let bytes = 0;

  try {
    for (;;) {
      const { value, done } = await reader.read();

      if (done) break;
      bytes += value.byteLength;

      if (bytes > MAX_THUMBNAIL_BYTES || !current()) {
        await reader.cancel();

        return;
      }

      parts.push(new Uint8Array(value).buffer);
    }
  } finally {
    reader.releaseLock();
  }

  if (current())
    storeThreadThumbnail(
      batch.scope,
      batch.threadId,
      sources.src,
      new Blob(parts, { type: mime }),
      undefined,
      undefined,
      sources.rowIds,
    );
}

export async function synchronizeThreadThumbnails(
  batch: ThumbnailBatch,
): Promise<void> {
  if (
    batch.signal.aborted ||
    !canStoreThreadThumbnail(batch.scope, batch.threadId)
  )
    return;

  const results = await Promise.allSettled(
    planThreadThumbnails(batch).map((sources) =>
      synchronizeOne(batch, sources),
    ),
  );

  if (
    !batch.signal.aborted &&
    results.some((result) => result.status === "rejected")
  ) {
    console.warn("[Omnyo] A recent chat thumbnail could not be synchronized.");
  }
}
