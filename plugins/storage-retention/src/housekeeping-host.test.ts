import { housekeepingStageBudget } from "./housekeeping-budget.js";
import fs from "node:fs/promises";
import path from "node:path";
import { scratchDirectory } from "./managed-test-fixture.js";
import { randomUUID } from "node:crypto";
import { afterEach, expect, it } from "vitest";
import {
  defineRpcContract,
  experimental_defineHostEntry,
} from "@omnyo/plugin-sdk";
import { experimental_createHostEntryHarness } from "@omnyo/plugin-sdk/testing/host";
import {
  createHousekeepingHost,
  formatHeldTempReasons,
  housekeepingHelpers,
} from "./housekeeping-host.js";
import { NATIVE_HOUSEKEEPING_STAGES } from "./housekeeping/index.js";
import {
  defaultHousekeepingBudget,
  housekeepingHostContract,
  type HousekeepingRun,
  type HousekeepingStage,
} from "./housekeeping-contract.js";

const stubNativeStages = async (): Promise<HousekeepingStage[]> =>
  NATIVE_HOUSEKEEPING_STAGES.map((name) => ({
    name,
    state: "complete" as const,
    reason: "skipped_not_due: test-stub",
    items: 0,
    bytes: 0,
  }));

const directories: string[] = [];

const completions: Promise<void>[] = [];

const releases: (() => void)[] = [];

afterEach(async () => {
  for (const release of releases.splice(0)) release();
  await Promise.all(completions.splice(0));

  for (const directory of directories.splice(0)) {
    await fs.rm(directory, { recursive: true });
    await expect(fs.stat(directory)).rejects.toMatchObject({ code: "ENOENT" });
  }
});

function run(overrides: Partial<HousekeepingRun> = {}): HousekeepingRun {
  return {
    id: randomUUID(),
    mode: "apply",
    state: "planned",
    startedAt: Date.now(),
    finishedAt: null,
    registrationRevision: null,
    bindingsDigest: null,
    budget: { ...defaultHousekeepingBudget },
    reserved: { items: 0, bytes: 0 },
    stages: [],
    reason: null,
    ...overrides,
  };
}

async function directory() {
  const directory = await scratchDirectory("housekeeping-host-fixture-");

  directories.push(directory);

  return directory;
}

function completion() {
  let resolve = () => {};

  const promise = new Promise<void>((done) => {
    resolve = done;
  });

  completions.push(promise);

  return { promise, resolve };
}

it("has no external policy by default and retains one worker through a concurrent apply", async () => {
  const dataDir = await directory();
  let release = () => {};

  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });

  releases.push(release);
  const closed = completion();
  let entered = () => {};

  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });

  let recoveries = 0;
  let leases = 0;

  const native = createHousekeepingHost({
    dataDir,
    retainWorker: () => {
      leases++;

      return {
        dispose() {
          leases--;
          closed.resolve();
        },
      };
    },
    recoverTemps: async () => {
      recoveries++;
      entered();
      await gate;

      return [];
    },
    runNativeStages: stubNativeStages,
  });

  expect(await native.state()).toEqual({
    registration: null,
    currentRun: null,
    lastRun: null,
  });
  const request = run();

  const [first, duplicate] = await Promise.all([
    native.start({ run: request }),
    native.start({ run: request }),
  ]);

  expect(first.id).toBe(duplicate.id);
  expect(leases).toBe(1);
  await started;
  expect(recoveries).toBe(1);
  await expect(native.start({ run: run() })).rejects.toThrow("already active");
  release();
  await closed.promise;
  expect(leases).toBe(0);
  const state = await native.state();
  expect(state.currentRun).toBeNull();
  expect(state.lastRun).toMatchObject({
    id: request.id,
    state: "completed",
    stages: [
      { name: "process-private-temp", state: "complete" },
      ...NATIVE_HOUSEKEEPING_STAGES.map((name) => ({
        name,
        state: "complete",
      })),
    ],
  });
  expect(state.registration).toBeNull();
});

it("preserves every completed run identity after later runs and process restart", async () => {
  const dataDir = await directory();
  let recoveries = 0;
  const terminal = new Map<string, () => void>();

  const native = createHousekeepingHost({
    dataDir,
    retainWorker: () => ({ dispose() {} }),
    recoverTemps: async () => {
      recoveries++;

      return [];
    },
    runNativeStages: stubNativeStages,
    changed: (id) => {
      void native.run({ id }).then((value) => {
        if (value.finishedAt !== null) terminal.get(id)?.();
      });
    },
  });

  const first = run();
  const firstDone = completion();
  terminal.set(first.id, firstDone.resolve);
  await native.start({ run: first });
  await firstDone.promise;
  const second = run();
  const secondDone = completion();
  terminal.set(second.id, secondDone.resolve);
  await native.start({ run: second });
  await secondDone.promise;

  const restarted = createHousekeepingHost({
    dataDir,
    retainWorker: () => ({ dispose() {} }),
    recoverTemps: async () => {
      recoveries++;

      return [];
    },
  });

  expect(await restarted.start({ run: first })).toMatchObject({
    id: first.id,
    state: "completed",
  });
  expect(await restarted.run({ id: first.id })).toMatchObject({
    id: first.id,
    state: "completed",
  });
  expect(recoveries).toBe(2);
});

it.each([
  { label: "worker stopped mid-stage", state: "running" as const },
  { label: "uncertain failure", state: "held" as const },
])(
  "holds a process temporary stage left running ($label) without replay and admits the next run",
  async ({ state }) => {
    const dataDir = await directory();

    const pending = run({
      state,
      finishedAt: state === "held" ? Date.now() : null,
      reason:
        state === "held"
          ? "The cleanup outcome is uncertain. Reconcile the existing run; no cleanup was replayed."
          : null,
      stages: [
        {
          name: "process-private-temp",
          state: "running",
          reason: null,
          items: 0,
          bytes: 0,
        },
      ],
    });

    await fs.mkdir(path.join(dataDir, "housekeeping-v1"));
    await fs.writeFile(
      path.join(dataDir, "housekeeping-v1", "state.json"),
      JSON.stringify({
        registration: null,
        currentRun: pending,
        lastRun: null,
        preview: null,
      }),
    );
    let recoveries = 0;
    const closed = completion();

    const native = createHousekeepingHost({
      dataDir,
      retainWorker: () => ({
        dispose() {
          closed.resolve();
        },
      }),
      recoverTemps: async () => {
        recoveries++;

        return [];
      },
      runNativeStages: stubNativeStages,
    });

    const reconciled = await native.state();
    expect(reconciled.currentRun).toBeNull();
    expect(reconciled.lastRun).toMatchObject({
      id: pending.id,
      state: "held",
      reserved: { items: 0, bytes: 0 },
      stages: [
        {
          name: "process-private-temp",
          state: "held",
          items: null,
          bytes: null,
          reason: expect.stringContaining("not replayed"),
        },
      ],
    });
    expect(await native.run({ id: pending.id })).toMatchObject({
      state: "held",
      stages: [{ name: "process-private-temp", state: "held" }],
    });
    expect(recoveries).toBe(0);

    const next = run();
    expect(await native.start({ run: next })).toMatchObject({
      id: next.id,
      state: "planned",
    });
    await closed.promise;
    expect(recoveries).toBe(1);
    expect((await native.state()).lastRun).toMatchObject({
      id: next.id,
      state: "completed",
    });
  },
);

