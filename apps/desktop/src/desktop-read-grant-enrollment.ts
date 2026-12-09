import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { readAppRuntimeFile } from "@omnyo/config/app-runtime-file";
import { isProcessRunning } from "@omnyo/config/verified-process-stop";
import {
  isLoopbackServerUrl,
  LOCAL_AUTH_TOKEN_HEADER,
} from "@omnyo/config/local-auth";
import { HOST_ID_FILE_NAME } from "@omnyo/host-daemon-contract";
import type { ConnectCredential } from "@omnyo/connect-client";
import {
  fetchNativeReadGrant,
  type NativeReadGrantResult,
} from "@omnyo/server-contract/native-read-grant";
import type { ServerTargetStore } from "./server-target.js";
import {
  buildDesktopLocalFetch,
  readDesktopLocalAuthHeaders,
} from "./local-server-auth.js";
import {
  verifyLocalReadReplicaOwnership,
  verifyReadReplicaEnrollment,
  verifyRegisteredLocalReadReplica,
} from "./read-replica-scope.js";

export interface DesktopReadGrantContext {
  target: ReturnType<ServerTargetStore["getTarget"]>;
  origin: string;
  dataDir: string | null;
  credential: ConnectCredential | null;
  connectUnavailable: boolean;
}

export async function desktopReadGrantBinding(
  context: DesktopReadGrantContext,
): Promise<string | null> {
  const { target, origin, dataDir, credential } = context;
  let parts: string[];

  if (target.kind === "connect") {
    if (!credential || context.connectUnavailable) return null;
    parts = [target.server.handle, credential.serverUrl, credential.credential];
  } else {
    if (!dataDir || !isLoopbackServerUrl(origin)) return null;

    if (target.kind === "custom") {
      const runtime = await readAppRuntimeFile(dataDir);

      if (
        new URL(target.url).href !== origin + "/" ||
        !runtime ||
        !isProcessRunning(runtime.pid) ||
        new URL(runtime.serverUrl).href !== origin + "/"
      )
        return null;
    }

    const token = readDesktopLocalAuthHeaders({ dataDir, serverUrl: origin })[
      LOCAL_AUTH_TOKEN_HEADER
    ];

    if (!token) return null;

    const host = (
      await readFile(join(dataDir, HOST_ID_FILE_NAME), "utf8")
    ).trim();

    if (!host) return null;
    parts = [dataDir, host, token];
  }

  return createHash("sha256")
    .update(
      JSON.stringify(["omnyo-native-grant-v1", target.kind, origin, ...parts]),
    )
    .digest("hex");
}

export async function issueDesktopReadGrant(
  context: DesktopReadGrantContext,
  sessionFetch: typeof fetch,
): Promise<NativeReadGrantResult> {
  const { origin: serverOrigin, target, dataDir, credential } = context;
  let denied = false;

  const onDenied = () => {
    denied = true;
  };

  const authorizedFetch =
    target.kind === "builtin"
      ? buildDesktopLocalFetch({
          dataDir,
          serverUrl: serverOrigin,
          fetchImpl: sessionFetch,
        })
      : sessionFetch;

  const fetchImpl: typeof fetch = async (input, init) => {
    const response = await authorizedFetch(input, init);

    if (response.status === 401 || response.status === 403) onDenied();

    return response;
  };

  try {
    let scope;

    if (target.kind === "custom" && dataDir) {
      scope = await verifyRegisteredLocalReadReplica({
        dataDir,
        targetUrl: target.url,
        fetchImpl,
        onDenied,
      });
    } else if (target.kind === "builtin") {
      scope = await verifyLocalReadReplicaOwnership({
        serverOrigin,
        fetchImpl,
        onDenied,
      });
    } else if (
      target.kind === "connect" &&
      credential &&
      !context.connectUnavailable
    ) {
      scope = await verifyReadReplicaEnrollment({
        credential,
        target: { kind: "connect", handle: target.server.handle },
        serverOrigin,
        fetchImpl,
        onDenied,
      });
    } else return { kind: "revoked" };

    if (!scope) return { kind: denied ? "revoked" : "unavailable" };

    return fetchNativeReadGrant({
      ...scope,
      fetchImpl,
      requireOwner: target.kind !== "connect",
    });
  } catch {
    return { kind: denied ? "revoked" : "unavailable" };
  }
}
