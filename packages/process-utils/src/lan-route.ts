import { X509Certificate } from "node:crypto";
import { Agent, request } from "node:https";
import { isIPv4 } from "node:net";
import { networkInterfaces } from "node:os";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

export interface LanEndpoint {
  version: 1;
  origins: string[];
  certificate: string;
  challenge: string;
  receipt: string;
  expiresAt: number;
}

export const LAN_SESSION_HEADER = "x-omnyo-lan-session";

export const LAN_CAPABILITY = "x-omnyo-lan";

export const LAN_PROBE = "/lan/probe";

export function isLanFileTarget(method: string, path: string) {
  return (
    ["GET", "HEAD", "PUT", "DELETE"].includes(method) &&
    /^\/internal\/managed-files\/[A-Za-z0-9_-]+$/u.test(path)
  );
}

function privateIp(ip: string) {
  return (
    isIPv4(ip) && /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/u.test(ip)
  );
}

export function lanInterfaces(interfaces = networkInterfaces()) {
  return Object.entries(interfaces).flatMap(([name, addresses]) =>
    /^(?:utun|tun|tap|awdl|llw|tailscale|wg|bridge|veth|docker|vmnet|vpn|ppp|ipsec)/iu.test(
      name,
    )
      ? []
      : (addresses ?? [])
          .filter(
            (entry) =>
              !entry.internal &&
              privateIp(entry.address) &&
              isIPv4(entry.netmask) &&
              entry.netmask !== "0.0.0.0",
          )
          .map(({ address, netmask }) => ({ address, netmask })),
  );
}

export function onLocalNetwork(ip: string, local = lanInterfaces()) {
  if (ip === "127.0.0.1") return true;

  if (!privateIp(ip)) return false;
  const bytes = ip.split(".").map(Number);

  return local.some(({ address, netmask }) => {
    const host = address.split(".").map(Number);

    return netmask
      .split(".")
      .every(
        (mask, i) => (Number(mask) & host[i]!) === (Number(mask) & bytes[i]!),
      );
  });
}

export interface LanConnection {
  agent: Agent;
  target: URL;
  localNetwork: string;
}

function pinnedAgent(cert: X509Certificate) {
  return new Agent({
    ca: cert.toString(),
    servername: "omnyo-lan.invalid",
    rejectUnauthorized: true,
    maxCachedSessions: 0,
    keepAlive: false,
    checkServerIdentity: (_host, peer) =>
      peer.fingerprint256 === cert.fingerprint256
        ? undefined
        : new Error("LAN certificate mismatch"),
  });
}

function probe(
  target: URL,
  endpoint: LanEndpoint,
  agent: Agent,
  signal: AbortSignal,
) {
  return new Promise<void>((resolve, reject) => {
    const req = request(
      new URL(LAN_PROBE, target),
      {
        agent,
        method: "HEAD",
        signal,
        headers: { "x-omnyo-route-probe": endpoint.challenge },
      },
      (res) => {
        res.resume();

        if (
          res.statusCode === 204 &&
          res.headers["x-omnyo-route-receipt"] === endpoint.receipt
        )
          resolve();
        else reject(new Error("LAN receipt mismatch"));
      },
    );

    req.once("error", reject);
    req.end();
  });
}

export async function connectLan(
  endpoint: LanEndpoint,
): Promise<LanConnection> {
  if (
    endpoint?.version !== 1 ||
    !Array.isArray(endpoint.origins) ||
    !endpoint.challenge ||
    !endpoint.receipt ||
    endpoint.challenge === endpoint.receipt ||
    !Number.isSafeInteger(endpoint.expiresAt) ||
    endpoint.expiresAt <= Date.now()
  )
    throw new Error("Invalid or expired LAN offer");
  const cert = new X509Certificate(endpoint.certificate);
  const local = lanInterfaces();
  const localNetwork = JSON.stringify(local);
  const agent = pinnedAgent(cert);
  const cancel = new AbortController();
  const signal = AbortSignal.any([cancel.signal, AbortSignal.timeout(1500)]);

  try {
    return await Promise.any(
      endpoint.origins.slice(0, 8).map(async (origin) => {
        const target = new URL(origin);

        if (
          target.origin !== origin ||
          target.protocol !== "https:" ||
          !onLocalNetwork(target.hostname, local)
        )
          throw new Error("Not a local address");
        await probe(target, endpoint, agent, signal);

        if (
          endpoint.expiresAt <= Date.now() ||
          localNetwork !== JSON.stringify(lanInterfaces())
        )
          throw new Error("Stale LAN offer");

        return { target, agent, localNetwork };
      }),
    );
  } catch {
    agent.destroy();
    throw new Error("Waiting for a verified LAN connection");
  } finally {
    cancel.abort();
  }
}

export type LanFileOptions = RequestInit & { duplex?: "half" };

export async function fetchLanFile(
  endpoint: LanEndpoint,
  path: string,
  init: LanFileOptions = {},
): Promise<Response> {
  return requestLanFile(await connectLan(endpoint), path, init);
}

export async function requestLanFile(
  connection: LanConnection,
  path: string,
  init: LanFileOptions,
): Promise<Response> {
  const method = init.method ?? "GET";
  const url = new URL(path, connection.target);

  if (
    !path.startsWith("/") ||
    url.origin !== connection.target.origin ||
    !isLanFileTarget(method, url.pathname) ||
    connection.localNetwork !== JSON.stringify(lanInterfaces())
  )
    throw new Error("Invalid LAN transfer target");
  const headers = new Headers(init.headers);

  for (const key of [
    "x-omnyo-connect-session",
    "x-omnyo-connect-machine",
    "host",
    "cookie",
    "connection",
    "upgrade",
    "transfer-encoding",
    "expect",
  ])
    headers.delete(key);
  init.signal?.throwIfAborted();
  const body = init.body ? new Response(init.body).body : null;

  return new Promise((resolve, reject) => {
    const req = request(
      url,
      {
        method,
        headers: Object.fromEntries(headers),
        agent: connection.agent,
        signal: init.signal ?? undefined,
      },
      (res) => {
        const status = res.statusCode ?? 502;

        if (status >= 300 && status < 400) {
          res.destroy();
          reject(new Error("LAN redirect refused"));

          return;
        }

        const responseHeaders = new Headers();

        for (const [name, value] of Object.entries(res.headers))
          if (typeof value === "string") responseHeaders.set(name, value);
        const empty = method === "HEAD" || status === 204 || status === 205;

        if (empty) res.resume();
        resolve(
          new Response(
            empty ? null : (Readable.toWeb(res) as ReadableStream<Uint8Array>),
            { status, headers: responseHeaders },
          ),
        );
      },
    );

    req.on("error", reject);
    req.setTimeout(60_000, () =>
      req.destroy(new Error("LAN transfer stalled")),
    );

    if (body) void pipeline(Readable.from(body), req).catch(reject);
    else req.end();
  });
}
