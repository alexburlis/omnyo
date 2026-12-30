import type { IncomingMessage } from "node:http";
import { isIP, type createConnection } from "node:net";
import { networkInterfaces, type NetworkInterfaceInfo } from "node:os";
import {
  connect as tlsConnect,
  type ConnectionOptions,
  type TLSSocket,
} from "node:tls";
import { WebSocket as NodeWebSocket } from "ws";
import {
  PROTOCOL_VERSION,
  TUNNEL_PROTOCOL_QUERY_PARAM,
  TUNNEL_REPLACED_CLOSE_REASON,
} from "@omnyo/tunnel-client/contract";
import {
  humanizeTransportError,
  ReconnectBackoff,
  TunnelSession,
  type StreamOriginResult,
} from "@omnyo/tunnel-client";
import type { PluginLogger } from "@omnyo/plugin-sdk";
import { deriveConnectBaseUrl } from "@omnyo/connect-client";
import type { Account, SharedCredential } from "./account-client.js";
import {
  ShareRegistry,
  shareLoopbackHost,
  shareLoopbackOrigin,
  sharePublicUrl,
  type ShareRemoval,
} from "./shares.js";
import type { ShareHost } from "./hosts.js";
import type { ConnectStateName, ConnectStatus, ShareListing } from "./types.js";

const TUNNEL_HANDSHAKE_TIMEOUT_MS = 10_000;

const TUNNEL_CLOSE_GRACE_MS = 1_000;

const TUNNEL_CLEAN_CLOSE_CODE = 1000;

const TUNNEL_REPLACED_RETRY_MS = 5 * 60_000;

const NETWORK_WATCH_INTERVAL_MS = 5_000;

const NETWORK_WATCH_CONNECTED_INTERVAL_MS = 20_000;

const EPHEMERAL_INTERFACE_PREFIXES = [
  "awdl",
  "llw",
  "anpi",
  "anri",
  "bridge",
] as const;

function isEphemeralInterface(name: string): boolean {
  return EPHEMERAL_INTERFACE_PREFIXES.some((prefix) => name.startsWith(prefix));
}

function expandIpv6Groups(address: string): number[] | null {
  const withoutZone = address.split("%", 1)[0] ?? "";

  if (isIP(withoutZone) !== 6) return null;

  const halves = withoutZone.split("::");

  if (halves.length > 2) return null;

  const parseSide = (side: string): number[] | null => {
    if (side === "") return [];
    const parts = side.split(":");
    const groups: number[] = [];

    for (const part of parts) {
      if (part.includes(".")) {
        const octets = part.split(".").map((n) => Number.parseInt(n, 10));

        if (octets.length !== 4 || octets.some((n) => Number.isNaN(n))) {
          return null;
        }

        groups.push(
          (octets[0]! << 8) | octets[1]!,
          (octets[2]! << 8) | octets[3]!,
        );
      } else {
        const value = Number.parseInt(part, 16);

        if (Number.isNaN(value) || value < 0 || value > 0xffff) return null;
        groups.push(value);
      }
    }

    return groups;
  };

  const left = parseSide(halves[0] ?? "");
  const right = halves.length === 2 ? parseSide(halves[1] ?? "") : [];

  if (left === null || right === null) return null;

  const missing = 8 - (left.length + right.length);

  if (missing < 0 || (halves.length === 1 && missing !== 0)) return null;

  return [...left, ...Array<number>(missing).fill(0), ...right];
}

function ipv6GlobalUnicastPrefix64(address: string): string | null {
  const groups = expandIpv6Groups(address);

  if (groups === null || groups.length !== 8) return null;

  if ((groups[0]! & 0xe000) !== 0x2000) return null;

  const prefix = groups
    .slice(0, 4)
    .map((group) => group.toString(16).padStart(4, "0"))
    .join(":");

  return `${prefix}::/64`;
}

