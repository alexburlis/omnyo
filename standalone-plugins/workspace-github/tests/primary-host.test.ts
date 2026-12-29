import { createFakePluginHost } from "../testing/plugin-host";
import { expect, it, vi } from "vitest";
import plugin from "../server";

it("preserves allowed personal GitHub on the primary host when the connection selector is omitted", async () => {
  const calls: string[] = [];
  let primaryHostId: string | null = null;

  const { api, harness } = createFakePluginHost({
    sdk: {
      hosts: { list: async () => [] },
      system: { config: async () => ({ primaryHostId }) },
      projects: { list: async () => [] },
      plugins: { getSettings: async () => ({ ok: true, schema: {}, values: {} }) },
    },
    experimental_callHostRpc: async (call) => {
      calls.push(`${call.method}@${call.hostId}`);

      if (call.method === "authStatus") return { state: "ready", error: null };

      return { repos: [], problems: [] };
    },
  });

  try {
    await plugin(api);
    expect(await harness.behavior.callRpc("status", null)).toMatchObject({
      ghState: "unavailable",
      ghError: "The machine running Omnyo is not connected, so GitHub CLI cannot run.",
    });
    expect(calls).toEqual([]);
    primaryHostId = "host_server";
    expect(await harness.behavior.callRpc("status", null)).toMatchObject({
      ghState: "unavailable",
    });
    await vi.waitFor(async () => {
      expect(await harness.behavior.callRpc("status", null)).toMatchObject({
        ghState: "ready",
        ghError: null,
      });
    });
    expect(calls).toEqual(["authStatus@host_server"]);
  } finally {
    await harness.lifecycle.dispose();
  }
});

it("enters needs-configuration instead of crashing startup when GitHub App is unavailable", async () => {
  const { api, harness } = createFakePluginHost({
    sdk: {
      hosts: { list: async () => [] },
      system: { config: async () => ({ primaryHostId: "host_server" }) },
      projects: { list: async () => [] },
      plugins: { getSettings: async () => ({ ok: true, schema: {}, values: {} }) },
    },
  });

  Object.defineProperty(api.server, "experimental_githubApp", {
    configurable: true,
    value: undefined,
  });

  try {
    await expect(plugin(api)).resolves.toBeUndefined();
    expect(await harness.behavior.callRpc("status", null)).toMatchObject({
      ghOk: false,
      ghState: "needs_configuration",
      ghError: "Connect the workspace GitHub App",
    });
  } finally {
    await harness.lifecycle.dispose();
  }
});

it("enters needs-configuration instead of crashing startup when personal fallback is denied", async () => {
  const { api, harness } = createFakePluginHost({
    settings: { connection: "personal" },
    sdk: {
      hosts: { list: async () => [] },
      system: { config: async () => ({ primaryHostId: "host_server" }) },
      projects: { list: async () => [] },
      plugins: { getSettings: async () => ({ ok: true, schema: {}, values: {} }) },
    },
  });

  Object.defineProperty(api.server, "experimental_githubApp", {
    configurable: true,
    value: {
      status: async () => ({
        connected: false,
        repositories: [],
        appSlug: null,
        personalFallbackAllowed: false,
      }),
      issue: async () => {
        throw new Error("App disconnected");
      },
    },
  });

  try {
    await expect(plugin(api)).resolves.toBeUndefined();
    expect(await harness.behavior.callRpc("status", null)).toMatchObject({
      ghOk: false,
      ghState: "needs_configuration",
      ghError: "Personal GitHub access is not authorized",
    });
  } finally {
    await harness.lifecycle.dispose();
  }
});
