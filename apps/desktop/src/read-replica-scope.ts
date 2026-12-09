import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  computeBootServerIdentity,
  readAppRuntimeFile,
} from "@omnyo/config/app-runtime-file";
import { isLoopbackServerUrl } from "@omnyo/config/local-auth";
import { isProcessRunning } from "@omnyo/config/verified-process-stop";
import { HOST_ID_FILE_NAME } from "@omnyo/host-daemon-contract";
import { z } from "zod";
import {
  listAccountServers,
  type ConnectCredential,
} from "@omnyo/connect-client";
import {
  bootResponseSchema,
  sidebarReadPrincipalSchema,
} from "@omnyo/server-contract";
import {
  omnyoDesktopReadReplicaScopeSchema,
  type OmnyoDesktopReadReplicaScope,
} from "@omnyo/desktop-contract";

export interface ReadReplicaEnrollment {
  generation: number;
  credential: object;
  serverOrigin: string;
}

export function createReadReplicaScopeOwner(args: {
  current(): ReadReplicaEnrollment | null;
  verify(enrollment: ReadReplicaEnrollment): Promise<unknown>;
  changed(revoked?: boolean): void;
}) {
  let cached: {
    enrollment: ReadReplicaEnrollment;
    scope: OmnyoDesktopReadReplicaScope;
  } | null = null;

  let revision = 0;
  let pending: Promise<OmnyoDesktopReadReplicaScope | null> | null = null;

  function same(
    a: ReadReplicaEnrollment,
    b: ReadReplicaEnrollment | null,
  ): boolean {
    return (
      b !== null &&
      a.generation === b.generation &&
      a.credential === b.credential &&
      a.serverOrigin === b.serverOrigin
    );
  }

  function clear(revoked = false): void {
    revision += 1;
    cached = null;
    pending = null;
    args.changed(revoked);
  }

  return {
    clear,
    async get(): Promise<OmnyoDesktopReadReplicaScope | null> {
      const enrollment = args.current();

      if (cached !== null && !same(cached.enrollment, enrollment)) clear();

      if (enrollment === null) return null;

      if (cached !== null) return cached.scope;

      if (pending !== null) return pending;
      const started = revision;

      const work = (async () => {
        try {
          const result = omnyoDesktopReadReplicaScopeSchema.safeParse(
            await args.verify(enrollment),
          );

          if (
            !result.success ||
            result.data.serverOrigin !== enrollment.serverOrigin ||
            revision !== started ||
            !same(enrollment, args.current())
          )
            return null;
          cached = { enrollment, scope: result.data };
          args.changed();

          return result.data;
        } catch {
          return null;
        }
      })();

      pending = work;

      try {
        return await work;
      } finally {
        if (pending === work) pending = null;
      }
    },
  };
}

export async function verifyReadReplicaEnrollment(args: {
  credential: ConnectCredential;
  serverOrigin: string;
  target: { kind: "connect"; handle: string };
  onDenied?: () => void;
  fetchImpl: typeof fetch;
}): Promise<OmnyoDesktopReadReplicaScope | null> {
  const { credential, serverOrigin, target, fetchImpl } = args;

  const enrolled = await listAccountServers(credential, fetchImpl);

  if (
    !enrolled.servers.some(
      (server) =>
        server.handle === target.handle &&
        new URL(server.url).origin === serverOrigin,
    )
  ) {
    args.onDenied?.();

    return null;
  }

  const response = await fetchImpl(
    new URL("/api/v1/boot?parts=systemVersion", serverOrigin),
    { redirect: "error", signal: AbortSignal.timeout(5000) },
  );

  if (!response.ok) return null;
  const boot = bootResponseSchema.parse(await response.json());

  return { serverOrigin, serverIdentity: boot.serverIdentity };
}

export async function verifyLocalReadReplicaOwnership(args: {
  onDenied?: () => void;
  serverOrigin: string;
  fetchImpl: typeof fetch;
}): Promise<OmnyoDesktopReadReplicaScope | null> {
  const [identity, catalog] = await Promise.all([
    args.fetchImpl(
      new URL("/api/v1/boot?parts=systemVersion", args.serverOrigin),
      { redirect: "error", signal: AbortSignal.timeout(5000) },
    ),
    args.fetchImpl(new URL("/api/v1/sidebar-bootstrap", args.serverOrigin), {
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    }),
  ]);

  if (!identity.ok || !catalog.ok) return null;

  const parsed = z
    .object({ readPrincipal: sidebarReadPrincipalSchema.optional() })
    .parse(await catalog.json());

  let role = parsed.readPrincipal?.role;

  if (parsed.readPrincipal === undefined) {
    const legacy = await args.fetchImpl(
      new URL("/api/v1/team/me", args.serverOrigin),
      { redirect: "error", signal: AbortSignal.timeout(5000) },
    );

    if (!legacy.ok) return null;
    role = z
      .object({ role: z.enum(["owner", "admin", "member"]) })
      .parse(await legacy.json()).role;
  }

  if (role !== "owner") {
    args.onDenied?.();

    return null;
  }

  const boot = bootResponseSchema.parse(await identity.json());

  return {
    serverOrigin: args.serverOrigin,
    serverIdentity: boot.serverIdentity,
  };
}

/** An independently running coordinator can be selected as a custom loopback URL. */
export async function verifyRegisteredLocalReadReplica(args: {
  onDenied?: () => void;
  dataDir: string;
  targetUrl: string;
  fetchImpl: typeof fetch;
}): Promise<OmnyoDesktopReadReplicaScope | null> {
  if (!isLoopbackServerUrl(args.targetUrl)) return null;

  try {
    const target = new URL(args.targetUrl);

    if (target.href !== target.origin + "/") return null;
    const runtime = await readAppRuntimeFile(args.dataDir);

    if (
      !runtime ||
      !isProcessRunning(runtime.pid) ||
      new URL(runtime.serverUrl).href !== target.href
    )
      return null;

    const host = (
      await readFile(join(args.dataDir, HOST_ID_FILE_NAME), "utf8")
    ).trim();

    if (!host) return null;

    const scope = await verifyLocalReadReplicaOwnership({
      serverOrigin: target.origin,
      fetchImpl: args.fetchImpl,
      ...(args.onDenied ? { onDenied: args.onDenied } : {}),
    });

    if (
      scope &&
      scope.serverIdentity !== computeBootServerIdentity(args.dataDir, host)
    ) {
      args.onDenied?.();

      return null;
    }

    return scope;
  } catch {
    return null;
  }
}
