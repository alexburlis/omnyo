import { createHash } from "node:crypto";
import { createServer } from "node:http";
import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import {
  createConnection,
  getInstalledPlugin,
  getPluginArtifact,
  migrate,
  setPluginSettingsValues,
  setInstalledPluginEnabled,
  getPluginSettingsValues,
  upsertInstalledPlugin,
} from "@omnyo/db";
import {
  PLUGIN_SDK_MAJOR,
  PLUGIN_SDK_VERSION,
  PLUGIN_SDK_PACKAGE_NAME,
  PLUGIN_RUNTIME_ABI,
} from "@omnyo/domain";
import type { PluginApplyUpdateRequest } from "@omnyo/server-contract";
import { createDeferredPromise } from "@omnyo/test-helpers";
import {
  createPluginService,
  type PluginService,
} from "../../../src/services/plugins/plugin-service.js";
import { createAiServiceRegistry } from "../../../src/services/ai/ai-service-registry.js";
import { createNoopTelemetryService } from "../../../src/services/system/telemetry.js";
import { setServerUpdateDraining } from "../../../src/services/system/server-update-drain.js";

import { verifyBuiltinPluginArtifact } from "../../../src/services/plugins/builtin-plugin-artifacts.js";
import { openSecretVault } from "../../../src/services/secret-storage/index.js";

const disposers: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const dispose of disposers.splice(0).reverse()) await dispose();
});

const builtinAppSources = {
  "1.0.0": 'export default function app() { return "1.0.0"; }',
  "1.0.1": 'export default function app() { return "1.0.1"; }',
  "1.0.2": 'export default function app() { return "1.0.2"; }',
};

function builtinServerSource(version: string): string {
  return `export default function plugin(api) {
    const schema = { "~standard": { version: 1, vendor: "fixture", validate: value => ({ value }) } };
    api.rpc.register({ version: { input: schema, output: schema } }, { version: () => ${JSON.stringify(version)} });
  }`;
}

function files(
  version: keyof typeof builtinAppSources,
  source = builtinServerSource(version),
  engines = {},
) {
  return {
    "package.json": JSON.stringify({
      name: "omnyo-plugin-omnyo--fixture",
      type: "module",
      version,
      engines,
      omnyo: {
        name: "Builtin fixture",
        description: "Independent artifact fixture",
        branding: { icon: "Zap" },
        server: "./dist/server.js",
        app: "./dist/app.js",
      },
    }),
    "dist/server.js": source,
    "dist/app.js": builtinAppSources[version],
    "dist/server.meta.json": JSON.stringify({
      artifactFormatVersion: 2,
      sdkPackage: PLUGIN_SDK_PACKAGE_NAME,
      runtimeAbi: PLUGIN_RUNTIME_ABI,
      pluginId: "omnyo--fixture",
      pluginVersion: version,
      sdkMajor: PLUGIN_SDK_MAJOR,
      sdkVersion: PLUGIN_SDK_VERSION,
      builtWith: { coreVersion: "1.0.0", pluginSdkVersion: PLUGIN_SDK_VERSION },
    }),
    "dist/app.meta.json": JSON.stringify({
      artifactFormatVersion: 2,
      sdkPackage: PLUGIN_SDK_PACKAGE_NAME,
      runtimeAbi: PLUGIN_RUNTIME_ABI,
      pluginId: "omnyo--fixture",
      pluginVersion: version,
      sdkMajor: PLUGIN_SDK_MAJOR,
      sdkVersion: PLUGIN_SDK_VERSION,
      builtWith: { coreVersion: "1.0.0", pluginSdkVersion: PLUGIN_SDK_VERSION },
    }),
  };
}

