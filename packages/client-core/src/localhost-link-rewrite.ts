export const REWRITE_LOCALHOST_LINKS_STORAGE_KEY =
  "omnyo.rewriteLocalhostLinks";

export const REWRITE_LOCALHOST_LINKS_DEFAULT = true;

interface RewriteLocalhostLinkHrefArgs {
  enabled: boolean;
  href: string | undefined;
  sourceHostId?: string | null;
  viewerHostId?: string | null;
  remoteBaseUrl?: string;
}

interface ResolveOwnerLoopbackHrefArgs {
  href: string | undefined;
  sourceHostId?: string | null;
  viewerHostId?: string | null;
  pathname?: string;
  search?: string;
  hash?: string;
}

export function parseLoopbackPreviewUrl(href: string | undefined): URL | null {
  if (href === undefined) return null;

  try {
    const url = new URL(href);

    return (url.protocol === "http:" || url.protocol === "https:") &&
      ["localhost", "127.0.0.1", "[::1]"].includes(
        url.hostname.toLowerCase(),
      ) &&
      url.username === "" &&
      url.password === ""
      ? url
      : null;
  } catch {
    return null;
  }
}

export function normalizeOwnerLoopbackUrl(url: URL): URL {
  const normalized = new URL(url.href);

  if (
    normalized.protocol === "http:" &&
    (normalized.hostname === "127.0.0.1" || normalized.hostname === "[::1]")
  ) {
    normalized.hostname = "localhost";
  }

  return normalized;
}

export function resolveOwnerLoopbackHref({
  href,
  sourceHostId,
  viewerHostId,
  pathname,
  search,
  hash,
}: ResolveOwnerLoopbackHrefArgs): string | null {
  if (!sourceHostId || !viewerHostId || sourceHostId !== viewerHostId) {
    return null;
  }

  const url = parseLoopbackPreviewUrl(href);

  if (url === null) {
    return null;
  }

  const normalized = normalizeOwnerLoopbackUrl(url);

  if (pathname !== undefined) {
    normalized.pathname = pathname;
  }

  if (search !== undefined) {
    normalized.search = search;
  }

  if (hash !== undefined) {
    normalized.hash = hash;
  }

  return normalized.href;
}

export function rewriteLocalhostLinkHref({
  enabled,
  href,
  sourceHostId,
  viewerHostId,
  remoteBaseUrl,
}: RewriteLocalhostLinkHrefArgs): string | undefined {
  const url = parseLoopbackPreviewUrl(href);

  if (!enabled || url === null) {
    return href;
  }

  const ownerHref = resolveOwnerLoopbackHref({
    href,
    sourceHostId,
    viewerHostId,
  });

  if (ownerHref !== null) {
    return ownerHref;
  }

  if (remoteBaseUrl === undefined) {
    return href;
  }

  return `${remoteBaseUrl}${url.pathname}${url.search}${url.hash}`;
}
