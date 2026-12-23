import {
  experimental_defineHostEntry,
  type ExperimentalHostRpcContext,
} from "@omnyo/plugin-sdk";
import { connectVoice } from "../account-pool/src/voice-client.js";
import { contract } from "./contract";

const LEASE_MS = 45_000;

type Session = {
  id: string;
  lifetime: AbortController;
  timer: ReturnType<typeof setTimeout>;
  release: () => Promise<void>;
  closeNative?: () => Promise<void>;
  closing?: Promise<void>;
};

let current: Session | undefined;

function end(session: Session): Promise<void> {
  if (session.closing) return session.closing;
  clearTimeout(session.timer);
  session.closing = Promise.resolve().then(async () => {
    const deadline = setTimeout(() => session.lifetime.abort(), 1500);

    try {
      await session.closeNative?.();
    } finally {
      clearTimeout(deadline);
      session.lifetime.abort();

      if (current === session) current = undefined;
      await session.release();
    }
  });

  return session.closing;
}

async function start(
  id: string,
  offer: string,
  context: ExperimentalHostRpcContext,
) {
  if (current) throw new Error("Another Voice Mode call is in progress.");
  const lifetime = new AbortController();
  const lease = context.experimental_retainWorker();

  const session: Session = {
    id,
    lifetime,
    timer: setTimeout(() => {
      void end(session);
    }, LEASE_MS),
    release: () => lease.dispose(),
  };

  current = session;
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

    return call.sdp;
  } catch (error) {
    end(session);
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
      if (!current || current.closing || current.id !== id) return false;
      current.timer.refresh();

      return true;
    },
    stop: async ({ id }) => {
      if (current?.id === id) await end(current);

      return null;
    },
  },
  dispose: async () => {
    if (current) await end(current);
  },
});
