import {
  experimental_defineHostEntry,
  type ExperimentalHostRpcContext,
} from "@omnyo/plugin-sdk";
import { connectVoice } from "../account-pool/src/voice-client.js";
import { contract } from "./contract";

const LEASE_MS = 45_000;

type ActiveSession = {
  id: string;
  lifetime: AbortController;
  timer: ReturnType<typeof setTimeout>;
  release: () => Promise<void>;
  closeNative?: () => Promise<void>;
};

type HostVoiceSessionState =
  | { kind: "idle" }
  | { kind: "starting"; session: ActiveSession }
  | { kind: "live"; session: ActiveSession }
  | { kind: "closing"; id: string; promise: Promise<void> };

let sessionState: HostVoiceSessionState = { kind: "idle" };

const CANCELLED_CALL_TTL_MS = 60_000;

const cancelledCallIds = new Map<string, number>();

function pruneCancelledCallIds(now = Date.now()): void {
  for (const [callId, expiresAt] of cancelledCallIds) {
    if (expiresAt <= now) {
      cancelledCallIds.delete(callId);
    }
  }
}

function end(session: ActiveSession): Promise<void> {
  if (sessionState.kind === "closing" && sessionState.id === session.id) {
    return sessionState.promise;
  }

  if (
    (sessionState.kind !== "starting" && sessionState.kind !== "live") ||
    sessionState.session !== session
  ) {
    return Promise.resolve();
  }

  clearTimeout(session.timer);

  const promise = Promise.resolve().then(async () => {
    const deadline = setTimeout(() => session.lifetime.abort(), 1500);

    try {
      await session.closeNative?.();
    } finally {
      clearTimeout(deadline);
      session.lifetime.abort();

      if (sessionState.kind === "closing" && sessionState.promise === promise) {
        sessionState = { kind: "idle" };
      }

      await session.release();
    }
  });

  sessionState = { kind: "closing", id: session.id, promise };

  return promise;
}

async function start(
  id: string,
  offer: string,
  context: ExperimentalHostRpcContext,
) {
  pruneCancelledCallIds();

  if (cancelledCallIds.delete(id)) {
    throw new Error("Voice Mode call was cancelled.");
  }

  if (sessionState.kind !== "idle") {
    throw new Error("Another Voice Mode call is in progress.");
  }

  const lifetime = new AbortController();
  const lease = context.experimental_retainWorker();

  const session: ActiveSession = {
    id,
    lifetime,
    timer: setTimeout(() => {
      void end(session);
    }, LEASE_MS),
    release: () => lease.dispose(),
  };

  sessionState = { kind: "starting", session };
  const cancel = () => end(session);
  context.signal.addEventListener("abort", cancel, { once: true });
  const timeout = setTimeout(cancel, 38_000);

  try {
    context.signal.throwIfAborted();

    const call = await connectVoice(
      offer,
      context.experimental_paths.tempDir,
      lifetime.signal,
      () => void end(session),
    );

    session.closeNative = call.close;

    if (sessionState.kind === "starting" && sessionState.session === session) {
      sessionState = { kind: "live", session };
    } else {
      throw new Error("The voice connection closed.");
    }

    return call.sdp;
  } catch (error) {
    await end(session);
    throw error;
  } finally {
    clearTimeout(timeout);
    context.signal.removeEventListener("abort", cancel);
  }
}

export default experimental_defineHostEntry({
  contract,
  handlers: {
    start: ({ id, offer }, context) => start(id, offer, context),
    heartbeat: ({ id }) => {
      if (
        (sessionState.kind !== "starting" && sessionState.kind !== "live") ||
        sessionState.session.id !== id
      ) {
        return false;
      }

      sessionState.session.timer.refresh();

      return true;
    },
    stop: async ({ id }) => {
      pruneCancelledCallIds();

      if (
        (sessionState.kind === "starting" || sessionState.kind === "live") &&
        sessionState.session.id === id
      ) {
        await end(sessionState.session);

        return null;
      }

      if (sessionState.kind === "closing" && sessionState.id === id) {
        await sessionState.promise;

        return null;
      }

      cancelledCallIds.set(id, Date.now() + CANCELLED_CALL_TTL_MS);

      return null;
    },
  },
  dispose: async () => {
    if (sessionState.kind === "starting" || sessionState.kind === "live") {
      await end(sessionState.session);
    } else if (sessionState.kind === "closing") {
      await sessionState.promise;
    }
  },
});
