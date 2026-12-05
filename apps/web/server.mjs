import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, normalize, sep } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  brotliCompress,
  constants as zlibConstants,
  createBrotliCompress,
  createGzip,
  gzip,
} from "node:zlib";

import site from "./dist/server/server-entry.js";

const clientRoot = fileURLToPath(new URL("./dist/client/", import.meta.url));

const port = Number(process.env.PORT ?? "8080");

const host = process.env.HOSTNAME ?? "0.0.0.0";

const contentTypes = {
  ".css": "text/css; charset=utf-8",
  ".glb": "model/gltf-binary",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".jpg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".mp4": "video/mp4",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

const compressibleExtensions = new Set([
  ".css",
  ".html",
  ".js",
  ".json",
  ".svg",
  ".txt",
]);

const compressibleTypes =
  /^(?:text\/|application\/(?:json|javascript|xml|rss\+xml|manifest\+json)|image\/svg\+xml)/;

const MIN_COMPRESSED_BYTES = 1024;

const MAX_STATIC_CACHE_ENTRIES = 2000;

const MAX_HTML_CACHE_ENTRIES = 250;

const HOME_HTML_CACHE_TTL_MS = 60_000;

const MAX_SERVER_FN_CACHE_ENTRIES = 200;

const SERVER_FN_CACHE_TTL_MS = 60_000;

const contentSecurityPolicy = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "frame-src 'none'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self' https://o4510702759706624.ingest.de.sentry.io",
  "worker-src 'self' blob:",
  "media-src 'self' blob:",
].join("; ");

const securityHeaders = {
  "strict-transport-security": "max-age=31536000",
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "x-frame-options": "DENY",
  "permissions-policy": "camera=(), microphone=(), geolocation=()",
  "content-security-policy": contentSecurityPolicy,
};

const compressBrotli = promisify(brotliCompress);

const compressGzip = promisify(gzip);

const compressedFiles = new Map();

const staticFileCache = new Map();

const htmlPageCache = new Map();

const serverFnCache = new Map();

function setBounded(map, key, value, maxEntries) {
  if (!map.has(key) && map.size >= maxEntries) {
    const oldest = map.keys().next().value;

    if (oldest !== undefined) map.delete(oldest);
  }

  map.set(key, value);
}

function acceptedEncodings(request) {
  const header = String(request.headers["accept-encoding"] ?? "").toLowerCase();

  return new Set(
    header
      .split(",")
      .map((part) => part.trim())
      .filter((part) => part.length > 0 && !/;\s*q=0(?:\.0*)?$/.test(part))
      .map((part) => part.split(";")[0].trim()),
  );
}

function acceptedEncoding(request) {
  const offered = acceptedEncodings(request);

  if (offered.has("br")) return "br";

  if (offered.has("gzip")) return "gzip";

  return null;
}

function matchesIfNoneMatch(request, etag) {
  const header = request.headers["if-none-match"];

  if (!header) return false;

  const value = String(header).trim();

  if (value === "*") return true;

  return value.split(",").some((candidate) => candidate.trim() === etag);
}

function compressBytes(bytes, encoding, brotliQuality = 5) {
  return encoding === "br"
    ? compressBrotli(bytes, {
        params: {
          [zlibConstants.BROTLI_PARAM_QUALITY]: brotliQuality,
          [zlibConstants.BROTLI_PARAM_SIZE_HINT]: bytes.length,
        },
      })
    : compressGzip(bytes, { level: 6 });
}

function compressedFile(file, encoding) {
  const key = `${encoding}:${file}`;
  let entry = compressedFiles.get(key);

  if (entry === undefined) {
    entry = readFile(file).then((bytes) => compressBytes(bytes, encoding, 5));
    entry.catch(() => compressedFiles.delete(key));
    compressedFiles.set(key, entry);
  }

  return entry;
}

function staticCacheControl(pathname) {
  if (pathname.startsWith("/assets/")) {
    return "public, max-age=31536000, immutable";
  }

  if (
    pathname.startsWith("/guides/") ||
    pathname.startsWith("/brand/") ||
    pathname.startsWith("/favicon") ||
    pathname === "/apple-touch-icon.png"
  ) {
    return "public, max-age=86400, stale-while-revalidate=604800";
  }

  return "public, max-age=3600, stale-while-revalidate=86400";
}

