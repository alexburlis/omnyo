import type {
  StartedOnBehalfOf,
  ThreadMaintenanceKind,
  ThreadTurnInitiator,
} from "@omnyo/domain";

interface ResolveDispatchAuthorArgs {
  maintenance?: ThreadMaintenanceKind;
  retrying: boolean;
  systemNotice: boolean;
  senderThreadId: string | null;
  startedOnBehalfOf: StartedOnBehalfOf | null;
}

export interface DispatchAuthor {
  initiator: ThreadTurnInitiator;
  senderThreadId: string | null;
  interactionSenderThreadId?: string;
}

export function resolveDispatchAuthor(
  args: ResolveDispatchAuthorArgs,
): DispatchAuthor {
  if (args.maintenance !== undefined || args.systemNotice) {
    return { initiator: "system", senderThreadId: null };
  }

  if (args.retrying) {
    // SAFETY: Only the server's recovery requester can delegate, never the send payload.
    return {
      initiator: "system",
      senderThreadId: null,
      ...(args.startedOnBehalfOf?.initiator === "system"
        ? { interactionSenderThreadId: args.startedOnBehalfOf.senderThreadId }
        : {}),
    };
  }

  if (args.senderThreadId !== null) {
    return { initiator: "agent", senderThreadId: args.senderThreadId };
  }

  if (args.startedOnBehalfOf !== null) {
    return {
      initiator: args.startedOnBehalfOf.initiator,
      senderThreadId: args.startedOnBehalfOf.senderThreadId,
    };
  }

  return { initiator: "user", senderThreadId: null };
}
