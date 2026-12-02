export function sameOriginWorkerUrl(url: string | URL): URL {
  if (typeof window === "undefined") {
    return url instanceof URL ? url : new URL(url, "http://localhost");
  }

  const parsed =
    url instanceof URL ? url : new URL(url, window.location.origin);

  if (parsed.origin === window.location.origin) return parsed;

  return new URL(
    `${parsed.pathname}${parsed.search}`,
    window.location.origin,
  );
}