async function fixture(
  options: {
    stabilizationWindowMs?: number;
    afterPluginRollbackStateRestored?: () => Promise<void>;
    scheduleStabilizationWindow?: (
      durationMs: number,
      onElapsed: () => void,
    ) => () => void;
  } = {},
) {
  const root = await mkdtemp(join(tmpdir(), "omnyo-builtin-update-"));
  disposers.push(() => rm(root, { recursive: true, force: true }));
  const packaged = join(root, "packaged");

  const bundled = {
    name: "fixture",
    pluginId: "omnyo--fixture",
    rootDir: packaged,
    autoInstall: true,
    defaultEnabled: true,
  };

  for (const [path, content] of Object.entries(files("1.0.0"))) {
    await mkdir(join(packaged, path, ".."), { recursive: true });
    await writeFile(join(packaged, path), content);
  }

  const db = createConnection(":memory:");
  migrate(db);
  disposers.push(async () => {
    db.$client.close();
  });
  let service: PluginService | undefined;

  const restart = async (
    runtime = { appVersion: "1.0.0", appCommit: "a".repeat(40) },
  ) => {
    await service?.stop();

    const current = createPluginService({
      db,
      aiServices: createAiServiceRegistry(),
      telemetry: createNoopTelemetryService(),
      hub: {
        getDaemonSessionIdForHost: () => null,
        notifyPluginSignal: () => 0,
        notifySystem: () => {},
      },
      logger: {
        debug() {},
        error() {},
        info() {},
        warn() {},
      },
      dataDir: join(root, "data"),
      vault: await openSecretVault(join(root, "data")),
      ...runtime,
      bundledPlugins: [bundled],
      ...options,
      stabilizationWindowMs: options.stabilizationWindowMs ?? 0,
    });

    service = current;
    await current.start();

    return current;
  };

  const initialService = await restart();
  expect(
    initialService.list().find((plugin) => plugin.id === "omnyo--fixture")
      ?.status,
    JSON.stringify(initialService.list()),
  ).toBe("running");
  disposers.push(async () => {
    await service?.stop();
  });

  function candidate(
    contents = files("1.0.1"),
  ): Required<PluginApplyUpdateRequest> {
    const row = getInstalledPlugin(db, "omnyo--fixture");

    if (row === undefined) throw new Error("Fixture not registered");

    return {
      bundledCandidate: {
        expectedVersion: row.version,
        expectedArtifactId: row.activeArtifactId,
        files: Object.entries(contents).map(([path, content]) => ({
          path,
          base64: Buffer.from(content).toString("base64"),
          sha256: createHash("sha256").update(content).digest("hex"),
        })),
      },
    };
  }

  return {
    db,
    dataDir: join(root, "data"),
    service: initialService,
    restart,
    candidate,
    bundled,
  };
}

async function version(service: PluginService) {
  const handler = service.getRpcHandler("omnyo--fixture", "version");

  if (handler.outcome !== "found") throw new Error("Version RPC missing");

  return service.invokeRpcHandler(
    handler.owner,
    "version",
    handler.value,
    null,
    { kind: "client" },
    null,
  );
}

it("retains delivered builtin fixes while a runtime restart fences activation", async () => {
  const f = await fixture();
  const request = f.candidate();
  setServerUpdateDraining(f.db, true);

  try {
    expect(
      await f.service.applyUpdate("omnyo--fixture", request),
    ).toMatchObject({
      ok: false,
      error: expect.stringContaining("runtime is restarting"),
    });
    expect(
      await f.service.applyPublicBuiltinUpdate(
        "omnyo--fixture",
        request.bundledCandidate,
      ),
    ).toBe("deferred");
    await f.service.flushRegistrationOperations();
    expect(getInstalledPlugin(f.db, "omnyo--fixture")).toMatchObject({
      version: "1.0.0",
      activeArtifactId: null,
    });
    expect(await version(f.service)).toEqual({ ok: true, result: "1.0.0" });
  } finally {
    setServerUpdateDraining(f.db, false);
  }

  expect(
    (await f.service.applyUpdate("omnyo--fixture", f.candidate())).ok,
  ).toBe(true);
  expect(await version(f.service)).toEqual({ ok: true, result: "1.0.1" });
});

