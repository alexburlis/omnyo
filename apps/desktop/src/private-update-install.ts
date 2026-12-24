import { execFile, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, open, rename, rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { readDesktopLocalAuthHeaders } from "./local-server-auth.js";
import {
  maintenanceStatusSchema,
  maintenanceAcquireResultSchema,
  maintenanceReleaseResultSchema,
  type AcquireUpdateHold,
  type ReleaseHold,
} from "@omnyo/server-contract";

export type PrivateUpdateInstallErrorCode =
  | "desktop_update_busy"
  | "desktop_update_recovery_required"
  | "desktop_update_runtime_uncertain"
  | "desktop_update_artifact_invalid"
  | "desktop_update_native_stage_failed"
  | "desktop_update_no_candidate"
  | "desktop_update_maintenance_failed";

export class PrivateUpdateInstallError extends Error {
  readonly code: PrivateUpdateInstallErrorCode;
  readonly runningThreads: number | undefined;

  constructor(
    code: PrivateUpdateInstallErrorCode,
    message: string,
    options?: { cause?: unknown; runningThreads?: number },
  ) {
    super(
      message,
      options?.cause === undefined ? undefined : { cause: options.cause },
    );
    this.name = "PrivateUpdateInstallError";
    this.code = code;
    this.runningThreads = options?.runningThreads;
  }
}

export const privateUpdateArtifactSchema = z
  .object({
    version: z.string(),
    runtimeVersion: z.string(),
    protocolVersion: z.number().int().positive(),
    appId: z.string(),
    teamId: z.string(),
    sha512: z.string(),
    runtimeSha256: z.string().regex(/^[a-f0-9]{64}$/),
    desktopSha256: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    executableSha256: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
  })
  .strict();

export type PrivateUpdateArtifact = z.infer<typeof privateUpdateArtifactSchema>;

export type PrivateDesktopUpdateRuntime =
  | { kind: "owned"; child: ChildProcess; dataDir: string; serverUrl: string }
  | { kind: "remote-only" | "attached" | "unknown" };

export function resolvePrivateDesktopUpdateRuntime(args: {
  targetKind: "builtin" | "connect" | "custom" | undefined;
  currentRuntime: {
    ownership: "spawned" | "attached";
    child: ChildProcess | null;
    serverUrl: string;
  } | null;
  builtinDataDir: string | null;
}): PrivateDesktopUpdateRuntime {
  if (args.currentRuntime === null) {
    return args.targetKind !== "builtin"
      ? { kind: "remote-only" }
      : { kind: "unknown" };
  }

  if (args.currentRuntime.ownership !== "spawned") {
    return args.targetKind !== "builtin"
      ? { kind: "remote-only" }
      : { kind: "attached" };
  }

  if (args.currentRuntime.child === null || args.builtinDataDir === null) {
    return { kind: "unknown" };
  }

  return {
    kind: "owned",
    child: args.currentRuntime.child,
    dataDir: args.builtinDataDir,
    serverUrl: args.currentRuntime.serverUrl,
  };
}

const journalSchema = z
  .object({
    schema: z.literal(1),
    id: z.string().uuid(),
    ownerId: z.string().uuid(),
    phase: z.enum([
      "prepared",
      "held",
      "native-started",
      "native-ready",
      "handoff",
      "released",
    ]),
    serverHostId: z.string().nullable(),
    runtimeId: z.string().nullable(),
    artifact: privateUpdateArtifactSchema,
  })
  .strict();

type Journal = z.infer<typeof journalSchema>;

interface InstallerArgs {
  journalPath: string;
  currentVersion(): string;
  protocolVersion: number;
  runtime(): PrivateDesktopUpdateRuntime;
  inspectArtifact(): Promise<PrivateUpdateArtifact>;
  inspectInstalledArtifact(): Promise<PrivateUpdateArtifact>;
  stageNativeUpdate(): Promise<void>;
  finishQuit(): Promise<void>;
  quitAndInstall(): void;
}

const execute = promisify(execFile);

function readJournal(path: string): Journal | null {
  try {
    const bytes = readFileSync(path);

    if (bytes.length > 16384) throw new Error();

    return journalSchema.parse(JSON.parse(bytes.toString("utf8")));
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return null;
    throw new Error("Private update handoff journal is invalid");
  }
}

async function persist(path: string, journal: Journal): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = path + "." + randomUUID();

  try {
    const file = await open(temporary, "wx", 0o600);

    try {
      await file.writeFile(JSON.stringify(journal));
      await file.sync();
    } finally {
      await file.close();
    }

    await rename(temporary, path);

    if (process.platform === "win32") return;
    const directory = await open(dirname(path), "r");

    try {
      await directory.sync();
    } finally {
      await directory.close();
    }
  } finally {
    await rm(temporary, { force: true });
  }
}

