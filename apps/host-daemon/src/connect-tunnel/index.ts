import { WebSocket as NodeWebSocket } from "ws";
import {
  PROTOCOL_VERSION,
  TUNNEL_PROTOCOL_QUERY_PARAM,
} from "@omnyo/tunnel-client/contract";
import {
  humanizeTransportError,
  ReconnectBackoff,
  TunnelSession,
  type ReconnectBackoffOptions,
  type StreamOriginResult,
} from "@omnyo/tunnel-client";
import {
  hostDaemonConnectTunnelIdentitySchema,
  type HostDaemonConnectShares,
  type HostDaemonConnectTunnelIdentity,
} from "@omnyo/host-daemon-contract";
import { connectPublicProtocol } from "@omnyo/connect-client";
import type { HostDaemonLogger } from "../logger.js";

const MACHINE_TUNNEL_HANDSHAKE_TIMEOUT_MS = 10_000;

type ConnectTunnelState = "connected" | "reconnecting" | "offline";

export interface ConnectTunnelStatus {
  state: ConnectTunnelState;
  lastError: string | null;
  credentialRejected: boolean;
  generation: number;
  ports: number[];
}

export type CreateTunnelWebSocket = (
  url: string,
  options: { headers: Record<string, string> },
) => NodeWebSocket;

export type ConnectTunnelFetch = (
  input: string | URL,
  init?: RequestInit,
) => Promise<Response>;

interface ConnectTunnelClientOptions {
  serverUrl: string;
  hostName: string;
  machineCredential?: string;
  logger: HostDaemonLogger;
  onIdentity?: (identity: HostDaemonConnectTunnelIdentity) => void;
  onStatusChange?: (status: ConnectTunnelStatus) => void;
  createWebSocket?: CreateTunnelWebSocket;
  fetchFn?: ConnectTunnelFetch;
  reconnectBackoff?: ReconnectBackoffOptions;
  handshakeTimeoutMs?: number;
}

interface TrustedConnectGate {
  apiOrigin: string;
  baseDomain: string;
}

class ConnectTunnelCredentialRejectedError extends Error {
  readonly code = "credential_rejected";

  constructor(message: string) {
    super(message);
    this.name = "ConnectTunnelCredentialRejectedError";
  }
}

export function resolveTrustedConnectGate(
  serverUrl: string,
): TrustedConnectGate {
  const parsed = new URL(serverUrl);
  const firstDot = parsed.hostname.indexOf(".");

  if (firstDot <= 0 || firstDot === parsed.hostname.length - 1) {
    throw new Error(
      `cannot derive the Omnyo connect gate base domain from enrollment server ${parsed.origin}`,
    );
  }

  const baseHostname = parsed.hostname.slice(firstDot + 1);
  const baseDomain = `${baseHostname}${parsed.port ? `:${parsed.port}` : ""}`;

  if (parsed.protocol !== connectPublicProtocol(baseDomain)) {
    throw new Error(
      `Omnyo connect machine credentials require HTTPS, or HTTP for a local *.localhost enrollment server, got ${parsed.origin}`,
    );
  }

  return {
    apiOrigin: parsed.origin,
    baseDomain,
  };
}

export function buildMachineTunnelUrl(
  identity: HostDaemonConnectTunnelIdentity,
): string {
  const websocketProtocol =
    connectPublicProtocol(identity.baseDomain) === "https:" ? "wss:" : "ws:";

  const url = new URL(
    `${websocketProtocol}//${identity.label}.${identity.baseDomain}/__tunnel`,
  );

  url.searchParams.set(TUNNEL_PROTOCOL_QUERY_PARAM, String(PROTOCOL_VERSION));

  return url.toString();
}

export function buildMachineSharePublicOrigin(
  identity: HostDaemonConnectTunnelIdentity,
  port: number,
): string {
  return `${connectPublicProtocol(identity.baseDomain)}//${identity.label}--${port}.${identity.baseDomain}`;
}

