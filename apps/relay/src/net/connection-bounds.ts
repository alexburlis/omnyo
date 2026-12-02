import type {
  Server as HttpServer,
  IncomingMessage,
  ServerResponse,
} from "node:http";
import type { Socket } from "node:net";
import type { Duplex } from "node:stream";
import type { TLSSocket } from "node:tls";
import { clientAddressKey, clientSiteKey } from "./client-ip.js";

export interface ConnectionBounds {
  tlsHandshakeTimeoutMs: number;
  requestHeadersTimeoutMs: number;
  requestTimeoutMs: number;
  idleTimeoutMs: number;
  maxConnections: number;
  maxConnectionsPerClient: number;
}

export const DEFAULT_CONNECTION_BOUNDS: Readonly<ConnectionBounds> = {
  tlsHandshakeTimeoutMs: 10_000,
  requestHeadersTimeoutMs: 30_000,
  requestTimeoutMs: 300_000,
  idleTimeoutMs: 120_000,
  maxConnections: 2_048,
  maxConnectionsPerClient: 128,
};

type SocketBoundPhase = "idle" | "serving" | "upgraded" | "closed";

interface SocketBoundSlot {
  phase: SocketBoundPhase;
  timer: NodeJS.Timeout | null;
  inFlight: number;
}

export interface ConnectionActivity {
  idle(socket: Duplex): boolean;
}

export function boundHttpConnections(
  server: HttpServer,
  bounds: Pick<
    ConnectionBounds,
    "requestHeadersTimeoutMs" | "requestTimeoutMs" | "idleTimeoutMs"
  >,
): ConnectionActivity {
  server.timeout = bounds.idleTimeoutMs;
  const slots = new WeakMap<Duplex, SocketBoundSlot>();

  function clearHeaderTimer(slot: SocketBoundSlot): void {
    if (slot.timer !== null) {
      clearTimeout(slot.timer);
      slot.timer = null;
    }
  }

  function transitionToIdle(socket: Socket, slot: SocketBoundSlot): void {
    if (slot.phase === "closed" || slot.phase === "upgraded") return;
    clearHeaderTimer(slot);

    const timer = setTimeout(
      () => socket.destroy(),
      bounds.requestHeadersTimeoutMs,
    );

    timer.unref();
    slot.phase = "idle";
    slot.timer = timer;
    slot.inFlight = 0;
  }

  function transitionToTerminal(
    slot: SocketBoundSlot,
    terminalPhase: "upgraded" | "closed",
  ): void {
    clearHeaderTimer(slot);
    slot.phase = terminalPhase;
    slot.inFlight = 0;
  }

  server.on("timeout", (socket: Socket) => {
    const slot = slots.get(socket);

    if (
      slot?.phase === "serving" &&
      !socket.writableNeedDrain &&
      socket.writableLength === 0
    )
      return;

    socket.destroy();
  });

  server.on("connection", (socket: Socket) => {
    const timer = setTimeout(
      () => socket.destroy(),
      bounds.requestHeadersTimeoutMs,
    );

    timer.unref();

    const slot: SocketBoundSlot = {
      phase: "idle",
      timer,
      inFlight: 0,
    };

    slots.set(socket, slot);
    socket.once("close", () => transitionToTerminal(slot, "closed"));
  });

  server.on("request", (request: IncomingMessage, response: ServerResponse) => {
    const socket = request.socket;
    const slot = slots.get(socket);

    if (
      slot === undefined ||
      slot.phase === "upgraded" ||
      slot.phase === "closed"
    )
      return;

    clearHeaderTimer(slot);
    slot.phase = "serving";
    slot.inFlight += 1;

    const requestTimer = setTimeout(() => {
      if (!request.complete) socket.destroy();
    }, bounds.requestTimeoutMs);

    requestTimer.unref();
    const clearRequestTimer = () => clearTimeout(requestTimer);
    request.once("end", clearRequestTimer);
    response.once("close", clearRequestTimer);
    response.once("close", () => {
      if (slot.phase !== "serving") return;
      slot.inFlight -= 1;

      if (slot.inFlight > 0) return;

      if (socket.destroyed) {
        transitionToTerminal(slot, "closed");

        return;
      }

      transitionToIdle(socket, slot);
    });
  });

  server.on("upgrade", (_request: IncomingMessage, socket: Duplex) => {
    const slot = slots.get(socket);

    if (slot === undefined || slot.phase === "closed") return;
    transitionToTerminal(slot, "upgraded");
  });

  return {
    idle(socket) {
      const slot = slots.get(socket);

      return slot === undefined || slot.phase === "idle";
    },
  };
}