it.each(["succeeds", "fails"])(
  "wakes RPC callers when rollback of a running candidate %s",
  async (outcome) => {
    const id = "omnyo--fixture";
    const failure = "rollback interrupted before reload";
    const lookup = () => f.service.getRpcHandler(id, "version");
    const signal = AbortSignal.timeout(3000);
    let duringRollback: ReturnType<typeof lookup> | undefined;
    let ready: Promise<ReturnType<typeof lookup>> | undefined;

    const f = await fixture({
      stabilizationWindowMs: 1,
      scheduleStabilizationWindow: () => {
        throw new Error("force rollback of a running candidate");
      },
      afterPluginRollbackStateRestored: async () => {
        if (ready) return;
        duringRollback = lookup();
        ready = f.service.waitForPluginStartup(id, signal).then(lookup);

        if (outcome === "fails") throw new Error(failure);
      },
    });

    const result = await f.service.applyUpdate(id, f.candidate());
    expect(result.ok).toBe(false);
    expect(duringRollback).toMatchObject({
      outcome: "not-running",
      status: "starting",
    });

    if (outcome === "fails") {
      expect(result).toMatchObject({ error: failure });
      expect(await ready).toMatchObject({
        outcome: "not-running",
        status: "error",
        detail: null,
      });
    } else {
      expect((await ready)?.outcome).toBe("found");
    }

    expect(signal.aborted).toBe(false);
    const restored = outcome === "fails" ? await f.restart() : f.service;
    expect(await version(restored)).toEqual({ ok: true, result: "1.0.0" });
  },
);

it("flushes a failed in-flight builtin activation through rollback before runtime delivery verification", async () => {
  let failService = () => {};

  let received = () => {};

  const requested = new Promise<void>((resolve) => {
    received = resolve;
  });

  const failure = createServer((_request, response) => {
    failService = () => {
      response.statusCode = 500;
      response.end();
    };

    received();
  });

  await new Promise<void>((resolve) => failure.listen(0, "127.0.0.1", resolve));
  disposers.push(async () => {
    failure.closeAllConnections();
    await new Promise<void>((resolve, reject) =>
      failure.close((error) => (error ? reject(error) : resolve())),
    );
  });
  const address = failure.address();

  if (address === null || typeof address === "string")
    throw new Error("Failure fixture did not listen");
  let reachedWindow = () => {};

  const stabilizing = new Promise<void>((resolve) => {
    reachedWindow = resolve;
  });

  const f = await fixture({
    stabilizationWindowMs: 1,
    scheduleStabilizationWindow: () => {
      reachedWindow();

      return () => {};
    },
  });

  const updating = f.service.applyUpdate(
    "omnyo--fixture",
    f.candidate(
      files(
        "1.0.1",
        `export default function plugin(api) {
      api.background.service("pending-rollback", { async start() {
        const response = await fetch("http://127.0.0.1:${address.port}/");
        if (!response.ok) throw new Error("candidate failed while restart waited");
      }});
    }`,
      ),
    ),
  );

  await Promise.all([stabilizing, requested]);
  expect(getInstalledPlugin(f.db, "omnyo--fixture")?.version).toBe("1.0.1");
  setServerUpdateDraining(f.db, true);
  let flushed = false;

  const flushing = f.service.flushRegistrationOperations().then(() => {
    flushed = true;
  });

  await Promise.resolve();
  expect(flushed).toBe(false);
  failService();

  try {
    expect((await updating).ok).toBe(false);
    await flushing;
    expect(getInstalledPlugin(f.db, "omnyo--fixture")).toMatchObject({
      version: "1.0.0",
      activeArtifactId: null,
    });
    expect(await version(f.service)).toEqual({ ok: true, result: "1.0.0" });
  } finally {
    setServerUpdateDraining(f.db, false);
  }
});

it("activates a built builtin artifact and retains state and served bytes across restart and reload", async () => {
  const f = await fixture();
  expect(await version(f.service)).toEqual({ ok: true, result: "1.0.0" });
  setPluginSettingsValues(f.db, "omnyo--fixture", { retained: "value" });
  const outcome = await f.service.applyUpdate("omnyo--fixture", f.candidate());
  expect(outcome.ok, JSON.stringify(outcome)).toBe(true);
  expect(outcome).toMatchObject({
    ok: true,
    result: { applied: true, to: { version: "1.0.1" } },
  });
  expect(await version(f.service)).toEqual({ ok: true, result: "1.0.1" });
  await f.service.resumeMaintenancePlugins();
  expect(await version(f.service)).toEqual({ ok: true, result: "1.0.1" });
  const row = getInstalledPlugin(f.db, "omnyo--fixture");
  expect(row).toMatchObject({
    sourceKind: "builtin",
    version: "1.0.1",
    enabled: true,
  });
  expect(row?.activeArtifactId).not.toBeNull();
  expect(
    (await f.service.getSource("omnyo--fixture"))?.history[0]?.version,
  ).toMatch(/^builtin:[a-f0-9]{64}$/u);

  if (row === undefined) throw new Error("missing row");
  expect(await readFile(join(row.rootDir, "dist/app.js"), "utf8")).toContain(
    "1.0.1",
  );
  expect(getPluginSettingsValues(f.db, "omnyo--fixture")).toEqual({
    retained: "value",
  });
  const service = await f.restart();
  expect(getInstalledPlugin(f.db, "omnyo--fixture")?.activeArtifactId).toBe(
    row?.activeArtifactId,
  );
  expect((await service.reload("omnyo--fixture")).ok).toBe(true);
  expect(await version(service)).toEqual({ ok: true, result: "1.0.1" });
  expect(
    service.list().find((plugin) => plugin.id === "omnyo--fixture")?.status,
  ).toBe("running");
  f.bundled.defaultEnabled = false;
  await f.restart();
  expect(getInstalledPlugin(f.db, "omnyo--fixture")).toMatchObject({
    enabled: false,
    enabledFollowsDefault: true,
    activeArtifactId: row.activeArtifactId,
  });
  setInstalledPluginEnabled(f.db, "omnyo--fixture", true);
  await f.restart();
  expect(getInstalledPlugin(f.db, "omnyo--fixture")).toMatchObject({
    enabled: true,
    enabledFollowsDefault: false,
    activeArtifactId: row.activeArtifactId,
  });
});

