import { request as httpRequest, Agent as HttpAgent } from "node:http";
import { request as httpsRequest, Agent as HttpsAgent } from "node:https";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { planThreadThumbnails } from "../../../apps/app/src/lib/enrolled-chat-thumbnails.ts";
import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { readDesktopLocalAuthHeaders } from "../../../apps/desktop/src/local-server-auth.js";
import { createLocalServerCookieSource } from "../../../apps/desktop/src/connect-desktop-session.js";

const [dataDir, local, remote, threadId, receiptPath, mode = "identity"] =
  process.argv.slice(2);

if (!["identity", "browser"].includes(mode))
  throw new Error("Specify identity or browser encoding");

const acceptedEncoding = mode === "browser" ? "br, gzip" : "identity";

Object.defineProperty(globalThis, "window", {
  value: { location: new URL(local), devicePixelRatio: 1 },
  configurable: true,
});

if (
  !dataDir ||
  !receiptPath ||
  !/^thr_[a-z\d_-]+$/iu.test(threadId ?? "") ||
  new URL(local).hostname !== "127.0.0.1" ||
  new URL(remote).protocol !== "https:"
)
  throw new Error(
    "Specify exact enrolled coordinator, relay, thread, and receipt",
  );

const localHeaders = readDesktopLocalAuthHeaders({ dataDir, serverUrl: local });

if (!Object.keys(localHeaders).length)
  throw new Error("No local owner session");

const minted = await createLocalServerCookieSource({
  localServerUrl: local,
  headers: localHeaders,
})();

if (!minted.ok)
  throw new Error(
    "Local coordinator could not create the documented desktop relay session: " +
      minted.code,
  );

const domain = minted.cookie.domain.replace(/^\./u, "");

const remoteHostname = new URL(remote).hostname;

if (
  (remoteHostname !== domain && !remoteHostname.endsWith("." + domain)) ||
  ![
    "__Secure-omnyo-connect.desktop_session",
    "omnyo-connect.desktop_session",
  ].includes(minted.cookie.name)
)
  throw new Error("Desktop session is not valid for the specified relay");

const remoteHeaders = {
  cookie: minted.cookie.name + "=" + minted.cookie.value,
};

const agents = {
  local: new HttpAgent({ keepAlive: true, maxSockets: 1 }),
  relay: new HttpsAgent({ keepAlive: true, maxSockets: 1 }),
};

async function read(route, path, warm) {
  const started = performance.now();
  const url = new URL(path, route === "local" ? local : remote);
  const request = route === "local" ? httpRequest : httpsRequest;

  return new Promise((ok, no) => {
    let dnsMs = null,
      tcpReadyMs = null,
      tlsReadyMs = null;

    const req = request(
      url,
      {
        method: "GET",
        agent: warm ? agents[route] : false,
        headers: {
          ...(route === "local" ? localHeaders : remoteHeaders),
          "accept-encoding": acceptedEncoding,
          "x-omnyo-app-surface": "desktop",
          "x-omnyo-boot-compact": "1",
        },
        signal: AbortSignal.timeout(15000),
      },
      (res) => {
        const ttfb = performance.now() - started;
        const chunks = [];
        let size = 0;
        res.on("data", (chunk) => {
          size += chunk.length;

          if (size > 16 * 1024 * 1024) {
            req.destroy();
            no(new Error("Response exceeded probe budget"));
          } else chunks.push(chunk);
        });
        res.on("error", () => no(new Error("Response transfer failed")));
        res.on("end", () => {
          const encoding = res.headers["content-encoding"] ?? "identity";
          const bytes = Buffer.concat(chunks);

          try {
            const body =
              encoding === "br"
                ? brotliDecompressSync(bytes)
                : encoding === "gzip"
                  ? gunzipSync(bytes)
                  : bytes;

            const cache = res.headers["x-omnyo-relay-cache"];
            ok({
              status: res.statusCode,
              encoding,
              relayCache: cache === "hit" || cache === "miss" ? cache : null,
              dnsMs,
              tcpReadyMs,
              tlsReadyMs,
              reusedSocket: req.reusedSocket,
              ttfbMs: Math.round(ttfb * 10) / 10,
              totalMs: Math.round((performance.now() - started) * 10) / 10,
              bytes: size,
              decodedBytes: body.length,
              body,
            });
          } catch {
            no(new Error("Could not decode measured response"));
          }
        });
      },
    );

    req.on("socket", (socket) => {
      if (!socket.connecting) return;
      socket.once("lookup", () => {
        dnsMs = Math.round(performance.now() - started);
      });
      socket.once("connect", () => {
        tcpReadyMs = Math.round(performance.now() - started);
      });
      socket.once("secureConnect", () => {
        tlsReadyMs = Math.round(performance.now() - started);
      });
    });
    req.on("error", () => no(new Error("Timed request unavailable")));
    req.end();
  });
}