export function boundTlsHandshake(socket: TLSSocket, timeoutMs: number): void {
  const timer = setTimeout(() => socket.destroy(), timeoutMs);
  timer.unref();
  const clear = () => clearTimeout(timer);
  socket.once("secure", clear);
  socket.once("close", clear);
}

export type ConnectionAdmission =
  | "admitted"
  | "client-limit"
  | "connection-limit";

export interface ClientConnectionLimit {
  admit(
    socket: Socket,
    clientAddress: string,
    idle?: () => boolean,
  ): ConnectionAdmission;
}

const SITE_CONNECTION_FACTOR = 8;

interface TrackedConnection {
  socket: Socket;
  idle: () => boolean;
  release(): void;
}

export function createClientConnectionLimit(
  maxPerClient: number,
  maxTotal = Number.POSITIVE_INFINITY,
): ClientConnectionLimit {
  const open = new Map<string, number>();
  const openSites = new Map<string, number>();
  const groups = new Map<string, Set<TrackedConnection>>();
  let total = 0;

  function release(counts: Map<string, number>, key: string): void {
    const remaining = (counts.get(key) ?? 1) - 1;

    if (remaining === 0) counts.delete(key);
    else counts.set(key, remaining);
  }

  function heaviestGroup(): Set<TrackedConnection> | undefined {
    let heaviest: Set<TrackedConnection> | undefined;

    for (const members of groups.values()) {
      if (heaviest === undefined || members.size > heaviest.size) {
        heaviest = members;
      }
    }

    return heaviest;
  }

  function evictFor(groupKey: string): boolean {
    const heaviest = heaviestGroup();
    const own = groups.get(groupKey)?.size ?? 0;

    if (heaviest === undefined || heaviest.size <= own + 1) return false;
    let victim: TrackedConnection | undefined;

    for (const connection of heaviest) {
      if (connection.idle()) {
        victim = connection;
        break;
      }
    }

    victim ??= heaviest.values().next().value;

    if (victim === undefined) return false;
    victim.release();
    victim.socket.destroy();

    return true;
  }

  return {
    admit(socket, clientAddress, idle = () => true) {
      const key = clientAddressKey(clientAddress);
      const siteKey = clientSiteKey(clientAddress);

      if ((open.get(key) ?? 0) >= maxPerClient) return "client-limit";

      if (
        siteKey !== null &&
        (openSites.get(siteKey) ?? 0) >= maxPerClient * SITE_CONNECTION_FACTOR
      ) {
        return "client-limit";
      }

      const groupKey = siteKey ?? key;

      if (total >= maxTotal && !evictFor(groupKey)) return "connection-limit";
      total += 1;
      open.set(key, (open.get(key) ?? 0) + 1);

      if (siteKey !== null) {
        openSites.set(siteKey, (openSites.get(siteKey) ?? 0) + 1);
      }

      const members = groups.get(groupKey) ?? new Set<TrackedConnection>();
      groups.set(groupKey, members);
      let released = false;

      const connection: TrackedConnection = {
        socket,
        idle,
        release() {
          if (released) return;
          released = true;
          total -= 1;
          release(open, key);

          if (siteKey !== null) release(openSites, siteKey);
          members.delete(connection);

          if (members.size === 0 && groups.get(groupKey) === members) {
            groups.delete(groupKey);
          }
        },
      };

      members.add(connection);
      socket.once("close", () => connection.release());

      return "admitted";
    },
  };
}

export function throttledCount(input: {
  now: () => number;
  intervalMs: number;
  report(count: number): void;
}): () => void {
  let pending = 0;
  let reportedAt = Number.NEGATIVE_INFINITY;

  return () => {
    pending += 1;
    const at = input.now();

    if (at - reportedAt < input.intervalMs) return;
    reportedAt = at;
    input.report(pending);
    pending = 0;
  };
}