it("applies same-version public fixes and recognizes the active bytes after restart", async () => {
  const f = await fixture();
  const id = "omnyo--fixture";
  const contents = files("1.0.0");
  contents["dist/app.js"] += "\n// public patch";
  const { bundledCandidate } = f.candidate(contents);
  setPluginSettingsValues(f.db, id, { retained: "value" });

  expect(await f.service.applyPublicBuiltinUpdate(id, bundledCandidate)).toBe(
    "updated",
  );
  const row = getInstalledPlugin(f.db, id);

  if (row === undefined || row.activeArtifactId === null)
    throw new Error("Missing public builtin artifact");
  expect(row).toMatchObject({
    source: "builtin:fixture",
    enabled: true,
    version: "1.0.0",
  });
  expect(
    getPluginArtifact(f.db, row.activeArtifactId)?.bundledRootDir,
  ).toBeNull();
  expect(await readFile(join(row.rootDir, "dist/app.js"), "utf8")).toContain(
    "// public patch",
  );
  expect(getPluginSettingsValues(f.db, id)).toEqual({ retained: "value" });

  const service = await f.restart();
  expect(
    await service.applyPublicBuiltinUpdate(id, {
      files: [...bundledCandidate.files].reverse(),
    }),
  ).toBe("current");
  expect(getInstalledPlugin(f.db, id)?.activeArtifactId).toBe(
    row.activeArtifactId,
  );
});

it("replaces a public overlay with packaged bytes when the compiled runtime changes at the same path", async () => {
  const f = await fixture();
  const id = "omnyo--fixture";
  const { bundledCandidate } = f.candidate();

  async function expectLoadedPackage(
    service: PluginService,
    version: keyof typeof builtinAppSources,
  ) {
    const handler = service.getRpcHandler(id, "version");

    if (handler.outcome !== "found") throw new Error("Version RPC missing");
    const expected = files(version);
    const serverEntry = join(f.bundled.rootDir, "dist/server.js");
    const appEntry = join(f.bundled.rootDir, "dist/app.js");
    expect(handler.owner.manifest).toMatchObject({ version, serverEntry });
    expect(service.getAppAsset(id, "js")?.path).toBe(appEntry);

    const [server, app] = await Promise.all([
      readFile(serverEntry, "utf8"),
      readFile(appEntry, "utf8"),
    ]);

    expect(server).toBe(expected["dist/server.js"]);
    expect(app).toBe(expected["dist/app.js"]);
  }

  setPluginSettingsValues(f.db, id, { retained: "value" });
  expect(await f.service.applyPublicBuiltinUpdate(id, bundledCandidate)).toBe(
    "updated",
  );
  expect(await version(f.service)).toEqual({ ok: true, result: "1.0.1" });

  await Promise.all(
    Object.entries(files("1.0.2")).map(([path, bytes]) =>
      writeFile(join(f.bundled.rootDir, path), bytes),
    ),
  );
  await f.service.setEnabled(id, false);

  const next = await f.restart({
    appVersion: "1.0.0",
    appCommit: "b".repeat(40),
  });

  expect(getInstalledPlugin(f.db, id)).toMatchObject({
    source: "builtin:fixture",
    activeArtifactId: null,
    version: "1.0.2",
    rootDir: f.bundled.rootDir,
    enabled: false,
    enabledFollowsDefault: false,
  });
  expect(getPluginSettingsValues(f.db, id)).toEqual({ retained: "value" });
  await next.setEnabled(id, true);
  await expectLoadedPackage(next, "1.0.2");

  await Promise.all(
    Object.entries(files("1.0.0")).map(([path, bytes]) =>
      writeFile(join(f.bundled.rootDir, path), bytes),
    ),
  );
  const rollback = await f.restart();
  await expectLoadedPackage(rollback, "1.0.0");
  expect(getInstalledPlugin(f.db, id)?.activeArtifactId).toBeNull();
});

