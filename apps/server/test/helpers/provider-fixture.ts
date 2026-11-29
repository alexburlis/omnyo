import { setProjectGitRemoteUrlIfMissing } from "@omnyo/db";
import type {
  PluginDispatchEnvironmentIntent,
  PluginEnvironmentProviderDeclaration,
  PluginHookName,
} from "@omnyo/plugin-sdk";
import type { PluginEnvironmentProviderValidateContext } from "@omnyo/plugin-sdk/environment-provider";
import type { PluginMachineProviderCreateContext } from "@omnyo/plugin-sdk/machine-provider";
import {
  validatePluginEnvironmentProviderDeclaration,
  validatePluginMachineProviderDeclaration,
} from "@omnyo/plugin-sdk/internal/host-policy";
import { z } from "zod";
import {
  setPluginEnvironmentProviderBridge,
  type PluginEnvironmentCompositionRecord,
  type PluginEnvironmentProviderRecord,
} from "../../src/services/plugins/plugin-environment-provider-registry.js";
import {
  invokePluginInline,
  setPluginHookProvider,
  type PluginHookRegistration,
} from "../../src/services/plugins/plugin-hook-registry.js";
import { setPluginMachineProviderBridge } from "../../src/services/plugins/plugin-machine-provider-registry.js";
import {
  providerOperations,
  type TestEnvironmentProviderContext,
  type TestProviderDecision,
} from "./provider-decisions.js";
import {
  seedEnvironment,
  seedHostSession,
  seedProjectWithSource,
} from "./seed.js";
import type { TestAppHarness } from "./test-app.js";

export interface FakeEnvironmentProviderTarget {
  id?: string;
  remove?: PluginEnvironmentProviderDeclaration["remove"];
  provision: (
    context: TestEnvironmentProviderContext,
  ) => TestProviderDecision | Promise<TestProviderDecision>;
  requiresProjectCheckout?: boolean;
  requiresGitCheckout?: boolean;
  requiresGitRemote?: boolean;
  requiresProjectless?: boolean;
  inputs?: z.ZodType;
  validate?: (
    context: PluginEnvironmentProviderValidateContext,
  ) =>
    | import("@omnyo/plugin-sdk").PluginEnvironmentValidateDecision
    | Promise<import("@omnyo/plugin-sdk").PluginEnvironmentValidateDecision>;
  availability?: PluginEnvironmentProviderDeclaration["availability"];
}

export function installEnvironmentTargets(
  fakes: FakeEnvironmentProviderTarget[],
  compositions: PluginEnvironmentCompositionRecord[] = [],
  options: { pluginId?: string; defaultId?: string } = {},
): void {
  const pluginId = options.pluginId ?? "sandbox";
  const defaultId = options.defaultId ?? "container";

  const records: PluginEnvironmentProviderRecord[] = fakes.map((fake) => ({
    pluginId,
    provider: validatePluginEnvironmentProviderDeclaration({
      id: fake.id ?? defaultId,
      displayName: "Fake container",
      description: "Prepare a workspace for this thread.",
      icon: "Folder",
      requires: {
        projectCheckout: fake.requiresProjectCheckout ?? false,
        gitCheckout: fake.requiresGitCheckout ?? false,
        gitRemote: fake.requiresGitRemote ?? false,
        projectless: fake.requiresProjectless ?? false,
      },
      ...(fake.inputs === undefined ? {} : { inputs: fake.inputs }),
      ...(fake.validate === undefined ? {} : { validate: fake.validate }),
      ...(fake.availability === undefined
        ? {}
        : { availability: fake.availability }),
      ...providerOperations(fake.provision),
      ...(fake.remove === undefined ? {} : { remove: fake.remove }),
    }),
  }));

  setPluginEnvironmentProviderBridge({
    listEnvironmentCompositions: () => compositions,
    listEnvironmentProviders: () => records,
    getEnvironmentProvider: (id) =>
      records.find((record) => record.provider.id === id),
    invokeProvider: (_pluginId, _label, run) => invokePluginInline(run),
    decisionTimeoutMs: 10_000,
  });
}

