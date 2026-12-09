import http from "node:http";
import { readFile, stat, mkdir, writeFile } from "node:fs/promises";
import { resolve, join, extname } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import {
  WebSocket,
  WebSocketServer,
} from "../../../apps/server/node_modules/ws/wrapper.mjs";
import { updateThreadTabsRequestSchema } from "../../../packages/server-contract/src/api/thread-tabs.ts";
import { phoneScript } from "./proof.mjs";

const [readyPath, beforePath, afterPath, outputPath, portArgument, mode] =
  process.argv.slice(2);

const firstPort = portArgument === undefined ? 42000 : Number(portArgument);

if (!Number.isInteger(firstPort) || firstPort < 1024 || firstPort > 65534)
  throw new Error("Invalid proxy port");

if (!outputPath)
  throw new Error(
    "Expected ready file, baseline dist, candidate dist, output directory",
  );

const ready = JSON.parse(await readFile(readyPath, "utf8"));

const backend = new URL(ready.origin);

const bindHost =
  process.env.OMNYO_CHAT_READ_PROXY_BIND_HOST ?? backend.hostname;

const peerFile = process.env.OMNYO_PHONE_IP_FILE;

if (!peerFile) throw new Error("Missing verified peer file");

const peers = new Set([bindHost, (await readFile(peerFile, "utf8")).trim()]);

const shellResponse = await fetch(ready.origin + ready.threadPath, {
  headers: { "accept-encoding": "identity" },
});

if (!shellResponse.ok)
  throw new Error("Fixture shell unavailable at proxy preparation");

const preloadLink = shellResponse.headers.get("link");

await shellResponse.body?.cancel();

const servers = [];

const receipts = [];

await mkdir(outputPath, { recursive: true });

const mime = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".ico": "image/x-icon",
};

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

const peerAllowed = (req) =>
  peers.has(req.socket.remoteAddress?.replace(/^::ffff:/, ""));

const status = (res, code) => {
  res.writeHead(code);
  res.end();
};

const stripHold = (cookie) =>
  (cookie ?? "")
    .split(";")
    .filter((part) => !part.trim().startsWith("qa_phone_hold="))
    .join(";");

async function readJson(req, maxBytes = 65536) {
  let body = "";

  for await (const chunk of req) {
    body += chunk;

    if (body.length > maxBytes) throw new Error("body too large");
  }

  return JSON.parse(body);
}

