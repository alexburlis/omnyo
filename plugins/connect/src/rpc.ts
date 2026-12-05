import { z } from "zod";
import {
  defineRpcContract,
  experimental_guardRpcHandlers,
  type ExperimentalPluginRpcHandlersWithContext,
} from "@omnyo/plugin-sdk";
import {
  ConnectListError,
  type DesktopSession,
  type ListAccountServersResult,
} from "@omnyo/connect-client";
import type { ConnectTunnel } from "./tunnel.js";
import type { ConnectStatus, ShareListing } from "./types.js";
import { MachineCodeError, type MachineCode } from "./machine-code.js";
import type { ShareHostResolver } from "./hosts.js";
import { pairedDevicesSchema, type HostedConnectApi } from "./hosted.js";

const portInputSchema = z
  .object({
    port: z.number().int().min(1).max(65535),
    hostId: z.string().min(1).optional(),
  })
  .strict();

const revokeMachineInputSchema = z.object({ machineId: z.string().min(1) });

const shareListingSchema: z.ZodType<ShareListing> = z
  .object({
    hostId: z.string(),
    hostName: z.string(),
    port: z.number().int(),
    createdAt: z.number(),
    url: z.string(),
    unavailableReason: z.string().optional(),
  })
  .strict();

const connectStatusSchema: z.ZodType<ConnectStatus> = z
  .object({
    state: z.enum(["disconnected", "pairing", "connected", "reconnecting"]),
    paired: z.boolean(),
    enabled: z.boolean(),
    handle: z.string().nullable(),
    url: z.string().nullable(),
    dashboardUrl: z.string(),
    lastError: z.string().nullable(),
    nextRetryAt: z.number().nullable(),
    since: z.number(),
    remoteClients: z.number().int(),
    lastRemoteActivityAt: z.number().nullable(),
    shares: z.array(shareListingSchema),
  })
  .strict();

const listAccountServersResultSchema: z.ZodType<ListAccountServersResult> = z
  .object({
    servers: z.array(
      z
        .object({
          handle: z.string(),
          name: z.string(),
          live: z.boolean(),
          role: z.enum(["owner", "admin", "member"]).optional(),
          url: z.string(),
        })
        .strict(),
    ),
    selfHandle: z.string(),
  })
  .strict();

const desktopSessionSchema: z.ZodType<DesktopSession> = z
  .object({
    cookie: z
      .object({
        domain: z.string(),
        expiresAt: z.number().int(),
        name: z.string(),
        value: z.string(),
      })
      .strict(),
  })
  .strict();

const machineCodeSchema: z.ZodType<MachineCode> = z
  .object({
    code: z.string(),
    expiresAt: z.number(),
    serverUrl: z.string(),
  })
  .strict();

export const connectRpcContract = defineRpcContract({
  status: { input: z.null(), output: connectStatusSchema },
  pairingStatus: {
    input: z.null(),
    output: z
      .object({
        paired: z.boolean(),
        state: z.enum(["disconnected", "pairing", "connected", "reconnecting"]),
      })
      .strict(),
  },
  setRemoteAccess: {
    input: z.object({ enabled: z.boolean() }).strict(),
    output: connectStatusSchema,
  },
  expose: { input: portInputSchema, output: shareListingSchema },
  unexpose: {
    input: portInputSchema,
    output: z
      .object({
        removed: z.boolean(),
        hostId: z.string(),
        hostName: z.string(),
        port: z.number().int(),
      })
      .strict(),
  },
  unexposeAll: {
    input: z.object({ hostId: z.string().min(1) }).strict(),
    output: z.object({ removed: z.number().int().nonnegative() }).strict(),
  },
  listShares: { input: z.null(), output: z.array(shareListingSchema) },
  listPairedDevices: { input: z.null(), output: pairedDevicesSchema },
  listAccountServers: {
    input: z.null(),
    output: listAccountServersResultSchema,
  },
  createDesktopSession: { input: z.null(), output: desktopSessionSchema },
  createMachineCode: { input: z.null(), output: machineCodeSchema },
  revokeMachine: {
    input: revokeMachineInputSchema,
    output: z.object({ ok: z.literal(true) }).strict(),
  },
  teamRelay: {
    input: z
      .object({
        method: z.enum(["GET", "POST"]),
        path: z.string().regex(/^\/api\/connect\/team\//u),
        body: z.unknown().optional(),
      })
      .strict(),
    output: z
      .object({
        status: z.number().int(),
        body: z.unknown(),
      })
      .strict(),
  },
});

type ConnectRpcHandlers = ExperimentalPluginRpcHandlersWithContext<
  typeof connectRpcContract
>;

async function rethrowErrorCode<T>(
  operation: () => Promise<T>,
  isCoded: (error: unknown) => error is { code: string },
): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (isCoded(error)) throw new Error(error.code);
    throw error;
  }
}