it("holds a reserved journal left running after restart and never launches its replacement", async () => {
  const dataDir = await directory();

  const pending = run({
    state: "running",
    reserved: { items: 3, bytes: 1024 },
    stages: [],
  });

  await fs.mkdir(path.join(dataDir, "housekeeping-v1"));
  await fs.writeFile(
    path.join(dataDir, "housekeeping-v1", "state.json"),
    JSON.stringify({
      registration: null,
      currentRun: pending,
      lastRun: null,
      preview: null,
    }),
  );
  let recoveries = 0;

  const native = createHousekeepingHost({
    dataDir,
    retainWorker: () => ({ dispose() {} }),
    recoverTemps: async () => {
      recoveries++;

      return [];
    },
  });

  expect((await native.state()).currentRun).toMatchObject({
    id: pending.id,
    state: "held",
    reason: expect.stringContaining("not replayed"),
  });
  await expect(native.start({ run: run() })).rejects.toThrow("already active");
  expect(recoveries).toBe(0);
});

it("preview uses only inspection and leaves active provider allocations untouched", async () => {
  const dataDir = await directory();
  const closed = completion();
  let applies = 0;

  const native = createHousekeepingHost({
    dataDir,
    retainWorker: () => ({
      dispose() {
        closed.resolve();
      },
    }),
    inspectTemps: async () => [
      {
        allocationId: "provider-active",
        pluginId: "provider",
        origin: "provider-bridge",
        tempDir: "/unused-active-provider",
        status: "active",
        reason: "The provider process is still running.",
        sizeBytes: null,
      },
    ],
    recoverTemps: async () => {
      applies++;

      return [];
    },
    runNativeStages: stubNativeStages,
  });

  const request = run({ mode: "preview" });
  await native.start({ run: request });
  await closed.promise;
  expect(await native.run({ id: request.id })).toMatchObject({
    state: "completed",
    stages: [
      { name: "process-private-temp", items: 0, bytes: 0 },
      ...NATIVE_HOUSEKEEPING_STAGES.map((name) => ({
        name,
        state: "complete",
      })),
    ],
  });
  expect(applies).toBe(0);
});

async function sourceFixture(root: string) {
  const sourceDirectory = path.join(root, "source");
  await fs.mkdir(sourceDirectory);

  for (const name of housekeepingHelpers)
    await fs.writeFile(path.join(sourceDirectory, name), "\n");

  for (const name of ["review-policy.toml", "storage-watch.toml"])
    await fs.writeFile(path.join(root, name), "\n");
  const policyPath = path.join(root, "policy.toml");
  await fs.writeFile(policyPath, "approved = true\n");

  return {
    sourceDirectory,
    policyPath,
    pythonPath: await fs.realpath("/usr/bin/python3"),
  };
}

it.runIf(process.platform === "darwin")(
  "reports a stopped Kasten daemon as skipped with zero removals",
  async () => {
    const root = await directory();
    const source = await sourceFixture(root);
    const policyPath = path.join(root, "policy-docker-kasten.toml");
    await fs.writeFile(policyPath, "approved_kasten = true\n");
    await fs.writeFile(
      path.join(source.sourceDirectory, "housekeeping.py"),
      [
        "import hashlib, json, pathlib, sys",
        "args = dict(zip(sys.argv[2::2], sys.argv[3::2]))",
        "receipt = json.dumps({'mode': 'apply', 'docker': {'status': 'local-daemon-stopped'}}).encode()",
        "pathlib.Path(args['--state-directory'], args['--run-id'] + '-docker-kasten.json').write_bytes(receipt)",
        "stage = {'name': 'docker-kasten', 'state': 'complete', 'reason': 'native-removal-counts-and-bytes-unmeasured', 'items': None, 'bytes': None, 'reportSha256': hashlib.sha256(receipt).hexdigest()}",
        "print(json.dumps({'schema': 1, 'runId': args['--run-id'], 'state': 'completed', 'bindingsDigest': args['--expected-bindings'], 'stages': [stage], 'reserved': {'items': 0, 'bytes': 0}}))",
      ].join("\n"),
    );
    const closed = completion();

    const native = createHousekeepingHost({
      dataDir: path.join(root, "data"),
      retainWorker: () => ({ dispose: closed.resolve }),
      recoverTemps: async () => [],
    });

    const preview = await native.adapterPreview({
      ...source,
      namedPolicies: { "docker-kasten": policyPath },
    });

    const registration = await native.adapterAdopt({
      revision: preview.revision,
      previewDigest: preview.previewDigest,
    });

    const request = run({
      registrationRevision: registration.revision,
      bindingsDigest: registration.bindingsDigest,
    });

    await native.start({ run: request });
    await closed.promise;
    expect(await native.run({ id: request.id })).toMatchObject({
      state: "completed",
      stages: expect.arrayContaining([
        {
          name: "docker-kasten",
          state: "skipped",
          reason: "local-daemon-stopped",
          items: 0,
          bytes: 0,
        },
      ]),
    });
  },
);

