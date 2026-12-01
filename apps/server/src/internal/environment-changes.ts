import type {
  HostDaemonEnvironmentChangePayload,
  HostDaemonEnvironmentMetadataChangePayload,
} from "@omnyo/host-daemon-contract";
import {
  getEnvironment,
  type DbNotifier,
  type DbQueryConnection,
} from "@omnyo/db";
import { recordProvisionedEnvironmentWorkspace } from "@omnyo/db/internal-environment-lifecycle";
import type { AppDeps } from "../types.js";
import { audienceForEnvironment, audienceForHost } from "../ws/audience.js";

interface EnvironmentChangeNotificationDeps {
  db: DbQueryConnection;
  hub: Pick<DbNotifier, "notifyEnvironment">;
}

interface NotifyDaemonEnvironmentChangeArgs extends HostDaemonEnvironmentChangePayload {
  hostId: string;
}

interface RecordDaemonEnvironmentMetadataChangeArgs extends HostDaemonEnvironmentMetadataChangePayload {
  hostId: string;
}

interface NotifyWorkspaceMutationResultArgs {
  environmentId: string;
  ok: boolean;
}

export function notifyWorkspaceMutationResult(
  deps: EnvironmentChangeNotificationDeps,
  args: NotifyWorkspaceMutationResultArgs,
): void {
  if (!args.ok) {
    return;
  }

  deps.hub.notifyEnvironment(
    args.environmentId,
    ["work-status-changed"],
    audienceForEnvironment(deps.db, args.environmentId),
  );
}

export function notifyDaemonEnvironmentChange(
  deps: Pick<AppDeps, "db" | "hub">,
  args: NotifyDaemonEnvironmentChangeArgs,
): void {
  const environment = getEnvironment(deps.db, args.environmentId);

  if (
    !environment ||
    environment.hostId !== args.hostId ||
    environment.status === "destroyed"
  ) {
    return;
  }

  deps.hub.notifyEnvironment(
    environment.id,
    [args.change],
    audienceForHost(deps.db, environment.hostId),
  );
}

export function recordDaemonEnvironmentMetadataChange(
  deps: Pick<AppDeps, "db" | "hub">,
  args: RecordDaemonEnvironmentMetadataChangeArgs,
): void {
  const environment = getEnvironment(deps.db, args.environmentId);

  if (
    !environment ||
    environment.hostId !== args.hostId ||
    environment.status === "destroyed" ||
    environment.path !== args.workspace.path
  ) {
    return;
  }

  recordProvisionedEnvironmentWorkspace(
    deps.db,
    deps.hub,
    environment.id,
    args.workspace,
  );
}
