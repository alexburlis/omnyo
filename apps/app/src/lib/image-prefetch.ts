const MAX_PREFETCHED_IMAGE_URLS = 64;

const prefetchedImageUrls = new Set<string>();

export function prefetchImageUrl(url: string | null | undefined): void {
  if (
    !url ||
    /^(blob:|data:)/iu.test(url) ||
    typeof Image === "undefined" ||
    prefetchedImageUrls.has(url)
  ) {
    return;
  }

  prefetchedImageUrls.add(url);

  if (prefetchedImageUrls.size > MAX_PREFETCHED_IMAGE_URLS) {
    const oldest = prefetchedImageUrls.values().next();

    if (!oldest.done) {
      prefetchedImageUrls.delete(oldest.value);
    }
  }

  const img = new Image();
  img.decoding = "async";
  img.src = url;
}