async function staticFile(pathname) {
  if (staticFileCache.has(pathname)) {
    return staticFileCache.get(pathname);
  }

  let decoded;

  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }

  const file = normalize(join(clientRoot, decoded));

  if (!file.startsWith(clientRoot) || file.endsWith(sep)) {
    setBounded(staticFileCache, pathname, null, MAX_STATIC_CACHE_ENTRIES);

    return null;
  }

  const info = await stat(file).catch(() => null);

  if (!info?.isFile()) {
    setBounded(staticFileCache, pathname, null, MAX_STATIC_CACHE_ENTRIES);

    return null;
  }

  const entry = {
    file,
    size: info.size,
    etag: `W/"${info.size.toString(16)}-${Math.trunc(info.mtimeMs).toString(16)}"`,
  };

  setBounded(staticFileCache, pathname, entry, MAX_STATIC_CACHE_ENTRIES);

  return entry;
}

async function sendStatic(request, response, { file, size, etag }, pathname) {
  const extension = extname(file).toLowerCase();
  const compressible = compressibleExtensions.has(extension);
  const cacheControl = staticCacheControl(pathname);

  if (matchesIfNoneMatch(request, etag)) {
    response.writeHead(304, {
      etag,
      "cache-control": cacheControl,
      ...(compressible ? { vary: "accept-encoding" } : {}),
      ...securityHeaders,
    });
    response.end();

    return;
  }

  const encoding =
    compressible && size >= MIN_COMPRESSED_BYTES
      ? acceptedEncoding(request)
      : null;

  const compressed =
    encoding === null ? null : await compressedFile(file, encoding);

  response.writeHead(200, {
    "content-type": contentTypes[extension] ?? "application/octet-stream",
    "content-length": String(compressed === null ? size : compressed.length),
    ...(compressed === null ? {} : { "content-encoding": encoding }),
    ...(compressible ? { vary: "accept-encoding" } : {}),
    etag,
    "cache-control": cacheControl,
    ...securityHeaders,
  });

  if (request.method === "HEAD") {
    response.end();

    return;
  }

  if (compressed !== null) {
    response.end(compressed);

    return;
  }

  await pipeline(createReadStream(file), response);
}

function requestUrl(request) {
  const base = `http://${request.headers.host ?? "localhost"}`;

  return URL.canParse(request.url ?? "/", base)
    ? new URL(request.url ?? "/", base)
    : null;
}

function webRequest(request, url) {
  const headers = new Headers();

  for (const [name, value] of Object.entries(request.headers)) {
    if (Array.isArray(value)) {
      for (const item of value) headers.append(name, item);
    } else if (value !== undefined) {
      headers.set(name, value);
    }
  }

  const hasBody = request.method !== "GET" && request.method !== "HEAD";

  return new Request(url, {
    method: request.method,
    headers,
    body: hasBody ? Readable.toWeb(request) : undefined,
    duplex: hasBody ? "half" : undefined,
  });
}

function isExploreOrWorkflowPath(pathname) {
  return (
    pathname === "/explore" ||
    pathname.startsWith("/explore/") ||
    pathname === "/workflows" ||
    pathname.startsWith("/workflows/") ||
    pathname === "/skills" ||
    pathname === "/connectors"
  );
}

function isCacheableServerFn(request, url) {
  return (
    (request.method === "GET" || request.method === "HEAD") &&
    url.pathname.startsWith("/_serverFn/")
  );
}

function isDynamicPrivatePath(pathname) {
  return (
    pathname.startsWith("/api/") ||
    pathname.startsWith("/_serverFn") ||
    pathname.startsWith("/w/") ||
    pathname === "/ox" ||
    pathname.startsWith("/ox/")
  );
}

