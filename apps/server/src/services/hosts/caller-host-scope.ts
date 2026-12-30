import { AsyncLocalStorage } from "node:async_hooks";
import { ApiError } from "../../errors.js";

export type CallerHostScopeSource = "machine" | "thread";

export interface CallerHostScope {
  readonly source: CallerHostScopeSource;
  readonly allowedHostIds: ReadonlySet<string>;
}

const activeCallerHostScope = new AsyncLocalStorage<CallerHostScope>();

const DIRECT_HOST_SCOPED_RPC_COMMANDS: ReadonlySet<string> = new Set([
  "host.attach_device_skill",
  "host.stage_managed_file",
  "host.read_file",
  "host.read_file_chunk",
  "host.read_image_thumbnail",
  "host.read_file_relative",
  "host.write_file",
  "host.list_files",
  "host.list_paths",
  "host.mkdir",
  "host.move_path",
  "host.remove_path",
  "host.browse_directory",
  "host.paths_exist",
  "host.pick_folder",
  "host.discover_repos",
  "host.inspect_git_source",
  "host.list_branch_options",
  "host.rtk_status",
  "host.rtk_install",
  "host.detect_provider_clis",
  "host.write_skill",
  "host.delete_skill",
  "host.agent_processes.terminate",
  "host.delete_thread_storage",
  "thread.storage.delete",
  "claude-profile/manage",
  "provider.antigravity_login",
]);

const DIRECT_HOST_SCOPED_RPC_PREFIXES = [
  "host.housekeeping.",
  "host.macos_",
  "host.preview.",
  "workspace.",
  "project.",
  "environment.",
  "terminal.",
  "preview.",
  "provider.installation.",
] as const;

export function isHostScopedOnlineRpcCommand(commandType: string): boolean {
  return (
    DIRECT_HOST_SCOPED_RPC_COMMANDS.has(commandType) ||
    DIRECT_HOST_SCOPED_RPC_PREFIXES.some((prefix) =>
      commandType.startsWith(prefix),
    )
  );
}

export function isCrossHostCallerOptedIn(
  allowedHostIds: ReadonlySet<string>,
  configuredAllowlist: readonly string[] | undefined,
): boolean {
  if (
    allowedHostIds.size === 0 ||
    configuredAllowlist === undefined ||
    configuredAllowlist.length === 0
  ) {
    return false;
  }

  const allowSet = new Set(configuredAllowlist);

  for (const hostId of allowedHostIds) {
    if (!allowSet.has(hostId)) {
      return false;
    }
  }

  return true;
}

export function runWithCallerHostScope<T>(
  scope: CallerHostScope,
  run: () => T,
): T {
  return activeCallerHostScope.run(scope, run);
}

export function getActiveCallerHostScope(): CallerHostScope | undefined {
  return activeCallerHostScope.getStore();
}

export function assertHostAllowedForScope(
  scope: CallerHostScope | undefined,
  targetHostId: string,
  action: string,
  options?: { sources?: readonly CallerHostScopeSource[] },
): void {
  if (scope === undefined) {
    return;
  }

  if (
    options?.sources !== undefined &&
    !options.sources.includes(scope.source)
  ) {
    return;
  }

  if (scope.allowedHostIds.has(targetHostId)) {
    return;
  }

  throw new ApiError(
    403,
    "cross_host_access_forbidden",
    scope.source === "machine"
      ? `Machine credentials cannot ${action} on another machine`
      : `Thread callers cannot ${action} on another machine`,
  );
}

export function assertHostAllowedForActiveCaller(
  targetHostId: string,
  action: string,
  options?: { sources?: readonly CallerHostScopeSource[] },
): void {
  assertHostAllowedForScope(
    getActiveCallerHostScope(),
    targetHostId,
    action,
    options,
  );
}
