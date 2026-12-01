export type DaemonSessionStatus = "active" | "closed";

export type DaemonSessionLifecycleEvent =
  | { type: "session.heartbeat" }
  | { type: "session.closed"; reason: string };

export type DaemonSessionLifecycleEventType =
  DaemonSessionLifecycleEvent["type"];

export const DAEMON_SESSION_LIFECYCLE: Record<
  DaemonSessionStatus,
  Partial<Record<DaemonSessionLifecycleEventType, DaemonSessionStatus>>
> = {
  active: {
    "session.heartbeat": "active",
    "session.closed": "closed",
  },
  closed: {},
};

export interface DaemonSessionLifecycleRowState {
  status: DaemonSessionStatus;
}

export type DaemonSessionLifecycleNoopReason = "illegal-transition";

type DaemonSessionLifecycleEvaluation =
  | { to: DaemonSessionStatus }
  | { noop: DaemonSessionLifecycleNoopReason; detail: string };

interface EvaluateDaemonSessionLifecycleEventArgs {
  event: DaemonSessionLifecycleEvent;
  session: DaemonSessionLifecycleRowState;
}

export function parseDaemonSessionStatus(
  status: string,
): DaemonSessionStatus | null {
  return status === "active" || status === "closed" ? status : null;
}

export function evaluateDaemonSessionLifecycleEvent(
  args: EvaluateDaemonSessionLifecycleEventArgs,
): DaemonSessionLifecycleEvaluation {
  const { event, session } = args;
  const to = DAEMON_SESSION_LIFECYCLE[session.status][event.type];

  if (to === undefined) {
    return {
      noop: "illegal-transition",
      detail: `no transition for ${event.type} from status ${session.status}`,
    };
  }

  return { to };
}