async function start(label, dist, port) {
  const root = resolve(dist);
  const origin = `http://${bindHost}:${port}`;

  const stats = JSON.parse(
    await readFile(
      process.env.OMNYO_FRONTEND_BUNDLE_STATS ??
        join(root, "bundle-stats.json"),
      "utf8",
    ),
  );

  for (const chunk of stats.chunks) {
    const path = resolve(root, chunk.fileName);

    if (!path.startsWith(root + "/") || !(await stat(path)).isFile())
      throw new Error("Bundle stats do not match the immutable build");
  }

  const composer = new Set(
    stats.chunks
      .filter((c) =>
        c.appModules.some((n) => n.endsWith("/FollowUpPromptBox.tsx")),
      )
      .map((c) => "/" + c.fileName),
  );

  const index = await readFile(join(root, "index.html"));

  const receipt = {
    label,
    origin,
    threadPath: ready.threadPath,
    indexSha256: createHash("sha256").update(index).digest("hex"),
    holds: [],
    websockets: [],
  };

  receipts.push(receipt);
  let tabs;
  const gates = new Map();

  const server = http.createServer(async (req, res) => {
    try {
      if (!peerAllowed(req)) return status(res, 403);

      if (!req.url?.startsWith("/") || req.url.startsWith("//"))
        return status(res, 400);
      const url = new URL(req.url, origin);
      const path = url.pathname;

      if (req.headers.origin && req.headers.origin !== origin)
        return status(res, 403);

      const tabPath =
        "/api/v1/threads/" + ready.threadPath.split("/").at(-1) + "/tabs";

      if (path === tabPath && ["GET", "PUT"].includes(req.method)) {
        if (!tabs) {
          const upstream = await fetch(ready.origin + tabPath);

          if (!upstream.ok) return status(res, upstream.status);
          tabs = await upstream.json();
        }

        if (req.method === "PUT") {
          const body = updateThreadTabsRequestSchema.parse(await readJson(req));

          if (body.expectedRevision !== tabs.revision) {
            res.writeHead(409, { "content-type": "application/json" });

            return res.end(JSON.stringify(tabs));
          }

          tabs = { revision: tabs.revision + 1, tabs: body.tabs };
        }

        res.writeHead(200, {
          "content-type": "application/json",
          "cache-control": "no-store",
        });

        return res.end(JSON.stringify(tabs));
      }

      if (req.method === "POST" && path === "/qa/phone-result") {
        const source = await readJson(req, 524288);

        const fields = [
          "textMs",
          "thumbnailMs",
          "composerMs",
          "sidebarMs",
          "completeMs",
          "sidebarTapToVisibleMs",
          "sidebarRowTitle",
          "realtime",
          "layoutSamples",
        ];

        const report = Object.fromEntries(
          fields
            .filter((k) => Object.hasOwn(source, k))
            .map((k) => [k, source[k]]),
        );

        await writeFile(
          join(outputPath, `${label}-phone-${Date.now()}.json`),
          JSON.stringify(report, null, 2),
        );
        res.writeHead(200, { "content-type": "text/plain" });

        return res.end("ok");
      }

      const readRpc =
        req.method === "POST" &&
        [
          "/api/v1/plugins/chat-topics/rpc/tags.list",
          "/api/v1/plugins/chat-topics/rpc/inbox.preferences.get",
        ].includes(path);

      if (!["GET", "HEAD"].includes(req.method) && !readRpc)
        return status(res, 405);

      if (
        path.startsWith("/internal") ||
        path.startsWith("/api/v1/terminals") ||
        path.includes("/host-files/")
      )
        return status(res, 403);

      if (path === "/qa/phone-script.js") {
        res.writeHead(200, {
          "content-type": "text/javascript",
          "cache-control": "no-store",
        });

        return res.end(
          process.env.OMNYO_CHAT_READ_PHONE_SCRIPT_FILE
            ? await readFile(process.env.OMNYO_CHAT_READ_PHONE_SCRIPT_FILE)
            : phoneScript,
        );
      }

      const requested = url.searchParams.get("qa_phone_hold");

      if (
        ["normal", "plugin-assets", "composer", "sidebar"].includes(requested)
      )
        res.setHeader(
          "set-cookie",
          `qa_phone_hold=${requested}:${randomUUID()}; Path=/; SameSite=Lax`,
        );

      const cookie = req.headers.cookie?.match(
        /(?:^|; )qa_phone_hold=([^;]+)/,
      )?.[1];

      const kind = cookie?.split(":")[0];

      const held =
        kind === "plugin-assets"
          ? path.includes("/plugin-app-assets/")
          : kind === "composer"
            ? composer.has(path)
            : kind === "sidebar"
              ? path === "/api/v1/sidebar-bootstrap" ||
                (path === "/api/v1/boot" &&
                  (!url.searchParams.has("parts") ||
                    url.searchParams
                      .get("parts")
                      .split(",")
                      .includes("sidebarBootstrap")))
              : false;

      if (held) {
        const end = gates.get(cookie) ?? Date.now() + 5000;
        gates.set(cookie, end);
        const mark = { path, startedAt: Date.now(), releasedAt: null };
        receipt.holds.push(mark);
        await pause(Math.max(0, end - Date.now()));
        mark.releasedAt = Date.now();
      }

      if (path.startsWith("/api/")) {
        const headers = {
          ...req.headers,
          host: backend.host,
          origin: ready.origin,
          cookie: stripHold(req.headers.cookie),
        };

        delete headers.authorization;
        delete headers["x-omnyo-local-token"];

        const upstream = http.request(
          new URL(req.url, backend),
          { method: req.method, headers },
          (reply) => {
            res.writeHead(reply.statusCode, reply.headers);
            reply.pipe(res);
          },
        );

        upstream.on("error", () => {
          if (!res.headersSent) status(res, 502);
          else res.destroy();
        });
        req.pipe(upstream);

        return;
      }

      let file =
        path.startsWith("/assets/") ||
        path.startsWith("/fonts/") ||
        extname(path)
          ? resolve(root, "." + decodeURIComponent(path))
          : join(root, "index.html");

      if (!file.startsWith(root + "/")) return status(res, 403);

      try {
        if (!(await stat(file)).isFile()) return status(res, 404);
      } catch {
        return status(res, 404);
      }

      const type = mime[extname(file)] ?? "application/octet-stream";
      let encoding;

      for (const candidate of ["br", "gzip"]) {
        if (!(req.headers["accept-encoding"] ?? "").includes(candidate))
          continue;
        const suffix = candidate === "br" ? ".br" : ".gz";

        try {
          await stat(file + suffix);
          file += suffix;
          encoding = candidate;
          break;
        } catch {}
      }

      const body = await readFile(file);

      const headers = {
        "content-type": type,
        "content-length": body.length,
        "cache-control":
          type === "text/html"
            ? "no-cache"
            : "public, max-age=31536000, immutable",
      };

      if (encoding) headers["content-encoding"] = encoding;

      if (type === "text/html" && preloadLink) headers.link = preloadLink;
      res.writeHead(200, headers);
      res.end(req.method === "HEAD" ? undefined : body);
    } catch (error) {
      receipt.error = error.message;

      if (!res.headersSent) status(res, 500);
      else res.destroy();
    }
  });

  const wss = new WebSocketServer({ noServer: true });
  server.on("upgrade", (req, socket, head) => {
    if (
      !peerAllowed(req) ||
      req.url !== "/ws" ||
      (req.headers.origin && req.headers.origin !== origin)
    ) {
      socket.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n");

      return;
    }

    wss.handleUpgrade(req, socket, head, (client) => {
      const mark = { openedAt: Date.now(), connected: false, closedAt: null };
      receipt.websockets.push(mark);

      const upstream = new WebSocket(
        ready.origin.replace(/^http/, "ws") + "/ws",
        { headers: { origin: ready.origin }, localAddress: backend.hostname },
      );

      const queue = [];
      client.on("message", (data, binary) => {
        if (upstream.readyState === WebSocket.OPEN)
          upstream.send(data, { binary });
        else queue.push([data, binary]);
      });
      upstream.on("open", () => {
        mark.connected = true;

        for (const [data, binary] of queue) upstream.send(data, { binary });
      });
      upstream.on("message", (data, binary) => {
        if (client.readyState === WebSocket.OPEN) client.send(data, { binary });
      });
      upstream.on("unexpected-response", (_req, response) => {
        mark.upstreamStatus = response.statusCode;
        client.close(1011, "upstream rejected");
      });
      upstream.on("error", () => client.close(1011, "upstream error"));
      client.on("close", () => {
        mark.closedAt = Date.now();
        upstream.close();
      });
      upstream.on("close", () => client.close());
    });
  });
  await new Promise((resolve) => server.listen(port, bindHost, resolve));
  servers.push({ server, wss });
}

if (mode === "candidate-only") await start("candidate", afterPath, firstPort);
else {
  await start("baseline", beforePath, firstPort);
  await start("candidate", afterPath, firstPort + 1);
}

await writeFile(
  join(outputPath, "ready.json"),
  JSON.stringify(receipts, null, 2),
);

console.log(
  JSON.stringify(
    receipts.map(({ label, origin, threadPath, indexSha256 }) => ({
      label,
      origin,
      threadPath,
      indexSha256,
    })),
  ),
);

async function close() {
  await writeFile(
    join(outputPath, "receipt.json"),
    JSON.stringify(receipts, null, 2),
  );

  for (const { server, wss } of servers) {
    for (const ws of wss.clients) ws.terminate();
    server.closeAllConnections();
    server.close();
  }

  process.exit();
}

process.on("SIGTERM", close);

process.on("SIGINT", close);
