import { constants } from "node:fs";
import { open, readdir } from "node:fs/promises";
import { join } from "node:path";
import { WebSocket } from "ws";
import { z } from "zod";
import {
  DESKTOP_BROWSER_BROKER_DESCRIPTOR_FILE,
  desktopBrowserBrokerDescriptorSchema,
  desktopBrowserBrokerCommandRequestSchema,
  desktopBrowserBrokerResultSchemas,
} from "@omnyo/host-daemon-contract";
import type { DesktopBrowserBroker } from "./desktop-browser-broker.js";

export function isTrustedBrokerDescriptorFile(args: {
  isFile: boolean;
  mode: number;
  ownerUid: number;
  platform: NodeJS.Platform;
  processUid: number | undefined;
  size: number;
}): boolean {
  if (!args.isFile || args.size > 16384) {
    return false;
  }

  if (args.platform === "win32") {
    return true;
  }

  return (
    (args.mode & 0o077) === 0 &&
    (args.processUid === undefined || args.ownerUid === args.processUid)
  );
}

async function readBrokerDescriptor(dataDir: string) {
  const file = await open(
    join(dataDir, DESKTOP_BROWSER_BROKER_DESCRIPTOR_FILE),
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0),
  );

  try {
    const stat = await file.stat();

    if (
      !isTrustedBrokerDescriptorFile({
        isFile: stat.isFile(),
        mode: stat.mode,
        ownerUid: stat.uid,
        platform: process.platform,
        processUid: process.getuid?.(),
        size: stat.size,
      })
    )
      throw new Error("Invalid desktop broker descriptor permissions");

    return desktopBrowserBrokerDescriptorSchema.parse(
      JSON.parse(await file.readFile("utf8")),
    );
  } finally {
    await file.close();
  }
}

const SERVER_IDENTITY_MISS_MS = 60_000;

const MAX_MACHINE_BROKER_DIRS = 32;

const serverHealthSchema = z.object({
  launchId: z.string().min(1).optional(),
});

type BrokerFetch = (input: string, init?: RequestInit) => Promise<Response>;

export async function readServerLaunchId(
  origin: string,
  options?: {
    credentials?: "include" | "omit";
    fetchImpl?: BrokerFetch;
  },
): Promise<string | null> {
  const fetchImpl = options?.fetchImpl ?? fetch;

  const response = await fetchImpl(new URL("/health", origin).toString(), {
    credentials: options?.credentials ?? "omit",
    redirect: "error",
    signal: AbortSignal.timeout(3000),
  });

  if (response.status >= 500)
    throw new Error(`Server health returned ${response.status}`);

  if (!response.ok) return null;

  let body: unknown;

  try {
    body = await response.json();
  } catch {
    return null;
  }

  const parsed = serverHealthSchema.safeParse(body);

  return parsed.success ? (parsed.data.launchId ?? null) : null;
}

type BrokerDescriptor = Awaited<ReturnType<typeof readBrokerDescriptor>>;

type BrokerServerIdentity =
  | { descriptor: BrokerDescriptor; known: true; launchId: string | null }
  | { descriptor: BrokerDescriptor; known: false };

async function listMachineBrokerDirs(homeDir: string): Promise<string[]> {
  const roots = [
    join(homeDir, ".omnyo-machines"),
    join(homeDir, ".bb-machines"),
  ];

  const listings = await Promise.all(
    roots.map(async (root) => {
      const entries = await readdir(root, { withFileTypes: true }).catch(
        () => [],
      );

      return entries
        .filter((entry) => entry.isDirectory())
        .slice(0, MAX_MACHINE_BROKER_DIRS)
        .map((entry) => join(root, entry.name));
    }),
  );

  return listings.flat();
}