it("refuses a stale public overlay when the new packaged plugin cannot load", async () => {
  const f = await fixture();
  const id = "omnyo--fixture";
  const { bundledCandidate } = f.candidate();
  expect(await f.service.applyPublicBuiltinUpdate(id, bundledCandidate)).toBe(
    "updated",
  );
  await rename(
    join(f.bundled.rootDir, "package.json"),
    join(f.bundled.rootDir, "missing-package.json"),
  );

  const next = await f.restart({
    appVersion: "1.1.0",
    appCommit: "b".repeat(40),
  });

  expect(next.list().find((plugin) => plugin.id === id)).toMatchObject({
    status: "error",
    statusDetail: expect.stringContaining("different compiled runtime"),
  });
  expect(next.getRpcHandler(id, "version").outcome).not.toBe("found");
});

it("preserves disabled builtins and user-installed plugin sources during public updates", async () => {
  const f = await fixture();
  const id = "omnyo--fixture";
  const { bundledCandidate } = f.candidate();
  await f.service.setEnabled(id, false);
  const disabled = getInstalledPlugin(f.db, id);

  expect(await f.service.applyPublicBuiltinUpdate(id, bundledCandidate)).toBe(
    "skipped",
  );
  expect(getInstalledPlugin(f.db, id)).toEqual(disabled);

  upsertInstalledPlugin(f.db, {
    id,
    source: `path:${f.bundled.rootDir}`,
    sourceIntent: { kind: "path", canonicalPath: f.bundled.rootDir },
    exactResolution: { kind: "path" },
    provenance: { kind: "direct" },
    updateState: {
      lastCheckAt: null,
      availableCompatibleVersion: null,
      newestIncompatibleVersion: null,
      statusDetail: null,
    },
    activeArtifactId: null,
    rootDir: f.bundled.rootDir,
    version: "1.0.0",
    enabled: true,
    enabledFollowsDefault: false,
  });
  const userInstalled = getInstalledPlugin(f.db, id);
  expect(userInstalled?.sourceKind).toBe("path");

  expect(await f.service.applyPublicBuiltinUpdate(id, bundledCandidate)).toBe(
    "skipped",
  );
  expect(getInstalledPlugin(f.db, id)).toEqual(userInstalled);

  await f.restart({ appVersion: "1.1.0", appCommit: "b".repeat(40) });
  expect(getInstalledPlugin(f.db, id)).toEqual(userInstalled);
});

it("defers a public builtin update while a plugin caller is active", async () => {
  const f = await fixture();
  const id = "omnyo--fixture";
  const candidate = files("1.0.0");
  candidate["dist/server.js"] = builtinServerSource("same-version patch");
  const { bundledCandidate } = f.candidate(candidate);
  const handler = f.service.getRpcHandler(id, "version");

  if (handler.outcome !== "found") throw new Error("Version RPC missing");
  const response = createDeferredPromise<string>();

  const running = f.service.invokeRpcHandler(
    handler.owner,
    "version",
    { ...handler.value, handler: () => response.promise },
    null,
    { kind: "client" },
    null,
  );

  try {
    expect(await f.service.applyPublicBuiltinUpdate(id, bundledCandidate)).toBe(
      "deferred",
    );
    expect(getInstalledPlugin(f.db, id)?.activeArtifactId).toBeNull();
  } finally {
    response.resolve("1.0.0");
  }

  expect(await running).toEqual({ ok: true, result: "1.0.0" });
  expect(await f.service.applyPublicBuiltinUpdate(id, bundledCandidate)).toBe(
    "updated",
  );

  const queued = await f.service.invokeRpcHandler(
    handler.owner,
    "version",
    handler.value,
    null,
    { kind: "client" },
    null,
  );

  expect(queued.ok).toBe(false);
  expect(await version(f.service)).toEqual({
    ok: true,
    result: "same-version patch",
  });
  const restarted = await f.restart();
  expect(await version(restarted)).toEqual({
    ok: true,
    result: "same-version patch",
  });
});

