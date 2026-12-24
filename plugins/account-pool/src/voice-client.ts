import { homedir } from "node:os";
import { z } from "zod";
import {
  CodexAppServerTransport,
  isolatedEnvironment,
} from "./codex-app-server-transport.js";
import { DEFAULT_ACCOUNT_POOL_CONFIG } from "./contracts.js";

export class VoiceLimitError extends Error {}

export type VoiceLogin = { accessToken: string; accountId: string };

export async function connectVoice(
  offer: string,
  directory: string,
  signal: AbortSignal,
  onClosed: () => void,
  login?: VoiceLogin,
) {
  const env = isolatedEnvironment();
  const home = login ? directory : homedir();
  const provider = login ? "omnyo-voice" : "openai";
  const prefix = "model_providers." + provider;

  const config = login
    ? [
        'model_provider="omnyo-voice"',
        prefix + '.name="OpenAI"',
        prefix +
          ".base_url=" +
          JSON.stringify(DEFAULT_ACCOUNT_POOL_CONFIG.codexUpstreamBaseUrl),
        prefix + '.wire_api="responses"',
        prefix + '.env_key="OMNYO_VOICE_ACCESS"',
        prefix + '.env_http_headers.chatgpt-account-id="OMNYO_VOICE_ACCOUNT"',
        prefix + ".supports_websockets=false",
        prefix + ".request_max_retries=0",
        'shell_environment_policy.inherit="none"',
        "features.shell_tool=false",
      ]
    : ['forced_login_method="chatgpt"', 'model_provider="openai"'];

  const transport = await CodexAppServerTransport.start({
    command: "codex",
    args: [
      "app-server",
      ...config.flatMap((value) => ["-c", value]),
      "-c",
      "features.plugins=false",
      "-c",
      "features.hooks=false",
      "-c",
      "features.apps=false",
      "-c",
      "mcp_servers={}",
    ],
    env: {
      ...env,
      ...(login
        ? {
            CODEX_HOME: directory,
            OMNYO_VOICE_ACCESS: login.accessToken,
            OMNYO_VOICE_ACCOUNT: login.accountId,
          }
        : {}),
      HOME: home,
      USERPROFILE: home,
    },
    cwd: directory,
    signal,
    clientName: "omnyo_voice_mode",
  });

  try {
    if (!login) {
      const account = await transport.request(
        "account/read",
        { refreshToken: false },
        z.object({ account: z.object({ type: z.string() }).nullable() }),
      );

      if (account.account?.type !== "chatgpt")
        throw new Error(
          "Sign in to Codex with ChatGPT on your primary machine.",
        );
    }

    const { thread } = await transport.request(
      "thread/start",
      {
        ephemeral: true,
        cwd: directory,
        sandbox: "read-only",
        approvalPolicy: "never",
        modelProvider: provider,
        environments: [],
      },
      z.object({ thread: z.object({ id: z.string() }) }),
    );

    const close = async () => {
      try {
        if (!signal.aborted)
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

    let connected = false;

    const answer = new Promise<string>((resolve, reject) => {
      signal.addEventListener(
        "abort",
        () => reject(new Error("The voice connection closed.")),
        { once: true },
      );
      transport.onNotification(({ method, params }) => {
        const value = z
          .object({
            threadId: z.string(),
            sdp: z.string().optional(),
            message: z.string().optional(),
          })
          .safeParse(params);

        if (!value.success || value.data.threadId !== thread.id) return;

        if (method === "thread/realtime/sdp" && value.data.sdp) {
          connected = true;
          resolve(value.data.sdp);
        }

        if (
          method === "thread/realtime/error" ||
          method === "thread/realtime/closed"
        ) {
          if (connected) onClosed();
          else
            reject(
              /usage limit|quota exceeded|rate limit/i.test(
                value.data.message ?? "",
              )
                ? new VoiceLimitError("Codex voice usage limit reached.")
                : new Error("The voice connection closed."),
            );
        }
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

    signal.throwIfAborted();

    return { sdp, close };
  } catch (error) {
    await transport.close();
    throw error;
  }
}
