import { execFile } from "node:child_process";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { createServer } from "node:https";
import { getRequestListener } from "@hono/node-server";
import { getHost } from "@omnyo/db";
import {
  isSharedRunProviderRequest,
  SHARED_PROVIDER_BASE_PATH,
  MACHINE_ROUTE_PROBE,
  MACHINE_ROUTE_RECEIPT,
} from "@omnyo/host-daemon-contract";
import {
  isLanFileTarget,
  LAN_PROBE,
  LAN_SESSION_HEADER,
  lanInterfaces,
  onLocalNetwork,
  type LanEndpoint,
} from "@omnyo/process-utils/lan-route";
import { verifyAuthenticatedDaemon } from "../../internal/auth.js";
import { requireAuthorizedOpenSession } from "../../internal/session-state.js";
import type { AppDeps } from "../../types.js";
import { isServerMoveFrozen } from "../server-move/freeze-state.js";
import { isDirectAccessHeld } from "./direct-access-state.js";

type Deps = Pick<AppDeps, "db" | "machineAuth" | "hub">;

type Handler = Parameters<typeof getRequestListener>[0];

const lanRequests = new WeakSet<Request>();

export function isLanRequest(request: Request) {
  return lanRequests.has(request);
}

async function identity() {
  const key = generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  }).privateKey.export({ type: "pkcs8", format: "pem" });

  const cert = await new Promise<string>((resolve, reject) => {
    const child = execFile(
      "/usr/bin/openssl",
      [
        "req",
        "-new",
        "-x509",
        "-key",
        "/dev/stdin",
        "-days",
        "365",
        "-subj",
        "/CN=omnyo-lan.invalid",
      ],
      { timeout: 5000, encoding: "utf8" },
      (error, stdout) => {
        if (error) reject(new Error("Cannot initialize private transport"));
        else resolve(stdout);
      },
    );

    child.stdin?.on("error", reject);
    child.stdin?.end(key);
  });

  return { key, cert };
}

function providerTarget(request: Request, url: URL) {
  if (isSharedRunProviderRequest(request.method, url.pathname + url.search))
    return true;

  return (
    request.method === "POST" &&
    url.pathname === SHARED_PROVIDER_BASE_PATH + "/v1/responses/history" &&
    !url.search &&
    ![...request.headers.keys()].some((k) => k.startsWith("x-omnyo-run-"))
  );
}

export async function authorizeLanProvider(deps: Deps, request: Request) {
  const sessionId = request.headers.get(LAN_SESSION_HEADER);

  if (!sessionId) return false;

  try {
    const { hostId } = await verifyAuthenticatedDaemon(
      deps,
      request.headers.get("authorization") ?? undefined,
    );

    const host = getHost(deps.db, hostId);

    if (
      !host ||
      host.destroyedAt !== null ||
      host.phase !== "active" ||
      isDirectAccessHeld(deps, hostId) ||
      deps.hub.getDaemonSessionIdForHost(hostId) !== sessionId
    )
      return false;

    const session = requireAuthorizedOpenSession(deps.db, {
      hostId,
      sessionId,
    });

    return session.leaseExpiresAt > Date.now();
  } catch {
    return false;
  }
}