function applyResponseCachingHeaders(headers, result, url, request) {
  if (result.status !== 200) return;

  if (request && isCacheableServerFn(request, url)) {
    if (
      Array.isArray(headers["set-cookie"]) &&
      headers["set-cookie"].length > 0
    ) {
      return;
    }

    if (!/\b(?:private|no-store)\b/i.test(headers["cache-control"] ?? "")) {
      headers["cache-control"] =
        "public, max-age=30, stale-while-revalidate=60";
      headers["cdn-cache-control"] =
        "public, max-age=60, stale-while-revalidate=30";
      headers["cloudflare-cdn-cache-control"] =
        "public, max-age=60, stale-while-revalidate=30";
    }

    return;
  }

  if (isDynamicPrivatePath(url.pathname)) return;

  if (url.pathname === "/robots.txt") {
    headers["cache-control"] ??= "public, max-age=3600";

    return;
  }

  const contentType = headers["content-type"] ?? "";

  if (!/^text\/html\b/i.test(contentType)) return;

  if (
    Array.isArray(headers["set-cookie"]) &&
    headers["set-cookie"].length > 0
  ) {
    return;
  }

  if (/\bnoindex\b/i.test(headers["x-robots-tag"] ?? "")) return;

  if (headers["cache-control"] === undefined) {
    const edgeCache =
      url.pathname === "/"
        ? "public, max-age=60, stale-while-revalidate=30"
        : "public, max-age=120, stale-while-revalidate=60";

    headers["cache-control"] = "public, max-age=0, must-revalidate";
    headers["cdn-cache-control"] = edgeCache;
    headers["cloudflare-cdn-cache-control"] = edgeCache;

    return;
  }

  if (isExploreOrWorkflowPath(url.pathname) && url.search === "") {
    headers["cloudflare-cdn-cache-control"] =
      "public, max-age=120, stale-while-revalidate=60";
  }
}

function extractEarlyHintLinks(html) {
  const headEnd = html.indexOf("</head>");
  const head = headEnd === -1 ? html.slice(0, 8192) : html.slice(0, headEnd);
  const hints = [];
  const seen = new Set();
  let mainScriptHint = null;

  for (const match of head.matchAll(/<link\b([^>]*)>/gi)) {
    const attrs = match[1] ?? "";
    const rel = /\brel=["']([^"']+)["']/i.exec(attrs)?.[1]?.toLowerCase();
    const href = /\bhref=["']([^"']+)["']/i.exec(attrs)?.[1];

    if (!href || !href.startsWith("/assets/")) continue;

    if (rel === "preload") {
      const as = /\bas=["']([^"']+)["']/i.exec(attrs)?.[1]?.toLowerCase();

      if (as === "font" && !seen.has(`font:${href}`)) {
        seen.add(`font:${href}`);
        hints.push(
          `<${href}>; rel=preload; as=font; type="font/woff2"; crossorigin`,
        );
      }
    } else if (rel === "stylesheet" && !seen.has(`style:${href}`)) {
      seen.add(`style:${href}`);
      hints.push(`<${href}>; rel=preload; as=style`);
    } else if (
      rel === "modulepreload" &&
      mainScriptHint === null &&
      /^\/assets\/index-[^/]+\.js$/i.test(href)
    ) {
      mainScriptHint = `<${href}>; rel=preload; as=script; crossorigin`;
    }

    if (hints.length >= 7) break;
  }

  if (mainScriptHint !== null && hints.length < 8) {
    hints.push(mainScriptHint);
  }

  return hints;
}

function appendVaryAcceptEncoding(headers) {
  if (!/\baccept-encoding\b/i.test(headers.vary ?? "")) {
    headers.vary = headers.vary
      ? `${headers.vary}, accept-encoding`
      : "accept-encoding";
  }
}

function cachedEntryCompression(entry, encoding) {
  if (encoding === "br") {
    if (entry.br === null) {
      entry.br = compressBytes(entry.raw, "br", 6).catch((error) => {
        entry.br = null;
        throw error;
      });
    }

    return entry.br;
  }

  if (entry.gzip === null) {
    entry.gzip = compressBytes(entry.raw, "gzip", 6).catch((error) => {
      entry.gzip = null;
      throw error;
    });
  }

  return entry.gzip;
}

