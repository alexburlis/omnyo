const MAX_PREFETCHED_URLS = 64;

const prefetchedUrls = new Set<string>();

export function teamChatImageThumbUrl(
  downloadUrl: string,
  mime: string,
  width: 320 | 640 | 960,
): string {
  if (mime === "image/gif" || !downloadUrl.startsWith("/")) {
    return downloadUrl;
  }

  const separator = downloadUrl.includes("?") ? "&" : "?";

  return `${downloadUrl}${separator}w=${width}`;
}

export function teamChatImageSrcSet(
  downloadUrl: string,
  mime: string,
): string | undefined {
  if (mime === "image/gif" || !downloadUrl.startsWith("/")) {
    return undefined;
  }

  return [
    `${teamChatImageThumbUrl(downloadUrl, mime, 320)} 1x`,
    `${teamChatImageThumbUrl(downloadUrl, mime, 640)} 2x`,
    `${teamChatImageThumbUrl(downloadUrl, mime, 960)} 3x`,
  ].join(", ");
}

export function prefetchTeamChatImage(url: string | null | undefined): void {
  if (
    !url ||
    /^(blob:|data:)/iu.test(url) ||
    typeof Image === "undefined" ||
    prefetchedUrls.has(url)
  ) {
    return;
  }

  prefetchedUrls.add(url);

  if (prefetchedUrls.size > MAX_PREFETCHED_URLS) {
    const oldest = prefetchedUrls.values().next();

    if (!oldest.done) {
      prefetchedUrls.delete(oldest.value);
    }
  }

  const img = new Image();
  img.decoding = "async";
  img.src = url;
}
