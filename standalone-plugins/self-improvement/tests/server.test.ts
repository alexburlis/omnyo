import assert from "node:assert/strict";
import { test } from "node:test";
import { createFakePluginHost } from "@omnyo/plugin-sdk/testing";
import plugin from "../server";

function startPlugin() {
  const host = createFakePluginHost({ pluginId: "self-improvement" });

  plugin(host.api);

  return host;
}

test("defaults read as null until saved, so the dialog opens with the composer's usual choices", async () => {
  const { harness } = startPlugin();

  try {
    assert.equal(await harness.callRpc("config"), null);
    assert.deepEqual(await harness.runCli(["config", "--json"]), {
      exitCode: 0,
      stdout: "null",
      stderr: "",
    });
  } finally {
    await harness.dispose();
  }
});

test("saved defaults are read back", async () => {
  const config = {
    environmentId: "env-1",
    providerId: "claude-code",
    model: "opus",
    reasoningLevel: "medium",
  };

  const { api, harness } = startPlugin();

  try {
    await api.storage.kv.set("config", config);
    assert.deepEqual(await harness.callRpc("config"), config);
  } finally {
    await harness.dispose();
  }
});