async function sendCachedHtml(request, response, entry) {
  if (matchesIfNoneMatch(request, entry.etag)) {
    const notModifiedHeaders = { ...entry.headers };
    delete notModifiedHeaders["content-type"];
    delete notModifiedHeaders["content-length"];
    delete notModifiedHeaders["content-encoding"];
    response.writeHead(304, notModifiedHeaders);
    response.end();

    return;
  }

  const encoding =
    entry.raw.length >= MIN_COMPRESSED_BYTES ? acceptedEncoding(request) : null;

  const payload =
    encoding === null
      ? entry.raw
      : await cachedEntryCompression(entry, encoding);

  const headers = {
    ...entry.headers,
    "content-length": String(payload.length),
    ...(encoding === null ? {} : { "content-encoding": encoding }),
  };

  response.writeHead(entry.status, entry.statusText, headers);

  if (request.method === "HEAD") {
    response.end();

    return;
  }

  response.end(payload);
}

function canCacheHtmlPage(request, url, result, headers, cookies) {
  return (
    request.method === "GET" &&
    url.search === "" &&
    !isDynamicPrivatePath(url.pathname) &&
    result.status === 200 &&
    result.body !== null &&
    cookies.length === 0 &&
    !result.headers.has("content-encoding") &&
    /^text\/html\b/i.test(headers["content-type"] ?? "") &&
    !/\bprivate\b/i.test(headers["cache-control"] ?? "") &&
    !/\bnoindex\b/i.test(headers["x-robots-tag"] ?? "")
  );
}

function canCacheServerFnResponse(request, url, result, headers, cookies) {
  return (
    request.method === "GET" &&
    url.pathname.startsWith("/_serverFn/") &&
    result.status === 200 &&
    result.body !== null &&
    cookies.length === 0 &&
    !result.headers.has("content-encoding") &&
    !/\b(?:private|no-store)\b/i.test(headers["cache-control"] ?? "")
  );
}

function getTimedCacheEntry(cache, key) {
  const entry = cache.get(key);

  if (entry === undefined) return null;

  if (entry.expiresAt <= Date.now()) {
    cache.delete(key);

    return null;
  }

  return entry;
}

async function cacheAndSendEntry(
  request,
  response,
  result,
  headers,
  cache,
  key,
  maxEntries,
  expiresAt,
  includeEarlyHints,
) {
  const raw = Buffer.from(await result.arrayBuffer());
  const etag = `W/"${createHash("sha256").update(raw).digest("hex").slice(0, 24)}"`;

  if (includeEarlyHints) {
    const hints = extractEarlyHintLinks(raw.toString("utf8"));

    if (hints.length > 0) {
      headers.link = hints.join(", ");
    }
  }

  delete headers["content-length"];
  delete headers["content-encoding"];
  headers.etag = etag;
  appendVaryAcceptEncoding(headers);

  const entry = {
    status: result.status,
    statusText: result.statusText,
    headers,
    raw,
    etag,
    br: null,
    gzip: null,
    expiresAt,
  };

  setBounded(cache, key, entry, maxEntries);
  await sendCachedHtml(request, response, entry);
}