export function computeNetworkFingerprint(
  interfaces: Record<
    string,
    NetworkInterfaceInfo[] | undefined
  > = networkInterfaces(),
): string {
  const entries = new Set<string>();

  for (const [name, list] of Object.entries(interfaces)) {
    if (list === undefined || isEphemeralInterface(name)) continue;

    for (const info of list) {
      if (info.internal) continue;

      if (info.family === "IPv4") {
        if (info.address.startsWith("169.254.")) continue;
        entries.add(`${name}:IPv4:${info.address}`);
        continue;
      }

      if (info.family === "IPv6") {
        const prefix = ipv6GlobalUnicastPrefix64(info.address);

        if (prefix === null) continue;
        entries.add(`${name}:IPv6:${prefix}`);
      }
    }
  }

  return [...entries].sort().join("|");
}

export interface ConnectIdentity {
  serverId: string;
  serverUrl: string;
  handle: string;
  baseUrl: string;
}

interface ConnectTunnelOptions {
  shares: ShareRegistry;
  readCredential: () => Promise<SharedCredential | null>;
  confirmRefusedCredential: (credential: string) => Promise<unknown>;
  defaultBaseUrl: string;
  enabled: boolean;
  getLoopbackBaseUrl: () => string;
  tunnelProofToken?: string | (() => string | undefined);
  getNetworkFingerprint?: () => string;
  networkCheckIntervalMs?: number;
  log: PluginLogger;
  onStatusChange?: (status: ConnectStatus) => void;
}

function identityOf(account: Account | null): ConnectIdentity | null {
  if (account === null) return null;

  return {
    serverId: account.serverId,
    serverUrl: account.serverUrl.replace(/\/$/u, ""),
    handle: account.serverLabel,
    baseUrl: account.baseUrl,
  };
}

function sameIdentity(
  left: ConnectIdentity | null,
  right: ConnectIdentity | null,
): boolean {
  if (left === null || right === null) return left === right;

  return (
    left.serverId === right.serverId &&
    left.serverUrl === right.serverUrl &&
    left.handle === right.handle &&
    left.baseUrl === right.baseUrl
  );
}

type ConnectTunnelLifecycle =
  | { kind: "stopped" }
  | { kind: "idle" }
  | { kind: "reading-credential"; epoch: number }
  | {
      kind: "dialing";
      epoch: number;
      tunnel: NodeWebSocket;
      handshakeDeadline: ReturnType<typeof setTimeout>;
    }
  | {
      kind: "connected";
      epoch: number;
      tunnel: NodeWebSocket;
      session: TunnelSession;
    }
  | {
      kind: "backoff";
      epoch: number;
      timer: ReturnType<typeof setTimeout>;
      nextRetryAt: number;
    };

export class ConnectTunnel {
  private identity: ConnectIdentity | null = null;
  private enabled: boolean;
  private tunnelState: ConnectTunnelLifecycle = { kind: "stopped" };
  private pairing = false;
  private lastError: string | null = null;
  private readonly backoff = new ReconnectBackoff();
  private dialEpoch = 0;
  private lastState: ConnectStateName = "disconnected";
  private stateSince = Date.now();
  private lastRemoteActivityAt: number | null = null;
  private remoteClients = 0;
  private shareRetryTimer: ReturnType<typeof setTimeout> | undefined;
  private shareActivationEpoch = 0;
  private networkWatchIntervalMs: number | null = null;
  private networkWatchTimer: ReturnType<typeof setInterval> | undefined;
  private lastNetworkFingerprint: string | null = null;

  constructor(private readonly options: ConnectTunnelOptions) {
    this.enabled = options.enabled;
  }

  getIdentity(): ConnectIdentity | null {
    return this.identity;
  }

  async start(): Promise<void> {
    if (this.tunnelState.kind === "stopped") {
      this.tunnelState = { kind: "idle" };
    }

    this.syncNetworkWatcher();
    this.openTunnel();
    this.startShareActivation();
    this.publish();
  }

  setAccount(account: Account | null): void {
    const next = identityOf(account);

    if (sameIdentity(this.identity, next)) return;

    const running = this.tunnelState.kind !== "stopped";
    this.teardown(running ? "idle" : "stopped");
    this.options.shares.clearMachineDeclarations();
    this.identity = next;
    this.lastError = null;

    if (running) {
      this.syncNetworkWatcher();
      this.openTunnel();
      this.startShareActivation();
    }

    this.publish();
  }

