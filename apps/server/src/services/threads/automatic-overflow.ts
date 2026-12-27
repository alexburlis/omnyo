import {
  getPluginKvValue,
  getProjectSourceByHost,
  type DbConnection,
} from "@omnyo/db";
import { pathLooksRuntimeReadable, type JsonValue } from "@omnyo/domain";
import { z } from "zod";
import type { AppDeps } from "../../types.js";
import { ApiError } from "../../errors.js";
import { DEFAULT_ENVIRONMENT_PROVIDER_ID as providers } from "../environments/environment-provider-ids.js";
import { pluginHookProvider } from "../plugins/plugin-extension-bridge.js";
import { assertHostAllowsExecutionForUser } from "./thread-host-admission.js";
import type { ThreadProvisionEnvironmentIntent } from "./thread-startup-store.js";

export const TEMPORARY_COPY_ENVIRONMENT_PROVIDER_ID = "temporary-copy";

export const OVERFLOW_PLUGIN_ID = "concurrency-limit";

const routingSchema = z.object({
  overflow: z.object({
    enabled: z.boolean(),
    hosts: z.array(
      z.object({ hostId: z.string(), takesOverflow: z.boolean() }),
    ),
    origins: z
      .array(
        z.object({
          hostId: z.string(),
          enabled: z.boolean(),
          destinationHostIds: z.array(z.string()),
          includeLocalEdits: z.boolean().optional(),
          existingChats: z
            .enum(["off", "automatic", "include-older"])
            .optional(),
        }),
      )
      .optional(),
  }),
});

type Route =
  | { kind: "legacy" }
  | { kind: "disabled" }
  | {
      kind: "explicit";
      includeLocalEdits: boolean;
      existingChats: "off" | "automatic" | "include-older";
    };

export function overflowRoute(
  db: DbConnection,
  origin: string,
  target?: string,
): Route {
  const raw = getPluginKvValue(db, OVERFLOW_PLUGIN_ID, "configuration");

  if (raw === undefined) return { kind: "legacy" };
  let value: unknown;

  try {
    value = JSON.parse(raw);
  } catch {
    return { kind: "disabled" };
  }

  const parsed = routingSchema.safeParse(value);

  if (!parsed.success) return { kind: "disabled" };
  const { overflow } = parsed.data;

  if (
    !overflow.enabled ||
    overflow.hosts.some((h) => h.hostId === target && !h.takesOverflow)
  )
    return { kind: "disabled" };

  if (!overflow.origins) return { kind: "legacy" };
  const rule = overflow.origins.find((o) => o.hostId === origin);

  if (
    !rule?.enabled ||
    !rule.destinationHostIds.some(
      (id) =>
        id !== origin &&
        (target === undefined || target === id) &&
        !overflow.hosts.some((h) => h.hostId === id && !h.takesOverflow),
    )
  )
    return { kind: "disabled" };

  return {
    kind: "explicit",
    includeLocalEdits: rule.includeLocalEdits === true,
    existingChats: rule.existingChats ?? "off",
  };
}

export function overflowHookActive(): boolean {
  return (
    pluginHookProvider()
      ?.listHooks("message.dispatch")
      .some((h) => h.pluginId === OVERFLOW_PLUGIN_ID) === true
  );
}

export function overflowHealth(deps: Pick<AppDeps, "hub">, hostId: string) {
  const sessionId = deps.hub.getDaemonSessionIdForHost(hostId);

  return deps.hub.machineHealth.read(
    hostId,
    sessionId ? deps.hub.getDaemonLastHeardAt(sessionId) : null,
  );
}

export function referencesMachineFile(item: unknown): boolean {
  if (typeof item !== "object" || item === null) return false;
  const reference = item as { type?: unknown; path?: unknown };

  return (
    (reference.type === "localFile" || reference.type === "localImage") &&
    typeof reference.path === "string" &&
    pathLooksRuntimeReadable(reference.path)
  );
}

export function isDefaultCheckout(
  inputs: JsonValue | null,
  sourcePath?: string | null,
): boolean {
  return (
    inputs === null ||
    (typeof inputs === "object" &&
      !Array.isArray(inputs) &&
      Object.keys(inputs).every(
        (key) =>
          key === "path" && sourcePath != null && inputs.path === sourcePath,
      ))
  );
}

export function canRouteStart(
  db: DbConnection,
  projectId: string,
  intent: ThreadProvisionEnvironmentIntent,
): boolean {
  if (
    intent.type !== "provider" ||
    intent.machine.type !== "existing" ||
    intent.machine.clonePath !== undefined
  )
    return false;

  switch (intent.environmentProviderId) {
    case providers.personalWorkspace:
      return true;
    case providers.projectCheckout:
      return isDefaultCheckout(
        intent.inputs,
        getProjectSourceByHost(db, projectId, intent.machine.hostId)?.path,
      );
    case providers.gitWorktree:
      return !isAdoptFormWorktreeInputs(intent.inputs);
    default:
      return false;
  }
}

export function isAdoptFormWorktreeInputs(inputs: JsonValue | null): boolean {
  return (
    typeof inputs === "object" &&
    inputs !== null &&
    !Array.isArray(inputs) &&
    inputs.kind === "existing"
  );
}

export function verifyCopySource(
  deps: Pick<AppDeps, "db" | "config" | "hub">,
  args: {
    projectId: string;
    ownerUserId: string;
    hostId: string;
    inputs: JsonValue | null;
    automaticOrigin?: string;
  },
): void {
  const { inputs, hostId, ownerUserId, projectId, automaticOrigin } = args;

  const invalid = () =>
    new ApiError(
      409,
      "placement_refused",
      "The source checkout or overflow permission changed. Choose the machine again.",
    );

  if (
    !inputs ||
    typeof inputs !== "object" ||
    Array.isArray(inputs) ||
    typeof inputs.sourceHostId !== "string" ||
    typeof inputs.sourcePath !== "string"
  )
    throw invalid();
  const source = inputs.sourceHostId;

  if (
    source === hostId ||
    getProjectSourceByHost(deps.db, projectId, source)?.path !==
      inputs.sourcePath
  )
    throw invalid();

  for (const id of [source, hostId])
    assertHostAllowsExecutionForUser(deps, {
      hostId: id,
      ownerUserId,
      ownerOnly: true,
    });

  if (automaticOrigin === undefined) {
    if (inputs.includeLocalEdits !== undefined) throw invalid();

    return;
  }

  const route = overflowRoute(deps.db, source, hostId);

  if (
    source !== automaticOrigin ||
    !overflowHookActive() ||
    route.kind !== "explicit" ||
    route.includeLocalEdits !== inputs.includeLocalEdits
  )
    throw invalid();
}
