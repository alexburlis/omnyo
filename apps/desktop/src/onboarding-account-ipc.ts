import { spawn } from "node:child_process";
import { mkdir, open, readFile, stat } from "node:fs/promises";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import {
  accountServersResponseSchema,
  deriveConnectBaseUrl,
  isAllowedBaseUrl,
  resolveDefaultBaseUrl,
  serverUrlForHandle,
} from "@omnyo/connect-client";
import type {
  OmnyoDesktopAccountDiscoveryResult,
  OmnyoDesktopConnectResult,
  OmnyoDesktopConnectServer,
  OmnyoDesktopLinkWorkerResult,
  OmnyoDesktopServerMode,
} from "@omnyo/desktop-contract";
import { APP_SURFACE_DESKTOP } from "@omnyo/config/app-surface";
import { z } from "zod";
import { CONNECT_ACCOUNT_SESSION_COOKIE } from "./connect-account-cookie.js";
import type { ConnectDesktopSessionResult } from "./connect-desktop-session.js";
import { MACHINE_SERVICE_INSTALL_LOG_FILE_NAME } from "./moved-machine-service.js";
import type { ServerTargetStore } from "./server-target.js";

export const OMNYO_DESKTOP_ONBOARDING_ACCOUNT_DISCOVER_CHANNEL =
  "omnyo:onboarding-account:discover";

export const OMNYO_DESKTOP_ONBOARDING_ACCOUNT_CONNECT_CONTROLLER_CHANNEL =
  "omnyo:onboarding-account:connect-controller";

export const OMNYO_DESKTOP_ONBOARDING_ACCOUNT_CONNECT_WORKER_CHANNEL =
  "omnyo:onboarding-account:connect-worker";

export const OMNYO_DESKTOP_ONBOARDING_ACCOUNT_SERVER_MODE_CHANNEL =
  "omnyo:onboarding-account:server-mode";

const INSTALLER_FAILURE_LINE_PATTERN = /^\s*✗\s+(.+?)\s*$/u;

const createHostResponseSchema = z.object({
  id: z.string().min(1),
});

const enrollmentCommandResponseSchema = z
  .object({
    command: z.string().min(1),
    windowsCommand: z.string().min(1).optional(),
    shortCommand: z
      .object({
        pageUrl: z.string().min(1).optional(),
        command: z.string().min(1).optional(),
        windowsCommand: z.string().min(1).optional(),
      })
      .optional(),
  })
  .nullable();

interface CookieLike {
  name: string;
  value: string;
}

export interface OnboardingAccountDeps {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  builtinDataDir: string;
  fetchImpl: typeof fetch;
  getCookies(filter: { name?: string; url: string }): Promise<CookieLike[]>;
  promptAccountSignIn(accountBaseUrl: string): Promise<boolean>;
  authenticateConnectTarget(
    serverUrl: string,
    handle: string,
  ): Promise<ConnectDesktopSessionResult>;
  getServerTargetStore(): ServerTargetStore | null;
  applyServerTarget(signIn: "automatic" | "account"): Promise<void>;
  stopOwnedRuntime(): Promise<void>;
  isLocalRuntimeRunning(): boolean;
  waitForShellPath(): Promise<void>;
  runInstallerScript?(args: {
    script: string;
    logPath: string;
    env: NodeJS.ProcessEnv;
    platform: NodeJS.Platform;
  }): Promise<{ ok: true } | { ok: false; error: string }>;
  machineHostname?: () => string;
  sleep?: (ms: number) => Promise<void>;
  pollTimeoutMs?: number;
}

export function isAllowedConnectServer(
  server: OmnyoDesktopConnectServer,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  try {
    const parsed = new URL(server.url);
    const base = deriveConnectBaseUrl(parsed.origin);

    if (!isAllowedBaseUrl(base, env)) {
      return false;
    }

    const expected = new URL(serverUrlForHandle(base, server.handle));

    return parsed.origin === expected.origin;
  } catch {
    return false;
  }
}

