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

    session.closeNative = async () => {
      try {
        if (!lifetime.signal.aborted)
          await transport.request(
            "thread/realtime/stop",
            { threadId: thread.id },
            z.object({}),
          );
      } catch {
      } finally {
        await transport.close();
      }
    };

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
          end(session);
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

    return sdp;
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
