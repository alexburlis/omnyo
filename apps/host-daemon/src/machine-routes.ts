import {
  directMachineOrigin,
  MACHINE_DIRECT_ORIGIN,
  MACHINE_ROUTE_PROBE,
  MACHINE_ROUTE_RECEIPT,
} from "@omnyo/host-daemon-contract";
import {
  connectLan,
  lanInterfaces,
  requestLanFile,
  LAN_SESSION_HEADER,
  type LanEndpoint,
  type LanConnection,
  type LanFileOptions,
} from "@omnyo/process-utils/lan-route";
import type { HostDaemonLogger } from "./logger.js";
import type { FetchFn } from "./server-client.js";

interface DirectRoute {
  kind: "direct";
  target: URL;
  agent?: LanConnection["agent"];
  serverHeaders: Record<string, string>;
  failed(): void;
}

type Route =
  | { kind: "relay" }
  | { kind: "fallback" }
  | { kind: "probing" }
  | DirectRoute;

type LanRoute = DirectRoute & LanConnection & { expires: number };

type LanSession = {
  hostKey: string;
  sessionId: string;
  offer: () => Promise<LanEndpoint | null>;
  route?: LanRoute;
  retryAfter?: number;
  pending?: Promise<LanRoute | undefined>;
};

export class MachineRoutes {
  private lan?: LanSession;
  private generation = 0;

  get sessionGeneration() {
    return this.generation;
  }

  enableLan(
    generation: number,
    session: Pick<LanSession, "hostKey" | "sessionId" | "offer">,
  ) {
    if (generation === this.generation) this.lan = { ...session };
  }

  private clearLan() {
    this.generation++;
    this.lan?.route?.agent.destroy();
    this.lan = undefined;
  }

  get lanReady() {
    const route = this.lan?.route;

    return (
      !!route &&
      route.expires > Date.now() &&
      route.localNetwork === JSON.stringify(lanInterfaces())
    );
  }

  private async resolveLan(explicit = false): Promise<LanRoute | undefined> {
    const session = this.lan;

    if (!session) return;

    if (this.lanReady) return session.route;

    if (session.pending) return session.pending;

    if (!explicit && (session.retryAfter ?? 0) > Date.now()) return;
    session.pending = (async () => {
      try {
        const offer = await session.offer();

        if (!offer || this.lan !== session) return;
        const connection = await connectLan(offer);

        if (this.lan !== session) {
          connection.agent.destroy();

          return;
        }

        const route: LanRoute = {
          kind: "direct",
          ...connection,
          expires: offer.expiresAt,
          serverHeaders: {
            authorization: "Bearer " + session.hostKey,
            [LAN_SESSION_HEADER]: session.sessionId,
          },
          failed: () => {
            if (session.route === route) {
              session.route = undefined;
              session.retryAfter = Date.now() + 5000;
            }
          },
        };

        session.route = route;

        return route;
      } catch {
        return undefined;
      } finally {
        session.pending = undefined;

        if (!this.lanReady) session.retryAfter = Date.now() + 5000;
      }
    })();

    return session.pending;
  }

  async providerRoute(): Promise<DirectRoute | undefined> {
    return this.direct ?? (await this.resolveLan());
  }

  async lanFetch(path: string, init: LanFileOptions = {}): Promise<Response> {
    const route = await this.resolveLan(true);

    if (!route || route !== this.lan?.route) throw new Error("Waiting for LAN");
    const headers = new Headers(init.headers);

    for (const [name, value] of Object.entries(route.serverHeaders))
      headers.set(name, value);

    try {
      return await requestLanFile(route, path, { ...init, headers });
    } catch (error) {
      route.failed();
      throw error;
    }
  }

  private route: Route = { kind: "relay" };

  get direct(): DirectRoute | undefined {
    return this.route.kind === "direct" ? this.route : undefined;
  }

  disconnect(): void {
    this.clearLan();
    // INVARIANT: A failed WebSocket upgrade must not reselect the same direct route forever.
    this.route =
      this.route.kind === "direct" || this.route.kind === "fallback"
        ? { kind: "fallback" }
        : { kind: "relay" };
  }

  beginSession(
    options: {
      serverUrl: string;
      hostKey: string;
      serverHeaders?: Record<string, string>;
      logger: HostDaemonLogger;
    },
    fetchFn: FetchFn,
  ) {
    this.clearLan();
    const previous = this.route;
    this.route = { kind: "relay" };

    if (
      previous.kind === "fallback" ||
      !options.serverHeaders?.["x-omnyo-connect-machine"]?.trim() ||
      !options.serverUrl.startsWith("https://")
    )
      return null;

    const pending = { kind: "probing" } as const;
    this.route = pending;

    return async (headers: Headers) => {
      if (this.route !== pending) return;
      const target = directMachineOrigin(headers.get(MACHINE_DIRECT_ORIGIN));
      const challenge = headers.get(MACHINE_ROUTE_PROBE);
      const receipt = headers.get(MACHINE_ROUTE_RECEIPT);

      if (
        !target ||
        target.origin === new URL(options.serverUrl).origin ||
        !challenge ||
        !receipt ||
        challenge === receipt
      ) {
        this.route = { kind: "relay" };

        return;
      }

      try {
        const response = await fetchFn(new URL("/health", target), {
          method: "HEAD",
          headers: { [MACHINE_ROUTE_PROBE]: challenge },
          redirect: "error",
          signal: AbortSignal.timeout(1_500),
        });

        if (
          !response.ok ||
          response.redirected ||
          response.headers.get(MACHINE_ROUTE_RECEIPT) !== receipt
        )
          throw new Error("Machine route receipt mismatch");
      } catch {
        if (this.route === pending) {
          this.route = { kind: "relay" };
          options.logger.info("Direct route unavailable, using Connect");
        }

        return;
      }

      if (this.route !== pending) return;

      const direct: DirectRoute = {
        kind: "direct",
        target,
        serverHeaders: { authorization: `Bearer ${options.hostKey}` },
        failed: () => {
          if (this.route !== direct) return;
          this.route = { kind: "relay" };
          options.logger.warn("Direct route failed, using Connect");
        },
      };

      this.route = direct;
      options.logger.info("Verified direct machine route");
    };
  }
}