export async function openLanListener(options: {
  dispatch: Handler;
  available: () => boolean;
  authorize: (request: Request) => Promise<boolean>;
  loopbackOnly?: boolean;
}) {
  const probes = new Map<string, { receipt: string; expiresAt: number }>();
  const { key, cert } = await identity();

  const listener = getRequestListener(
    async (request, bindings) => {
      const url = new URL(request.url);
      const reject = () => new Response(null, { status: 403 });

      if (
        !options.available() ||
        request.headers.has("origin") ||
        request.headers.has("cookie") ||
        [...request.headers.keys()].some(
          (k) =>
            k.startsWith("x-omnyo-connect-") ||
            k.startsWith("x-omnyo-gate-") ||
            k.startsWith("x-omnyo-local-"),
        )
      )
        return reject();

      if (request.method === "HEAD" && url.pathname === LAN_PROBE) {
        const challenge = request.headers.get(MACHINE_ROUTE_PROBE);
        const entry = challenge ? probes.get(challenge) : undefined;

        if (!entry || entry.expiresAt <= Date.now()) return reject();

        return new Response(null, {
          status: 204,
          headers: {
            [MACHINE_ROUTE_RECEIPT]: entry.receipt,
            "cache-control": "no-store",
          },
        });
      }

      const file = isLanFileTarget(request.method, url.pathname);

      if (
        !file &&
        (!providerTarget(request, url) || !(await options.authorize(request)))
      )
        return reject();

      if (!options.available()) return reject();
      lanRequests.add(request);

      return options.dispatch(request, bindings);
    },
    { overrideGlobalObjects: false },
  );

  const server = createServer(
    { key, cert, minVersion: "TLSv1.2", requestTimeout: 0 },
    (req, res) => {
      const { localAddress, remoteAddress, localPort } = req.socket;
      const current = lanInterfaces();

      if (
        !localAddress ||
        !remoteAddress ||
        req.headers.host !== localAddress + ":" + localPort ||
        (localAddress === "127.0.0.1"
          ? remoteAddress !== "127.0.0.1"
          : !onLocalNetwork(
              remoteAddress,
              current.filter((i) => i.address === localAddress),
            )) ||
        !req.url?.startsWith("/") ||
        req.url.startsWith("//") ||
        req.url.includes("\\") ||
        req.url.includes("#") ||
        req.url.split("?")[0]?.includes("%")
      ) {
        res.writeHead(403).end();

        return;
      }

      void listener(req, res);
    },
  );

  server.on("upgrade", (_req, socket) => socket.destroy());
  server.setTimeout(120000);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, options.loopbackOnly ? "127.0.0.1" : "0.0.0.0", () =>
      resolve(),
    );
  });
  server.unref();

  return {
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
    offer(includeLoopback = false): LanEndpoint | null {
      const address = server.address();

      if (!address || typeof address === "string" || !options.available())
        return null;

      const ips = options.loopbackOnly
        ? []
        : lanInterfaces().map((i) => i.address);

      if (includeLoopback) ips.unshift("127.0.0.1");

      if (!ips.length) return null;
      const now = Date.now();

      for (const [id, p] of probes) if (p.expiresAt <= now) probes.delete(id);

      if (probes.size >= 1024) return null;

      const challenge = randomUUID(),
        receipt = randomUUID(),
        expiresAt = now + 60000;

      probes.set(challenge, { receipt, expiresAt });

      return {
        version: 1,
        certificate: cert,
        origins: ips
          .slice(0, 8)
          .map((ip) => "https://" + ip + ":" + address.port),
        challenge,
        receipt,
        expiresAt,
      };
    },
  };
}

type Listener = Awaited<ReturnType<typeof openLanListener>>;

const offers = new WeakMap<
  Deps["db"],
  (loopback: boolean) => Promise<LanEndpoint | null>
>();

export async function offerLanEndpoint(
  deps: Pick<Deps, "db">,
  includeLoopback = false,
) {
  return (await offers.get(deps.db)?.(includeLoopback)) ?? null;
}

export function registerLanListener(
  deps: Deps,
  dispatch: Handler,
  options: { loopbackOnly?: boolean } = {},
) {
  let opening: Promise<Listener> | undefined;

  const available = () =>
    process.platform === "darwin" &&
    process.env.OMNYO_DISABLE_LAN !== "1" &&
    !isServerMoveFrozen(deps.db);

  offers.set(deps.db, async (loopback) => {
    if (!available()) return null;

    try {
      opening ??= openLanListener({
        ...options,
        available,
        dispatch,
        authorize: (request) => authorizeLanProvider(deps, request),
      });

      return (await opening).offer(loopback || options.loopbackOnly === true);
    } catch {
      opening = undefined;

      return null;
    }
  });

  return async () => {
    offers.delete(deps.db);
    await (await opening?.catch(() => undefined))?.close();
  };
}
