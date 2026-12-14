import { experimental_privateWorkspaceHostContract as contract } from "@omnyo/plugin-sdk/host";
import type { WorkSessionDeps } from "../../types.js";
import { callPluginHostRpc } from "../plugins/plugin-host-rpc.js";
import { getEnvironmentProvider } from "../plugins/plugin-extension-bridge.js";
import {
  createPrivatePlacement,
  type PlacementBoundary,
  type PrivatePlacementKey,
} from "./bot-placement.js";

const pluginId = "environment-personal-workspace";

export function createRegisteredPrivatePlacement(
  deps: WorkSessionDeps,
  verify: PlacementBoundary["verify"],
  signal?: AbortSignal,
) {
  function call(
    method: keyof typeof contract,
    key: PrivatePlacementKey,
    input: unknown,
  ) {
    const provider = getEnvironmentProvider("personal-workspace");
    const artifact = deps.pluginHostArtifacts.get(pluginId);

    if (!artifact || provider?.pluginId !== pluginId)
      throw new Error("The private workspace provider is unavailable.");

    return callPluginHostRpc(deps, {
      pluginId,
      artifact,
      contract,
      method,
      hostId: key.hostId,
      input,
      signal,
      omitContributedEnvironment: true,
    });
  }

  return createPrivatePlacement(deps.db, {
    verify,
    async protectedEmpty(key, previous) {
      return contract.protectedEmpty.output.parse(
        await call("protectedEmpty", key, { key, previous }),
      );
    },
    async retireProtectedEmpty(key, previous) {
      return contract.retireProtectedEmpty.output.parse(
        await call("retireProtectedEmpty", key, { key, previous }),
      );
    },
  });
}