it.runIf(process.platform === "darwin")(
  "binds the named Kasten policy separately and refuses changed profile bytes",
  async () => {
    const root = await directory();
    const source = await sourceFixture(root);
    const policyPath = path.join(root, "policy-docker-kasten.toml");
    await fs.writeFile(policyPath, "approved_kasten = true\n");

    const native = createHousekeepingHost({
      dataDir: path.join(root, "data"),
      retainWorker: () => ({ dispose() {} }),
    });

    const preview = await native.adapterPreview({
      ...source,
      namedPolicies: { "docker-kasten": policyPath },
    });

    expect(preview.bindings.namedPolicies["docker-kasten"]?.path).toBe(
      policyPath,
    );
    expect(preview.stages).toContain("docker-kasten");
    expect(preview.stages).toContain("runtime-discovery");
    expect(preview.stages).not.toContain("cold-cache");
    expect(preview.stages).not.toContain("developer-cache");
    await fs.appendFile(policyPath, "changed = true\n");
    await expect(
      native.adapterAdopt({
        revision: preview.revision,
        previewDigest: preview.previewDigest,
      }),
    ).rejects.toThrow("changed");
    expect((await native.state()).registration).toBeNull();
  },
);

it.runIf(process.platform === "darwin")(
  "requires exact fresh preview and hashes physical runtime, policy, helpers and configuration",
  async () => {
    const root = await directory();
    const source = await sourceFixture(root);

    const native = createHousekeepingHost({
      dataDir: path.join(root, "data"),
      retainWorker: () => ({ dispose() {} }),
    });

    await fs.appendFile(source.policyPath, "\n# omnyo:developer-cache-v1\n");
    const preview = await native.adapterPreview(source);
    expect(preview.stages).toEqual([
      "release-retention",
      "reviewed-retention",
      "periodic",
      "verified-extracts",
      "developer-cache",
      "simulators",
      "devtools",
      "worktrees",
      "trace-retention",
      "docker",
      "docker-kasten",
      "apple-storage",
      "closed-logs",
      "review-inventory",
      "storage-watch",
      "resource-watchdog",
      "runtime-discovery",
    ]);
    expect(Object.keys(preview.bindings.helpers)).toHaveLength(17);
    expect(Object.keys(preview.bindings.configuration)).toEqual([
      "review-policy.toml",
      "storage-watch.toml",
    ]);
    await expect(
      native.adapterAdopt({
        revision: 1,
        previewDigest: preview.previewDigest,
      }),
    ).rejects.toThrow("changed");
    await fs.appendFile(source.policyPath, "changed = true\n");
    await expect(
      native.adapterAdopt({
        revision: 0,
        previewDigest: preview.previewDigest,
      }),
    ).rejects.toThrow("inputs changed");
    const fresh = await native.adapterPreview(source);
    const before = await fs.readFile(source.policyPath, "utf8");

    const registration = await native.adapterAdopt({
      revision: 0,
      previewDigest: fresh.previewDigest,
    });

    expect(registration).toMatchObject({
      revision: 1,
      bindingsDigest: fresh.bindingsDigest,
    });
    expect(await fs.readFile(source.policyPath, "utf8")).toBe(before);
    await fs.appendFile(
      path.join(source.sourceDirectory, "cleanup.py"),
      "changed\n",
    );
    expect(
      await native.start({
        run: run({
          registrationRevision: registration.revision,
          bindingsDigest: registration.bindingsDigest,
        }),
      }),
    ).toMatchObject({
      state: "held",
      reason: expect.stringContaining("changed"),
    });
    expect((await native.state()).currentRun).toBeNull();
  },
);

it.runIf(process.platform === "darwin")(
  "refuses symbolic-link source and helper adoption and confirms exact removal",
  async () => {
    const root = await directory();
    const source = await sourceFixture(root);

    const native = createHousekeepingHost({
      dataDir: path.join(root, "data"),
      retainWorker: () => ({ dispose() {} }),
    });

    const linked = path.join(root, "linked");
    await fs.symlink(source.sourceDirectory, linked);
    await expect(
      native.adapterPreview({ ...source, sourceDirectory: linked }),
    ).rejects.toThrow("physical");
    const preview = await native.adapterPreview(source);
    await native.adapterAdopt({
      revision: 0,
      previewDigest: preview.previewDigest,
    });
    await expect(
      native.adapterRemove({
        revision: 1,
        previewDigest: preview.previewDigest,
      }),
    ).rejects.toThrow("fresh preview");
    const removal = await native.adapterPreview(source);
    await native.adapterRemove({
      revision: 1,
      previewDigest: removal.previewDigest,
    });
    expect((await native.state()).registration).toBeNull();
    const helper = path.join(source.sourceDirectory, "cleanup.py");
    await fs.unlink(helper);
    await fs.symlink(source.policyPath, helper);
    await expect(native.adapterPreview(source)).rejects.toThrow("physical");
  },
);

it.runIf(process.platform === "darwin")(
  "a real Python child finishes after caller cancellation and releases its worker only after its receipt",
  async () => {
    const root = await directory();
    const source = await sourceFixture(root);
    await fs.writeFile(
      path.join(source.sourceDirectory, "housekeeping.py"),
      [
        "import json, pathlib, sys, time",
        "args = dict(zip(sys.argv[2::2], sys.argv[3::2]))",
        "time.sleep(0.08)",
        "pathlib.Path(args['--state-directory'], 'child-finished').write_text('finished')",
        "result = {'schema': 1, 'runId': args['--run-id'], 'state': 'completed', 'reason': None, 'bindingsDigest': args['--expected-bindings'], 'stages': [{'name': 'periodic', 'state': 'complete', 'reason': None, 'items': 0, 'bytes': 0}], 'reserved': {'items': 0, 'bytes': 0}}",
        "print(json.dumps(result))",
      ].join("\n"),
    );
    const closed = completion();
    let leases = 0;
    let inspectionEntered = () => {};

    const inspected = new Promise<void>((resolve) => {
      inspectionEntered = resolve;
    });

    const native = createHousekeepingHost({
      dataDir: path.join(root, "data"),
      retainWorker: () => {
        throw new Error("This fixture requires an active SDK worker lease.");
      },
      inspectTemps: async () => {
        inspectionEntered();

        return [];
      },
    });

    const preview = await native.adapterPreview(source);

    const registration = await native.adapterAdopt({
      revision: preview.revision,
      previewDigest: preview.previewDigest,
    });

    const controller = new AbortController();

    const entry = experimental_defineHostEntry({
      contract: defineRpcContract({
        start: housekeepingHostContract.housekeepingHostStart,
      }),
      handlers: {
        async start(input, context) {
          const result = await native.start(input, () => {
            const lease = context.experimental_retainWorker();
            leases++;

            return {
              dispose() {
                void lease.dispose().then(() => {
                  leases--;
                  closed.resolve();
                });
              },
            };
          });

          await new Promise<void>((resolve) => {
            if (context.signal.aborted) resolve();
            else
              context.signal.addEventListener("abort", () => resolve(), {
                once: true,
              });
          });

          return result;
        },
      },
    });

    const harness = experimental_createHostEntryHarness(entry);

    const request = run({
      mode: "preview",
      registrationRevision: registration.revision,
      bindingsDigest: registration.bindingsDigest,
    });

    const launch = harness.experimental_call(
      "start",
      { run: request },
      { signal: controller.signal },
    );

    await inspected;
    controller.abort();
    await launch;
    expect(leases).toBe(1);
    await closed.promise;
    expect(leases).toBe(0);
    expect(
      await fs.readFile(
        path.join(root, "data", "housekeeping-v1", "child-finished"),
        "utf8",
      ),
    ).toBe("finished");
    expect(await native.run({ id: request.id })).toMatchObject({
      state: "completed",
      stages: [
        { name: "process-private-temp", state: "complete" },
        { name: "periodic", state: "complete" },
      ],
    });
    await harness.experimental_dispose();
  },
);

