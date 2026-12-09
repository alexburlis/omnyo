let preparing: Promise<void> | null = null;

/** Cache only build-verified public code once native enrollment authorizes local reads. */
export function prepareEnrolledAppShell(): void {
  if (
    !import.meta.env.PROD ||
    !window.isSecureContext ||
    !navigator.serviceWorker ||
    preparing
  )
    return;
  preparing = (async () => {
    await navigator.serviceWorker.register("/enrolled-shell-worker.js", {
      scope: "/",
      updateViaCache: "none",
    });
    const registration = await navigator.serviceWorker.ready;

    const paths = performance.getEntriesByType("resource").flatMap((entry) => {
      const url = new URL(entry.name, location.href);

      return url.origin === location.origin &&
        !url.search &&
        url.pathname.startsWith("/assets/")
        ? [url.pathname]
        : [];
    });

    registration.active?.postMessage({
      type: "omnyo-enrolled-shell-assets",
      paths,
    });
  })().catch(() => {
    preparing = null;
  });
}
