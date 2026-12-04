import { omnyoDesktopLocalDaemonStatusPortSchema } from "@omnyo/desktop-contract";
import {
  DEFAULT_HOST_DAEMON_LOCAL_BIND_HOST,
  statusResponseSchema,
  type StatusResponse,
} from "@omnyo/host-daemon-contract";
import { ipcMain } from "electron";
import {
  assertTrustedApplicationIpcSender,
  type TrustedApplicationIpcSenderOptions,
} from "./desktop-ipc-sender.js";
import { OMNYO_DESKTOP_GET_LOCAL_DAEMON_STATUS_CHANNEL } from "./desktop-local-daemon-ipc.js";

const DEFAULT_LOCAL_DAEMON_STATUS_TIMEOUT_MS = 2_000;

interface FetchLocalDaemonStatusOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

interface RegisterDesktopLocalDaemonStatusIpcDeps
  extends FetchLocalDaemonStatusOptions {
  fetchStatus?: (port: unknown) => Promise<StatusResponse | null>;
  ipc?: Pick<typeof ipcMain, "handle">;
}

export async function fetchLocalDaemonStatusFromMain(
  rawPort: unknown,
  options?: FetchLocalDaemonStatusOptions,
): Promise<StatusResponse | null> {
  const parsedPort = omnyoDesktopLocalDaemonStatusPortSchema.safeParse(rawPort);

  if (!parsedPort.success) {
    return null;
  }

  const fetchImpl = options?.fetchImpl ?? fetch;
  const timeoutMs = options?.timeoutMs ?? DEFAULT_LOCAL_DAEMON_STATUS_TIMEOUT_MS;

  try {
    const response = await fetchImpl(
      `http://${DEFAULT_HOST_DAEMON_LOCAL_BIND_HOST}:${parsedPort.data}/status`,
      {
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
      },
    );

    if (!response.ok) {
      return null;
    }

    const parsedStatus = statusResponseSchema.safeParse(await response.json());

    return parsedStatus.success ? parsedStatus.data : null;
  } catch {
    return null;
  }
}

export function registerDesktopLocalDaemonStatusIpc(
  options: TrustedApplicationIpcSenderOptions,
  deps?: RegisterDesktopLocalDaemonStatusIpcDeps,
): void {
  const ipc = deps?.ipc ?? ipcMain;

  const fetchStatus =
    deps?.fetchStatus ??
    ((port: unknown) => fetchLocalDaemonStatusFromMain(port, deps));

  ipc.handle(
    OMNYO_DESKTOP_GET_LOCAL_DAEMON_STATUS_CHANNEL,
    async (event, rawPort: unknown) => {
      assertTrustedApplicationIpcSender(event, {
        ...options,
        frameErrorMessage: "Local daemon status is limited to Omnyo windows",
        originErrorMessage: "Local daemon status is limited to Omnyo windows",
      });

      return fetchStatus(rawPort);
    },
  );
}