it.runIf(process.platform === "darwin")(
  "a failed process temporary stage stays held while local policy stages still run",
  async () => {
    const root = await directory();
    const source = await sourceFixture(root);
    await fs.writeFile(
      path.join(source.sourceDirectory, "housekeeping.py"),
      [
        "import json, sys",
        "args = dict(zip(sys.argv[2::2], sys.argv[3::2]))",
        "result = {'schema': 1, 'runId': args['--run-id'], 'state': 'completed', 'reason': None, 'bindingsDigest': args['--expected-bindings'], 'stages': [{'name': 'worktrees', 'state': 'complete', 'reason': None, 'items': 2, 'bytes': 2048}], 'reserved': {'items': 0, 'bytes': 0}}",
        "print(json.dumps(result))",
      ].join("\n"),
    );
    const closed = completion();
    let recoveries = 0;

    const native = createHousekeepingHost({
      dataDir: path.join(root, "data"),
      retainWorker: () => ({
        dispose() {
          closed.resolve();
        },
      }),
      recoverTemps: async () => {
        recoveries++;
        throw new Error("ENOENT: journal closed during the scan");
      },
    });

    const preview = await native.adapterPreview(source);

    const registration = await native.adapterAdopt({
      revision: preview.revision,
      previewDigest: preview.previewDigest,
    });

    const request = run({
      registrationRevision: registration.revision,
      bindingsDigest: registration.bindingsDigest,
    });

    await native.start({ run: request });
    await closed.promise;
    const state = await native.state();
    expect(state.currentRun).toBeNull();
    expect(state.lastRun).toMatchObject({
      id: request.id,
      state: "held",
      reserved: { items: 0, bytes: 0 },
      stages: [
        {
          name: "process-private-temp",
          state: "held",
          items: null,
          bytes: null,
          reason: expect.stringContaining(
            "ENOENT: journal closed during the scan",
          ),
        },
        { name: "worktrees", state: "complete", items: 2, bytes: 2048 },
      ],
    });
    expect(recoveries).toBe(1);
  },
);

it.runIf(process.platform === "darwin").each([
  {
    label: "native",
    stageName: "devtools",
    reserved: { items: 0, bytes: 0 },
    terminal: true,
  },
  {
    label: "shared",
    stageName: "periodic",
    reserved: { items: 17, bytes: 1024 },
    terminal: false,
  },
])(
  "preserves authoritative $label reservations and future admission across restart",
  async ({ stageName, reserved, terminal }) => {
    const root = await directory();
    const source = await sourceFixture(root);

    const receipt = {
      schema: 1,
      state: "held",
      reason: "stage-outcome-requires-reconciliation",
      stages: [
        {
          name: stageName,
          state: "held",
          reason: "Removal accounting is unavailable.",
          items: null,
          bytes: null,
          uncertain: true,
          reportPath: "/private/report",
          childPid: 123,
          reservation: reserved,
        },
      ],
      reserved,
    };

    await fs.writeFile(
      path.join(source.sourceDirectory, "housekeeping.py"),
      [
        "import json, sys",
        "args = dict(zip(sys.argv[2::2], sys.argv[3::2]))",
        `result = json.loads(${JSON.stringify(JSON.stringify(receipt))})`,
        "result.update(runId=args['--run-id'], bindingsDigest=args['--expected-bindings'])",
        "print(json.dumps(result))",
      ].join("\n"),
    );
    const closed = completion();

    const native = createHousekeepingHost({
      dataDir: path.join(root, "data"),
      retainWorker: () => ({
        dispose() {
          closed.resolve();
        },
      }),
      recoverTemps: async () => [],
    });

    const preview = await native.adapterPreview(source);

    const registration = await native.adapterAdopt({
      revision: 0,
      previewDigest: preview.previewDigest,
    });

    const request = run({
      registrationRevision: registration.revision,
      bindingsDigest: registration.bindingsDigest,
    });

    await native.start({ run: request });
    await closed.promise;
    const first = await native.state();
    const observed = terminal ? first.lastRun : first.currentRun;
    expect(observed).toMatchObject({
      state: "held",
      reserved,
      stages: [
        { name: "process-private-temp" },
        {
          name: stageName,
          items: null,
          bytes: null,
          reason: "Removal accounting is unavailable.",
        },
      ],
    });

    if (terminal) expect(first.currentRun).toBeNull();
    expect(observed?.stages[1]).not.toHaveProperty("reportPath");
    expect(observed?.stages[1]).not.toHaveProperty("childPid");

    const restarted = createHousekeepingHost({
      dataDir: path.join(root, "data"),
      retainWorker: () => ({ dispose() {} }),
      recoverTemps: async () => [],
    });

    const status = await restarted.state();
    expect(terminal ? status.lastRun : status.currentRun).toMatchObject({
      id: request.id,
      state: "held",
      reserved,
    });

    const next = run({
      registrationRevision: registration.revision,
      bindingsDigest: registration.bindingsDigest,
    });

    if (terminal) {
      expect(status.currentRun).toBeNull();
      const nextClosed = completion();
      expect(
        await restarted.start({ run: next }, () => ({
          dispose() {
            nextClosed.resolve();
          },
        })),
      ).toMatchObject({ id: next.id, state: "planned" });
      await nextClosed.promise;
      expect((await restarted.state()).lastRun?.id).toBe(next.id);
    } else
      await expect(restarted.start({ run: next })).rejects.toThrow(
        "already active",
      );
  },
);

