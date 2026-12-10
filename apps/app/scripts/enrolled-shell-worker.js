const shellCache = "omnyo-enrolled-shell-" + shellManifest.release;

const staticFiles = new Map(Object.entries(shellManifest.files));

const allowedNavigation =
  /^\/(?:$|projects\/[\w-]+(?:\/threads\/thr_[\w-]+)?\/?$|threads\/thr_[\w-]+\/?$)/;

const securityHeaders = [
  "content-type",
  "content-security-policy",
  "x-frame-options",
  "cross-origin-opener-policy",
  "cross-origin-embedder-policy",
  "cross-origin-resource-policy",
  "permissions-policy",
  "referrer-policy",
  "x-content-type-options",
];

async function fetchStatic(path, cache) {
  const digest = staticFiles.get(path);

  if (!digest) throw new Error("Unrecognized app shell asset");

  const response = await fetch(
    new Request(new URL(path, self.location.origin), {
      credentials: "same-origin",
      redirect: "error",
      integrity: digest,
      cache: "no-cache",
    }),
  );

  if (!response.ok) throw new Error("App shell asset unavailable");
  const headers = new Headers();

  for (const key of securityHeaders) {
    if (response.headers.has(key)) headers.set(key, response.headers.get(key));
  }

  const clean = new Response(response.body, { headers });
  await cache.put(path, clean.clone());

  return clean;
}

async function prepareFiles(paths) {
  const cache = await caches.open(shellCache);

  const remaining = Array.from(
    new Set(paths.filter((path) => staticFiles.has(path))),
  );

  async function next() {
    while (remaining.length) {
      const path = remaining.pop();

      if (!(await cache.match(path))) await fetchStatic(path, cache);
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(4, remaining.length) }, next),
  );
}

self.addEventListener("install", (event) => {
  event.waitUntil(prepareFiles(shellManifest.required));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) {
        if (name.startsWith("omnyo-enrolled-shell-") && name !== shellCache)
          await caches.delete(name);
      }

      await self.clients.claim();
    })(),
  );
});

self.addEventListener("message", (event) => {
  if (
    !event.source ||
    new URL(event.source.url).origin !== self.location.origin
  )
    return;

  if (
    event.data?.type === "omnyo-enrolled-shell-assets" &&
    Array.isArray(event.data.paths)
  ) {
    event.waitUntil(prepareFiles(event.data.paths.slice(0, 512)));
  }
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);

  if (
    request.method !== "GET" ||
    url.origin !== self.location.origin ||
    url.search
  )
    return;

  if (request.mode === "navigate" && !allowedNavigation.test(url.pathname))
    return;
  const path = request.mode === "navigate" ? "/index.html" : url.pathname;

  if (!staticFiles.has(path)) return;
  event.respondWith(
    (async () => {
      const cache = await caches.open(shellCache);

      return (await cache.match(path)) ?? (await fetchStatic(path, cache));
    })(),
  );
});