async function processParent(pid: number): Promise<number> {
  if (process.platform === "win32") {
    if (!Number.isSafeInteger(pid) || pid <= 0)
      throw new Error("Private update process ownership is uncertain");

    const result = await execute(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `$p = Get-CimInstance Win32_Process -Filter 'ProcessId = ${pid}'; if ($null -eq $p) { exit 1 }; Write-Output $p.ParentProcessId`,
      ],
      { timeout: 5000, maxBuffer: 1024, windowsHide: true },
    );

    const parent = Number(result.stdout.trim());

    if (!Number.isSafeInteger(parent) || parent <= 0)
      throw new Error("Private update process ownership is uncertain");

    return parent;
  }

  const result = await execute(
    "/bin/ps",
    ["-p", String(pid), "-o", "pid=,ppid="],
    { timeout: 5000, maxBuffer: 1024 },
  );

  const fields = result.stdout.trim().split(/\s+/).map(Number);

  if (
    fields.length !== 2 ||
    fields[0] !== pid ||
    !Number.isSafeInteger(fields[1])
  )
    throw new Error("Private update process ownership is uncertain");

  return fields[1] ?? -1;
}

function localBase(
  runtime: Extract<PrivateDesktopUpdateRuntime, { kind: "owned" }>,
): URL {
  const url = new URL(runtime.serverUrl);

  if (
    url.protocol !== "http:" ||
    !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/"
  )
    throw new Error("Private update local server ownership is uncertain");

  return url;
}

const maintenanceErrorBodySchema = z
  .object({
    code: z.string(),
    message: z.string().optional(),
    details: z
      .object({
        runningThreads: z.number().int().nonnegative().optional(),
      })
      .optional(),
  })
  .passthrough();

async function request<T>(
  runtime: Extract<PrivateDesktopUpdateRuntime, { kind: "owned" }>,
  suffix: string,
  schema: z.ZodType<T>,
  body?: AcquireUpdateHold | ReleaseHold,
): Promise<T> {
  const url = new URL(
    "/api/v1/server/maintenance" + suffix,
    localBase(runtime),
  );

  try {
    const serverUrl = localBase(runtime);

    const headers: Record<string, string> = {
      ...readDesktopLocalAuthHeaders({
        dataDir: runtime.dataDir,
        serverUrl: serverUrl.href,
      }),
      ...(body ? { "Content-Type": "application/json" } : {}),
    };

    const response = await fetch(url, {
      method: body ? "POST" : "GET",
      redirect: "error",
      headers,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(
        body && "force" in body && body.force ? 35_000 : 5_000,
      ),
    });

    if (response.body === null) throw new Error();
    const chunks: Uint8Array[] = [];
    let size = 0;
    const reader = response.body.getReader();

    try {
      while (true) {
        const result = await reader.read();

        if (result.done) break;
        size += result.value.byteLength;

        if (size > 131072) throw new Error();
        chunks.push(result.value);
      }
    } finally {
      await reader.cancel();
    }

    const parsedBody = JSON.parse(Buffer.concat(chunks).toString("utf8"));

    if (!response.ok) {
      const errorBody = maintenanceErrorBodySchema.safeParse(parsedBody);

      if (errorBody.success && errorBody.data.code === "maintenance_busy") {
        throw new PrivateUpdateInstallError(
          "desktop_update_busy",
          errorBody.data.message ?? "Chats or local work are still active.",
          { runningThreads: errorBody.data.details?.runningThreads },
        );
      }

      throw new Error();
    }

    return schema.parse(parsedBody);
  } catch (error) {
    if (error instanceof PrivateUpdateInstallError) {
      throw error;
    }

    throw new PrivateUpdateInstallError(
      "desktop_update_maintenance_failed",
      "Private update maintenance request failed; the runtime remains running",
      { cause: error },
    );
  }
}

