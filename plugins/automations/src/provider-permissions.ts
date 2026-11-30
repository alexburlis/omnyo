import type { PluginApi } from "@omnyo/plugin-sdk";
import type { AgentEnvironment, PermissionMode } from "./rpc-types.js";

type ProviderPermissionApi = {
  sdk: {
    providers: Pick<PluginApi["sdk"]["providers"], "list">;
  };
};

type TargetThreadPermissionApi = ProviderPermissionApi & {
  sdk: {
    threads: Pick<PluginApi["sdk"]["threads"], "get">;
  };
};

type ProviderRouting = NonNullable<
  Parameters<ProviderPermissionApi["sdk"]["providers"]["list"]>[0]
>;

export function assertAutomationProviderAllowed(provider: {
  id: string;
  capabilities: { interactiveOnly?: boolean };
}): void {
  if (provider.capabilities.interactiveOnly === true) {
    throw new Error(
      `Provider ${provider.id} is interactive-only and cannot be used in automations.`,
    );
  }
}

export async function assertAutomationTargetThreadAllowed(
  api: TargetThreadPermissionApi,
  targetThreadId: string,
): Promise<void> {
  let thread: unknown;

  try {
    thread = await api.sdk.threads.get({ threadId: targetThreadId });
  } catch {
    return;
  }

  const providerId =
    typeof thread === "object" && thread !== null
      ? (thread as { providerId?: unknown }).providerId
      : undefined;

  if (typeof providerId !== "string") return;
  const providers = await api.sdk.providers.list();
  const provider = providers.find((candidate) => candidate.id === providerId);

  if (provider !== undefined) {
    assertAutomationProviderAllowed(provider);
  }
}

export function providerRoutingForEnvironment(
  environment: AgentEnvironment,
): ProviderRouting {
  if (environment.type === "reuse") {
    return { environmentId: environment.environmentId };
  }

  if (environment.type === "host" && environment.hostId !== undefined) {
    return { hostId: environment.hostId };
  }

  return {};
}

export async function resolvePermissionMode(
  api: ProviderPermissionApi,
  providerId: string,
  requested: PermissionMode | undefined,
  routing: ProviderRouting = {},
): Promise<PermissionMode> {
  const providers = await api.sdk.providers.list(routing);
  const provider = providers.find((candidate) => candidate.id === providerId);

  if (provider === undefined || provider.available === false) {
    throw new Error(`Provider ${providerId} is not available.`);
  }

  assertAutomationProviderAllowed(provider);

  if (
    requested !== undefined &&
    !provider.capabilities.permissionModes.includes(requested)
  ) {
    throw new Error(
      `Permission mode ${requested} is not supported by provider ${providerId}.`,
    );
  }

  if (requested !== undefined) return requested;

  if (provider.capabilities.permissionModes.includes("auto")) {
    return "auto";
  }

  if (provider.capabilities.permissionModes.includes("full")) {
    return "full";
  }

  throw new Error(
    `Provider ${providerId} has no supported default permission mode.`,
  );
}