type ConnectTunnelMachineState =
  | { kind: "offline"; lastError: string | null }
  | { kind: "credential-rejected"; lastError: string }
  | { kind: "stopped"; credentialRejected: boolean }
  | {
      kind: "resolving-identity";
      epoch: number;
      attempt: Promise<void>;
      lastError: string | null;
    }
  | {
      kind: "connecting";
      epoch: number;
      socket: NodeWebSocket;
      handshakeDeadline: ReturnType<typeof setTimeout>;
      lastError: string | null;
    }
  | {
      kind: "connected";
      epoch: number;
      socket: NodeWebSocket;
      session: TunnelSession;
      connectedAt: number;
    }
  | {
      kind: "backoff";
      epoch: number;
      timer: ReturnType<typeof setTimeout>;
      lastError: string | null;
    };

function deriveConnectTunnelState(
  machine: ConnectTunnelMachineState,
): ConnectTunnelState {
  switch (machine.kind) {
    case "connected":
      return "connected";
    case "resolving-identity":
    case "connecting":
    case "backoff":
      return "reconnecting";
    case "offline":
    case "credential-rejected":
    case "stopped":
      return "offline";
  }
}

function deriveConnectTunnelLastError(
  machine: ConnectTunnelMachineState,
): string | null {
  switch (machine.kind) {
    case "connected":
    case "stopped":
      return null;
    case "offline":
    case "credential-rejected":
    case "resolving-identity":
    case "connecting":
    case "backoff":
      return machine.lastError;
  }
}

function areConnectTunnelStatusesEqual(
  left: ConnectTunnelStatus,
  right: ConnectTunnelStatus,
): boolean {
  if (
    left.state !== right.state ||
    left.lastError !== right.lastError ||
    left.credentialRejected !== right.credentialRejected ||
    left.generation !== right.generation ||
    left.ports.length !== right.ports.length
  ) {
    return false;
  }

  for (let index = 0; index < left.ports.length; index += 1) {
    if (left.ports[index] !== right.ports[index]) {
      return false;
    }
  }

  return true;
}

export class ConnectTunnelClient {
  private readonly createWebSocket: CreateTunnelWebSocket;
  private readonly fetchFn: ConnectTunnelFetch;
  private readonly backoff: ReconnectBackoff;
  private readonly handshakeTimeoutMs: number;
  private readonly machineCredential: string | undefined;
  private generation = -1;
  private ports = new Set<number>();
  private identity: HostDaemonConnectTunnelIdentity | undefined;
  private identityPromise: Promise<HostDaemonConnectTunnelIdentity> | undefined;
  private connectionEpoch = 0;
  private machine: ConnectTunnelMachineState = {
    kind: "offline",
    lastError: null,
  };
  private lastPublishedStatus: ConnectTunnelStatus | undefined;

  constructor(private readonly options: ConnectTunnelClientOptions) {
    this.createWebSocket =
      options.createWebSocket ??
      ((url, websocketOptions) =>
        new NodeWebSocket(url, { headers: websocketOptions.headers }));
    this.fetchFn = options.fetchFn ?? fetch;
    this.backoff = new ReconnectBackoff(options.reconnectBackoff);
    this.handshakeTimeoutMs =
      options.handshakeTimeoutMs ?? MACHINE_TUNNEL_HANDSHAKE_TIMEOUT_MS;
    this.machineCredential =
      options.machineCredential?.trim().length === 0
        ? undefined
        : options.machineCredential;
  }

  status(): ConnectTunnelStatus {
    return {
      state: deriveConnectTunnelState(this.machine),
      lastError: deriveConnectTunnelLastError(this.machine),
      credentialRejected:
        this.machine.kind === "credential-rejected" ||
        (this.machine.kind === "stopped" && this.machine.credentialRejected),
      generation: Math.max(this.generation, 0),
      ports: [...this.ports].sort((a, b) => a - b),
    };
  }

  replaceShareSet(shares: HostDaemonConnectShares): boolean {
    if (shares.generation <= this.generation) {
      return false;
    }

    this.applyShareSet(shares);

    return true;
  }

  replaceAuthoritativeShareSet(shares: HostDaemonConnectShares): void {
    this.applyShareSet(shares);
    this.reportCurrentIdentity();
  }