export async function verifyOwnedRuntimeProcessAncestry(args: {
  desktopPid: number;
  childPid: number;
  serverPid: number;
  serverParentPid: number;
  allowSupervisedBridgeChild: boolean;
  lookupParent?: (pid: number) => Promise<number>;
}): Promise<boolean> {
  const lookupParent = args.lookupParent ?? processParent;

  if ((await lookupParent(args.childPid)) !== args.desktopPid) {
    return false;
  }

  const actualServerParent = await lookupParent(args.serverPid);

  if (actualServerParent !== args.serverParentPid) {
    return false;
  }

  if (actualServerParent === args.childPid) {
    return true;
  }

  if (!args.allowSupervisedBridgeChild) {
    return false;
  }

  return (await lookupParent(actualServerParent)) === args.childPid;
}

async function ownedStatus(
  runtime: Extract<PrivateDesktopUpdateRuntime, { kind: "owned" }>,
) {
  const status = await request(runtime, "", maintenanceStatusSchema);
  const pid = runtime.child.pid;

  if (
    pid === undefined ||
    runtime.child.exitCode !== null ||
    runtime.child.signalCode !== null ||
    !(await verifyOwnedRuntimeProcessAncestry({
      desktopPid: process.pid,
      childPid: pid,
      serverPid: status.runtime.processId,
      serverParentPid: status.runtime.parentProcessId,
      allowSupervisedBridgeChild:
        process.platform === "linux" && Boolean(process.env.APPIMAGE?.trim()),
    })) ||
    resolve(status.runtime.dataDir) !== resolve(runtime.dataDir) ||
    status.runtime.serverHostId === null ||
    status.runtime.launchId === null
  )
    throw new Error("Private update process ownership is uncertain");

  return status;
}