it("does not reopen an unconfirmed reply across deferred, rolled back and successful public updates", async () => {
  const { connectorFixture } = await import(
    new URL(
      "../../../../../plugins/automations/src/bot-connector-fixture.ts",
      import.meta.url,
    ).href
  );

  const receipts = connectorFixture();
  const f = await fixture();
  const id = "omnyo--fixture";

  const loaded = () => {
    const handler = f.service.getRpcHandler(id, "version");

    if (handler.outcome !== "found") throw new Error("Missing version handler");

    return handler;
  };

  const handler = loaded();
  const initial = receipts.attach(handler.owner.handle.api);
  const replyId = initial.seed();
  const draft = await initial.read(replyId);
  const digest = draft.review.digest;

  const approved = await initial.change({
    action: "approve",
    replyId,
    version: draft.version,
    digest,
  });

  const held = await initial.change({
    action: "send",
    replyId,
    version: approved.version,
    digest,
  });

  expect(held.delivery.phase).toBe("uncertain");
  const pending = createDeferredPromise<string>();

  const call = f.service.invokeRpcHandler(
    handler.owner,
    "version",
    { ...handler.value, handler: () => pending.promise },
    null,
    { kind: "client" },
    null,
  );

  const update = f.candidate(files("1.0.2")).bundledCandidate;

  try {
    expect(await f.service.applyPublicBuiltinUpdate(id, update)).toBe(
      "deferred",
    );
    expect(await initial.read(replyId)).toEqual(held);
  } finally {
    pending.resolve("1.0.0");
  }

  await call;

  const failed = f.candidate(
    files(
      "1.0.1",
      "export default function plugin() { throw new Error('failed activation'); }",
    ),
  );

  await expect(
    f.service.applyPublicBuiltinUpdate(id, failed.bundledCandidate),
  ).rejects.toThrow("was rolled back");
  const restored = receipts.attach(loaded().owner.handle.api);
  expect(await restored.read(replyId)).toEqual(held);
  expect(await f.service.applyPublicBuiltinUpdate(id, update)).toBe("updated");
  const after = receipts.attach(loaded().owner.handle.api);
  await expect(
    after.change({
      action: "send",
      replyId,
      version: approved.version,
      digest,
    }),
  ).rejects.toThrow();
  expect(await after.read(replyId)).toEqual(held);
  expect(receipts.calls).toHaveLength(1);
});

it("rolls back a public builtin candidate whose activation fails", async () => {
  const f = await fixture();
  const id = "omnyo--fixture";

  const { bundledCandidate } = f.candidate(
    files(
      "1.0.1",
      "export default function plugin() { throw new Error('candidate failure'); }",
    ),
  );

  await expect(
    f.service.applyPublicBuiltinUpdate(id, bundledCandidate),
  ).rejects.toThrow("was rolled back");
  expect(getInstalledPlugin(f.db, id)).toMatchObject({
    source: "builtin:fixture",
    version: "1.0.0",
    activeArtifactId: null,
  });
  expect(await version(f.service)).toEqual({ ok: true, result: "1.0.0" });
});

it("retires an override once a different runtime bundles its own copy", async () => {
  const f = await fixture();
  setPluginSettingsValues(f.db, "omnyo--fixture", { retained: "value" });
  const outcome = await f.service.applyUpdate("omnyo--fixture", f.candidate());
  expect(outcome.ok, JSON.stringify(outcome)).toBe(true);
  const override = getInstalledPlugin(f.db, "omnyo--fixture")?.activeArtifactId;
  expect(override).not.toBeNull();
  const nextRuntime = join(f.bundled.rootDir, "..", "next-runtime");

  for (const [path, content] of Object.entries(files("1.0.2"))) {
    await mkdir(join(nextRuntime, path, ".."), { recursive: true });
    await writeFile(join(nextRuntime, path), content);
  }

  f.bundled.rootDir = nextRuntime;
  const service = await f.restart();
  expect(await version(service)).toEqual({ ok: true, result: "1.0.2" });
  expect(getInstalledPlugin(f.db, "omnyo--fixture")).toMatchObject({
    activeArtifactId: null,
    rootDir: nextRuntime,
    version: "1.0.2",
    enabled: true,
  });
  expect(getPluginSettingsValues(f.db, "omnyo--fixture")).toEqual({
    retained: "value",
  });
});

