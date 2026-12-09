const raster = /\.(?:jpg|jpeg|png|avif|webp)$/iu;

const widths = new Set(["160", "320", "640", "960", "1280"]);

export function allowedThreadThumbnailUrl(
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
