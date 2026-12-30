import type { HostDaemonRpcCommandType } from "@omnyo/host-daemon-contract";

export type ProviderUpdateCommandClass = "conflict" | "independent" | "control";

export const PROVIDER_UPDATE_COMMAND_CLASS = {
  "thread.start": "conflict",
  "turn.submit": "conflict",
  "thread.stop": "conflict",
  "thread.archive": "conflict",
  "thread.unarchive": "conflict",
  "thread.rename": "conflict",
  "thread.speed.set": "conflict",
  "thread.goal.clear": "conflict",
  "thread.plan.cancel": "conflict",
  "thread.rewind.prepare": "conflict",
  "thread.rewind.discard": "conflict",
  "interactive.resolve": "conflict",
  "shared.run.prepare": "conflict",
  "environment.attach": "conflict",
  "environment.attach.cancel": "conflict",
  "host.agent_processes.terminate": "conflict",

  "provider.antigravity_login": "conflict",
  "provider.list_models": "conflict",
  "provider.health": "conflict",
  "provider.usage": "conflict",
  "provider.installation.status": "conflict",
  "provider.installation.run": "conflict",
  "provider.installation.start": "conflict",
  "host.detect_provider_clis": "conflict",
  "host.capabilities_v1": "conflict",
  "claude-profile/manage": "conflict",

  "runtime_update.acquire": "conflict",
  "runtime_update.release": "conflict",
  "server_move.inspect": "conflict",
  "server_move.probe": "conflict",
  "server_move.prepare": "conflict",
  "server_move.activate": "conflict",
  "server_move.abort": "conflict",
  "server_move.delete_old_copy": "conflict",
  "server_access.probe_direct": "conflict",
  "server_access.prove_current_primary": "conflict",

  "provider.installation.get": "control",
  "server_access.inspect_direct_probe": "control",
  "server_access.release_direct_probe": "control",

  "connect-tunnel.ensure-identity": "independent",
  "desktop.browser.acquire_control": "independent",
  "desktop.browser.capture_tab": "independent",
  "desktop.browser.close_tab": "independent",
  "desktop.browser.cookie_sync_configure": "independent",
  "desktop.browser.cookie_sync_run": "independent",
  "desktop.browser.cookie_sync_status": "independent",
  "desktop.browser.create_tab": "independent",
  "desktop.browser.import_cookies": "independent",
  "desktop.browser.list_import_sources": "independent",
  "desktop.browser.list_instances": "independent",
  "desktop.browser.list_tabs": "independent",
  "desktop.browser.open_connection": "independent",
  "desktop.browser.profile_renderer": "independent",
  "desktop.browser.release_control": "independent",
  "desktop.browser.reveal_tab": "independent",
  "environment.hook.cancel": "independent",
  "environment.hook.run": "independent",
  "host.browse_directory": "independent",
  "host.content_search_v1": "independent",
  "host.delete_skill": "independent",
  "host.delete_thread_storage": "independent",
  "host.discover_repos": "independent",
  "host.global_skills_status": "independent",
  "host.housekeeping.status": "independent",
  "host.inspect_git_source": "independent",
  "host.install_global_skills": "independent",
  "host.list_branch_options": "independent",
  "host.list_command_metadata": "independent",
  "host.list_commands": "independent",
  "host.list_files": "independent",
  "host.list_paths": "independent",
  "host.device_skills": "independent",
  "host.export_device_skill": "independent",
  "host.attach_device_skill": "independent",
  "host.stage_managed_file": "independent",
  "host.list_skills": "independent",
  "host.macos_permissions": "independent",
  "host.macos_permissions.open_settings": "independent",
  "host.macos_permissions.repair_launch_agent": "independent",
  "host.macos_spotlight": "independent",
  "host.macos_spotlight.apply": "independent",
  "host.macos_spotlight.open_settings": "independent",
  "host.macos_spotlight.restore": "independent",
  "host.mkdir": "independent",
  "host.move_path": "independent",
  "host.paths_exist": "independent",
  "host.pick_folder": "independent",
  "host.prepare_workspace_identity_v1": "independent",
  "host.preview.ensure": "independent",
  "host.preview.status": "independent",
  "host.read_file": "independent",
  "host.read_file_chunk": "independent",
  "host.read_file_relative": "independent",
  "host.read_image_thumbnail": "independent",
  "host.read_workspace_agent_context": "independent",
  "host.remove_path": "independent",
  "host.rtk_install": "independent",
  "host.rtk_status": "independent",
  "host.write_file": "independent",
  "host.write_skill": "independent",
  "plugin.host.call": "independent",
  "plugin.host.cancel": "independent",
  "plugin.host.dispose": "independent",
  "preview.http": "independent",
  "preview.socket.close": "independent",
  "preview.socket.open": "independent",
  "preview.socket.read": "independent",
  "preview.socket.write": "independent",
  "project.checkout_claim": "independent",
  "project.clone": "independent",
  "project.clone_default_path": "independent",
  "project.inspect": "independent",
  "project.inspect_checkout": "independent",
  "terminal.foreground": "independent",
  "thread.storage.delete": "independent",
  "workspace.commit": "independent",
  "workspace.diff": "independent",
  "workspace.diffFiles": "independent",
  "workspace.diffPatch": "independent",
  "workspace.gitActivity": "independent",
  "workspace.pull_request": "independent",
  "workspace.pull_request_action": "independent",
  "workspace.status": "independent",
} as const satisfies Record<
  HostDaemonRpcCommandType,
  ProviderUpdateCommandClass