it("rejects stale, incompatible, corrupt and traversing candidates before switching the builtin", async () => {
  const f = await fixture();
  const bad = f.candidate();

  if (bad.bundledCandidate === undefined) throw new Error("missing candidate");
  bad.bundledCandidate.files[0].path = "../package.json";

  const incompatible = f.candidate(
    files("1.0.1", undefined, { omnyoPluginSdk: ">=999.0.0" }),
  );

  const corrupt = f.candidate();

  if (corrupt.bundledCandidate === undefined)
    throw new Error("missing candidate");
  corrupt.bundledCandidate.files[0].sha256 = "0".repeat(64);
  const stale = f.candidate();

  if (stale.bundledCandidate === undefined)
    throw new Error("missing candidate");
  stale.bundledCandidate.expectedVersion = "0.0.0";
  const wrong = files("1.0.1");
  wrong["package.json"] = wrong["package.json"].replace(
    "omnyo-plugin-omnyo--fixture",
    "omnyo-plugin-omnyo--other",
  );
  const missing = f.candidate();

  if (missing.bundledCandidate === undefined)
    throw new Error("missing candidate");
  missing.bundledCandidate.files = missing.bundledCandidate.files.filter(
    (file) => file.path !== "dist/server.js",
  );
  const host = f.candidate();

  if (host.bundledCandidate === undefined) throw new Error("missing candidate");
  const hostPackage = JSON.parse(files("1.0.1")["package.json"]);
  hostPackage.omnyo.host = "./dist/host.js";

  const hostFiles = {
    "package.json": JSON.stringify(hostPackage),
    "dist/host.js": "export default function host() {}",
    "dist/host.meta.json": JSON.stringify({
      ...JSON.parse(files("1.0.1")["dist/server.meta.json"]),
      artifactDigest: "0".repeat(64),
    }),
  };

  const hostCandidate = f.candidate({ ...files("1.0.1"), ...hostFiles });

  for (const request of [
    bad,
    incompatible,
    corrupt,
    stale,
    f.candidate(wrong),
    missing,
    hostCandidate,
  ]) {
    expect((await f.service.applyUpdate("omnyo--fixture", request)).ok).toBe(
      false,
    );
    expect(getInstalledPlugin(f.db, "omnyo--fixture")?.version).toBe("1.0.0");
    expect(
      f.service.list().find((plugin) => plugin.id === "omnyo--fixture")?.status,
    ).toBe("running");
    expect(await version(f.service)).toEqual({ ok: true, result: "1.0.0" });
  }
});

it("restores the previous builtin after failed activation and refuses tampered bytes on restart", async () => {
  const f = await fixture();
  expect(
    (
      await f.service.applyUpdate(
        "omnyo--fixture",
        f.candidate(
          files(
            "1.0.1",
            "export default function plugin() { throw new Error('candidate failure'); }",
          ),
        ),
      )
    ).ok,
  ).toBe(false);
  expect(getInstalledPlugin(f.db, "omnyo--fixture")?.version).toBe("1.0.0");
  expect(
    (await f.service.applyUpdate("omnyo--fixture", f.candidate())).ok,
  ).toBe(true);
  const row = getInstalledPlugin(f.db, "omnyo--fixture");

  if (row === undefined) throw new Error("missing row");
  await writeFile(
    join(row.rootDir, "dist/server.js"),
    "throw new Error('tampered');",
  );
  const service = await f.restart();
  expect(getInstalledPlugin(f.db, "omnyo--fixture")?.activeArtifactId).toBe(
    row.activeArtifactId,
  );
  expect(
    service.list().find((plugin) => plugin.id === "omnyo--fixture")?.status,
  ).toBe("error");
});