  setEnabled(enabled: boolean): void {
    if (this.enabled === enabled) return;
    this.enabled = enabled;
    const running = this.tunnelState.kind !== "stopped";
    this.teardown(running ? "idle" : "stopped");

    if (!enabled) this.options.shares.clearMachineDeclarations();
    this.lastError = null;

    if (running) {
      this.syncNetworkWatcher();
      this.openTunnel();
      this.startShareActivation();
    }

    this.publish();
  }

  async signIn(work: () => Promise<Account | null>): Promise<ConnectStatus> {
    this.pairing = true;
    this.publish();

    try {
      this.setAccount(await work());
    } finally {
      this.pairing = false;
      this.publish();
    }

    return this.status();
  }

  async expose(port: number, host: ShareHost): Promise<ShareListing> {
    const listing = await this.options.shares.add(port, host);
    this.publish();

    return listing;
  }

  async unexpose(
    port: number,
    hostSelector: string,
  ): Promise<ShareRemoval & { port: number }> {
    const result = await this.options.shares.remove(port, hostSelector);
    this.publish();

    return { ...result, port };
  }

  async unexposeAll(hostId: string): Promise<{ removed: number }> {
    const shares = await this.listShares(hostId);
    let removed = 0;
    const failures: string[] = [];

    for (const share of shares) {
      try {
        const result = await this.unexpose(share.port, share.hostId);

        if (result.removed) removed++;
      } catch (error) {
        failures.push(
          `${share.hostName}:${share.port}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    if (failures.length > 0) {
      throw new Error(
        `Revoked ${removed} shared ports; failed to revoke ${failures.length}: ${failures.join("; ")}`,
      );
    }

    return { removed };
  }

  async listShares(hostId?: string): Promise<ShareListing[]> {
    return this.options.shares.list(hostId);
  }

  status(): ConnectStatus {
    return this.statusWithShares(this.options.shares.snapshot());
  }

  async refreshStatus(): Promise<ConnectStatus> {
    return this.statusWithShares(await this.listShares());
  }

  stop(): void {
    this.teardown();
    this.publish();
  }

  private statusWithShares(shares: ConnectStatus["shares"]): ConnectStatus {
    const state = this.computeState();

    return {
      state,
      paired: this.identity !== null,
      enabled: this.enabled,
      handle: this.identity?.handle ?? null,
      url: this.identity?.serverUrl ?? null,
      dashboardUrl: this.dashboardUrl(),
      lastError: this.lastError,
      nextRetryAt:
        state === "reconnecting" && this.tunnelState.kind === "backoff"
          ? this.tunnelState.nextRetryAt
          : null,
      since: this.stateSince,
      remoteClients: this.remoteClients,
      lastRemoteActivityAt: this.lastRemoteActivityAt,
      shares,
    };
  }

  private dashboardUrl(): string {
    const base = this.identity?.baseUrl ?? this.options.defaultBaseUrl;

    return `${base.replace(/\/$/u, "")}/dashboard`;
  }

  private computeState(): ConnectStateName {
    if (this.pairing) return "pairing";

    if (this.identity === null || !this.enabled) return "disconnected";

    return this.tunnelState.kind === "connected" ? "connected" : "reconnecting";
  }

  private publish(): void {
    const state = this.computeState();

    if (state !== this.lastState) {
      this.lastState = state;
      this.stateSince = Date.now();
    }

    this.options.onStatusChange?.(this.status());
  }

  private cleanupTunnelLifecycle(previous: ConnectTunnelLifecycle): void {
    switch (previous.kind) {
      case "backoff":
        clearTimeout(previous.timer);
        break;
      case "connected":
        previous.session.dispose();
        this.closeSocket(previous.tunnel);
        break;
      case "dialing":
        clearTimeout(previous.handshakeDeadline);
        this.closeSocket(previous.tunnel);
        break;
      case "stopped":
      case "idle":
      case "reading-credential":
        break;
    }
  }

  private closeSocket(tunnel: NodeWebSocket): void {
    if (tunnel.readyState === NodeWebSocket.OPEN) {
      tunnel.close(TUNNEL_CLEAN_CLOSE_CODE, "tunnel closed by Omnyo");
      setTimeout(() => tunnel.terminate(), TUNNEL_CLOSE_GRACE_MS).unref?.();
    } else {
      tunnel.terminate();
    }
  }

  private teardown(nextState: "stopped" | "idle" = "stopped"): void {
    this.shareActivationEpoch += 1;
    this.dialEpoch += 1;
    const previous = this.tunnelState;
    this.tunnelState = { kind: nextState };

    if (nextState === "stopped") {
      this.stopNetworkWatcher();
    }

    if (this.shareRetryTimer) {
      clearTimeout(this.shareRetryTimer);
      this.shareRetryTimer = undefined;
    }

    this.cleanupTunnelLifecycle(previous);
    this.remoteClients = 0;
    this.backoff.reset();
  }

  private readNetworkFingerprint(): string {
    return (this.options.getNetworkFingerprint ?? computeNetworkFingerprint)();
  }

  private desiredNetworkWatchIntervalMs(): number {
    if (this.options.networkCheckIntervalMs !== undefined) {
      return this.options.networkCheckIntervalMs;
    }

    return this.tunnelState.kind === "connected"
      ? NETWORK_WATCH_CONNECTED_INTERVAL_MS
      : NETWORK_WATCH_INTERVAL_MS;
  }

  private syncNetworkWatcher(): void {
    if (
      this.tunnelState.kind === "stopped" ||
      this.identity === null ||
      !this.enabled
    ) {
      this.stopNetworkWatcher();

      return;
    }

    const intervalMs = this.desiredNetworkWatchIntervalMs();

    if (
      this.networkWatchTimer !== undefined &&
      this.networkWatchIntervalMs === intervalMs
    ) {
      return;
    }

    if (this.networkWatchTimer !== undefined) {
      clearInterval(this.networkWatchTimer);
      this.networkWatchTimer = undefined;
    }

    if (this.lastNetworkFingerprint === null) {
      this.lastNetworkFingerprint = this.readNetworkFingerprint();
    }

    const timer = setInterval(() => {
      this.checkNetworkChange();
    }, intervalMs);

    timer.unref?.();
    this.networkWatchTimer = timer;
    this.networkWatchIntervalMs = intervalMs;
  }

  private stopNetworkWatcher(): void {
    if (this.networkWatchTimer !== undefined) {
      clearInterval(this.networkWatchTimer);
      this.networkWatchTimer = undefined;
    }

    this.networkWatchIntervalMs = null;
    this.lastNetworkFingerprint = null;
  }

  private checkNetworkChange(): void {
    if (
      this.tunnelState.kind === "stopped" ||
      this.identity === null ||
      !this.enabled
    ) {
      return;
    }

    const next = this.readNetworkFingerprint();

    if (next === this.lastNetworkFingerprint) return;
    this.lastNetworkFingerprint = next;

    if (this.tunnelState.kind === "connected") {
      this.options.log.info(
        "network interface change detected; probing tunnel",
      );
      this.tunnelState.session.probeNow();

      return;
    }

    if (this.tunnelState.kind === "backoff") {
      clearTimeout(this.tunnelState.timer);
      this.backoff.reset();
      this.options.log.info(
        "network interface change detected; reconnecting immediately",
      );
      this.openTunnel();
      this.publish();
    }
  }

  private startShareActivation(): void {
    const epoch = ++this.shareActivationEpoch;
    void this.activateShares(epoch);
  }

  private isShareActivationCurrent(epoch: number): boolean {
    return (
      this.tunnelState.kind !== "stopped" && epoch === this.shareActivationEpoch
    );
  }

  private async activateShares(epoch: number): Promise<void> {
    try {
      await this.options.shares.load();

      if (!this.isShareActivationCurrent(epoch)) return;

      if (this.enabled) {
        await this.options.shares.declareMachineShares(() =>
          this.isShareActivationCurrent(epoch),
        );

        if (!this.isShareActivationCurrent(epoch)) return;
      }

      if (this.identity !== null) {
        await this.options.shares.list();

        if (!this.isShareActivationCurrent(epoch)) return;
      }

      this.publish();
    } catch (error) {
      this.options.log.warn(
        `shared-port activation failed; retrying: ${error instanceof Error ? error.message : String(error)}`,
      );

      if (
        this.identity !== null &&
        this.isShareActivationCurrent(epoch) &&
        this.shareRetryTimer === undefined
      ) {
        this.shareRetryTimer = setTimeout(() => {
          this.shareRetryTimer = undefined;
          this.startShareActivation();
        }, 5_000);
      }
    }
  }

  private resolveStreamOrigin(target: string | undefined): StreamOriginResult {
    if (target === undefined) {
      return {
        kind: "ok",
        resolved: {
          origin: this.options.getLoopbackBaseUrl().replace(/\/$/, ""),
          publicOrigin: this.identity
            ? new URL(this.identity.serverUrl).origin
            : this.options.getLoopbackBaseUrl(),
        },
      };
    }

    const port = Number(target);

    if (!Number.isInteger(port) || !this.options.shares.hasServerPort(port)) {
      return { kind: "unregistered" };
    }

    const identity = this.identity;

    if (identity === null) {
      return { kind: "unregistered" };
    }

    return {
      kind: "ok",
      resolved: {
        origin: shareLoopbackOrigin(port),
        publicOrigin: new URL(sharePublicUrl(identity, port)).origin,
        host: shareLoopbackHost(port),
      },
    };
  }

  private isCurrentDial(epoch: number): boolean {
    return this.tunnelState.kind !== "stopped" && epoch === this.dialEpoch;
  }

  private scheduleRetry(
    epoch: number,
    detail: string,
    stableMs: number,
    delayOverrideMs?: number,
  ): void {
    if (!this.isCurrentDial(epoch) || this.tunnelState.kind === "backoff") {
      return;
    }

    const previous = this.tunnelState;

    if (previous.kind === "connected") {
      previous.session.dispose();
    }

    this.remoteClients = 0;
    const backoffDelay = this.backoff.nextDelayAfterClose(stableMs);
    const delay = delayOverrideMs ?? backoffDelay;
    const nextRetryAt = Date.now() + delay;
    this.options.log.warn(`${detail}; reconnecting in ${delay}ms`);

    const timer = setTimeout(() => {
      if (!this.isCurrentDial(epoch) || this.tunnelState.kind !== "backoff") {
        return;
      }

      this.tunnelState = { kind: "reading-credential", epoch };
      this.publish();
      this.openTunnel();
    }, delay);

    this.tunnelState = { kind: "backoff", epoch, timer, nextRetryAt };
    this.publish();
  }

  private openTunnel(): void {
    const identity = this.identity;

    if (identity === null || !this.enabled) return;
    const epoch = ++this.dialEpoch;
    this.tunnelState = { kind: "reading-credential", epoch };
    void this.dialWithCredential(identity, epoch);
  }

  private async dialWithCredential(
    identity: ConnectIdentity,
    epoch: number,
  ): Promise<void> {
    let shared: SharedCredential | null;

    try {
      shared = await this.options.readCredential();
    } catch (error) {
      if (!this.isCurrentDial(epoch)) return;
      this.lastError = `can't read this Omnyo's server credential — ${
        error instanceof Error ? error.message : String(error)
      }`;
      this.scheduleRetry(epoch, this.lastError, 0);

      return;
    }

    if (!this.isCurrentDial(epoch)) return;

    if (shared === null) {
      this.tunnelState = { kind: "idle" };
      this.signedOut();

      return;
    }

    if (
      shared.serverId !== identity.serverId ||
      shared.baseUrl !== identity.baseUrl ||
      shared.serverUrl.replace(/\/$/u, "") !== identity.serverUrl
    ) {
      this.tunnelState = { kind: "idle" };
      this.lastError =
        "The account pairing changed before the tunnel opened; waiting for its current address";
      this.publish();

      return;
    }

    this.dial(identity, shared.credential, epoch);
  }

  private confirmRefused(credential: string): void {
    this.options.confirmRefusedCredential(credential).catch((error) => {
      this.options.log.warn(
        `couldn't ask Omnyo account to check the refused credential: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    });
  }

  private signedOut(): void {
    this.lastError =
      "this Omnyo isn't signed in to an Omnyo account — sign in to turn remote access back on";
    this.options.log.warn(this.lastError);
    this.publish();
  }

  private dial(
    identity: ConnectIdentity,
    credential: string,
    epoch: number,
  ): void {
    const tunnelUrl = tunnelDialUrl(identity.serverUrl);
    this.options.log.info(
      `tunnel connecting to ${tunnelUrl} (origin ${this.options.getLoopbackBaseUrl()})`,
    );
    const dialStartedAt = Date.now();

    const diagnostics: DialDiagnostics = {
      lookupMs: null,
      connectMs: null,
      tlsMs: null,
      upgradeMs: null,
      ray: null,
      colo: null,
    };

    let tunnel: NodeWebSocket;

    try {
      tunnel = new NodeWebSocket(tunnelUrl, {
        headers: { authorization: `Bearer ${credential}` },
        handshakeTimeout: TUNNEL_HANDSHAKE_TIMEOUT_MS,
        createConnection: tunnelUrl.startsWith("wss:")
          ? timedTlsConnection(dialStartedAt, diagnostics)
          : undefined,
      });
    } catch (error) {
      this.lastError = `cannot dial ${tunnelUrl}: ${
        error instanceof Error ? error.message : String(error)
      }`;
      this.scheduleRetry(epoch, this.lastError, 0);

      return;
    }

    let connectedAt = 0;

    let transportError: {
      message: string;
      code: string | number | null;
    } | null = null;

    let retryScheduled = false;

    const handshakeDeadline = setTimeout(() => {
      if (!isCurrent()) return;
      this.lastError = `can't reach ${connectApexHost(identity)} — handshake timed out`;
      retry(`${this.lastError} ${JSON.stringify(diagnostics)}`);
      tunnel.terminate();
    }, TUNNEL_HANDSHAKE_TIMEOUT_MS);

    handshakeDeadline.unref?.();

    this.tunnelState = { kind: "dialing", epoch, tunnel, handshakeDeadline };

    const isCurrent = () =>
      !retryScheduled &&
      this.isCurrentDial(epoch) &&
      (this.tunnelState.kind === "dialing" ||
        this.tunnelState.kind === "connected") &&
      this.tunnelState.tunnel === tunnel;

    const retry = (detail: string, delayOverrideMs?: number): void => {
      if (!isCurrent()) return;
      retryScheduled = true;
      clearTimeout(handshakeDeadline);

      if (this.lastError === null) {
        this.lastError = `can't reach ${connectApexHost(identity)} — connection closed`;
      }

      this.scheduleRetry(
        epoch,
        detail,
        connectedAt ? Date.now() - connectedAt : 0,
        delayOverrideMs,
      );
    };

    tunnel.on("upgrade", (response: IncomingMessage) => {
      diagnostics.upgradeMs = Date.now() - dialStartedAt;
      const ray = response.headers["cf-ray"];

      if (typeof ray === "string") {
        diagnostics.ray = ray;
        diagnostics.colo = ray.split("-").at(-1) ?? null;
      }
    });
    tunnel.on("open", () => {
      if (!isCurrent()) return;
      clearTimeout(handshakeDeadline);
      connectedAt = Date.now();
      this.lastError = null;
      this.options.log.info(`tunnel connected ${JSON.stringify(diagnostics)}`);

      const session = new TunnelSession({
        tunnel,
        log: this.options.log,
        resolveOrigin: (target) => this.resolveStreamOrigin(target),
        ...(this.options.tunnelProofToken === undefined
          ? {}
          : { tunnelProofToken: this.options.tunnelProofToken }),
        onRemoteClientsChange: (count) => {
          this.remoteClients = count;
          this.publish();
        },
        onActivity: (at) => {
          this.lastRemoteActivityAt = at;
        },
      });

      this.tunnelState = { kind: "connected", epoch, tunnel, session };
      this.syncNetworkWatcher();
      session.start();
      this.publish();
    });
    tunnel.on("unexpected-response", (_req, res) => {
      if (!isCurrent()) return;
      res.resume();
      const statusCode = res.statusCode ?? 0;
      const refused = statusCode === 401 || statusCode === 403;
      this.lastError = refused
        ? `the gate refused this Omnyo's server credential (HTTP ${statusCode})`
        : `tunnel rejected: HTTP ${statusCode}`;

      if (refused) this.confirmRefused(credential);
      retry(this.lastError);
      tunnel.terminate();
    });
    tunnel.on("error", (e: Error) => {
      if (!isCurrent()) return;
      const code = "code" in e ? e.code : null;
      transportError = {
        message: e.message,
        code:
          typeof code === "string" || typeof code === "number" ? code : null,
      };
      this.lastError = humanizeTransportError(e, connectApexHost(identity));
    });
    tunnel.on("close", (code: number, reason: Buffer) => {
      if (!isCurrent()) return;

      const now = Date.now();

      const activeSession =
        this.tunnelState.kind === "connected" ? this.tunnelState.session : null;

      const lastHeartbeatAckAt = activeSession?.lastHeartbeatAckAt ?? null;

      const detail = `tunnel closed (code ${code}${reason.length > 0 ? `, ${reason.toString()}` : ""}) ${JSON.stringify(
        {
          transportError,
          connectedDurationMs: connectedAt
            ? Math.max(0, now - connectedAt)
            : null,
          lastHeartbeatAckAgeMs:
            lastHeartbeatAckAt === null
              ? null
              : Math.max(0, now - lastHeartbeatAckAt),
          colo: diagnostics.colo,
          ray: diagnostics.ray,
          traffic: activeSession?.snapshot(now) ?? null,
        },
      )}`;

      if (
        code === TUNNEL_CLEAN_CLOSE_CODE &&
        reason.toString() === TUNNEL_REPLACED_CLOSE_REASON
      ) {
        this.lastError =
          "another Omnyo connected with this server's identity and took over Omnyo connect";
        retry(`${detail}; ${this.lastError}`, TUNNEL_REPLACED_RETRY_MS);

        return;
      }

      retry(detail);
    });
  }
}

interface DialDiagnostics {
  lookupMs: number | null;
  connectMs: number | null;
  tlsMs: number | null;
  upgradeMs: number | null;
  ray: string | null;
  colo: string | null;
}

function timedTlsConnection(
  startedAt: number,
  diagnostics: DialDiagnostics,
): typeof createConnection {
  const connect = (options: ConnectionOptions): TLSSocket => {
    const host = options.host ?? "";

    const socket = tlsConnect({
      ...options,
      path: undefined,
      servername:
        options.servername === undefined
          ? isIP(host)
            ? ""
            : host
          : options.servername,
    });

    socket.once("lookup", () => {
      diagnostics.lookupMs = Date.now() - startedAt;
    });
    socket.once("connect", () => {
      diagnostics.connectMs = Date.now() - startedAt;
    });
    socket.once("secureConnect", () => {
      diagnostics.tlsMs = Date.now() - startedAt;
    });

    return socket;
  };

  return connect as typeof createConnection;
}

function connectApexHost(identity: ConnectIdentity): string {
  try {
    return new URL(identity.baseUrl).host;
  } catch {
    try {
      return new URL(deriveConnectBaseUrl(identity.serverUrl)).host;
    } catch {
      return "omnyo.link";
    }
  }
}

function tunnelDialUrl(serverUrl: string): string {
  const url = new URL(`${serverUrl.replace(/^http/u, "ws")}/__tunnel`);
  url.searchParams.set(TUNNEL_PROTOCOL_QUERY_PARAM, String(PROTOCOL_VERSION));

  return url.toString();
}
