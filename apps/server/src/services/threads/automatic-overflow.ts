import {
  getHost,
  getPluginKvValue,
  getProjectSourceByHost,
  type DbConnection,
  type EnvironmentRow,
} from "@omnyo/db";
import {
  MANAGED_FILE_PREFIX,
  pathLooksRuntimeReadable,
  type JsonValue,
} from "@omnyo/domain";
import { z } from "zod";
import type { AppDeps } from "../../types.js";
import { isHostConnected } from "../lib/entity-lookup.js";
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
    preferProjectSources: z.array(z.string()).optional(),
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
      preferProjectSources?: string[];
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
    ...(overflow.preferProjectSources
      ? { preferProjectSources: overflow.preferProjectSources }
      : {}),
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

export function availableStartHost(
  deps: Pick<AppDeps, "db" | "hub">,
  hostId: string,
) {
  const host = getHost(deps.db, hostId);

  return host?.phase === "active" &&
    host.type === "persistent" &&
    host.availability === "available" &&
    host.executionEnabled !== 0 &&
    isHostConnected(deps, hostId)
    ? host
    : null;
}

export function overflowDestinationReady(
  deps: Pick<AppDeps, "db" | "hub">,
  hostId: string,
) {
  return (
    availableStartHost(deps, hostId) !== null &&
    overflowHealth(deps, hostId).status === "healthy"
  );
}

export function referencesMachineFile(item: unknown): boolean {
  if (typeof item !== "object" || item === null) return false;
  const reference = item as { type?: unknown; path?: unknown };

  return (
    (reference.type === "localFile" || reference.type === "localImage") &&
    typeof reference.path === "string" &&
    (pathLooksRuntimeReadable(reference.path) ||
      reference.path.startsWith(MANAGED_FILE_PREFIX))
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

export function agentWorkspaceInstructions(
  db: DbConnection,
  environment: EnvironmentRow,
): string | null {
  if (
    environment.environmentProviderId !==
      TEMPORARY_COPY_ENVIRONMENT_PROVIDER_ID ||
    environment.environmentProviderPluginId !== "environment-temporary-copy"
  )
    return null;

  const inputs = environment.environmentProviderSelection?.inputs;

  if (
    !inputs ||
    typeof inputs !== "object" ||
    Array.isArray(inputs) ||
    inputs.folderSourceId === undefined
  )
    return null;

  const { sourceHostId, folderSourceId } = inputs;
  const safeId = /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/u;

  if (
    typeof sourceHostId !== "string" ||
    !safeId.test(sourceHostId) ||
    typeof folderSourceId !== "string" ||
    !safeId.test(folderSourceId)
  )
    throw new ApiError(
      409,
      "placement_refused",
      "Invalid project folder reference.",
    );

  const source = getProjectSourceByHost(
    db,
    environment.projectId,
    sourceHostId,
  );

  if (
    source?.id !== folderSourceId ||
    source.path !== inputs.sourcePath ||
    sourceHostId === environment.hostId
  )
    throw new ApiError(
      409,
      "placement_refused",
      "The original project folder changed.",
    );

  const local =
    typeof inputs.workerSourceId === "string"
      ? getProjectSourceByHost(db, environment.projectId, environment.hostId)
      : null;

  return [
    "This agent started on a free machine in an empty workspace. The project folder remains on the original machine. There is no automatic file sync.",
    "Choose where to run each step based on project state, available tools and hardware. Prefer local work when possible.",
    ...(local?.path &&
    local.id === inputs.workerSourceId &&
    safeId.test(local.id) &&
    safeId.test(environment.projectId)
      ? [
          `First check this machine's registered source ${local.id} in the output of omnyo project show ${environment.projectId} --json. Treat registration as a hint only. Verify repository identity, the exact commit, necessary files and tools. Use an isolated worktree for edits. Never guess which nested repository to use or overwrite a checkout. Batch necessary reads from the original machine. Keep searches, hashing and compatible tests here with verified inputs. Keep secrets and local edits on their original machine. Respect explicit machine choices.`,
        ]
      : []),

    "For authorized project commands on the original machine use `omnyo run --no-request-access --machine " +
      sourceHostId +
      " --source " +
      folderSourceId +
      " -- <argv...>`. This uses existing grants only. Respect denials.",
    "Before editing, verify the intended repository, branch and base revision and read applicable project instructions, including AGENTS.md. Keep machine-specific state and uncommitted changes on their original machine.",
    "For repeat work, reuse a verified checkout in the user's projects directory or clone an authorized repository there from its trusted remote. Fetch first, preserve local work and use a separate worktree when needed. Install ordinary dependencies with the project's documented commands. Keep approval, spending and launch limits in effect.",
    "Deliver changes using the project's normal workflow. Do not leave work only in the empty workspace or assume another machine has received it.",
  ].join(" ");
}

export function verifyCopySource(
  deps: Pick<AppDeps, "db" | "config" | "hub">,
  args: {
    projectId: string;
    ownerUserId: string;
    hostId: string;
    inputs: JsonValue | null;
    automaticOrigin?: string;
    idleOrigin?: string;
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

  const registered = getProjectSourceByHost(deps.db, projectId, source);

  if (
    source === hostId ||
    registered?.path !== inputs.sourcePath ||
    (inputs.folderSourceId !== undefined &&
      (!(automaticOrigin || args.idleOrigin) ||
        inputs.folderSourceId !== registered.id))
  )
    throw invalid();

  for (const id of [source, hostId])
    assertHostAllowsExecutionForUser(deps, {
      hostId: id,
      ownerUserId,
      ownerOnly: true,
    });

  if (inputs.localSource !== undefined) {
    const local = inputs.localSource;
    const match = getProjectSourceByHost(deps.db, projectId, hostId);

    if (
      !automaticOrigin ||
      args.idleOrigin !== undefined ||
      inputs.folderSourceId !== undefined ||
      inputs.includeLocalEdits !== false ||
      !local ||
      typeof local !== "object" ||
      Array.isArray(local) ||
      !match?.path ||
      local.id !== match.id ||
      local.path !== match.path
    )
      throw invalid();
  }

  if (args.idleOrigin !== undefined) {
    if (
      source !== args.idleOrigin ||
      typeof inputs.includeLocalEdits !== "boolean"
    )
      throw invalid();

    return;
  }

  if (automaticOrigin === undefined) {
    if (inputs.includeLocalEdits !== undefined) throw invalid();

    return;
  }

  const route = overflowRoute(deps.db, source, hostId);

  if (
    source !== automaticOrigin ||
    !overflowHookActive() ||
    route.kind !== "explicit" ||
    (inputs.localSource !== undefined &&
      !route.preferProjectSources?.includes(projectId)) ||
    route.includeLocalEdits !== inputs.includeLocalEdits
  )
    throw invalid();
}