it
  .runIf(process.platform === "darwin")
  .each([
    "zero-reservation",
    "interrupted-storage-watch",
    "shared-reservation",
    "wrong-run",
    "wrong-binding",
    "running-state",
    "running-stage",
    "symlink",
    "hardlink",
    "missing",
    "malformed-reservation",
    "oversized",
  ])(
  "source drift accepts only a bound physical terminal receipt: %s",
  async (variant) => {
    const root = await directory();
    const source = await sourceFixture(root);
    const dataDir = path.join(root, "data");

    const native = createHousekeepingHost({
      dataDir,
      retainWorker: () => ({ dispose() {} }),
    });

    const preview = await native.adapterPreview(source);

    const registration = await native.adapterAdopt({
      revision: 0,
      previewDigest: preview.previewDigest,
    });

    const pending = run({
      registrationRevision: registration.revision,
      bindingsDigest: registration.bindingsDigest,
      state: "held",
      reserved:
        variant === "interrupted-storage-watch"
          ? { items: 0, bytes: 0 }
          : { items: 100, bytes: 10 * 1024 ** 3 },
      stages: [
        {
          name:
            variant === "interrupted-storage-watch"
              ? "storage-watch"
              : "local-policy",
          state: "running",
          reason: null,
          items: null,
          bytes: null,
        },
      ],
    });

    const stateDirectory = path.join(dataDir, "housekeeping-v1");

    const receipt = {
      schema: 1,
      runId: variant === "wrong-run" ? randomUUID() : pending.id,
      state: variant === "running-state" ? "running" : "held",
      bindingsDigest:
        variant === "wrong-binding"
          ? "f".repeat(64)
          : registration.bindingsDigest,
      reason: "The native stage outcome remains unknown.",
      stages: [
        {
          name: "simulators",
          state: variant === "running-stage" ? "running" : "held",
          reason:
            "The original native outcome remains unknown and must not replay.",
          items: null,
          bytes: null,
          uncertain: true,
        },
      ],
      reserved:
        variant === "shared-reservation"
          ? { items: 17, bytes: 1024 }
          : variant === "malformed-reservation"
            ? { items: -1, bytes: 0 }
            : { items: 0, bytes: 0 },
    };

    const text =
      JSON.stringify(receipt) +
      (variant === "oversized" ? " ".repeat(1024 * 1024) : "");

    const receiptPath = path.join(stateDirectory, `${pending.id}.json`);

    if (variant === "symlink" || variant === "hardlink") {
      const external = path.join(root, "external-receipt.json");
      await fs.writeFile(external, text);

      if (variant === "symlink") await fs.symlink(external, receiptPath);
      else await fs.link(external, receiptPath);
    } else if (variant !== "missing") await fs.writeFile(receiptPath, text);

    if (variant === "zero-reservation") {
      const old = new Date(1000);
      await fs.utimes(receiptPath, old, old);

      for (let index = 0; index < 25; index++) {
        await fs.writeFile(
          path.join(stateDirectory, `run-${randomUUID()}.json`),
          "{}",
        );
      }

      const interrupted = run({ state: "running" });
      await fs.writeFile(
        path.join(stateDirectory, "state.json"),
        JSON.stringify({
          registration,
          currentRun: interrupted,
          lastRun: null,
          preview: null,
        }),
      );
      expect((await native.state()).lastRun?.id).toBe(interrupted.id);
      expect(await fs.readFile(receiptPath, "utf8")).toBe(text);
    }

    await fs.writeFile(
      path.join(stateDirectory, "state.json"),
      JSON.stringify({
        registration,
        currentRun: pending,
        lastRun: null,
        preview: null,
      }),
    );

    await fs.appendFile(
      path.join(source.sourceDirectory, "cleanup.py"),
      "source changed\n",
    );
    const result = await native.state();

    if (
      variant === "zero-reservation" ||
      variant === "interrupted-storage-watch"
    ) {
      expect(result.currentRun).toBeNull();
      expect(result.lastRun).toMatchObject({
        id: pending.id,
        state: "held",
        reserved: { items: 0, bytes: 0 },
        reason: expect.stringContaining(
          "Recovered the original source-bound terminal receipt",
        ),
        stages: [
          {
            name: "simulators",
            state: "held",
            reason:
              "The original native outcome remains unknown and must not replay.",
          },
        ],
      });
    } else if (variant === "shared-reservation")
      expect(result.currentRun).toMatchObject({
        id: pending.id,
        state: "held",
        reserved: { items: 17, bytes: 1024 },
        reason: expect.stringContaining(
          "Recovered the original source-bound terminal receipt",
        ),
      });
    else
      expect(result.currentRun).toMatchObject({
        id: pending.id,
        state: "held",
        reserved: pending.reserved,
        reason:
          "The registered run could not be reconciled. Its reservations remain held.",
      });

    if (variant !== "missing")
      expect(await fs.readFile(receiptPath, "utf8")).toBe(text);
  },
);

