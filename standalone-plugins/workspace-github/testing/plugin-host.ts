import type { PluginApi } from "@omnyo/plugin-sdk";
import {
  createFakePluginHost as createSdkHost,
  type CreateFakePluginHostOptions,
  type FakePluginHost,
} from "@omnyo/plugin-sdk/testing";

export * from "@omnyo/plugin-sdk/testing";

function allowPersonal(api: PluginApi) {
  Object.defineProperty(api.server, "experimental_githubApp", {
    configurable: true,
    value: {
      status: async () => ({
        connected: false,
        repositories: [],
        appSlug: null,
        personalFallbackAllowed: true,
      }),
      issue: async () => {
        throw new Error("Personal fixture cannot issue App credentials");
      },
    },
  });
}

function preservePolicyOnReload(host: FakePluginHost): FakePluginHost {
  const reload = host.harness.lifecycle.reload.bind(host.harness.lifecycle);

  host.harness.lifecycle.reload = async (factory) => {
    const next = await reload(async (api) => {
      allowPersonal(api);
      await factory(api);
    });

    return preservePolicyOnReload(next);
  };

  return host;
}

// The personal permission is explicit even when testing legacy omitted settings.
export function createFakePluginHost(options: CreateFakePluginHostOptions = {}) {
  const host = createSdkHost(options);

  allowPersonal(host.api);

  return preservePolicyOnReload(host);
}