export async function readServerBrokerDescriptor(args: {
  dataDir: string;
  homeDir: string;
  serverOrigin: string;
  readLaunchId(origin: string): Promise<string | null>;
  readBrokerLaunchId?: (origin: string) => Promise<string | null>;
  differentServers: Map<string, number>;
}) {
  const serverHost = new URL(args.serverOrigin).host.replace(
    /[^a-zA-Z0-9.-]/gu,
    "-",
  );

  const extraDirs = await listMachineBrokerDirs(args.homeDir);

  const dataDirs = new Set([
    args.dataDir,
    join(args.homeDir, ".omnyo"),
    join(args.homeDir, ".omnyo-machines", serverHost),
    join(args.homeDir, ".bb-machines", serverHost),
    ...extraDirs,
  ]);

  const seenDescriptors = new Set<string>();

  const descriptors = (
    await Promise.allSettled([...dataDirs].map(readBrokerDescriptor))
  ).flatMap((result) => {
    if (result.status !== "fulfilled") return [];

    const descriptorKey = JSON.stringify([
      result.value.hostId,
      result.value.serverUrl,
      result.value.url,
    ]);

    if (seenDescriptors.has(descriptorKey)) return [];
    seenDescriptors.add(descriptorKey);

    return [result.value];
  });

  const sameOrigin = descriptors.find(
    (descriptor) => new URL(descriptor.serverUrl).origin === args.serverOrigin,
  );

  if (sameOrigin) return sameOrigin;

  const now = Date.now();

  const identityKey = (descriptor: BrokerDescriptor) =>
    JSON.stringify([args.serverOrigin, descriptor.serverUrl, descriptor.url]);

  const candidates = descriptors.filter(
    (descriptor) =>
      (args.differentServers.get(identityKey(descriptor)) ?? 0) <= now,
  );

  if (candidates.length > 0) {
    const selectedLaunchId = await args.readLaunchId(args.serverOrigin);

    if (selectedLaunchId === null) {
      throw new Error("Selected server did not report a launch identity");
    }

    const readBrokerLaunchId = args.readBrokerLaunchId ?? args.readLaunchId;

    const identities = await Promise.all(
      candidates.map((descriptor): Promise<BrokerServerIdentity> =>
        readBrokerLaunchId(new URL(descriptor.serverUrl).origin).then(
          (launchId) => ({ descriptor, known: true, launchId }),
          () => ({ descriptor, known: false }),
        ),
      ),
    );

    for (const identity of identities) {
      if (!identity.known) continue;

      if (identity.launchId === selectedLaunchId) return identity.descriptor;

      args.differentServers.set(
        identityKey(identity.descriptor),
        now + SERVER_IDENTITY_MISS_MS,
      );
    }
  }

  throw new Error("No desktop broker found for the selected server");
}

