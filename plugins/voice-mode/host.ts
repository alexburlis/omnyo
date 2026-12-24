import {
  experimental_defineHostEntry,
  type ExperimentalHostRpcContext,
} from "@omnyo/plugin-sdk";
import { homedir } from "node:os";
import { z } from "zod";
import {
  CodexAppServerTransport,
  isolatedEnvironment,
} from "../account-pool/src/codex-app-server-transport";
import { contract } from "./contract";

const LEASE_MS = 45_000;

type ActiveSession = {
  id: string;
  lifetime: AbortController;
  timer: ReturnType<typeof setTimeout>;
  release: () => Promise<void>;
  transport?: Awaited<ReturnType<typeof CodexAppServerTransport.start>>;
  threadId?: string;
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
      if (session.transport) {
        try {
          if (session.threadId && !session.lifetime.signal.aborted) {
            await session.transport.request(
              "thread/realtime/stop",
              { threadId: session.threadId },
              z.object({}),
            );
          }
        } catch {
        } finally {
          await session.transport.close();
        }
      }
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
    const env = isolatedEnvironment();
    const home = homedir();

    const transport = await CodexAppServerTransport.start({
      command: "codex",
      args: [
        "app-server",
        "-c",
        'forced_login_method="chatgpt"',
        "-c",
        'model_provider="openai"',
        "-c",
        "features.plugins=false",
        "-c",
        "features.hooks=false",
        "-c",
        "features.apps=false",
        "-c",
        "mcp_servers={}",
      ],
      env: { ...env, HOME: home, USERPROFILE: home },
      cwd: context.experimental_paths.tempDir,
      signal: lifetime.signal,
      clientName: "omnyo_voice_mode",
    });

    session.transport = transport;
    lifetime.signal.throwIfAborted();

    const account = await transport.request(
      "account/read",
      { refreshToken: false },
      z.object({ account: z.object({ type: z.string() }).nullable() }),
    );

    if (account.account?.type !== "chatgpt")
      throw new Error("Sign in to Codex with ChatGPT on your primary machine.");

    const { thread } = await transport.request(
      "thread/start",
      {
        ephemeral: true,
        cwd: context.experimental_paths.tempDir,
        sandbox: "read-only",
        approvalPolicy: "never",
        modelProvider: "openai",
        environments: [],
      },
      z.object({ thread: z.object({ id: z.string() }) }),
    );

    session.threadId = thread.id;
    lifetime.signal.throwIfAborted();

    const answer = new Promise<string>((resolve, reject) => {
      lifetime.signal.addEventListener(
        "abort",
        () => reject(new Error("The voice connection closed.")),
        { once: true },
      );
      transport.onNotification(({ method, params }) => {
        const value = z
          .object({ threadId: z.string(), sdp: z.string().optional() })
          .safeParse(params);

        if (!value.success || value.data.threadId !== thread.id) return;

        if (method === "thread/realtime/sdp" && value.data.sdp)
          resolve(value.data.sdp);

        if (
          method === "thread/realtime/error" ||
          method === "thread/realtime/closed"
        )
          void end(session);
      });
    });

    const [, sdp] = await Promise.all([
      transport.request(
        "thread/realtime/start",
        {
          threadId: thread.id,
          version: "v3",
          outputModality: "audio",
          includeStartupContext: false,
          transport: { type: "webrtc", sdp: offer },
        },
        z.object({}),
      ),
      answer,
    ]);

    if (sessionState.kind === "starting" && sessionState.session === session) {
      sessionState = { kind: "live", session };
    }

    return sdp;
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
