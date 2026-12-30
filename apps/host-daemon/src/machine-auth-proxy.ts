import { PendingImageIndex, type ImageTiming } from "./image-reuse.js";
import http, {
  type IncomingHttpHeaders,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import https from "node:https";
import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import type { Socket } from "node:net";
import type { Duplex } from "node:stream";

import type { MachineRoutes } from "./machine-routes.js";
import { httpBodyLimit } from "@omnyo/tunnel-client";
import { LAN_SESSION_HEADER } from "@omnyo/process-utils/lan-route";
import {
  isSharedRunProviderRequest,
  SHARED_PROVIDER_BASE_PATH,
} from "@omnyo/host-daemon-contract";
import {
  eligibleHistorySize,
  encodeHistory,
  packHistory,
  packImageHistory,
  HISTORY_CHUNKS_HEADER,
  MODELS_DIGEST_HEADER,
  HISTORY_CHUNKS,
  historyMarker,
  type HistoryPatch,
  HistoryCache,
  historyAck,
  historyFromWire,
  historyScope,
  isPooledCodexRunToken,
  HISTORY_ENCODING_HEADER,
  HISTORY_HEADER,
  HISTORY_MISS,
  HISTORY_ROUTE,
  RESPONSES_ROUTE,
  type HistoryEntry,
} from "omnyo-plugin-account-pool/history";

const LOOPBACK_HOST = "127.0.0.1";

export const OMNYO_RUN_TOKEN_HEADER = "x-omnyo-run-token";

export interface MachineAuthRunScope {
  runId: string;
  principalId: string;
  threadId: string;
  sessionId?: string;
  expiresAt: number;
  /** Authorize the exact method, unmodified target, body and upgrade intent. */
  authorizeRequest(request: {
    method: string;
    target: string;
    body: Buffer;
    upgrade: boolean;
    headers: Readonly<Record<string, string>>;
  }): boolean | Promise<boolean>;
}

interface RunAuthorization {
  scope: MachineAuthRunScope;
  token: string;
  revoked: boolean;
}

interface StartMachineAuthProxyOptions {
  routes?: MachineRoutes;
  onImageTiming?: (timing: ImageTiming) => void;
  onHandoffTiming?: (sample: {
    ingressAtMs: number;
    thread: string | null;
    phase: string;
    preparedMs: number;
    sentMs: number;
  }) => void;
  onRelayTiming?: (timing: {
    mode: "full" | "history" | "images" | "fallback";
    elapsedMs: number;
    requestBytes: number;
    status: number;
  }) => void;
  serverHeaders: Record<string, string>;
  serverUrl: string;
  port?: number;
  runScope?: MachineAuthRunScope;
}

export interface MachineAuthProxy {
  images?: PendingImageIndex;
  serverUrl: string;
  connectUrl?: string;
  runToken?: string;
  close(): Promise<void>;
}

const UPSTREAM_READY_TIMEOUT_MS = 10_000;

const UPSTREAM_READY_ATTEMPTS = 3;

class UpstreamNotReadyError extends Error {
  constructor() {
    super(
      `Upstream connection did not finish connecting within ${UPSTREAM_READY_TIMEOUT_MS} ms`,
    );
    this.name = "UpstreamNotReadyError";
  }
}

const BROWSER_REQUEST_HEADERS = ["origin", "sec-fetch-site"] as const;

const REJECTED_SOCKET_MESSAGES = {
  400: "Bad Request",
  403: "Forbidden",
  405: "Method Not Allowed",
} as const;

type RejectedSocketStatus = keyof typeof REJECTED_SOCKET_MESSAGES;

function isBrowserRequest(headers: IncomingHttpHeaders): boolean {
  return BROWSER_REQUEST_HEADERS.some((name) => headers[name] !== undefined);
}

const LOOPBACK_AUTHORITY_HOSTNAMES = new Set([
  "127.0.0.1",
  "localhost",
  "[::1]",
]);

function parseHostAuthority(
  host: string,
): { hostname: string; port: string } | null {
  try {
    const url = new URL(`http://${host}`);

    return url.username.length === 0 &&
      url.password.length === 0 &&
      url.pathname === "/" &&
      url.search.length === 0 &&
      url.hash.length === 0
      ? { hostname: url.hostname, port: url.port }
      : null;
  } catch {
    return null;
  }
}

function isProxyLoopbackAuthority(
  host: string | undefined,
  boundPort: number,
): boolean {
  if (host === undefined) {
    return false;
  }

  const parsed = parseHostAuthority(host);

  if (parsed === null) {
    return false;
  }

  const hostPort = parsed.port.length > 0 ? Number(parsed.port) : 80;

  return (
    hostPort === boundPort && LOOPBACK_AUTHORITY_HOSTNAMES.has(parsed.hostname)
  );
}

function isOriginFormTarget(target: string | undefined): target is string {
  return (
    target !== undefined && target.startsWith("/") && !target.startsWith("//")
  );
}

function writeRejectedSocket(
  socket: Duplex,
  status: RejectedSocketStatus,
): void {
  socket.on("error", () => socket.destroy());
  socket.end(
    `HTTP/1.1 ${status} ${REJECTED_SOCKET_MESSAGES[status]}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
  );
}

function rejectedProxyStatus(
  request: IncomingMessage,
  boundPort: number | null,
  run?: RunAuthorization,
): Extract<RejectedSocketStatus, 400 | 403> | null {
  if (
    boundPort === null ||
    isBrowserRequest(request.headers) ||
    !isProxyLoopbackAuthority(request.headers.host, boundPort)
  ) {
    return 403;
  }

  if (!isOriginFormTarget(request.url)) {
    return 400;
  }

  if (run !== undefined) {
    const supplied = request.headers[OMNYO_RUN_TOKEN_HEADER];

    if (
      typeof supplied !== "string" ||
      Buffer.byteLength(supplied) !== Buffer.byteLength(run.token) ||
      !timingSafeEqual(Buffer.from(supplied), Buffer.from(run.token)) ||
      run.revoked ||
      Date.now() >= run.scope.expiresAt
    )
      return 403;
  }

  return null;
}

const RUN_BODY_LIMIT = 1024 * 1024;

interface ProxyHistory {
  catalog?: {
    scope: string;
    body: Buffer;
    digest: string;
    type: string;
    expires: number;
  };
  images: PendingImageIndex;
  onRelayTiming?: StartMachineAuthProxyOptions["onRelayTiming"];
  onHandoffTiming?: StartMachineAuthProxyOptions["onHandoffTiming"];
  cache: HistoryCache;
  uploads: Set<ServerResponse>;
}

async function bufferedRequestBody(
  request: IncomingMessage,
  limit: number,
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;

  for await (const chunk of request) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += bytes.length;

    if (size > limit) throw new Error("Proxy request body exceeds limit");
    chunks.push(bytes);
  }

  if (!request.complete) throw new Error("Incomplete request body");

  return Buffer.concat(chunks, size);
}

type HistoryUpload =
  | {
      kind: "seed";
      scope: string;
      length: number;
      entry?: Promise<HistoryEntry | null>;
    }
  | {
      kind: "buffered";
      scope: string;
      entry: HistoryEntry;
      patch: HistoryPatch | null;
      baseDigest?: string;
    };

/** Observe the first upload under pipe() backpressure and seed only a complete body. */
function captureSeed(
  request: IncomingMessage,
  seed: Extract<HistoryUpload, { kind: "seed" }>,
): void {
  const chunks: Buffer[] = [];
  let size = 0;
  request.on("data", (chunk: Buffer) => {
    size += chunk.length;

    if (size <= seed.length) chunks.push(chunk);
  });
  request.once("end", () => {
    if (request.complete && size === seed.length)
      seed.entry = historyFromWire(
        Buffer.concat(chunks, size),
        request.headers["content-encoding"],
      );
    chunks.length = 0;
  });
}

async function prepareHistory(
  request: IncomingMessage,
  state: ProxyHistory,
  response: ServerResponse,
): Promise<{ body?: Buffer; history?: HistoryUpload } | undefined> {
  const token = request.headers["x-omnyo-account-pool-token"];
  const encoding = request.headers["content-encoding"];
  const normalizedEncoding = encoding?.trim().toLowerCase();
  const length = Number(request.headers["content-length"]);

  if (
    request.method !== "POST" ||
    request.headers["x-omnyo-workflow-token"] !== undefined ||
    request.url !== `${SHARED_PROVIDER_BASE_PATH}${RESPONSES_ROUTE}` ||
    typeof token !== "string" ||
    token.length === 0 ||
    request.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() !==
      "application/json" ||
    (normalizedEncoding !== undefined &&
      normalizedEncoding !== "identity" &&
      normalizedEncoding !== "zstd") ||
    state.uploads.size >= 4 ||
    !eligibleHistorySize(length)
  )
    return;

  state.uploads.add(response);
  response.once("close", () => state.uploads.delete(response));
  const pooledToken = isPooledCodexRunToken(token);

  const threadHeader = pooledToken
    ? (request.headers["thread-id"] ??
      request.headers["session-id"] ??
      request.headers["session_id"])
    : undefined;

  const threadHint = typeof threadHeader === "string" ? threadHeader : null;
  const scope = historyScope(token, encoding, threadHint);

  const offers = pooledToken ? [] : state.images.take(token, Date.now());

  if (
    !offers.length &&
    !state.cache.get(scope) &&
    !state.cache.chunks.has(scope)
  )
    return { history: { kind: "seed", scope, length } };

  const body = await bufferedRequestBody(request, length);

  if (body.length !== length) throw new Error("Incomplete request body");
  const entry = await historyFromWire(body, encoding);

  if (!entry) return { body };

  let patch: Buffer | null = null;
  let baseDigest: string | undefined;

  for (const base of state.cache.list(scope)) {
    const candidate = encodeHistory(
      base,
      entry,
      patch ? patch.length : body.length,
    );

    if (candidate !== null) {
      patch = candidate;
      baseDigest = base.digest;
    }
  }

  const images = offers.length
    ? await packImageHistory(entry, patch, offers, body.length)
    : null;

  const chunks = state.cache.chunks.encode(
    scope,
    entry,
    images?.body.length ?? patch?.length ?? body.length,
  );

  return {
    body,
    history: {
      kind: "buffered",
      scope,
      entry,
      patch: chunks
        ? { ...(await packHistory(chunks)), kind: "chunks" }
        : (images ?? (patch ? await packHistory(patch) : null)),
      ...(chunks || baseDigest === undefined ? {} : { baseDigest }),
    },
  };
}

async function authorizeRunRequest(
  request: IncomingMessage,
  run: RunAuthorization,
): Promise<Buffer | null> {
  const body = await bufferedRequestBody(request, RUN_BODY_LIMIT);

  const allowed = await run.scope.authorizeRequest({
    method: request.method ?? "GET",
    target: request.url ?? "",
    body,
    upgrade: false,
    headers: allowedRunRequestHeaders(request.headers, request.url),
  });

  return allowed && !run.revoked && Date.now() < run.scope.expiresAt
    ? body
    : null;
}

function isAccountPoolTokenLiftTarget(target?: string): boolean {
  return (
    target !== undefined && target.startsWith(`${SHARED_PROVIDER_BASE_PATH}/`)
  );
}

function liftAccountPoolToken(
  headers: IncomingHttpHeaders,
): string | undefined {
  const explicit = headers["x-omnyo-account-pool-token"];

  if (typeof explicit === "string") return explicit;
  const authorization = headers.authorization;

  if (
    typeof authorization === "string" &&
    authorization.slice(0, 7).toLowerCase() === "bearer "
  )
    return authorization.slice(7);
  const apiKey = headers["x-api-key"];

  return typeof apiKey === "string" ? apiKey : undefined;
}

function allowedRunRequestHeaders(
  headers: IncomingHttpHeaders,
  target?: string,
): Record<string, string> {
  const allowed: Record<string, string> = {};

  for (const name of [
    "accept",
    "accept-encoding",
    "content-type",
    "content-length",
    "user-agent",
    "x-request-id",
    "x-omnyo-account-pool-token",
    "anthropic-version",
    "anthropic-beta",
  ]) {
    const value = headers[name];

    if (typeof value === "string") allowed[name] = value;
  }

  if (target?.startsWith(`${SHARED_PROVIDER_BASE_PATH}/`)) {
    const token = liftAccountPoolToken(headers);

    if (token !== undefined) allowed["x-omnyo-account-pool-token"] = token;
  }

  return allowed;
}

function scopedUpstreamHeaders(
  headers: Record<string, string>,
  run?: RunAuthorization,
): Record<string, string> {
  if (run === undefined) return headers;

  return {
    ...headers,
    "x-omnyo-run-id": run.scope.runId,
    "x-omnyo-run-principal-id": run.scope.principalId,
    "x-omnyo-caller-thread-id": run.scope.threadId,
    ...(run.scope.sessionId === undefined
      ? {}
      : { "x-omnyo-run-session-id": run.scope.sessionId }),
  };
}

function openUpstreamRequest(
  request: IncomingMessage,
  target: URL,
  serverHeaders: Record<string, string>,
  run?: RunAuthorization,
  history?: { patch: HistoryPatch | null },
  catalogValidator?: string,
  agent?: https.Agent,
): http.ClientRequest {
  const requestFn = target.protocol === "https:" ? https.request : http.request;

  const headers =
    run === undefined
      ? { ...request.headers }
      : allowedRunRequestHeaders(request.headers, request.url);

  if (run === undefined && isAccountPoolTokenLiftTarget(request.url)) {
    const token = liftAccountPoolToken(request.headers);

    if (token !== undefined) headers["x-omnyo-account-pool-token"] = token;
  }

  delete headers["x-omnyo-connect-machine"];
  delete headers["x-omnyo-connect-session"];
  delete headers[LAN_SESSION_HEADER];

  if (agent) {
    delete headers.expect;
    delete headers["x-omnyo-local-token"];
    delete headers.cookie;

    for (const name of Object.keys(headers))
      if (
        name.startsWith("x-omnyo-connect-") ||
        name.startsWith("x-omnyo-gate-")
      )
        delete headers[name];
  }

  delete headers[OMNYO_RUN_TOKEN_HEADER];
  delete headers[HISTORY_HEADER];
  delete headers[HISTORY_ENCODING_HEADER];
  delete headers[HISTORY_CHUNKS_HEADER];
  delete headers[MODELS_DIGEST_HEADER];

  if (catalogValidator) headers[MODELS_DIGEST_HEADER] = catalogValidator;

  for (const name of Object.keys(headers))
    if (name.startsWith("x-omnyo-run-")) delete headers[name];

  if (run !== undefined) {
    headers.connection = "close";
  }

  const patch = history?.patch;

  if (history !== undefined) {
    headers[HISTORY_HEADER] = historyMarker(history.patch);
    headers[HISTORY_CHUNKS_HEADER] = HISTORY_CHUNKS;
  }

  if (patch) {
    const encoding = headers["content-encoding"];
    delete headers["content-encoding"];

    if (encoding !== undefined) headers[HISTORY_ENCODING_HEADER] = encoding;
    headers["content-length"] = String(patch.body.length);
  }

  return requestFn({
    protocol: target.protocol,
    ...(agent ? { agent } : {}),
    hostname: target.hostname,
    port: target.port,
    method: request.method,
    path: patch ? `${SHARED_PROVIDER_BASE_PATH}${HISTORY_ROUTE}` : request.url,
    headers: {
      ...headers,
      host: target.host,
      ...scopedUpstreamHeaders(serverHeaders, run),
    },
  });
}

function whenUpstreamReady(
  upstream: http.ClientRequest,
  target: URL,
  onReady: () => void,
): void {
  upstream.once("socket", (socket) => {
    if (upstream.reusedSocket) {
      onReady();

      return;
    }

    const timer = setTimeout(
      () => upstream.destroy(new UpstreamNotReadyError()),
      UPSTREAM_READY_TIMEOUT_MS,
    );

    upstream.once("close", () => clearTimeout(timer));
    socket.once(
      target.protocol === "https:" ? "secureConnect" : "connect",
      () => {
        clearTimeout(timer);
        onReady();
      },
    );
  });
}

function shouldRetryUpstream(error: Error, attempt: number): boolean {
  return (
    error instanceof UpstreamNotReadyError && attempt < UPSTREAM_READY_ATTEMPTS
  );
}

async function proxyRequest(args: {
  routes?: MachineRoutes;
  boundPort: number | null;
  serverHeaders: Record<string, string>;
  request: IncomingMessage;
  response: ServerResponse;
  target: URL;
  run?: RunAuthorization;
  history?: ProxyHistory;
}): Promise<void> {
  const rejectedStatus = rejectedProxyStatus(
    args.request,
    args.boundPort,
    args.run,
  );

  if (rejectedStatus !== null) {
    args.response.writeHead(rejectedStatus).end();

    return;
  }

  let bufferedBody: Buffer | undefined;

  if (args.run !== undefined) {
    try {
      const body = await authorizeRunRequest(args.request, args.run);

      if (body === null) {
        if (!args.response.destroyed) args.response.writeHead(403).end();

        return;
      }

      bufferedBody = body;
    } catch {
      if (!args.response.destroyed) args.response.writeHead(403).end();

      return;
    }
  }

  const started = performance.now();

  const report =
    args.request.method === "POST" &&
    args.request.url === `${SHARED_PROVIDER_BASE_PATH}${RESPONSES_ROUTE}`
      ? args.history?.onHandoffTiming
      : undefined;

  const ingressAtMs = report ? Date.now() : 0;
  let history: HistoryUpload | undefined;
  const cache = args.history?.cache;

  if (args.history !== undefined && args.run === undefined) {
    try {
      const prepared = await prepareHistory(
        args.request,
        args.history,
        args.response,
      );

      history = prepared?.history;
      bufferedBody = prepared?.body;
    } catch {
      if (!args.response.destroyed) args.response.writeHead(400).end();

      return;
    }
  }

  const token = args.request.headers["x-omnyo-account-pool-token"];
  const path = args.request.url;

  const catalogScope =
    args.history &&
    args.request.method === "GET" &&
    path &&
    path.split("?")[0] === `${SHARED_PROVIDER_BASE_PATH}/v1/models` &&
    typeof token === "string" &&
    token &&
    !args.request.headers["if-none-match"]
      ? historyScope(token, path)
      : null;

  const catalog = args.history?.catalog;

  const cached =
    catalog && catalog.scope === catalogScope && catalog.expires > Date.now()
      ? catalog
      : undefined;

  let upstream: http.ClientRequest | null = null;

  args.response.once("close", () => {
    if (!args.response.writableFinished) upstream?.destroy();
  });

  const poolToken = isAccountPoolTokenLiftTarget(args.request.url)
    ? liftAccountPoolToken(args.request.headers)
    : undefined;

  let direct =
    (args.run || poolToken) &&
    isSharedRunProviderRequest(
      args.request.method ?? "",
      args.request.url ?? "",
    )
      ? await args.routes?.providerRoute()
      : undefined;

  const forward = (
    attempt: number,
    phase: "full" | "patch" | "fallback",
  ): void => {
    const patch =
      phase === "patch" && history?.kind === "buffered" ? history.patch : null;

    if (args.response.destroyed) return;

    if (
      args.run !== undefined &&
      (args.run.revoked || Date.now() >= args.run.scope.expiresAt)
    ) {
      args.response.writeHead(403).end();

      return;
    }

    if (
      !direct &&
      args.serverHeaders["x-omnyo-connect-machine"] &&
      isAccountPoolTokenLiftTarget(args.request.url)
    ) {
      const size =
        patch?.body.length ??
        bufferedBody?.length ??
        Number(args.request.headers["content-length"]);

      const limit = httpBodyLimit({
        method: args.request.method ?? "",
        path: patch
          ? SHARED_PROVIDER_BASE_PATH + HISTORY_ROUTE
          : (args.request.url ?? ""),
      });

      if (size > limit) {
        args.request.resume();
        args.response
          .writeHead(413, { "content-type": "text/plain" })
          .end(
            "Request exceeds Connect limit. Restore a direct connection or reduce the request.",
          );

        return;
      }
    }

    const target = direct?.target ?? args.target;
    let startedWrite = false;

    const current = openUpstreamRequest(
      args.request,
      target,
      direct?.serverHeaders ?? args.serverHeaders,
      args.run,
      history === undefined ? undefined : { patch },
      catalogScope ? (cached?.digest ?? "offer") : undefined,
      direct?.agent,
    );

    upstream = current;

    if (report) {
      const preparedMs = performance.now() - started;

      const id = args.request.headers["thread-id"];

      const thread =
        typeof id === "string" && id.length <= 512
          ? createHash("sha256").update(id).digest("hex").slice(0, 24)
          : null;

      current.once("finish", () =>
        report({
          ingressAtMs,
          thread,
          phase,
          preparedMs,
          sentMs: performance.now() - started,
        }),
      );
    }

    current.once("response", async (upstreamResponse) => {
      const status = upstreamResponse.statusCode ?? 502;

      if (direct?.agent && status >= 300 && status < 400) {
        upstreamResponse.destroy();
        args.response.writeHead(502).end("LAN redirect refused");

        return;
      }

      const headers = upstreamResponse.headers;
      const marker = headers[HISTORY_HEADER];
      delete headers[HISTORY_HEADER];
      delete headers[HISTORY_ENCODING_HEADER];
      delete headers[HISTORY_CHUNKS_HEADER];
      const digest = headers[MODELS_DIGEST_HEADER];
      delete headers[MODELS_DIGEST_HEADER];
      upstreamResponse.on("error", () => {
        if (upstream === current) args.response.destroy();
      });

      if (args.response.destroyed) {
        upstreamResponse.destroy();

        return;
      }

      if (catalogScope && args.history && typeof digest === "string") {
        if (status === 204 && cached && digest === cached.digest) {
          upstreamResponse.resume();
          delete headers["transfer-encoding"];
          headers["content-type"] = cached.type;
          headers["content-length"] = String(cached.body.length);
          args.response.writeHead(200, headers).end(cached.body);

          return;
        }

        if (
          status === 200 &&
          !headers["content-encoding"] &&
          /^[a-f0-9]{64}$/u.test(digest)
        ) {
          const state = args.history;
          const parts: Buffer[] = [];
          let length = 0;
          const limit = 4 * 1024 * 1024;

          upstreamResponse.on("data", (part: Buffer) => {
            length += part.length;

            if (length <= limit) parts.push(part);
          });
          upstreamResponse.once("end", () => {
            if (!upstreamResponse.complete || length > limit) return;
            const body = Buffer.concat(parts, length);

            if (createHash("sha256").update(body).digest("hex") === digest)
              state.catalog = {
                scope: catalogScope,
                body,
                digest,
                type: headers["content-type"] ?? "application/json",
                expires: Date.now() + 300_000,
              };
          });
        }
      }

      if (history !== undefined && cache !== undefined) {
        args.history?.onRelayTiming?.({
          mode:
            phase === "fallback"
              ? phase
              : patch?.kind === "images"
                ? "images"
                : patch
                  ? "history"
                  : "full",
          elapsedMs: Math.round(performance.now() - started),
          requestBytes:
            patch?.body.length ??
            Number(args.request.headers["content-length"]),
          status,
        });

        const entry =
          status >= 200 && status < 300 && marker !== undefined
            ? await history.entry
            : null;

        if (args.response.destroyed || upstream !== current) {
          upstreamResponse.destroy();

          return;
        }

        const chunks = !!entry && marker === historyAck(entry, true);

        if (entry && (chunks || marker === historyAck(entry))) {
          cache.set(history.scope, entry, chunks);
        } else if (
          patch !== null &&
          status === 409 &&
          marker === HISTORY_MISS
        ) {
          if (patch.kind === "chunks") cache.chunks.clear(history.scope);

          if (history.kind === "buffered" && history.baseDigest !== undefined) {
            cache.delete(history.scope, history.baseDigest);
          }

          upstreamResponse.resume();
          setImmediate(() => forward(1, "fallback"));

          return;
        } else {
          cache.delete(history.scope);
        }
      }

      args.history?.uploads.delete(args.response);
      history = undefined;
      bufferedBody = undefined;
      args.response.writeHead(status, upstreamResponse.statusMessage, headers);
      upstreamResponse.on("close", () => {
        if (!upstreamResponse.complete) args.response.destroy();
      });
      upstreamResponse.pipe(args.response);
    });
    current.on("error", (error) => {
      if (args.response.destroyed || upstream !== current) return;

      if (direct) {
        direct.failed();
        direct = undefined;

        if (!startedWrite && !current.headersSent) {
          forward(1, phase);

          return;
        }
      }

      if (
        !startedWrite &&
        !current.headersSent &&
        phase === "full" &&
        shouldRetryUpstream(error, attempt)
      ) {
        forward(attempt + 1, "full");

        return;
      }

      if (history !== undefined) cache?.delete(history.scope);

      if (args.response.headersSent) {
        args.response.destroy();

        return;
      }

      args.response
        .writeHead(error instanceof UpstreamNotReadyError ? 504 : 502)
        .end();
    });
    whenUpstreamReady(current, target, () => {
      if (args.response.destroyed || upstream !== current || current.destroyed)
        return;
      startedWrite = true;

      if (
        args.run !== undefined &&
        (args.run.revoked || Date.now() >= args.run.scope.expiresAt)
      ) {
        current.destroy();
        args.response.writeHead(403).end();
      } else if (patch !== null) current.end(patch.body);
      else if (bufferedBody !== undefined) current.end(bufferedBody);
      else {
        if (history?.kind === "seed") captureSeed(args.request, history);
        args.request.pipe(current);
      }
    });
  };

  forward(1, history?.kind === "buffered" && history.patch ? "patch" : "full");
}

function proxyUpgrade(args: {
  boundPort: number | null;
  clientSocket: Duplex;
  head: Buffer;
  serverHeaders: Record<string, string>;
  request: IncomingMessage;
  target: URL;
  run?: RunAuthorization;
}): void {
  if (args.run !== undefined) {
    writeRejectedSocket(args.clientSocket, 403);

    return;
  }

  const rejectedStatus = rejectedProxyStatus(
    args.request,
    args.boundPort,
    args.run,
  );

  if (rejectedStatus !== null) {
    writeRejectedSocket(args.clientSocket, rejectedStatus);

    return;
  }

  let upstreamRequest: http.ClientRequest | null = null;

  const forward = (attempt: number): void => {
    const current = openUpstreamRequest(
      args.request,
      args.target,
      args.serverHeaders,
      args.run,
    );

    upstreamRequest = current;
    current.on("upgrade", (response, upstreamSocket, upstreamHead) => {
      upstreamSocket.on("error", () => upstreamSocket.destroy());
      upstreamSocket.on("close", () => args.clientSocket.destroy());
      args.clientSocket.on("close", () => upstreamSocket.destroy());

      if (args.clientSocket.destroyed) {
        upstreamSocket.destroy();

        return;
      }

      const statusLine = `HTTP/${response.httpVersion} ${response.statusCode ?? 101} ${response.statusMessage ?? "Switching Protocols"}\r\n`;

      const headerLines = response.rawHeaders
        .reduce<string[]>((lines, value, index) => {
          if (index % 2 === 0)
            lines.push(`${value}: ${response.rawHeaders[index + 1] ?? ""}\r\n`);

          return lines;
        }, [])
        .join("");

      args.clientSocket.write(`${statusLine}${headerLines}\r\n`);

      if (upstreamHead.length > 0) args.clientSocket.write(upstreamHead);

      if (args.head.length > 0) upstreamSocket.write(args.head);
      upstreamSocket.pipe(args.clientSocket).pipe(upstreamSocket);
    });
    current.on("response", () => writeRejectedSocket(args.clientSocket, 400));
    current.on("error", (error) => {
      if (!args.clientSocket.destroyed && shouldRetryUpstream(error, attempt)) {
        forward(attempt + 1);

        return;
      }

      args.clientSocket.destroy();
    });
    whenUpstreamReady(current, args.target, () => current.end());
  };

  args.clientSocket.on("error", () => args.clientSocket.destroy());
  args.clientSocket.on("close", () => upstreamRequest?.destroy());
  forward(1);
}

export async function startMachineAuthProxy(
  options: StartMachineAuthProxyOptions,
): Promise<MachineAuthProxy> {
  const target = new URL(options.serverUrl);

  if (target.protocol !== "http:" && target.protocol !== "https:") {
    throw new Error(
      `Unsupported machine proxy server protocol: ${target.protocol}`,
    );
  }

  const sockets = new Set<Socket>();
  let boundPort: number | null = null;

  const scope =
    options.runScope === undefined ? undefined : { ...options.runScope };

  if (
    scope !== undefined &&
    (![scope.runId, scope.principalId, scope.threadId].every((value) =>
      /^[a-zA-Z0-9:_-]{1,200}$/u.test(value),
    ) ||
      !Number.isFinite(scope.expiresAt) ||
      scope.expiresAt <= Date.now() ||
      scope.expiresAt - Date.now() > 86_400_000 ||
      typeof scope.authorizeRequest !== "function")
  )
    throw new Error(
      "Run proxy requires a live identity-bound authorization scope lasting at most one day",
    );

  const run =
    scope === undefined
      ? undefined
      : {
          scope,
          revoked: false,
          token: (() => {
            const payload = Buffer.from(
              JSON.stringify({
                runId: scope.runId,
                principalId: scope.principalId,
                threadId: scope.threadId,
                expiresAt: scope.expiresAt,
              }),
            ).toString("base64url");

            const signature = createHmac("sha256", randomBytes(32))
              .update(payload)
              .digest("base64url");

            return `${payload}.${signature}`;
          })(),
        };

  const history =
    run === undefined
      ? {
          images: new PendingImageIndex(options.onImageTiming),
          onRelayTiming: options.onRelayTiming,
          onHandoffTiming: options.onHandoffTiming,
          cache: new HistoryCache("sender"),
          uploads: new Set<ServerResponse>(),
        }
      : undefined;

  const server = http.createServer(
    (request, response) =>
      void proxyRequest({
        routes: options.routes,
        boundPort,
        serverHeaders: options.serverHeaders,
        request,
        response,
        target,
        ...(history === undefined ? {} : { history }),
        ...(run === undefined ? {} : { run }),
      }),
  );

  server.on("connect", (_request, socket) => writeRejectedSocket(socket, 405));
  server.on(
    "upgrade",
    (request, socket, head) =>
      void proxyUpgrade({
        boundPort,
        clientSocket: socket,
        head,
        serverHeaders: options.serverHeaders,
        request,
        target,
        ...(run === undefined ? {} : { run }),
      }),
  );
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });

  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error) => {
      server.off("listening", onListening);
      reject(error);
    };

    const onListening = () => {
      server.off("error", onError);
      resolve();
    };

    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(
      options.port ?? 0,
      run === undefined ? LOOPBACK_HOST : "localhost",
    );
  });

  const address = server.address();

  if (address === null || typeof address === "string")
    throw new Error("Machine proxy did not bind a TCP listener");
  boundPort = address.port;

  const expiryTimer =
    run === undefined
      ? undefined
      : setTimeout(
          () => {
            run.revoked = true;

            for (const socket of sockets) socket.destroy();
          },
          Math.min(run.scope.expiresAt - Date.now(), 2_147_483_647),
        );

  expiryTimer?.unref();
  let closing: Promise<void> | undefined;

  return {
    images: history?.images,
    serverUrl: `http://${run === undefined ? LOOPBACK_HOST : "localhost"}:${address.port}`,
    ...(run === undefined
      ? {}
      : {
          connectUrl: `http://${address.family === "IPv6" ? `[${address.address}]` : address.address}:${address.port}`,
        }),
    ...(run === undefined ? {} : { runToken: run.token }),
    close(): Promise<void> {
      if (run !== undefined) run.revoked = true;
      clearTimeout(expiryTimer);
      closing ??= new Promise<void>((resolve, reject) => {
        server.close((error) => {
          history?.images.clear();
          history?.cache.clear();

          if (error) reject(error);
          else resolve();
        });

        for (const socket of sockets) socket.destroy();
      });

      return closing;
    },
  };
}