async function sendWeb(request, response, result, url) {
  const headers = {};

  for (const [name, value] of result.headers) {
    if (name !== "set-cookie") headers[name] = value;
  }

  const cookies = result.headers.getSetCookie();

  if (cookies.length > 0) headers["set-cookie"] = cookies;

  for (const [name, value] of Object.entries(securityHeaders)) {
    headers[name] ??= value;
  }

  applyResponseCachingHeaders(headers, result, url, request);

  if (canCacheHtmlPage(request, url, result, headers, cookies)) {
    await cacheAndSendEntry(
      request,
      response,
      result,
      headers,
      htmlPageCache,
      url.pathname,
      MAX_HTML_CACHE_ENTRIES,
      url.pathname === "/"
        ? Date.now() + HOME_HTML_CACHE_TTL_MS
        : Number.POSITIVE_INFINITY,
      true,
    );

    return;
  }

  if (canCacheServerFnResponse(request, url, result, headers, cookies)) {
    await cacheAndSendEntry(
      request,
      response,
      result,
      headers,
      serverFnCache,
      `${url.pathname}${url.search}`,
      MAX_SERVER_FN_CACHE_ENTRIES,
      Date.now() + SERVER_FN_CACHE_TTL_MS,
      false,
    );

    return;
  }

  const compressible =
    result.body !== null &&
    request.method !== "HEAD" &&
    result.status !== 204 &&
    result.status !== 304 &&
    !result.headers.has("content-encoding") &&
    compressibleTypes.test(headers["content-type"] ?? "");

  const encoding = compressible ? acceptedEncoding(request) : null;

  if (compressible) {
    appendVaryAcceptEncoding(headers);
  }

  if (encoding !== null) {
    delete headers["content-length"];
    headers["content-encoding"] = encoding;
  }

  response.writeHead(result.status, result.statusText, headers);

  if (result.body === null || request.method === "HEAD") {
    response.end();

    return;
  }

  if (encoding === "br") {
    await pipeline(
      Readable.fromWeb(result.body),
      createBrotliCompress({
        params: {
          [zlibConstants.BROTLI_PARAM_QUALITY]: 4,
        },
      }),
      response,
    );

    return;
  }

  if (encoding === "gzip") {
    await pipeline(
      Readable.fromWeb(result.body),
      createGzip({ flush: zlibConstants.Z_SYNC_FLUSH }),
      response,
    );

    return;
  }

  await pipeline(Readable.fromWeb(result.body), response);
}

async function handle(request, response) {
  const url = requestUrl(request);

  if (url === null) {
    response.writeHead(400, {
      "content-type": "text/plain; charset=utf-8",
      ...securityHeaders,
    });
    response.end("Bad Request");

    return;
  }

  if (request.method === "GET" || request.method === "HEAD") {
    const file = url.pathname === "/" ? null : await staticFile(url.pathname);

    if (file !== null) {
      await sendStatic(request, response, file, url.pathname);

      return;
    }

    if (url.pathname.startsWith("/assets/")) {
      const body = "Not Found";

      response.writeHead(404, {
        "content-type": "text/plain; charset=utf-8",
        "content-length": String(Buffer.byteLength(body)),
        "cache-control": "no-store",
        "x-robots-tag": "noindex",
        ...securityHeaders,
      });
      response.end(request.method === "HEAD" ? undefined : body);

      return;
    }

    if (url.pathname.startsWith("/_serverFn/")) {
      const cached = getTimedCacheEntry(
        serverFnCache,
        `${url.pathname}${url.search}`,
      );

      if (cached !== null) {
        await sendCachedHtml(request, response, cached);

        return;
      }
    }

    if (url.search === "" && !isDynamicPrivatePath(url.pathname)) {
      const cached = getTimedCacheEntry(htmlPageCache, url.pathname);

      if (cached !== null) {
        await sendCachedHtml(request, response, cached);

        return;
      }
    }
  }

  await sendWeb(
    request,
    response,
    await site.fetch(webRequest(request, url)),
    url,
  );
}

const server = createServer((request, response) => {
  handle(request, response).catch((error) => {
    console.error(error);

    if (!response.headersSent) {
      response.writeHead(500, {
        "content-type": "text/plain; charset=utf-8",
        ...securityHeaders,
      });
      response.end("Internal Server Error");
    } else {
      response.destroy(error);
    }
  });
});

const stopMacDownloadSubscription = site.onPublicMacDownloadChange?.(() => {
  htmlPageCache.clear();
  serverFnCache.clear();
});

function shutDown() {
  stopMacDownloadSubscription?.();
  site.stopWarm?.();
  server.close(() => process.exit(0));
  server.closeIdleConnections();
}

let crashing = false;

function crash(error) {
  console.error(error);

  if (crashing) return;
  crashing = true;
  const exit = () => process.exit(1);

  site.reportFatalServerError(error).then(exit, exit);
}

process.on("uncaughtException", crash);

process.once("SIGTERM", shutDown);

process.once("SIGINT", shutDown);

server.listen(port, host, () => {
  console.log(`Omnyo site listening on http://${host}:${port}`);
  site.warm?.();
});
