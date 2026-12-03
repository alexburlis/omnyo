import type { StartedOnBehalfOf, ThreadOriginKind } from "@omnyo/domain";
import { ApiError } from "../../errors.js";
import type { LoggedPendingInteractionWorkSessionDeps } from "../../types.js";
import type { InboxActor } from "../inbox/actor.js";

export interface InteractiveOnlyProviderCheckArgs {
  providerId: string;
  actor: InboxActor;
  callerPluginId?: string | null;
  parentThreadId?: string | null;
  launchedByThreadId?: string | null;
  startedOnBehalfOf?: StartedOnBehalfOf | null;
  senderThreadId?: string | null;
  originKind?: ThreadOriginKind | null;
  sendAt?: number | null;
  actionDescription?: string;
}

export function interactiveOnlyProviderError(
  deps: Pick<LoggedPendingInteractionWorkSessionDeps, "providerRegistry">,
  providerId: string,
  reason?: string,
): ApiError {
  const displayName =
    deps.providerRegistry.get(providerId)?.info.displayName ?? providerId;

  const detail =
    reason ??
    "cannot be used by automations, workflows, scheduled sends, auto-retries, waits, AI delegation, or backend plugins";

  return new ApiError(
    403,
    "interactive_only_provider",
    `Provider "${displayName}" (${providerId}) is interactive-only and ${detail}.`,
  );
}

export function isInteractiveOnlyProviderRestrictedContext(
  args: Omit<
    InteractiveOnlyProviderCheckArgs,
    "providerId" | "actionDescription"
  >,
): boolean {
  return (
    args.actor.kind !== "owner" ||
    args.callerPluginId != null ||
    args.parentThreadId != null ||
    args.launchedByThreadId != null ||
    args.startedOnBehalfOf != null ||
    args.senderThreadId != null ||
    args.originKind === "fork" ||
    args.sendAt != null
  );
}

export function assertInteractiveOnlyProviderAllowed(
  deps: Pick<LoggedPendingInteractionWorkSessionDeps, "providerRegistry">,
  args: InteractiveOnlyProviderCheckArgs,
): void {
  if (!deps.providerRegistry.isInteractiveOnly(args.providerId)) {
    return;
  }

  if (args.actor.kind !== "owner") {
    throw interactiveOnlyProviderError(
      deps,
      args.providerId,
      args.actionDescription ??
        `cannot be invoked by ${args.actor.kind} callers`,
    );
  }

  if (args.callerPluginId != null) {
    throw interactiveOnlyProviderError(
      deps,
      args.providerId,
      `cannot be invoked by plugin "${args.callerPluginId}"`,
    );
  }

  if (
    args.parentThreadId != null ||
    args.launchedByThreadId != null ||
    args.startedOnBehalfOf != null ||
    args.senderThreadId != null
  ) {
    throw interactiveOnlyProviderError(
      deps,
      args.providerId,
      "cannot participate in thread delegation or cross-thread messaging",
    );
  }

  if (args.originKind === "fork") {
    throw interactiveOnlyProviderError(
      deps,
      args.providerId,
      "does not allow forked turns",
    );
  }

  if (args.sendAt != null) {
    throw interactiveOnlyProviderError(
      deps,
      args.providerId,
      "cannot be used for scheduled or delayed execution",
    );
  }
}
