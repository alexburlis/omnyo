import { useId } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  botAccessStateSchema,
  type BotAccessCommand,
  type BotAccessState,
} from "@omnyo/sdk/browser";
import { fetchWithAppSurface, getAppSurface } from "@/lib/app-surface";
import { getNativeShell } from "@/lib/native-shell";

class DeviceAccessError extends Error {}

export function accessErrorMessage(error: unknown) {
  return error instanceof DeviceAccessError
    ? error.message
    : "Couldn't verify bot access. Check your connection and try again.";
}

export function deviceLabel() {
  const shell = getNativeShell();

  if (shell) {
    const phone = shell.handshake.platform === "ios" ? "iPhone" : "Android";

    return (
      phone +
      (shell.handshake.profileMode === "direct" ? " (direct)" : " (paired)")
    );
  }

  return getAppSurface() === "desktop" ? "Omnyo desktop" : "Web browser";
}

async function botAccess(
  command: BotAccessCommand,
  signal?: AbortSignal,
): Promise<BotAccessState> {
  const shell = getNativeShell();

  if (shell && !shell.has("bot-access"))
    throw new DeviceAccessError(
      "Update the Omnyo app to verify bot access on this phone.",
    );

  const response = await fetchWithAppSurface("/api/v1/system/bot-access", {
    method: "POST",
    headers: { "content-type": "application/json" },
    credentials: "same-origin",
    redirect: "error",
    body: JSON.stringify(command),
    signal,
  });

  if (!response.ok) {
    if (response.status === 401 || response.status === 403)
      throw new DeviceAccessError(
        getAppSurface() === "desktop"
          ? "Sign in as the server owner. For Connect, choose Window → Server → Sign in to Omnyo Connect…"
          : "Sign in as the server owner to check bot access.",
      );

    if (response.status === 409 || response.status === 410)
      throw new DeviceAccessError(
        "This request has changed or expired. Check its status again.",
      );
    throw new DeviceAccessError("Couldn't check bot access on this server.");
  }

  const state = botAccessStateSchema.parse(await response.json());

  if (shell && state.status === "confirmed") {
    const mismatch = new DeviceAccessError(
      "The phone couldn't verify this session. Reopen this server and try again.",
    );

    if (state.current?.tier !== "review") throw mismatch;
    const result = await shell.request("bot-access", { id: state.current.id });

    if (
      typeof result !== "object" ||
      result === null ||
      !("verified" in result) ||
      result.verified !== true
    )
      throw mismatch;
  }

  return state;
}

export function useBotAccess() {
  const client = useQueryClient();
  const queryKey = ["bot-access", useId()];

  const command = useMutation({
    mutationFn: (input: BotAccessCommand) => botAccess(input),
    networkMode: "always",
    retry: false,
    gcTime: 0,
    meta: { showErrorToast: false },
    onMutate: () => client.cancelQueries({ queryKey }),
    onSuccess: (state) => client.setQueryData(queryKey, state),
  });

  const status = useQuery({
    queryKey,
    queryFn: ({ signal }) => botAccess({ action: "status" }, signal),
    enabled: !command.isPending && !command.isError,
    staleTime: 1000,
    gcTime: 0,
    retry: false,
    networkMode: "always",
    refetchOnWindowFocus: "always",
    refetchOnReconnect: "always",
    refetchInterval: ({ state }) => {
      if (state.error) return false;

      switch (state.data?.status) {
        case "pending":
          return 3000;
        case "confirmed":
          return 5000;
        default:
          return false;
      }
    },
  });

  return { status, command };
}