try {
  const boot = "/api/v1/boot?parts=systemVersion";

  const l = await read("local", boot, false),
    r = await read("relay", boot, false);

  const output = {
    method:
      "Authenticated from server Mac. Cold opens a new connection; warm reuses an agent per route.",
    acceptedEncoding,
    matchedCoordinator: false,
    samples: [],
  };

  const identity = (res) => {
    try {
      return res.status === 200
        ? JSON.parse(res.body.toString()).serverIdentity
        : null;
    } catch {
      return null;
    }
  };

  output.matchedCoordinator = Boolean(
    identity(l) && identity(l) === identity(r),
  );

  if (!output.matchedCoordinator) {
    await writeFile(
      receiptPath,
      JSON.stringify({
        ...output,
        localStatus: l.status,
        relayStatus: r.status,
      }),
    );
    throw new Error("Coordinator identity was not matched");
  }

  const index = await read("local", "/", true);

  const asset = /["'](\/assets\/boot-vendor-[\w-]+\.js)["']/u.exec(
    index.body.toString(),
  )?.[1];

  if (!asset)
    throw new Error("Unable to identify deployed immutable boot asset");

  const paths = {
    bootAsset: asset,
    runtime: "/api/v1/server/runtime",
    sidebar: "/api/v1/sidebar-bootstrap",
    timeline:
      "/api/v1/threads/" +
      threadId +
      "/timeline?deferContent=false&deltaFormat=assistant-text-append-v1&runtimeIdentity=server-v1",
  };

  const detail = await read(
    "local",
    "/api/v1/threads/" + threadId + "?include=environment,host",
    true,
  );

  const timeline = await read("local", paths.timeline, true);

  if (detail.status === 200 && timeline.status === 200) {
    const thread = JSON.parse(detail.body.toString());
    const rows = JSON.parse(timeline.body.toString()).rows;

    if (thread.id === threadId && Array.isArray(rows)) {
      for (let end = rows.length; end > 0 && !paths.thumbnail; end -= 16) {
        const [image] = planThreadThumbnails({
          threadId,
          projectId: thread.projectId,
          workspaceRootPath: thread.environment?.path,
          rows: rows.slice(Math.max(0, end - 16), end),
          scope: "probe",
          signal: new AbortController().signal,
        });

        if (image?.src.startsWith("/api/v1/")) paths.thumbnail = image.src;
      }
    }
  }

  for (const [surface, path] of Object.entries(paths)) {
    for (const warm of [false, true, true]) {
      for (const route of ["local", "relay"]) {
        const { body, ...numbers } = await read(route, path, warm);
        output.samples.push({
          surface,
          route,
          reusedAgent: warm,
          ...numbers,
          ...(surface === "bootAsset"
            ? { sha256: createHash("sha256").update(body).digest("hex") }
            : {}),
        });
      }
    }
  }

  await writeFile(receiptPath, JSON.stringify(output));
} finally {
  agents.local.destroy();
  agents.relay.destroy();
}
