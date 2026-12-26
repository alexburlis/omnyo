import {
  directMachineOrigin,
  MACHINE_DIRECT_ORIGIN,
  MACHINE_ROUTE_PROBE,
  MACHINE_ROUTE_RECEIPT,
} from "@omnyo/host-daemon-contract";
import type { HostDaemonLogger } from "./logger.js";
import type { FetchFn } from "./server-client.js";

interface DirectRoute {
  kind: "direct";
  target: URL;
  serverHeaders: Record<string, string>;
  failed(): void;
}

type Route =
  | { kind: "relay" }
  | { kind: "fallback" }
  | { kind: "probing" }
  | DirectRoute;

export class MachineRoutes {
  private route: Route = { kind: "relay" };

  get direct(): DirectRoute | undefined {
    return this.route.kind === "direct" ? this.route : undefined;
  }

  disconnect(): void {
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