  ensureTunnelIdentity(): Promise<HostDaemonConnectTunnelIdentity> {
    if (this.identity) {
      return Promise.resolve(this.identity);
    }

    if (this.identityPromise) {
      return this.identityPromise;
    }

    const credential = this.machineCredential;

    if (!credential) {
      return Promise.reject(
        new Error(
          "this host has no trusted Omnyo connect machine enrollment; remove and re-add it from Settings > Machines",
        ),
      );
    }

    let gate: TrustedConnectGate;

    try {
      gate = resolveTrustedConnectGate(this.options.serverUrl);
    } catch (error) {
      return Promise.reject(error);
    }

    if (this.machine.kind === "credential-rejected") {
      return Promise.reject(
        new ConnectTunnelCredentialRejectedError(
          "the Omnyo connect gate rejected this machine credential; re-add the machine from Settings > Machines",
        ),
      );
    }

    const assignmentUrl = new URL("/api/connect/machine-label", gate.apiOrigin);
    let pending: Promise<HostDaemonConnectTunnelIdentity>;
    pending = this.fetchFn(assignmentUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-omnyo-connect-machine": credential,
      },
      body: JSON.stringify({ desiredName: this.options.hostName }),
    })
      .then(async (response) => {
        if (response.status === 401 || response.status === 403) {
          const error = new ConnectTunnelCredentialRejectedError(
            `machine label assignment rejected: HTTP ${response.status}`,
          );

          this.markCredentialRejected(error.message);
          throw error;
        }

        if (!response.ok) {
          throw new Error(
            `machine label assignment failed: HTTP ${response.status}`,
          );
        }

        const body: unknown = await response.json();

        if (
          typeof body !== "object" ||
          body === null ||
          !("label" in body) ||
          typeof body.label !== "string"
        ) {
          throw new Error("machine label assignment returned an invalid body");
        }

        const identity = hostDaemonConnectTunnelIdentitySchema.parse({
          label: body.label,
          baseDomain: gate.baseDomain,
        });

        this.identity = identity;
        this.options.onIdentity?.(identity);

        return identity;
      })
      .finally(() => {
        if (this.identityPromise === pending) {
          this.identityPromise = undefined;
        }
      });
    this.identityPromise = pending;

    return pending;
  }

  shutdown(): void {
    if (this.machine.kind === "stopped") {
      return;
    }

    this.transitionToTerminalState({
      kind: "stopped",
      credentialRejected: this.machine.kind === "credential-rejected",
    });
  }

  private applyShareSet(shares: HostDaemonConnectShares): void {
    const previousPorts = this.ports;
    this.generation = shares.generation;
    this.ports = new Set(shares.ports);

    if (!this.hasConnectIntent()) {
      this.goOffline();

      return;
    }

    const removedPort = [...previousPorts].some(
      (port) => !this.ports.has(port),
    );

    if (removedPort) {
      this.transitionToOffline(null);
    }

    this.ensureConnected();
    this.publish();
  }

  private hasConnectIntent(): boolean {
    return (
      this.machine.kind !== "stopped" &&
      this.machine.kind !== "credential-rejected" &&
      this.ports.size > 0 &&
      this.machineCredential !== undefined
    );
  }

  private isActiveConnectionMachine(): boolean {
    return (
      this.machine.kind === "resolving-identity" ||
      this.machine.kind === "connecting" ||
      this.machine.kind === "connected" ||
      this.machine.kind === "backoff"
    );
  }

  private ensureConnected(): void {
    if (!this.hasConnectIntent() || this.isActiveConnectionMachine()) {
      return;
    }

    const previousError =
      this.machine.kind === "offline" ? this.machine.lastError : null;

    const epoch = ++this.connectionEpoch;
    let attempt: Promise<void>;

    const resolveAttempt = this.ensureTunnelIdentity();

    attempt = resolveAttempt
      .then((identity) => {
        if (
          this.machine.kind !== "resolving-identity" ||
          this.machine.epoch !== epoch ||
          !this.hasConnectIntent()
        ) {
          return;
        }

        this.openTunnel(identity, this.machine.lastError);
      })
      .catch((error: unknown) => {
        if (
          this.machine.kind !== "resolving-identity" ||
          this.machine.epoch !== epoch ||
          !this.hasConnectIntent()
        ) {
          return;
        }

        if (error instanceof ConnectTunnelCredentialRejectedError) {
          return;
        }

        const lastError =
          error instanceof Error ? error.message : String(error);

        this.options.logger.warn({ err: error }, lastError);
        this.scheduleReconnect(0, epoch, lastError);
        this.publish();
      });

    this.machine = {
      kind: "resolving-identity",
      epoch,
      attempt,
      lastError: previousError,
    };
  }

  private openTunnel(
    identity: HostDaemonConnectTunnelIdentity,
    previousLastError: string | null,
  ): void {
    const credential = this.machineCredential;

    if (!this.hasConnectIntent() || !credential) {
      return;
    }

    const epoch = ++this.connectionEpoch;
    const tunnelUrl = buildMachineTunnelUrl(identity);
    this.options.logger.info(
      { label: identity.label, ports: [...this.ports], tunnelUrl },
      "Machine tunnel connecting",
    );

    let socket: NodeWebSocket;

    try {
      socket = this.createWebSocket(tunnelUrl, {
        headers: { authorization: `Bearer ${credential}` },
      });
    } catch (error) {
      const lastError = `cannot dial ${tunnelUrl}: ${
        error instanceof Error ? error.message : String(error)
      }`;

      this.options.logger.warn({ err: error, tunnelUrl }, lastError);
      this.scheduleReconnect(0, epoch, lastError);
      this.publish();

      return;
    }

    let socketSession: TunnelSession | undefined;
    let rejectedStatus: number | undefined;
    let handshakeTimedOut = false;

    const handshakeDeadline = setTimeout(() => {
      if (
        this.machine.kind !== "connecting" ||
        this.machine.socket !== socket ||
        this.machine.epoch !== epoch
      ) {
        return;
      }

      handshakeTimedOut = true;
      const timeoutError = `machine tunnel handshake timed out after ${this.handshakeTimeoutMs}ms`;
      this.machine.lastError = timeoutError;
      this.options.logger.warn(
        { label: identity.label, tunnelUrl },
        timeoutError,
      );
      socket.terminate();
    }, this.handshakeTimeoutMs);

    handshakeDeadline.unref?.();
    this.machine = {
      kind: "connecting",
      epoch,
      socket,
      handshakeDeadline,
      lastError: previousLastError,
    };
    socket.on("open", () => {
      clearTimeout(handshakeDeadline);

      if (
        this.machine.kind !== "connecting" ||
        this.machine.socket !== socket ||
        this.machine.epoch !== epoch ||
        !this.hasConnectIntent()
      ) {
        socket.terminate();

        return;
      }

      const connectedAt = Date.now();
      socketSession = new TunnelSession({
        tunnel: socket,
        log: {
          warn: (message) =>
            this.options.logger.warn({ label: identity.label }, message),
        },
        resolveOrigin: (target) => this.resolveOrigin(target),
      });
      this.machine = {
        kind: "connected",
        epoch,
        socket,
        session: socketSession,
        connectedAt,
      };
      socketSession.start();
      this.options.logger.info(
        { label: identity.label, ports: [...this.ports] },
        "Machine tunnel connected",
      );
      this.publish();
    });
    socket.on("unexpected-response", (_request, response) => {
      if (
        (this.machine.kind !== "connecting" &&
          this.machine.kind !== "connected") ||
        this.machine.socket !== socket ||
        this.machine.epoch !== epoch
      ) {
        return;
      }

      rejectedStatus = response.statusCode ?? 0;
      const rejectionError = `machine tunnel rejected: HTTP ${rejectedStatus}`;
      this.options.logger.warn(
        { label: identity.label, statusCode: rejectedStatus },
        rejectionError,
      );
      response.resume();

      if (rejectedStatus === 401 || rejectedStatus === 403) {
        clearTimeout(handshakeDeadline);
        this.markCredentialRejected(rejectionError);

        return;
      }

      if (this.machine.kind === "connecting") {
        this.machine.lastError = rejectionError;
      }

      socket.terminate();
      this.publish();
    });
    socket.on("error", (error: Error) => {
      if (
        (this.machine.kind !== "connecting" &&
          this.machine.kind !== "connected") ||
        this.machine.socket !== socket ||
        this.machine.epoch !== epoch ||
        rejectedStatus !== undefined ||
        handshakeTimedOut
      ) {
        return;
      }

      const humanized = humanizeTransportError(
        error,
        `${identity.label}.${identity.baseDomain}`,
      );

      if (this.machine.kind === "connecting") {
        this.machine.lastError = humanized;
      }

      this.publish();
    });
    socket.on("close", (code: number, reason: Buffer) => {
      clearTimeout(handshakeDeadline);
      socketSession?.dispose();

      if (
        (this.machine.kind !== "connecting" &&
          this.machine.kind !== "connected") ||
        this.machine.socket !== socket ||
        this.machine.epoch !== epoch
      ) {
        return;
      }

      const connectedForMs =
        this.machine.kind === "connected"
          ? Date.now() - this.machine.connectedAt
          : 0;

      const existingError =
        this.machine.kind === "connecting" ? this.machine.lastError : null;

      const closeError =
        existingError ??
        `machine tunnel closed (code ${code}${
          reason.length > 0 ? `, ${reason.toString()}` : ""
        })`;

      if (!this.hasConnectIntent()) {
        this.machine = { kind: "offline", lastError: closeError };
        this.backoff.reset();
        this.publish();

        return;
      }

      this.scheduleReconnect(connectedForMs, epoch, closeError);
      this.publish();
    });
    this.publish();
  }

  private scheduleReconnect(
    connectedForMs: number,
    epoch: number,
    lastError: string | null,
  ): void {
    if (!this.hasConnectIntent() || this.machine.kind === "backoff") {
      return;
    }

    const delay = this.backoff.nextDelayAfterClose(connectedForMs);

    const timer = setTimeout(() => {
      if (this.machine.kind !== "backoff" || this.machine.epoch !== epoch) {
        return;
      }

      this.machine = { kind: "offline", lastError: this.machine.lastError };
      this.ensureConnected();
      this.publish();
    }, delay);

    timer.unref?.();
    this.machine = { kind: "backoff", epoch, timer, lastError };
  }

  private resolveOrigin(target: string | undefined): StreamOriginResult {
    if (target === undefined) {
      return { kind: "unregistered" };
    }

    const port = Number(target);
    const identity = this.identity;

    if (!Number.isInteger(port) || !this.ports.has(port) || !identity) {
      return { kind: "unregistered" };
    }

    return {
      kind: "ok",
      resolved: {
        origin: `http://127.0.0.1:${port}`,
        publicOrigin: buildMachineSharePublicOrigin(identity, port),
        host: `127.0.0.1:${port}`,
      },
    };
  }

  private markCredentialRejected(message: string): void {
    this.transitionToTerminalState({
      kind: "credential-rejected",
      lastError: message,
    });
  }

  private reportCurrentIdentity(): void {
    if (this.identity) {
      this.options.onIdentity?.(this.identity);
    }
  }

  private goOffline(): void {
    const previous = this.machine;

    if (
      previous.kind === "stopped" ||
      previous.kind === "credential-rejected"
    ) {
      this.cleanupCurrentResources(previous);
      this.backoff.reset();
      this.publish();

      return;
    }

    this.transitionToOffline(null);
  }

  private transitionToOffline(lastError: string | null): void {
    const previous = this.machine;
    this.machine = { kind: "offline", lastError };
    this.cleanupCurrentResources(previous);
    this.backoff.reset();
    this.publish();
  }

  private transitionToTerminalState(
    nextState:
      | { kind: "credential-rejected"; lastError: string }
      | { kind: "stopped"; credentialRejected: boolean },
  ): void {
    const previous = this.machine;
    this.machine = nextState;
    this.cleanupCurrentResources(previous);
    this.backoff.reset();
    this.publish();
  }

  private cleanupCurrentResources(previous: ConnectTunnelMachineState): void {
    this.connectionEpoch += 1;

    switch (previous.kind) {
      case "backoff":
        clearTimeout(previous.timer);
        break;
      case "connecting":
        clearTimeout(previous.handshakeDeadline);
        previous.socket.terminate();
        break;
      case "connected":
        previous.session.dispose();
        previous.socket.terminate();
        break;
      case "offline":
      case "credential-rejected":
      case "stopped":
      case "resolving-identity":
        break;
    }
  }

  private publish(): void {
    const next = this.status();

    if (
      this.lastPublishedStatus &&
      areConnectTunnelStatusesEqual(this.lastPublishedStatus, next)
    ) {
      return;
    }

    this.lastPublishedStatus = {
      ...next,
      ports: [...next.ports],
    };
    this.options.onStatusChange?.(next);
  }
}