export interface RemoteAccessSwitch {
  set(enabled: boolean): Promise<ConnectStatus>;
}

function assertClientCaller(caller: { kind: string }, method: string): void {
  if (caller.kind !== "client") {
    throw new Error(`connect/${method} can only be called by a client`);
  }
}

export function createRpcHandlers(args: {
  tunnel: ConnectTunnel;
  hosted: HostedConnectApi;
  hostResolver: ShareHostResolver;
  remoteAccess: RemoteAccessSwitch;
}): ConnectRpcHandlers {
  const { tunnel, hosted, hostResolver, remoteAccess } = args;

  const identity = () => {
    const current = tunnel.getIdentity();

    if (current === null) {
      throw new ConnectListError(
        "not_paired",
        "this Omnyo isn't signed in to an Omnyo account — run `omnyo account login`",
      );
    }

    return current;
  };

  return experimental_guardRpcHandlers<typeof connectRpcContract>(
    {
      async status() {
        return tunnel.refreshStatus();
      },
      async pairingStatus() {
        const current = tunnel.status();

        return { paired: current.paired, state: current.state };
      },
      async setRemoteAccess(args) {
        return remoteAccess.set(args.enabled);
      },
      async expose(args) {
        const host =
          args.hostId === undefined
            ? await hostResolver.serverHost()
            : await hostResolver.byId(args.hostId);

        return tunnel.expose(args.port, host);
      },
      async unexpose(args) {
        return tunnel.unexpose(
          args.port,
          args.hostId ?? (await hostResolver.serverHostId()),
        );
      },
      async unexposeAll(args) {
        return tunnel.unexposeAll(args.hostId);
      },
      async listShares() {
        return tunnel.listShares();
      },
      async listAccountServers() {
        return rethrowErrorCode(
          () => hosted.listAccountServers(identity()),
          (error) => error instanceof ConnectListError,
        );
      },
      async listPairedDevices() {
        return rethrowErrorCode(
          () => {
            identity();

            return hosted.listPairedDevices();
          },
          (error) => error instanceof ConnectListError,
        );
      },
      async createDesktopSession() {
        return rethrowErrorCode(
          () => {
            identity();

            return hosted.createDesktopSession();
          },
          (error) => error instanceof ConnectListError,
        );
      },
      async createMachineCode() {
        return rethrowErrorCode(
          () => {
            if (tunnel.getIdentity() === null) {
              throw new MachineCodeError("not_paired");
            }

            return hosted.createMachineCode(AbortSignal.timeout(10_000));
          },
          (error) => error instanceof MachineCodeError,
        );
      },
      async revokeMachine(args) {
        if (tunnel.getIdentity() === null) throw new Error("not_paired");
        await hosted.revokeMachine(args.machineId);

        return { ok: true };
      },
      async teamRelay(args) {
        return rethrowErrorCode(
          () => hosted.teamRelay(args),
          (error) => error instanceof ConnectListError,
        );
      },
    },
    (method, context) => {
      if (
        (method === "teamRelay" || method === "pairingStatus") &&
        context.experimental_caller.kind === "plugin" &&
        context.experimental_caller.pluginId === "__omnyo_core_team__"
      ) {
        return;
      }

      assertClientCaller(context.experimental_caller, method);

      if (
        context.experimental_callerUser != null &&
        context.experimental_callerUser.role !== "owner"
      ) {
        throw new Error(`connect/${method} requires owner privileges`);
      }
    },
  );
}