function extractEnrollmentHeader(command: string): string | null {
  const match = /X-Omnyo-Enrollment:\s*([^\s'"]+)/u.exec(command);

  return match?.[1] ?? null;
}

function buildCookieHeader(cookies: readonly CookieLike[]): string {
  return cookies.map((cookie) => `${cookie.name}=${cookie.value}`).join("; ");
}

async function fileSize(path: string): Promise<number> {
  try {
    return (await stat(path)).size;
  } catch {
    return 0;
  }
}

async function readLastInstallerFailure(
  logPath: string,
  offset: number,
  fallback: string,
): Promise<string> {
  try {
    const output = (await readFile(logPath)).subarray(offset).toString("utf8");

    const failures = output
      .split(/\r?\n/u)
      .map((line) => INSTALLER_FAILURE_LINE_PATTERN.exec(line)?.[1])
      .filter((line): line is string => line !== undefined);

    return failures.at(-1) ?? fallback;
  } catch {
    return fallback;
  }
}

async function defaultRunInstallerScript(args: {
  script: string;
  logPath: string;
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  await mkdir(dirname(args.logPath), { recursive: true });
  const offset = await fileSize(args.logPath);
  const log = await open(args.logPath, "a");
  const cleanEnv = { ...args.env };
  delete cleanEnv.ELECTRON_RUN_AS_NODE;

  const command = args.platform === "win32" ? "powershell.exe" : "/bin/sh";

  const argv =
    args.platform === "win32"
      ? ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", "-"]
      : ["-s"];

  let code: number | null = null;
  let signal: NodeJS.Signals | null = null;
  let spawnError: Error | null = null;

  try {
    const child = spawn(command, argv, {
      env: cleanEnv,
      stdio: ["pipe", log.fd, log.fd],
    });

    const exitPromise = new Promise<void>((resolve) => {
      child.once("error", (error) => {
        spawnError = error;
        resolve();
      });
      child.once("exit", (exitCode, exitSignal) => {
        code = exitCode;
        signal = exitSignal;
        resolve();
      });
    });

    if (child.stdin) {
      child.stdin.write(args.script);
      child.stdin.end();
    }

    await exitPromise;
  } finally {
    await log.close();
  }

  const startError = spawnError as Error | null;

  if (startError === null && code === 0) {
    return { ok: true };
  }

  const fallback =
    startError !== null
      ? `The machine installer could not start: ${startError.message}.`
      : signal !== null
        ? `The machine installer stopped with ${signal}.`
        : `The machine installer exited with code ${String(code)}.`;

  return {
    ok: false,
    error: await readLastInstallerFailure(args.logPath, offset, fallback),
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createOnboardingAccountController(deps: OnboardingAccountDeps) {
  const env = deps.env ?? process.env;
  const platform = deps.platform ?? process.platform;

  const sleep =
    deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));

  const runInstaller = deps.runInstallerScript ?? defaultRunInstallerScript;
  const getHostname = deps.machineHostname ?? hostname;
  const pollTimeoutMs = deps.pollTimeoutMs ?? 10_000;

  async function fetchServersWithAccountCookie(
    baseUrl: string,
  ): Promise<
    | { kind: "ok"; servers: OmnyoDesktopConnectServer[] }
    | { kind: "unauthorized" }
    | { kind: "error"; error: string }
  > {
    const cookies = await deps.getCookies({
      name: CONNECT_ACCOUNT_SESSION_COOKIE,
      url: baseUrl,
    });

    const cookie = cookies.find(
      (entry) => entry.name === CONNECT_ACCOUNT_SESSION_COOKIE,
    );

    if (!cookie) {
      return { kind: "unauthorized" };
    }

    let response: Response;

    try {
      response = await deps.fetchImpl(`${baseUrl}/api/connect/servers`, {
        method: "GET",
        headers: {
          accept: "application/json",
          cookie: `${cookie.name}=${cookie.value}`,
        },
        redirect: "error",
      });
    } catch (error) {
      return { kind: "error", error: errorMessage(error) };
    }

    if (response.status === 401 || response.status === 403) {
      return { kind: "unauthorized" };
    }

    if (!response.ok) {
      return {
        kind: "error",
        error: `Could not list Omnyo Connect servers (HTTP ${response.status}).`,
      };
    }

    let body: unknown;

    try {
      body = await response.json();
    } catch {
      return {
        kind: "error",
        error: "Invalid response from Omnyo Connect server list.",
      };
    }

    const parsed = accountServersResponseSchema.safeParse(body);

    if (!parsed.success) {
      return {
        kind: "error",
        error: "Omnyo Connect server list did not match the expected format.",
      };
    }

    return {
      kind: "ok",
      servers: parsed.data.servers.map((server) => ({
        handle: server.handle,
        name: server.name,
        url: serverUrlForHandle(baseUrl, server.handle),
        live: server.live,
        ...(server.role ? { role: server.role } : {}),
      })),
    };
  }

  async function signInAndDiscoverServers(): Promise<OmnyoDesktopAccountDiscoveryResult> {
    const baseUrl = resolveDefaultBaseUrl(env);
    let result = await fetchServersWithAccountCookie(baseUrl);

    if (result.kind === "unauthorized") {
      const signedIn = await deps.promptAccountSignIn(baseUrl);

      if (!signedIn) {
        return { signedIn: false, cancelled: true, servers: [] };
      }

      result = await fetchServersWithAccountCookie(baseUrl);
    }

    if (result.kind === "ok") {
      return { signedIn: true, servers: result.servers };
    }

    if (result.kind === "unauthorized") {
      return {
        signedIn: false,
        servers: [],
        error: "GitHub sign-in session could not be verified.",
      };
    }

    return {
      signedIn: false,
      servers: [],
      error: result.error,
    };
  }

  async function connectControllerOnly(
    server: OmnyoDesktopConnectServer,
  ): Promise<OmnyoDesktopConnectResult> {
    if (!isAllowedConnectServer(server, env)) {
      return {
        ok: false,
        error: "Server URL is not a valid Omnyo Connect URL.",
      };
    }

    const store = deps.getServerTargetStore();

    if (store === null) {
      return { ok: false, error: "Server target store is unavailable." };
    }

    try {
      await store.setConnectServer({
        handle: server.handle,
        name: server.name,
        url: server.url,
      });
      await store.setTarget("connect");
      await deps.applyServerTarget("account");

      return { ok: true };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  }

  async function connectAndLinkWorker(
    server: OmnyoDesktopConnectServer,
  ): Promise<OmnyoDesktopLinkWorkerResult> {
    if (!isAllowedConnectServer(server, env)) {
      return {
        ok: false,
        error: "Server URL is not a valid Omnyo Connect URL.",
      };
    }

    const store = deps.getServerTargetStore();

    if (store === null) {
      return { ok: false, error: "Server target store is unavailable." };
    }

    const serverOrigin = new URL(server.url).origin;

    const authResult = await deps.authenticateConnectTarget(
      serverOrigin,
      server.handle,
    );

    if (!authResult.ok) {
      return {
        ok: false,
        error: `Could not authenticate with ${server.name}: ${authResult.detail}`,
      };
    }

    const sessionCookies = await deps.getCookies({ url: serverOrigin });

    if (sessionCookies.length === 0) {
      return {
        ok: false,
        error: `Could not read session cookie for ${server.name}.`,
      };
    }

    const headers: Record<string, string> = {
      accept: "application/json",
      "content-type": "application/json",
      cookie: buildCookieHeader(sessionCookies),
      origin: serverOrigin,
      "x-omnyo-app-surface": APP_SURFACE_DESKTOP,
    };

    let hostId: string;

    try {
      const createResponse = await deps.fetchImpl(
        `${serverOrigin}/api/v1/hosts`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            machineProviderId: "manual",
            inputs: null,
          }),
          redirect: "error",
        },
      );

      if (!createResponse.ok) {
        return {
          ok: false,
          error: `Could not register this machine on ${server.name} (HTTP ${createResponse.status}).`,
        };
      }

      const parsedHost = createHostResponseSchema.safeParse(
        await createResponse.json(),
      );

      if (!parsedHost.success) {
        return {
          ok: false,
          error: `Unexpected machine registration response from ${server.name}.`,
        };
      }

      hostId = parsedHost.data.id;
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }

    const deadline = Date.now() + pollTimeoutMs;
    let enrollment: z.infer<typeof enrollmentCommandResponseSchema> = null;

    while (Date.now() < deadline) {
      try {
        const pollResponse = await deps.fetchImpl(
          `${serverOrigin}/api/v1/hosts/${encodeURIComponent(hostId)}/enrollment-command`,
          {
            method: "GET",
            headers,
            redirect: "error",
          },
        );

        if (pollResponse.ok) {
          const parsed = enrollmentCommandResponseSchema.safeParse(
            await pollResponse.json(),
          );

          if (parsed.success && parsed.data !== null) {
            enrollment = parsed.data;
            break;
          }
        }
      } catch {}

      await sleep(250);
    }

    if (enrollment === null) {
      return {
        ok: false,
        error: `Timed out waiting for enrollment command from ${server.name}.`,
      };
    }

    let script: string;

    try {
      if (platform === "win32") {
        const pageUrl = enrollment.shortCommand?.pageUrl;

        if (!pageUrl) {
          return {
            ok: false,
            error: `Server ${server.name} did not provide a Windows enrollment link.`,
          };
        }

        const psUrl = pageUrl.endsWith(".ps1") ? pageUrl : `${pageUrl}.ps1`;

        const scriptResponse = await deps.fetchImpl(psUrl, {
          method: "GET",
          headers: { accept: "text/plain" },
          redirect: "error",
        });

        if (!scriptResponse.ok) {
          return {
            ok: false,
            error: `Could not download Windows machine installer (HTTP ${scriptResponse.status}).`,
          };
        }

        script = await scriptResponse.text();
      } else {
        const pageUrl = enrollment.shortCommand?.pageUrl;
        let scriptResponse: Response;

        if (pageUrl) {
          const parsedPageUrl = new URL(pageUrl);

          if (parsedPageUrl.origin !== serverOrigin) {
            return {
              ok: false,
              error:
                "Enrollment installer URL did not match the selected server.",
            };
          }

          scriptResponse = await deps.fetchImpl(parsedPageUrl.href, {
            method: "GET",
            headers: { accept: "text/plain" },
            redirect: "error",
          });
        } else {
          const credential = extractEnrollmentHeader(enrollment.command);

          if (!credential) {
            return {
              ok: false,
              error: `Server ${server.name} returned an unsupported enrollment command.`,
            };
          }

          scriptResponse = await deps.fetchImpl(`${serverOrigin}/install.sh`, {
            method: "GET",
            headers: {
              accept: "text/plain",
              "x-omnyo-enrollment": credential,
            },
            redirect: "error",
          });
        }

        if (!scriptResponse.ok) {
          return {
            ok: false,
            error: `Could not download machine installer (HTTP ${scriptResponse.status}).`,
          };
        }

        script = await scriptResponse.text();
      }
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }

    await deps.waitForShellPath();

    const logPath = join(
      deps.builtinDataDir,
      "logs",
      MACHINE_SERVICE_INSTALL_LOG_FILE_NAME,
    );

    const installResult = await runInstaller({
      script,
      logPath,
      env,
      platform,
    });

    if (!installResult.ok) {
      return { ok: false, error: installResult.error };
    }

    await deps.stopOwnedRuntime();
    await store.setConnectServer({
      handle: server.handle,
      name: server.name,
      url: serverOrigin,
    });
    await store.setTarget("connect");
    await deps.applyServerTarget("account");

    return {
      ok: true,
      hostId,
      hostName: getHostname(),
    };
  }

  function getServerMode(): OmnyoDesktopServerMode {
    const store = deps.getServerTargetStore();
    const target = store?.getTarget() ?? { kind: "builtin" as const };
    const localRuntimeRunning = deps.isLocalRuntimeRunning();

    if (target.kind === "connect") {
      return {
        kind: "connect",
        serverName: target.server.name,
        serverUrl: target.server.url,
        localRuntimeRunning,
      };
    }

    if (target.kind === "custom") {
      return {
        kind: "custom",
        serverUrl: target.url,
        localRuntimeRunning,
      };
    }

    return {
      kind: "builtin",
      localRuntimeRunning,
    };
  }

  return {
    signInAndDiscoverServers,
    connectControllerOnly,
    connectAndLinkWorker,
    getServerMode,
  };
}