it("emits canonical builtin inventories and retains finite legacy bytes across restart", async () => {
  const f = await fixture();
  expect(
    (await f.service.applyUpdate("omnyo--fixture", f.candidate())).ok,
  ).toBe(true);
  const row = getInstalledPlugin(f.db, "omnyo--fixture");

  if (row === undefined || row.activeArtifactId === null)
    throw new Error("Missing artifact");
  const canonical = join(row.rootDir, ".omnyo-builtin-files.json");
  const legacyV1 = join(row.rootDir, ".bb-builtin-files.json");
  const raw = await readFile(canonical);
  await expect(readFile(legacyV1)).rejects.toMatchObject({ code: "ENOENT" });
  const artifact = getPluginArtifact(f.db, row.activeArtifactId);
  const history = (await f.service.getSource("omnyo--fixture"))?.history;
  expect(artifact?.contentHash).toBe(
    createHash("sha256").update(raw).digest("hex"),
  );
  await rename(canonical, legacyV1);
  const service = await f.restart();
  expect(await version(service)).toEqual({ ok: true, result: "1.0.1" });
  expect(await readFile(legacyV1)).toEqual(raw);
  await expect(readFile(canonical)).rejects.toMatchObject({ code: "ENOENT" });
  expect(getInstalledPlugin(f.db, "omnyo--fixture")).toMatchObject({
    activeArtifactId: row.activeArtifactId,
    rootDir: row.rootDir,
    version: row.version,
  });
  expect(getPluginArtifact(f.db, row.activeArtifactId)).toEqual(artifact);
  expect((await service.getSource("omnyo--fixture"))?.history).toEqual(history);
});

it("refuses dual builtin inventories before verification effects even when bytes match", async () => {
  const f = await fixture();
  expect(
    (await f.service.applyUpdate("omnyo--fixture", f.candidate())).ok,
  ).toBe(true);
  const row = getInstalledPlugin(f.db, "omnyo--fixture");

  if (row === undefined || row.activeArtifactId === null)
    throw new Error("Missing artifact");
  const raw = await readFile(join(row.rootDir, ".omnyo-builtin-files.json"));
  const artifact = getPluginArtifact(f.db, row.activeArtifactId);
  const history = (await f.service.getSource("omnyo--fixture"))?.history;
  await writeFile(join(row.rootDir, ".bb-builtin-files.json"), raw);
  await expect(
    verifyBuiltinPluginArtifact({ db: f.db, dataDir: f.dataDir, row }),
  ).rejects.toThrow("Ambiguous bundled plugin inventories");
  expect(getInstalledPlugin(f.db, "omnyo--fixture")).toMatchObject({
    activeArtifactId: row.activeArtifactId,
    rootDir: row.rootDir,
    version: row.version,
  });
  expect(getPluginArtifact(f.db, row.activeArtifactId)).toEqual(artifact);
  expect((await f.service.getSource("omnyo--fixture"))?.history).toEqual(
    history,
  );
  expect(
    await readFile(join(row.rootDir, ".omnyo-builtin-files.json")),
  ).toEqual(raw);
  expect(await readFile(join(row.rootDir, ".bb-builtin-files.json"))).toEqual(
    raw,
  );
});

it("rejects supplied inventory metadata before staging candidate files", async () => {
  const f = await fixture();
  const history = (await f.service.getSource("omnyo--fixture"))?.history;

  for (const names of [
    [".omnyo-builtin-files.json"],
    [".bb-builtin-files.json"],
    [".omnyo-public-builtin-runtime.json"],
    [".omnyo-builtin-files.json", ".bb-builtin-files.json"],
  ]) {
    const request = f.candidate({
      ...files("1.0.1"),
      ...Object.fromEntries(names.map((name) => [name, "[]"])),
    });

    expect((await f.service.applyUpdate("omnyo--fixture", request)).ok).toBe(
      false,
    );
    expect(getInstalledPlugin(f.db, "omnyo--fixture")).toMatchObject({
      activeArtifactId: null,
      rootDir: f.bundled.rootDir,
      version: "1.0.0",
    });
    expect((await f.service.getSource("omnyo--fixture"))?.history).toEqual(
      history,
    );

    const cache = await readdir(join(f.dataDir, "plugins/cache/builtin")).catch(
      (error: unknown) => {
        if (
          error instanceof Error &&
          "code" in error &&
          error.code === "ENOENT"
        )
          return [];
        throw error;
      },
    );

    expect(cache).toEqual([]);
  }
});