it.runIf(process.platform === "darwin")(
  "gives a backlogged registered adapter an item, byte and time allowance after full temp recovery",
  async () => {
    const root = await directory();
    const source = await sourceFixture(root);
    await fs.writeFile(
      path.join(source.sourceDirectory, "housekeeping.py"),
      [
        "import json, sys",
        "args = dict(zip(sys.argv[2::2], sys.argv[3::2]))",
        "stages = [value for flag, value in zip(sys.argv[2::2], sys.argv[3::2]) if flag == '--stage']",
        "assert 'devtools' in stages and 'cold-cache' not in stages and 'developer-cache' not in stages",
        "assert not {'dev-caches', 'apple-simulators-and-devtools', 'disk-watch'}.intersection(stages)",
        "stage = {'name': 'periodic', 'state': 'complete', 'reason': args['--budget-seconds'], 'items': int(args['--max-items']), 'bytes': int(args['--max-bytes'])}",
        "print(json.dumps({'schema': 1, 'runId': args['--run-id'], 'state': 'completed', 'bindingsDigest': args['--expected-bindings'], 'stages': [stage], 'reserved': {'items': 0, 'bytes': 0}}))",
      ].join("\n"),
    );
    let now = 1000;
    const closed = completion();

    const native = createHousekeepingHost({
      dataDir: path.join(root, "data"),
      now: () => now,
      retainWorker: () => ({ dispose: closed.resolve }),
      recoverTemps: async (limits) => {
        expect(limits).toMatchObject({
          limit: 4,
          maxBytes: 4,
          budgetSeconds: 4,
        });
        now += 4000;

        return Array.from({ length: 4 }, (_, i) => ({
          allocationId: String(i),
          pluginId: "fixture",
          origin: "host-worker" as const,
          tempDir: "/fixture",
          status: "removed" as const,
          reason: "fixture",
          sizeBytes: 1,
        }));
      },
    });

    const preview = await native.adapterPreview(source);

    const registration = await native.adapterAdopt({
      revision: preview.revision,
      previewDigest: preview.previewDigest,
    });

    const request = run({
      startedAt: now,
      registrationRevision: registration.revision,
      bindingsDigest: registration.bindingsDigest,
      budget: { maxItems: 10, maxBytes: 10, budgetSeconds: 10 },
    });

    await native.start({ run: request });
    await closed.promise;
    const result = await native.run({ id: request.id });
    expect(result.stages).toEqual([
      expect.objectContaining({
        name: "process-private-temp",
        items: 4,
        bytes: 4,
      }),
      expect.objectContaining({
        name: "periodic",
        reason: "3",
        items: 3,
        bytes: 3,
      }),
    ]);
    expect(
      housekeepingStageBudget(result, "unused-plugin-artifacts", now + 3000),
    ).toEqual({ maxItems: 3, maxBytes: 3, budgetSeconds: 3 });
  },
);

it("rotates a one-item budget across host restarts without advancing apply on preview or duplicate start", async () => {
  const dataDir = await directory();
  let applies = 0;
  let inspections = 0;

  const open = () =>
    createHousekeepingHost({
      dataDir,
      now: () => 1000,
      retainWorker: () => ({ dispose() {} }),
      recoverTemps: async () => {
        applies++;

        return [];
      },
      inspectTemps: async () => {
        inspections++;

        return [];
      },
      runNativeStages: stubNativeStages,
    });

  const budget = { maxItems: 1, maxBytes: 1, budgetSeconds: 1 };

  async function finish(mode: "apply" | "preview") {
    const host = open();
    const closed = completion();
    const req = run({ mode, startedAt: 1000, budget });
    await host.start({ run: req }, () => ({ dispose: closed.resolve }));
    await closed.promise;
    const receipt = await host.run({ id: req.id });
    expect(await open().start({ run: req })).toEqual(receipt);

    return receipt;
  }

  expect((await finish("apply")).stages[0]?.state).toBe("complete");
  expect((await finish("preview")).stages[0]?.state).toBe("complete");
  const second = await finish("apply");
  expect(second.stages[0]?.state).toBe("deferred");
  expect(
    housekeepingStageBudget(second, "unused-plugin-artifacts", 1000),
  ).toEqual(budget);
  expect((await finish("apply")).stages[0]?.state).toBe("complete");
  expect([applies, inspections]).toEqual([2, 1]);
});