export function installEnvironmentTarget(
  fake: FakeEnvironmentProviderTarget | null,
  options: { pluginId?: string; defaultId?: string } = {},
): void {
  installEnvironmentTargets(fake === null ? [] : [fake], [], options);
}

export function installEnvironmentIntentProbe(): PluginDispatchEnvironmentIntent[] {
  const environmentIntents: PluginDispatchEnvironmentIntent[] = [];

  const registry: {
    [K in PluginHookName]: PluginHookRegistration<K>[];
  } = { "message.dispatch": [] };

  registry["message.dispatch"].push({
    pluginId: "observer",
    handler: (context) => {
      if (context.environmentIntent !== null) {
        environmentIntents.push(context.environmentIntent);
      }

      return { action: "proceed" } as const;
    },
  });
  setPluginHookProvider({
    listHooks: (hook) => registry[hook],
    invokeHook: async (_pluginId, _label, run) => ({
      ok: true,
      value: await run(),
    }),
    decisionTimeoutMs: 10_000,
  });

  return environmentIntents;
}

export function seedEnvironmentTargetFixture(
  harness: TestAppHarness,
  hostId: string,
  args: {
    environmentProviderId?: string;
    pluginId?: string;
    workspacePath?: string;
  } = {},
) {
  const workspacePath =
    args.workspacePath ?? "/tmp/environment-providers-project";

  const { host, session } = seedHostSession(harness.deps, { id: hostId });

  const { project } = seedProjectWithSource(harness.deps, {
    hostId: host.id,
    path: workspacePath,
  });

  const environment = seedEnvironment(harness.deps, {
    hostId: host.id,
    projectId: project.id,
    path: workspacePath,
    ...(args.environmentProviderId === undefined
      ? {}
      : {
          environmentProviderId: args.environmentProviderId,
          environmentProviderPluginId: args.pluginId ?? "sandbox",
        }),
  });

  return { environment, host, project, session };
}

export function installCompositionMachine(
  create: (
    context: PluginMachineProviderCreateContext,
  ) => Promise<
    | { status: "created"; name: string; resource: Record<string, never> }
    | { status: "failed"; message: string }
  >,
  inputs?: z.ZodType,
  options: { pluginId?: string; defaultId?: string } = {},
): void {
  const machine = {
    pluginId: "cloud",
    provider: validatePluginMachineProviderDeclaration({
      description: "Provision a test machine.",
      icon: "Terminal",
      id: "test-machine",
      displayName: "Test machine",
      ...(inputs === undefined ? {} : { inputs }),
      create,
      reconcileCleanup: async () => ({ status: "removed" as const }),
      remove: async () => ({ status: "removed" as const }),
    }),
  };

  setPluginMachineProviderBridge({
    listMachineProviders: () => [machine],
    getMachineProvider: (id) =>
      id === machine.provider.id ? machine : undefined,
    invokeProvider: async (_pluginId, _label, run) => ({
      ok: true,
      value: await run(),
    }),
    decisionTimeoutMs: 10_000,
  });
  installEnvironmentTargets(
    [
      {
        id: "project-checkout",
        requiresProjectCheckout: true,
        provision: () => ({ action: "wait", reason: "Waiting" }),
      },
    ],
    [
      {
        pluginId: "cloud",
        composition: {
          id: "test-sandbox",
          displayName: "Test sandbox",
          description: "Prepare a workspace for this thread.",
          icon: "Cloud",
          machineProviderId: "test-machine",
          environmentProviderId: "project-checkout",
        },
      },
    ],
    options,
  );
}

export function seedGitRemoteProject(
  harness: TestAppHarness,
  hostId: string,
  remoteUrl = "https://example.test/project.git",
) {
  const { host, session } = seedHostSession(harness.deps, { id: hostId });
  const { project } = seedProjectWithSource(harness.deps, { hostId: host.id });
  setProjectGitRemoteUrlIfMissing(
    harness.db,
    harness.hub,
    project.id,
    remoteUrl,
  );

  return { host, project, session };
}
