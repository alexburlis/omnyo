import { botAccessStateSchema, type BotAccessState } from "@omnyo/sdk/browser";
import { buildShellUrl } from "../shell/shell-url";
import { MOBILE_APP_SURFACE_HEADER } from "./app-surface";

export async function postBotAccess(
  baseFetch: typeof fetch,
  serverUrl: string,
  action: "status" | "logout",
): Promise<BotAccessState | null> {
  const origin = new URL(serverUrl).origin;

  const response = await baseFetch(
    buildShellUrl(serverUrl, "/api/v1/system/bot-access"),
    {
      method: "POST",
      credentials: "include",
      redirect: "error",
      signal: AbortSignal.timeout(5000),
      headers: {
        "content-type": "application/json",
        origin,
        [MOBILE_APP_SURFACE_HEADER.name]: MOBILE_APP_SURFACE_HEADER.value,
      },
      body: JSON.stringify({ action }),
    },
  );

  if (!response.ok || response.redirected) return null;

  return botAccessStateSchema.parse(await response.json());
}

export async function verifyBotAccess(
  baseFetch: typeof fetch,
  serverUrl: string,
  id: string,
): Promise<boolean> {
  const state = await postBotAccess(baseFetch, serverUrl, "status");

  return (
    state?.status === "confirmed" &&
    state.current?.tier === "review" &&
    state.current.id === id &&
    state.current.expiresAt > Date.now()
  );
}
