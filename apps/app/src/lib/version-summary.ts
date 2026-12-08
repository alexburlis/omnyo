import type {
  SystemAppUpdateStatus,
  SystemVersionResponse,
} from "@omnyo/server-contract";
import type { OmnyoDesktopInfo } from "@omnyo/desktop-contract";
import type { NativeShellHandshake } from "@omnyo/client-core/mobile-bridge";

export type VersionHealth =
  | { kind: "checking" }
  | { kind: "unavailable" }
  | { kind: "current" }
  | { kind: "updating"; version: string }
  | { kind: "blocked"; message: string }
  | { kind: "update-available"; version: string }
  | { kind: "interface-differs" };

export interface VersionSummaryRow {
  label: string;
  value: string;
}

export interface VersionSummary {
  health: VersionHealth;
  headline: string;
  detail: string | null;
  rows: VersionSummaryRow[];
}

export interface VersionSummaryInput {
  systemVersion: SystemVersionResponse | undefined;
  appUpdate: SystemAppUpdateStatus | undefined;
  /** Both server status reads failed, so the server version is unknown. */
  statusFailed: boolean;
  interfaceCommit: string | null;
  desktopInfo: OmnyoDesktopInfo | null;
  nativeShell: Pick<
    NativeShellHandshake,
    "platform" | "appVersion" | "appBuild" | "androidVersionCode"
  > | null;
}

const INTERFACE_SOURCE_META = 'meta[name="omnyo-web-source"]';

export function readInterfaceSourceCommit(): string | null {
  if (typeof document === "undefined") return null;

  const content = document
    .querySelector(INTERFACE_SOURCE_META)
    ?.getAttribute("content")
    ?.trim();

  return content !== undefined && /^[a-f0-9]{40,64}$/u.test(content)
    ? content
    : null;
}

export function shortCommit(commit: string): string {
  return commit.slice(0, 7);
}

function resolveHealth(
  input: VersionSummaryInput,
  serverCommit: string | null,
): VersionHealth {
  const { appUpdate, systemVersion, interfaceCommit } = input;

  if (appUpdate === undefined && systemVersion === undefined)
    return input.statusFailed ? { kind: "unavailable" } : { kind: "checking" };

  if (appUpdate !== undefined && appUpdate.activity.phase !== "idle")
    return { kind: "updating", version: appUpdate.activity.targetVersion };

  if (appUpdate?.blocked)
    return { kind: "blocked", message: appUpdate.blocked.message };

  const availableVersion =
    appUpdate?.available?.version ??
    (systemVersion?.updateAvailable ? systemVersion.latestVersion : null);

  if (availableVersion !== null && availableVersion !== undefined)
    return { kind: "update-available", version: availableVersion };

  if (
    interfaceCommit !== null &&
    serverCommit !== null &&
    interfaceCommit !== serverCommit
  )
    return { kind: "interface-differs" };

  return { kind: "current" };
}

function headline(health: VersionHealth): string {
  switch (health.kind) {
    case "checking":
      return "Checking version…";
    case "unavailable":
      return "Server version unavailable";
    case "current":
      return "Up to date";
    case "updating":
      return `Updating to ${health.version}`;
    case "blocked":
      return "Updates blocked";
    case "update-available":
      return `Update available · ${health.version}`;
    case "interface-differs":
      return "Interface differs from server build";
  }
}

function detail(health: VersionHealth): string | null {
  switch (health.kind) {
    case "blocked":
      return health.message;
    case "interface-differs":
      return "The interface was published separately from the server release.";
    default:
      return null;
  }
}

function nativeAppRow(
  shell: NonNullable<VersionSummaryInput["nativeShell"]>,
): VersionSummaryRow {
  const build =
    shell.appBuild ??
    (shell.androidVersionCode === undefined
      ? null
      : String(shell.androidVersionCode));

  return {
    label: shell.platform === "ios" ? "iPhone app" : "Android app",
    value: build === null ? shell.appVersion : `${shell.appVersion} (${build})`,
  };
}

function desktopAppRow(info: OmnyoDesktopInfo): VersionSummaryRow {
  const pending =
    info.updateAvailable && info.latestVersion !== null
      ? ` · ${info.latestVersion} available`
      : "";

  return { label: "Desktop app", value: `${info.version}${pending}` };
}

export function buildVersionSummary(
  input: VersionSummaryInput,
): VersionSummary {
  const serverVersion =
    input.appUpdate?.current.version ??
    input.systemVersion?.currentVersion ??
    null;

  const serverCommit =
    input.appUpdate?.current.commit ??
    input.systemVersion?.currentCommit ??
    null;

  const rows: VersionSummaryRow[] = [];

  if (serverVersion !== null)
    rows.push({
      label: "Server",
      value:
        serverCommit === null
          ? serverVersion
          : `${serverVersion} · ${shortCommit(serverCommit)}`,
    });

  rows.push({
    label: "Interface",
    value:
      input.interfaceCommit === null
        ? "Development build"
        : shortCommit(input.interfaceCommit),
  });

  if (input.desktopInfo !== null) rows.push(desktopAppRow(input.desktopInfo));
  else if (input.nativeShell !== null)
    rows.push(nativeAppRow(input.nativeShell));

  const health = resolveHealth(input, serverCommit);

  return {
    health,
    headline: headline(health),
    detail: detail(health),
    rows,
  };
}