>;

export const PROVIDER_MAINTENANCE_PROBE_COMMANDS: ReadonlySet<HostDaemonRpcCommandType> =
  new Set([
    "provider.list_models",
    "provider.health",
    "provider.usage",
    "provider.installation.status",
    "host.detect_provider_clis",
    "host.capabilities_v1",
    "claude-profile/manage",
  ]);

export const PROVIDER_SCOPED_UPDATE_COMMANDS: ReadonlySet<HostDaemonRpcCommandType> =
  new Set([
    "provider.antigravity_login",
    "provider.list_models",
    "provider.health",
    "provider.usage",
    "provider.installation.status",
    "provider.installation.run",
    "provider.installation.start",
  ]);

export function isProviderUpdateConflictingCommand(
  commandType: string | undefined,
): boolean {
  if (commandType === undefined) return true;

  if (commandType.startsWith("terminal.")) return false;

  if (!Object.hasOwn(PROVIDER_UPDATE_COMMAND_CLASS, commandType)) return true;

  return (
    PROVIDER_UPDATE_COMMAND_CLASS[commandType as HostDaemonRpcCommandType] ===
    "conflict"
  );
}

export function extractCommandProviderId(command: unknown): string | undefined {
  if (command === null || typeof command !== "object") return undefined;

  if (Reflect.get(command, "type") === "provider.antigravity_login")
    return "acp-antigravity";

  const providerId: unknown = Reflect.get(command, "providerId");

  return typeof providerId === "string" && providerId.length > 0
    ? providerId
    : undefined;
}

export function isProviderUpdateConflictingCommandForProvider(
  commandType: string | undefined,
  activeProviderId: string | null | undefined,
  commandProviderId: string | null | undefined,
): boolean {
  if (!isProviderUpdateConflictingCommand(commandType)) return false;

  if (
    activeProviderId &&
    commandProviderId &&
    activeProviderId !== commandProviderId &&
    commandType !== undefined &&
    PROVIDER_SCOPED_UPDATE_COMMANDS.has(commandType as HostDaemonRpcCommandType)
  ) {
    return false;
  }

  return true;
}

export function isProviderMaintenanceProbeCommand(
  commandType: string,
): boolean {
  return PROVIDER_MAINTENANCE_PROBE_COMMANDS.has(
    commandType as HostDaemonRpcCommandType,
  );
}