export function createPrivateDesktopUpdateInstaller(args: InstallerArgs) {
  let journal = readJournal(args.journalPath);

  type OperationState =
    | { kind: "idle" }
    | {
        kind: "running";
        operation: "install" | "recover";
        promise: Promise<void>;
      };

  let operationState: OperationState = { kind: "idle" };

  async function save(phase: Journal["phase"]) {
    if (journal === null) throw new Error("Private update handoff is missing");
    const next = { ...journal, phase };
    await persist(args.journalPath, next);
    journal = next;
  }

  async function install(options?: { force?: boolean }) {
    const force = options?.force === true;

    if (journal?.phase === "prepared") await recover();

    if (
      force &&
      journal !== null &&
      journal.phase !== "released" &&
      journal.serverHostId === null &&
      args.currentVersion() !== journal.artifact.runtimeVersion
    ) {
      await save("released");
    }

    if (journal !== null && journal.phase !== "released")
      throw new PrivateUpdateInstallError(
        "desktop_update_recovery_required",
        "Private update handoff requires recovery",
      );

    const artifact = privateUpdateArtifactSchema.parse(
      await args.inspectArtifact(),
    );

    if (artifact.protocolVersion < args.protocolVersion)
      throw new PrivateUpdateInstallError(
        "desktop_update_artifact_invalid",
        "Private update artifact is invalid",
      );
    const runtime = args.runtime();

    if (runtime.kind !== "owned" && runtime.kind !== "remote-only")
      throw new PrivateUpdateInstallError(
        "desktop_update_runtime_uncertain",
        "Private update runtime ownership is uncertain",
      );
    const status = runtime.kind === "owned" ? await ownedStatus(runtime) : null;

    if (status?.hold !== null && status !== null)
      throw new PrivateUpdateInstallError(
        "desktop_update_busy",
        "Private update admission is already held",
      );
    journal = {
      schema: 1,
      id: randomUUID(),
      ownerId: randomUUID(),
      phase: "prepared",
      serverHostId: status?.runtime.serverHostId ?? null,
      runtimeId: status?.runtime.runtimeId ?? null,
      artifact,
    };
    await persist(args.journalPath, journal);

    if (runtime.kind === "owned" && status !== null) {
      const serverHostId = status.runtime.serverHostId;

      if (serverHostId === null)
        throw new PrivateUpdateInstallError(
          "desktop_update_runtime_uncertain",
          "Private update server identity is unavailable",
        );

      const acquired = await request(
        runtime,
        "/acquire",
        maintenanceAcquireResultSchema,
        {
          id: journal.id,
          ownerId: journal.ownerId,
          expectedRuntimeId: status.runtime.runtimeId,
          expectedServerHostId: serverHostId,
          expectedDataDir: runtime.dataDir,
          ...(force ? { force: true } : {}),
        },
      );

      if (
        !acquired.acquired ||
        acquired.hold.id !== journal.id ||
        acquired.hold.ownerId !== journal.ownerId ||
        acquired.hold.phase !== "held" ||
        acquired.hold.kind !== "desktop-update" ||
        acquired.hold.serverHostId !== journal.serverHostId ||
        acquired.runtime.runtimeId !== status.runtime.runtimeId ||
        acquired.runtime.processId !== status.runtime.processId ||
        acquired.runtime.parentProcessId !== status.runtime.parentProcessId ||
        resolve(acquired.runtime.dataDir) !== resolve(runtime.dataDir)
      )
        throw new PrivateUpdateInstallError(
          "desktop_update_maintenance_failed",
          "Private update hold acquisition is uncertain",
        );
      await save("held");
    }

    await save("native-started");

    try {
      await args.stageNativeUpdate();
    } catch (error) {
      if (runtime.kind === "remote-only") {
        await save("released");
      }

      throw new PrivateUpdateInstallError(
        "desktop_update_native_stage_failed",
        error instanceof Error && error.message.length > 0
          ? error.message
          : "Private native update acceptance failed",
        { cause: error },
      );
    }

    await save("native-ready");

    if (runtime.kind === "owned") {
      const current = args.runtime();

      if (
        current.kind !== "owned" ||
        current.child !== runtime.child ||
        current.dataDir !== runtime.dataDir ||
        current.serverUrl !== runtime.serverUrl
      )
        throw new Error("Private update runtime changed before shutdown");
      const final = await ownedStatus(runtime);

      if (
        final.runtime.runtimeId !== journal.runtimeId ||
        final.hold?.id !== journal.id ||
        final.hold.ownerId !== journal.ownerId ||
        final.hold.phase !== "held"
      )
        throw new Error("Private update hold changed before shutdown");
    } else if (args.runtime().kind !== "remote-only")
      throw new Error("Private update runtime changed before shutdown");
    await save("handoff");
    await args.finishQuit();
    args.quitAndInstall();
  }

  async function recover() {
    if (journal === null || journal.phase === "released") return;
    const runtime = args.runtime();
    const nativeCommitted = !["prepared", "held"].includes(journal.phase);

    if (nativeCommitted) {
      let mismatch = false;

      try {
        const installed = privateUpdateArtifactSchema.parse(
          await args.inspectInstalledArtifact(),
        );

        mismatch =
          args.currentVersion() !== journal.artifact.runtimeVersion ||
          args.protocolVersion !== journal.artifact.protocolVersion ||
          installed.version !== journal.artifact.version ||
          installed.runtimeVersion !== journal.artifact.runtimeVersion ||
          installed.protocolVersion !== journal.artifact.protocolVersion ||
          installed.runtimeSha256 !== journal.artifact.runtimeSha256 ||
          installed.desktopSha256 !== journal.artifact.desktopSha256 ||
          installed.executableSha256 !== journal.artifact.executableSha256 ||
          installed.appId !== journal.artifact.appId ||
          installed.teamId !== journal.artifact.teamId;
      } catch (error) {
        if (journal.serverHostId !== null) throw error;
        mismatch = true;
      }

      if (mismatch) {
        if (journal.serverHostId === null) {
          await save("released");

          return;
        }

        throw new Error(
          "Private update replacement identity does not match the handoff",
        );
      }
    }

    if (journal.serverHostId !== null) {
      if (runtime.kind !== "owned")
        throw new Error("Private update replacement runtime is not owned");
      const status = await ownedStatus(runtime);

      if (
        status.runtime.serverHostId !== journal.serverHostId ||
        (nativeCommitted &&
          (status.runtime.appVersion !== journal.artifact.runtimeVersion ||
            status.runtime.protocolVersion !==
              journal.artifact.protocolVersion))
      )
        throw new Error("Private update replacement runtime is incompatible");

      if (status.hold !== null) {
        if (
          status.hold.id !== journal.id ||
          status.hold.ownerId !== journal.ownerId ||
          status.hold.kind !== "desktop-update" ||
          status.hold.serverHostId !== journal.serverHostId
        )
          throw new Error(
            "Private update replacement hold owner does not match",
          );
      }

      if (status.hold === null && !nativeCommitted) {
        const acquired = await request(
          runtime,
          "/acquire",
          maintenanceAcquireResultSchema,
          {
            id: journal.id,
            ownerId: journal.ownerId,
            expectedRuntimeId: status.runtime.runtimeId,
            expectedServerHostId: journal.serverHostId,
            expectedDataDir: runtime.dataDir,
          },
        );

        if (
          acquired.hold.id !== journal.id ||
          acquired.hold.ownerId !== journal.ownerId ||
          acquired.hold.serverHostId !== journal.serverHostId ||
          acquired.hold.kind !== "desktop-update" ||
          acquired.hold.phase !== "held" ||
          acquired.runtime.runtimeId !== status.runtime.runtimeId ||
          acquired.runtime.processId !== status.runtime.processId ||
          acquired.runtime.parentProcessId !== status.runtime.parentProcessId ||
          resolve(acquired.runtime.dataDir) !== resolve(runtime.dataDir)
        )
          throw new Error("Private update acquisition recovery is uncertain");
        await save("held");
      }

      {
        const released = await request(
          runtime,
          "/release",
          maintenanceReleaseResultSchema,
          {
            id: journal.id,
            ownerId: journal.ownerId,
            expectedServerHostId: journal.serverHostId,
          },
        );

        if (!released.released || released.id !== journal.id)
          throw new Error("Private update hold release is uncertain");
      }
    } else if (runtime.kind !== "remote-only")
      throw new Error("Private update remote-only ownership changed");
    await save("released");
  }

  function runOperation(
    kind: "install" | "recover",
    options?: { force?: boolean },
  ): Promise<void> {
    if (operationState.kind === "running") {
      return operationState.operation === kind
        ? operationState.promise
        : operationState.promise.then(() => runOperation(kind, options));
    }

    const promise = kind === "install" ? install(options) : recover();
    operationState = { kind: "running", operation: kind, promise };
    void promise
      .finally(() => {
        if (
          operationState.kind === "running" &&
          operationState.promise === promise
        ) {
          operationState = { kind: "idle" };
        }
      })
      .catch(() => {});

    return promise;
  }

  return {
    install: (options?: { force?: boolean }) =>
      runOperation("install", options),
    isInstalling(): boolean {
      return (
        operationState.kind === "running" &&
        operationState.operation === "install"
      );
    },
    recover: () => runOperation("recover"),
    canQuitOrdinarily(): boolean {
      return (
        operationState.kind === "idle" &&
        (journal === null ||
          journal.serverHostId === null ||
          ["prepared", "held", "released"].includes(journal.phase))
      );
    },
  };
}
