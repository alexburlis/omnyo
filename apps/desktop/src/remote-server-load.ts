import type { StartupAction } from "./local-view.js";

const ELECTRON_LOAD_ERROR_CODE = /\bERR_[A-Z_]+ \(-?\d+\)/u;

interface RemoteServerStartupError {
  actions: StartupAction[];
  details: string;
  logs: string;
  title: string;
}

export interface LoadRemoteServerPageArgs {
  beforeLoad?: () => Promise<void>;
  isCurrent(): boolean;
  loadStartupError(args: RemoteServerStartupError): Promise<void>;
  loadUrl(args: { url: string }): Promise<void>;
  logWarning(message: string): void;
  serverUrl: string;
}

interface ActivateRemoteServerArgs extends LoadRemoteServerPageArgs {
  onPageLoaded(): Promise<void>;
  stopOwnedRuntime(): Promise<void>;
  startRemoteSystemConfigSync(serverUrl: string): void;
}

export async function activateRemoteServer(
  args: ActivateRemoteServerArgs,
): Promise<boolean> {
  if (!(await loadRemoteServerPage(args)) || !args.isCurrent()) return false;

  await args.onPageLoaded();

  if (!args.isCurrent()) return false;

  await args.stopOwnedRuntime();

  if (!args.isCurrent()) return false;

  args.startRemoteSystemConfigSync(args.serverUrl);

  return true;
}

function describeServerUrl(serverUrl: string): string {
  let parsed: URL;

  try {
    parsed = new URL(serverUrl);
  } catch {
    return "the saved Omnyo server";
  }

  return `the Omnyo server at ${parsed.origin}`;
}

function formatLoadFailure(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);

  return ELECTRON_LOAD_ERROR_CODE.exec(message)?.[0] ?? "the page load failed";
}

export async function loadRemoteServerPage(
  args: LoadRemoteServerPageArgs,
): Promise<boolean> {
  try {
    if (args.beforeLoad !== undefined) {
      await args.beforeLoad();

      if (!args.isCurrent()) {
        return false;
      }
    }

    await args.loadUrl({ url: args.serverUrl });

    return true;
  } catch (error) {
    if (!args.isCurrent()) {
      return false;
    }

    const label = describeServerUrl(args.serverUrl);
    args.logWarning(
      `[desktop] could not load ${label}: ${formatLoadFailure(error)}`,
    );
    await args.loadStartupError({
      actions: [
        { id: "retry", label: "Try again" },
        { id: "choose-server", label: "Choose server…" },
      ],
      details:
        `${label.charAt(0).toUpperCase()}${label.slice(1)} did not answer. ` +
        "Check that the machine is awake and reachable.",
      logs: "",
      title: "Could not reach this Omnyo server",
    });

    return false;
  }
}