export function createDesktopBrowserBrokerClient(args: {
  broker: DesktopBrowserBroker;
  dataDir: string;
  homeDir: string;
  getServerUrl(): string;
  fetchSelectedServer?: BrokerFetch;
  fetchBrokerServer?: BrokerFetch;
  logInfo?: (message: string) => void;
  logWarning?: (message: string) => void;
}) {
  type BrokerClientState =
    | { kind: "idle"; generation: number }
    | { kind: "connecting"; generation: number }
    | { kind: "connected"; generation: number; socket: WebSocket }
    | {
        kind: "retry-scheduled";
        generation: number;
        timer: ReturnType<typeof setTimeout>;
      }
    | { kind: "stopped"; generation: number };

  let clientState: BrokerClientState = { kind: "idle", generation: 0 };
  let registryServerOrigin: string | null = null;
  let lastError: string | null = null;
  const differentServers = new Map<string, number>();

  function noteWarning(error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);

    if (message === lastError) return;
    lastError = message;
    args.logWarning?.(
      `[desktop] browser broker connection deferred: ${message}`,
    );
  }

  function currentState(): BrokerClientState {
    return clientState;
  }

  function resetToIdle(): void {
    if (clientState.kind === "retry-scheduled") {
      clearTimeout(clientState.timer);
    } else if (clientState.kind === "connected") {
      clientState.socket.terminate();
    }

    args.broker.setHostId(null);

    if (clientState.kind !== "stopped") {
      clientState = { kind: "idle", generation: clientState.generation + 1 };
    }
  }

  function schedule(): void {
    if (clientState.kind !== "idle") return;
    const scheduledGeneration = clientState.generation;

    const timer = setTimeout(() => {
      if (
        clientState.kind !== "retry-scheduled" ||
        clientState.generation !== scheduledGeneration
      )
        return;
      clientState = { kind: "idle", generation: scheduledGeneration };
      void connect();
    }, 2000);

    timer.unref();
    clientState = {
      kind: "retry-scheduled",
      generation: scheduledGeneration,
      timer,
    };
  }

  async function connect(): Promise<void> {
    if (clientState.kind !== "idle") return;
    const currentGeneration = clientState.generation;
    clientState = { kind: "connecting", generation: currentGeneration };

    try {
      const serverUrl = args.getServerUrl();
      const serverOrigin = new URL(serverUrl).origin;

      if (
        registryServerOrigin !== null &&
        registryServerOrigin !== serverOrigin
      )
        args.broker.resetServer();
      registryServerOrigin = serverOrigin;

      const descriptor = await readServerBrokerDescriptor({
        dataDir: args.dataDir,
        homeDir: args.homeDir,
        serverOrigin,
        readLaunchId: (origin) =>
          readServerLaunchId(origin, {
            credentials: "include",
            fetchImpl: args.fetchSelectedServer,
          }),
        readBrokerLaunchId: (origin) =>
          readServerLaunchId(origin, {
            credentials: "omit",
            fetchImpl: args.fetchBrokerServer,
          }),
        differentServers,
      });

      const afterRead = currentState();

      if (
        afterRead.kind !== "connecting" ||
        afterRead.generation !== currentGeneration
      )
        return;

      if (new URL(args.getServerUrl()).origin !== serverOrigin) {
        clientState = { kind: "idle", generation: currentGeneration };
        schedule();

        return;
      }

      const connection = new WebSocket(descriptor.url, {
        headers: { authorization: `Bearer ${descriptor.token}` },
        maxPayload: 1024 * 1024,
        handshakeTimeout: 5000,
      });

      clientState = {
        kind: "connected",
        generation: currentGeneration,
        socket: connection,
      };

      const sendRegistration = () => {
        if (connection.readyState !== WebSocket.OPEN) return;
        connection.send(
          JSON.stringify({
            type: "register",
            hostId: descriptor.hostId,
            serverUrl: descriptor.serverUrl,
            instances: args.broker.listInstances(),
          }),
        );
      };

      const offInstances = args.broker.subscribeInstances(sendRegistration);

      const offChanged = args.broker.subscribe((event) => {
        if (connection.readyState === WebSocket.OPEN)
          connection.send(JSON.stringify(event));
      });

      let requests = Promise.resolve();
      let pending = 0;
      connection.on("open", () => {
        const current = currentState();

        if (
          current.kind !== "connected" ||
          current.generation !== currentGeneration ||
          current.socket !== connection ||
          new URL(args.getServerUrl()).origin !== serverOrigin
        ) {
          connection.terminate();

          return;
        }

        sendRegistration();
        lastError = null;
        args.logInfo?.(
          `[desktop] connected browser broker for ${descriptor.hostId} (${serverOrigin})`,
        );
        args.broker.setHostId(descriptor.hostId);
      });
      connection.on("message", (data, binary) => {
        let request;

        try {
          if (binary) throw new Error("Expected a JSON broker request");
          request = desktopBrowserBrokerCommandRequestSchema.parse(
            JSON.parse(data.toString()),
          );
        } catch {
          connection.terminate();

          return;
        }

        if (++pending > 64) {
          connection.terminate();

          return;
        }

        const parsed = request;
        requests = requests.then(async () => {
          if (connection.readyState !== WebSocket.OPEN) return;

          try {
            const result = desktopBrowserBrokerResultSchemas[
              parsed.command.type
            ].parse(await args.broker.execute(parsed.command));

            if (connection.readyState === WebSocket.OPEN)
              connection.send(
                JSON.stringify({
                  type: "result",
                  requestId: parsed.requestId,
                  result,
                }),
              );
          } catch (error) {
            if (connection.readyState === WebSocket.OPEN)
              connection.send(
                JSON.stringify({
                  type: "error",
                  requestId: parsed.requestId,
                  message:
                    error instanceof Error
                      ? error.message.slice(0, 8192)
                      : "Desktop browser operation failed",
                }),
              );
          } finally {
            pending -= 1;
          }
        });
      });
      connection.on("error", (error) => {
        noteWarning(error);
        connection.terminate();
      });
      connection.on("close", () => {
        offInstances();
        offChanged();

        const current = currentState();

        if (current.kind !== "connected" || current.socket !== connection)
          return;
        clientState = { kind: "idle", generation: current.generation };
        args.broker.setHostId(null);
        schedule();
      });
    } catch (error) {
      noteWarning(error);
      const current = currentState();

      if (
        current.kind === "connecting" &&
        current.generation === currentGeneration
      ) {
        clientState = { kind: "idle", generation: currentGeneration };
        schedule();
      }
    }
  }

  void connect();

  return {
    reconnect() {
      if (clientState.kind === "stopped") return;
      differentServers.clear();
      lastError = null;
      resetToIdle();
      void connect();
    },
    retryIfDisconnected() {
      if (clientState.kind === "stopped") return;

      if (clientState.kind === "retry-scheduled") {
        clearTimeout(clientState.timer);
        clientState = { kind: "idle", generation: clientState.generation };
        void connect();

        return;
      }

      if (clientState.kind === "idle") {
        void connect();
      }
    },
    stop() {
      if (clientState.kind === "retry-scheduled") {
        clearTimeout(clientState.timer);
      } else if (clientState.kind === "connected") {
        clientState.socket.terminate();
      }

      args.broker.setHostId(null);
      clientState = {
        kind: "stopped",
        generation: clientState.generation + 1,
      };
    },
  };
}