it("rotates older terminal housekeeping run artifacts while keeping protected files and newest 24 runs", async () => {
  const dataDir = await directory();
  const hkDir = path.join(dataDir, "housekeeping-v1");
  await fs.mkdir(hkDir, { recursive: true });

  const oldRunIds = Array.from(
    { length: 30 },
    (_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
  );

  const nowDate = Date.now();

  for (const [index, runId] of oldRunIds.entries()) {
    const mtime = new Date(nowDate - (oldRunIds.length - index) * 60_000);

    for (const suffix of [
      `run-${runId}.json`,
      `${runId}.json`,
      `${runId}-periodic.json`,
      `${runId}-periodic.log`,
    ]) {
      const filePath = path.join(hkDir, suffix);
      await fs.writeFile(filePath, "{}\n");
      await fs.utimes(filePath, mtime, mtime);
    }
  }

  await fs.writeFile(path.join(hkDir, "storage-watch-state.json"), "{}\n");
  await fs.writeFile(
    path.join(hkDir, `${oldRunIds[0]}-no-mutation-proof.json`),
    "{}\n",
  );

  const host = createHousekeepingHost({
    dataDir,
    now: () => 2000,
    retainWorker: () => ({ dispose() {} }),
    recoverTemps: async () => [],
    inspectTemps: async () => [],
    runNativeStages: stubNativeStages,
  });

  const closed = completion();

  const latestRun = run({
    startedAt: 2000,
    budget: { maxItems: 1, maxBytes: 1, budgetSeconds: 1 },
  });

  await host.start({ run: latestRun }, () => ({ dispose: closed.resolve }));
  await closed.promise;

  const remaining = await fs.readdir(hkDir);
  expect(remaining).toContain("state.json");
  expect(remaining).toContain("storage-watch-state.json");
  expect(remaining).toContain(`${oldRunIds[0]}-no-mutation-proof.json`);
  expect(remaining).toContain(`run-${latestRun.id}.json`);

  for (const prunedId of oldRunIds.slice(0, 6)) {
    expect(remaining).not.toContain(`run-${prunedId}.json`);
    expect(remaining).toContain(`${prunedId}.json`);
    expect(remaining).not.toContain(`${prunedId}-periodic.json`);
    expect(remaining).not.toContain(`${prunedId}-periodic.log`);
  }

  for (const keptId of oldRunIds.slice(6)) {
    expect(remaining).toContain(`run-${keptId}.json`);
  }
});

it("excludes zero-byte absent temp closures from charging downstream housekeeping budgets", async () => {
  const dataDir = await directory();
  const closed = completion();

  const native = createHousekeepingHost({
    dataDir,
    now: () => 2000,
    retainWorker: () => ({ dispose: closed.resolve }),
    recoverTemps: async () => [
      {
        allocationId: "00000000-0000-4000-8000-000000000001",
        pluginId: "fixture",
        origin: "provider-bridge",
        tempDir: "/tmp/absent",
        status: "removed",
        reason: "temp-directory-already-absent",
        sizeBytes: 0,
      },
    ],
    runNativeStages: stubNativeStages,
  });

  const req = run({
    startedAt: 2000,
    budget: { maxItems: 1, maxBytes: 100, budgetSeconds: 30 },
  });

  await native.start({ run: req });
  await closed.promise;
  const receipt = await native.run({ id: req.id });
  expect(receipt.stages[0]).toMatchObject({
    name: "process-private-temp",
    items: 0,
    bytes: 0,
  });
  expect(housekeepingStageBudget(receipt, "local-policy", 2000).maxItems).toBe(
    1,
  );
});

it("preserves structured per-item failure reasons from process-private-temp instead of collapsing them", async () => {
  const dataDir = await directory();
  const closed = completion();

  const native = createHousekeepingHost({
    dataDir,
    now: () => 2000,
    retainWorker: () => ({ dispose: closed.resolve }),
    runNativeStages: stubNativeStages,
    recoverTemps: async () => [
      {
        allocationId: "00000000-0000-4000-8000-000000000001",
        pluginId: "a",
        origin: "host-worker",
        tempDir: "/tmp/a",
        status: "held",
        reason: "lease-file-missing-pid",
        sizeBytes: 10,
      },
      {
        allocationId: "00000000-0000-4000-8000-000000000002",
        pluginId: "b",
        origin: "provider-bridge",
        tempDir: "/tmp/b",
        status: "held",
        reason: "process-still-alive",
        sizeBytes: 20,
      },
      {
        allocationId: "00000000-0000-4000-8000-000000000003",
        pluginId: "c",
        origin: "host-worker",
        tempDir: "/tmp/c",
        status: "held",
        reason: "lease-file-missing-pid",
        sizeBytes: 30,
      },
    ],
  });

  const req = run({ startedAt: 2000 });
  await native.start({ run: req });
  await closed.promise;
  const receipt = await native.run({ id: req.id });
  expect(receipt.stages[0]).toMatchObject({
    name: "process-private-temp",
    state: "held",
    reason:
      "3 allocations held (2× lease-file-missing-pid, 1× process-still-alive).",
  });
  expect(formatHeldTempReasons([{ reason: "owner-mismatch" }])).toBe(
    "1 allocation held (1× owner-mismatch).",
  );
});

it.runIf(process.platform === "darwin")(
  "protects active adapter run and carried origin artifacts during rotation",
  async () => {
    const root = await directory();
    const stateDir = path.join(root, "adapter-state");
    await fs.mkdir(stateDir, { recursive: true });
    const source = await sourceFixture(root);
    await fs.writeFile(
      source.policyPath,
      `approved = true\nstate_directory = ${JSON.stringify(stateDir)}\n`,
    );
    await fs.writeFile(
      path.join(source.sourceDirectory, "housekeeping.py"),
      [
        "import json, sys",
        "args = dict(zip(sys.argv[2::2], sys.argv[3::2]))",
        "result = {'schema': 1, 'runId': args['--run-id'], 'state': 'completed', 'reason': None, 'bindingsDigest': args['--expected-bindings'], 'stages': [{'name': 'periodic', 'state': 'complete', 'reason': None, 'items': 0, 'bytes': 0}], 'reserved': {'items': 0, 'bytes': 0}}",
        "print(json.dumps(result))",
      ].join("\n"),
    );

    const dataDir = path.join(root, "data");
    const hkDir = path.join(dataDir, "housekeeping-v1");
    await fs.mkdir(hkDir, { recursive: true });

    const oldRunIds = Array.from(
      { length: 30 },
      (_, index) =>
        `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    );

    const activeId = oldRunIds[0]!;
    const carriedId = oldRunIds[1]!;
    const prunableId = oldRunIds[2]!;
    const nowDate = Date.now();

    for (const [index, runId] of oldRunIds.entries()) {
      const mtime = new Date(nowDate - (oldRunIds.length - index) * 60_000);

      for (const suffix of [
        `run-${runId}.json`,
        `${runId}.json`,
        `${runId}-periodic.json`,
        `${runId}-periodic.log`,
      ]) {
        const filePath = path.join(hkDir, suffix);

        const body =
          runId === activeId && suffix === `${runId}.json`
            ? JSON.stringify({
                schema: 1,
                runId: activeId,
                carried: [{ runId: carriedId }],
              })
            : "{}\n";

        await fs.writeFile(filePath, body);
        await fs.utimes(filePath, mtime, mtime);
      }
    }

    await fs.writeFile(
      path.join(stateDir, "housekeeping-active.json"),
      JSON.stringify({
        schema: 1,
        runId: activeId,
        stateDirectory: hkDir,
      }),
    );

    const closed = completion();

    const native = createHousekeepingHost({
      dataDir,
      now: () => 2000,
      retainWorker: () => ({ dispose: closed.resolve }),
      recoverTemps: async () => [],
    });

    const preview = await native.adapterPreview(source);

    const registration = await native.adapterAdopt({
      revision: preview.revision,
      previewDigest: preview.previewDigest,
    });

    const req = run({
      startedAt: 2000,
      registrationRevision: registration.revision,
      bindingsDigest: registration.bindingsDigest,
    });

    await native.start({ run: req });
    await closed.promise;
    const remaining = await fs.readdir(hkDir);

    for (const protectedId of [activeId, carriedId]) {
      expect(remaining).toContain(`run-${protectedId}.json`);
      expect(remaining).toContain(`${protectedId}.json`);
      expect(remaining).toContain(`${protectedId}-periodic.json`);
      expect(remaining).toContain(`${protectedId}-periodic.log`);
    }

    expect(remaining).not.toContain(`run-${prunableId}.json`);
    expect(remaining).not.toContain(`${prunableId}-periodic.json`);
    expect(remaining).not.toContain(`${prunableId}-periodic.log`);
    expect(remaining).toContain(`${prunableId}.json`);
  },
);

it.runIf(process.platform === "darwin")(
  "archives an orphaned active pointer before apply when last run is terminal with zero reservations",
  async () => {
    const root = await directory();
    const stateDir = path.join(root, "adapter-state");
    await fs.mkdir(stateDir, { recursive: true });
    const source = await sourceFixture(root);
    await fs.writeFile(
      source.policyPath,
      `approved = true\nstate_directory = ${JSON.stringify(stateDir)}\n`,
    );
    await fs.writeFile(
      path.join(source.sourceDirectory, "housekeeping.py"),
      [
        "import json, os, sys",
        "args = dict(zip(sys.argv[2::2], sys.argv[3::2]))",
        `pointer = os.path.join(${JSON.stringify(stateDir)}, 'housekeeping-active.json')`,
        "if os.path.exists(pointer):",
        "    data = json.load(open(pointer))",
        "    if not os.path.exists(os.path.join(data['stateDirectory'], data['runId'] + '.json')):",
        "        print(json.dumps({'schema': 1, 'runId': args['--run-id'], 'state': 'held', 'reason': 'prior-run-journal-is-missing', 'bindingsDigest': args['--expected-bindings'], 'stages': [], 'reserved': {'items': 0, 'bytes': 0}}))",
        "        sys.exit(0)",
        "print(json.dumps({'schema': 1, 'runId': args['--run-id'], 'state': 'completed', 'reason': None, 'bindingsDigest': args['--expected-bindings'], 'stages': [{'name': 'periodic', 'state': 'complete', 'reason': None, 'items': 0, 'bytes': 0}], 'reserved': {'items': 0, 'bytes': 0}}))",
      ].join("\n"),
    );

    const dataDir = path.join(root, "data");
    const hkDir = path.join(dataDir, "housekeeping-v1");
    await fs.mkdir(hkDir, { recursive: true });
    const orphanId = randomUUID();

    await fs.writeFile(
      path.join(stateDir, "housekeeping-active.json"),
      JSON.stringify({
        schema: 1,
        runId: orphanId,
        stateDirectory: hkDir,
      }),
    );

    const closed = completion();

    const native = createHousekeepingHost({
      dataDir,
      now: () => 5000,
      retainWorker: () => ({ dispose: closed.resolve }),
      recoverTemps: async () => [],
    });

    const preview = await native.adapterPreview(source);

    const registration = await native.adapterAdopt({
      revision: preview.revision,
      previewDigest: preview.previewDigest,
    });

    const priorLastRun = run({
      id: randomUUID(),
      state: "held",
      finishedAt: 4000,
      registrationRevision: registration.revision,
      bindingsDigest: registration.bindingsDigest,
      reserved: { items: 0, bytes: 0 },
      reason: "prior-run-journal-is-missing",
    });

    const savedState = JSON.parse(
      await fs.readFile(path.join(hkDir, "state.json"), "utf8"),
    );

    await fs.writeFile(
      path.join(hkDir, "state.json"),
      JSON.stringify({ ...savedState, lastRun: priorLastRun }),
    );

    const req = run({
      startedAt: 5000,
      registrationRevision: registration.revision,
      bindingsDigest: registration.bindingsDigest,
    });

    await native.start({ run: req });
    await closed.promise;
    const receipt = await native.run({ id: req.id });
    expect(receipt.state).toBe("completed");
    expect(receipt.reason).toBeNull();
    const stateFiles = await fs.readdir(stateDir);
    expect(stateFiles).not.toContain("housekeeping-active.json");
    expect(stateFiles).toContain(
      `housekeeping-active.recovered-${orphanId}-5000.json`,
    );
  },
);

it
  .runIf(process.platform === "darwin")
  .each([
    "preview-mode",
    "reserved-nonzero",
    "matches-last-run",
    "outside-directory",
  ] as const)(
  "refuses to archive orphaned active pointer under unsafe condition (%s)",
  async (variant) => {
    const root = await directory();
    const stateDir = path.join(root, "adapter-state");
    const externalDir = path.join(root, "external-hk");
    await fs.mkdir(stateDir, { recursive: true });
    await fs.mkdir(externalDir, { recursive: true });
    const source = await sourceFixture(root);
    await fs.writeFile(
      source.policyPath,
      `approved = true\nstate_directory = ${JSON.stringify(stateDir)}\n`,
    );
    await fs.writeFile(
      path.join(source.sourceDirectory, "housekeeping.py"),
      [
        "import json, sys",
        "args = dict(zip(sys.argv[2::2], sys.argv[3::2]))",
        "print(json.dumps({'schema': 1, 'runId': args['--run-id'], 'state': 'held', 'reason': 'prior-run-journal-is-missing', 'bindingsDigest': args['--expected-bindings'], 'stages': [], 'reserved': {'items': 0, 'bytes': 0}}))",
      ].join("\n"),
    );

    const dataDir = path.join(root, "data");
    const hkDir = path.join(dataDir, "housekeeping-v1");
    await fs.mkdir(hkDir, { recursive: true });
    const orphanId = randomUUID();
    const lastRunId = variant === "matches-last-run" ? orphanId : randomUUID();

    await fs.writeFile(
      path.join(stateDir, "housekeeping-active.json"),
      JSON.stringify({
        schema: 1,
        runId: orphanId,
        stateDirectory: variant === "outside-directory" ? externalDir : hkDir,
      }),
    );

    const closed = completion();

    const native = createHousekeepingHost({
      dataDir,
      now: () => 6000,
      retainWorker: () => ({ dispose: closed.resolve }),
      recoverTemps: async () => [],
      inspectTemps: async () => [],
    });

    const preview = await native.adapterPreview(source);

    const registration = await native.adapterAdopt({
      revision: preview.revision,
      previewDigest: preview.previewDigest,
    });

    const priorLastRun = run({
      id: lastRunId,
      state: "held",
      finishedAt: 5000,
      registrationRevision: registration.revision,
      bindingsDigest: registration.bindingsDigest,
      reserved:
        variant === "reserved-nonzero"
          ? { items: 1, bytes: 0 }
          : { items: 0, bytes: 0 },
      reason: "prior-run-journal-is-missing",
    });

    const savedState = JSON.parse(
      await fs.readFile(path.join(hkDir, "state.json"), "utf8"),
    );

    await fs.writeFile(
      path.join(hkDir, "state.json"),
      JSON.stringify({ ...savedState, lastRun: priorLastRun }),
    );

    const req = run({
      mode: variant === "preview-mode" ? "preview" : "apply",
      startedAt: 6000,
      registrationRevision: registration.revision,
      bindingsDigest: registration.bindingsDigest,
    });

    await native.start({ run: req });
    await closed.promise;
    const stateFiles = await fs.readdir(stateDir);
    expect(stateFiles).toContain("housekeeping-active.json");
    expect(
      stateFiles.some((name) =>
        name.startsWith("housekeeping-active.recovered"),
      ),
    ).toBe(false);
    expect((await native.run({ id: req.id })).reason).toBe(
      "prior-run-journal-is-missing",
    );
  },
);
