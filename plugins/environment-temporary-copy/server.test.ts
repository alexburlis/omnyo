import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  PluginEnvironmentProviderCreateContext,
  PluginEnvironmentProviderRemoveContext,
} from "@omnyo/plugin-sdk/environment-provider";
import {
  createFakePluginHost,
  makeHostResponse,
  makeThreadResponse,
  type FakePluginHarness,
} from "@omnyo/plugin-sdk/testing";
import type { PluginEnvironmentProviderRequirements } from "@omnyo/plugin-sdk";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { fileKeySchema } from "./contract.js";
import { TEMPORARY_COPY_ENVIRONMENT_PROVIDER_ID } from "./provider-id.js";
import plugin, { temporaryCopyInputsSchema } from "./server.js";

type HostRpcCall = FakePluginHarness["experimental_hostRpcCalls"][number];

const ORIGIN = "host-origin";

const TARGET = "host-target";

const THREAD_ID = "thr_1";

const SOURCE_PATH = "/checkouts/app";

const COPY_PATH = "/data/plugins/environment-temporary-copy/copies/thr_1";

const COMMIT = "a".repeat(40);

const TIP = "b".repeat(40);

const SHA = "c".repeat(64);

const WORKSPACE = { indexTree: COMMIT, workTree: TIP, setup: false };

const CAPABILITIES = {
  version: 2,
  platform: "darwin",
  setupShell: "bash",
  xcode: true,
  iosSimulator: true,
};

const ORIGIN_TIP = "d".repeat(40);

const ORIGIN_CHECKOUT = "/data/origin-checkouts/thr_1";

const KEPT_REF = `refs/omnyo/temporary-copy/thr_1/origin-HEAD`;

const RECORD = {
  threadId: THREAD_ID,
  sourceHostId: ORIGIN,
  sourcePath: SOURCE_PATH,
  targetHostId: TARGET,
  path: COPY_PATH,
  branch: "omnyo/plan-thr_1",
  baseRef: `omnyo-base/${THREAD_ID}`,
  baseCommit: COMMIT,
};

type Responder = (call: HostRpcCall) => unknown;

function hostResponder(overrides: Record<string, Responder> = {}): Responder {
  const defaults: Record<string, Responder> = {
    capabilities: () => CAPABILITIES,
    checkPrerequisites: () => ({ ok: true, hasSetupHook: false, issues: [] }),
    verifySnapshot: () => ({ ok: true }),
    createSnapshot: () => ({ commit: COMMIT, size: 10, sha256: SHA }),
    readRelay: () => ({ dataBase64: "AAAA", sha256: SHA }),
    appendRelay: () => ({ ok: true }),
    deleteRelay: () => ({ ok: true }),
    materialize: () => ({ path: COPY_PATH }),
    prepareCopyBack: () => ({
      refs: [
        { name: "refs/heads/omnyo/plan-thr_1", sha: TIP },
        { name: "HEAD", sha: TIP },
      ],
      unsaved: null,
      size: 10,
      sha256: SHA,
    }),
    prepareOriginCheckout: () => ({ path: ORIGIN_CHECKOUT, kept: null }),
    readOriginCheckout: () => ({
      head: TIP,
      changes: [],
      newCommits: false,
      keptAt: null,
    }),
    writeOriginPack: () => ({ size: 10, sha256: SHA }),
    applyOriginPack: () => ({ fastForwarded: true }),
    removeOriginCheckout: () => ({ kept: null }),
    applyCopyBack: () => ({
      sideRefs: [
        {
          name: `refs/omnyo/temporary-copy/${THREAD_ID}/heads/omnyo/plan-thr_1`,
          sha: TIP,
        },
      ],
      branchUpdated: true,
    }),
    confirmCopyBack: () => ({ confirmed: true }),
    inspectCopy: () => ({ exists: true }),
    listSideRefs: () => ({ shas: [TIP] }),
    removeCopy: () => ({ ok: true }),
  };

  return (call) => {
    const respond = overrides[call.method] ?? defaults[call.method];

    if (respond === undefined) throw new Error(`unexpected ${call.method}`);

    return respond(call);
  };
}

const git = (cwd: string, ...args: string[]) =>
  execFileSync(
    "git",
    [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "-c",
      "commit.gpgsign=false",
      "-c",
      "core.hooksPath=/dev/null",
      ...args,
    ],
    { cwd, encoding: "utf8" },
  ).trim();

async function gitHost(dir: string) {
  const { default: host } = await import("./host.js");

  return hostResponder(
    Object.fromEntries(
      [
        "checkPrerequisites",
        "createSnapshot",
        "verifySnapshot",
        "relayDigest",
        "readRelay",
        "appendRelay",
        "deleteRelay",
        "materialize",
        "listSideRefs",
        "prepareCopyBack",
        "applyCopyBack",
        "confirmCopyBack",
      ].map((method) => [
        method,
        (call: HostRpcCall) => {
          const handler = host.handlers[method as keyof typeof host.handlers];

          return handler(
            call.input as never,
            {
              experimental_paths: { dataDir: join(dir, call.hostId) },
            } as never,
          );
        },
      ]),
    ),
  );
}

type StepStatus = "exited" | "running" | "disconnected";

interface TerminalScript {
  output: string;
  exitCode: number | null;
  status: "exited" | "running";
  listed?: Array<{ id: string; status: StepStatus }>;
  listCreated?: boolean;
}

function terminalSession(id: string, status: StepStatus = "running") {
  return {
    id,
    threadId: null,
    environmentId: null,
    hostId: ORIGIN,
    title: "Step",
    initialCwd: ORIGIN_CHECKOUT,
    cols: 160,
    rows: 48,
    status,
    exitCode: null,
    closeReason: null,
    createdAt: 1,
    updatedAt: 1,
    lastUserInputAt: null,
  };
}

async function setup(
  responder: Responder = hostResponder(),
  script: TerminalScript = { output: "", exitCode: 0, status: "exited" },
) {
  const created: string[] = [];

  const { api, harness } = createFakePluginHost({
    experimental_callHostRpc: responder,
    sdk: {
      threads: {
        get: async () => makeThreadResponse({ id: THREAD_ID, status: "error" }),
      },
      terminals: {
        create: async () => {
          const id = `term_${created.length + 1}`;
          created.push(id);

          return terminalSession(id);
        },
        output: async ({ sinceSeq }) => ({
          chunks:
            sinceSeq === 0 && script.output !== ""
              ? [
                  {
                    seq: 1,
                    dataBase64: Buffer.from(script.output).toString("base64"),
                  },
                ]
              : [],
          nextSeq: 2,
          truncated: false,
          status: script.status,
          exitCode: script.exitCode,
          closeReason: null,
        }),
        close: async ({ terminalId }) => terminalSession(terminalId),
        list: async () => ({
          sessions: script.listCreated
            ? created.map((id) => terminalSession(id, script.status))
            : (script.listed ?? []).map((entry) =>
                terminalSession(entry.id, entry.status),
              ),
        }),
      },
      hosts: {
        list: async () => [
          makeHostResponse({ id: ORIGIN, name: "Pro" }),
          makeHostResponse({ id: TARGET, name: "Air" }),
        ],
      },
    },
  });

  await plugin(api);

  const provider = harness.registrations.environmentProviders.get(
    TEMPORARY_COPY_ENVIRONMENT_PROVIDER_ID,
  );

  if (provider === undefined) throw new Error("Provider not registered");

  const createContext: PluginEnvironmentProviderCreateContext<
    PluginEnvironmentProviderRequirements,
    typeof temporaryCopyInputsSchema
  > = {
    thread: makeThreadResponse({ id: THREAD_ID, projectId: "proj-a" }),
    project: {
      id: "proj-a",
      kind: "standard",
      name: "app",
      gitRemoteUrl: null,
      createdAt: 1,
      updatedAt: 1,
    },
    host: makeHostResponse({ id: TARGET, name: "Air" }),
    projectCheckout: null,
    gitRemote: null,
    inputs: {
      sourceHostId: ORIGIN,
      sourcePath: SOURCE_PATH,
      worktree: { branch: { kind: "default" } },
    },
    suggestedBranchName: "omnyo/plan-thr_1",
    attempt: 1,
    pathKey: THREAD_ID,
    experimental_claimPath: async () => true,
    experimental_assertCopyAllowed: () => undefined,
    report: { step: () => undefined, log: () => undefined },
    signal: new AbortController().signal,
  };

  const removeContext: PluginEnvironmentProviderRemoveContext = {
    environment: null,
    hostId: TARGET,
    path: COPY_PATH,
    pathKey: THREAD_ID,
    resource: RECORD,
    attempt: 1,
    report: { step: () => undefined, log: () => undefined },
    signal: new AbortController().signal,
  };

  return { api, harness, provider, createContext, removeContext };
}

function calls(harness: FakePluginHarness) {
  return harness.experimental_hostRpcCalls.map(
    (call) => `${call.method}@${call.hostId}`,
  );
}

function expectBefore(order: string[], first: string, second: string) {
  expect(order).toContain(first);
  expect(order).toContain(second);
  expect(order.indexOf(first)).toBeLessThan(order.indexOf(second));
}

function prepareInput(harness: FakePluginHarness) {
  return harness.experimental_hostRpcCalls.find(
    (call) => call.method === "prepareCopyBack",
  )?.input;
}

describe("temporary copy provider", () => {
  it.each(["ready", "missing", "wrong", "denied", "edits", "revoked"] as const)(
    "checks worker Git objects and preserves the origin (%s)",
    async (scenario) => {
      let allowed = true;

      const { provider, createContext, harness } = await setup(
        hostResponder({
          checkPrerequisites: ({ hostId }) => {
            if (hostId === TARGET && scenario === "denied")
              throw new Error("not allowed");

            if (hostId === TARGET && scenario === "revoked") allowed = false;

            if (hostId === TARGET && scenario === "missing")
              return { ok: false, hasSetupHook: false, issues: ["no commit"] };

            return {
              ok: true,
              hasSetupHook: false,
              issues: [],
              commit: COMMIT,
            };
          },
          createSnapshot: () => ({
            commit: scenario === "wrong" ? TIP : COMMIT,
            workspace: WORKSPACE,
            size: 10,
            sha256: SHA,
          }),
          materialize: () => ({ path: COPY_PATH, verified: true }),
        }),
      );

      const result = await provider.create({
        ...createContext,
        inputs: {
          ...createContext.inputs,
          includeLocalEdits: scenario === "edits",
          localSource: { path: "/local", id: "src_local" },
        },
        experimental_assertCopyAllowed() {
          if (!allowed) throw new Error("permission revoked");
        },
      });

      const trace = calls(harness);

      if (["wrong", "denied", "revoked"].includes(scenario)) {
        expect(result.status).toBe("failed");
        expect(trace).not.toContain("materialize@" + TARGET);
        expect(trace).not.toContain("createSnapshot@" + ORIGIN);

        return;
      }

      expect(result).toMatchObject({
        status: "created",
        resource: {
          sourceHostId: ORIGIN,
          sourcePath: SOURCE_PATH,
          baseCommit: COMMIT,
        },
      });

      if (scenario === "ready" || scenario === "edits")
        expect(trace).toContain("verifySnapshot@" + ORIGIN);
      else expect(trace).not.toContain("verifySnapshot@" + ORIGIN);

      if (scenario === "ready") {
        expect(trace).not.toContain("readRelay@" + ORIGIN);
        expect(trace).not.toContain("appendRelay@" + TARGET);
        expect(harness.experimental_hostRpcCalls).toContainEqual(
          expect.objectContaining({
            method: "createSnapshot",
            hostId: TARGET,
            input: expect.objectContaining({
              sourcePath: "/local",
              branch: { kind: "named", name: COMMIT },
              includeLocalEdits: false,
            }),
          }),
        );
      } else {
        expect(trace).toContain("createSnapshot@" + ORIGIN);
        expect(trace).toContain("appendRelay@" + TARGET);
      }
    },
  );

  it("materializes identical committed inputs with and without a worker source", async () => {
    const { createHash } = await import("node:crypto");
    const { loadavg } = await import("node:os");
    const profile = process.env.OMNYO_PROFILE_WORKER_COPY === "1";

    const dir = await realpath(
      await mkdtemp(join(tmpdir(), "worker-locality-")),
    );

    const sourcePath = join(dir, "source");
    const worker = join(dir, "worker");

    try {
      git(dir, "init", "-q", sourcePath);
      const data = Buffer.alloc(profile ? 12 * 1024 * 1024 : 4096);
      let value = 1234;

      for (let i = 0; i < data.length; i += 4) {
        value = (Math.imul(value, 1664525) + 1013904223) >>> 0;
        data.writeUInt32LE(value, i);
      }

      const digest = (b: Buffer) =>
        createHash("sha256").update(b).digest("hex");

      await writeFile(join(sourcePath, "asset.bin"), data);
      await writeFile(join(sourcePath, "notes.txt"), "scene one\nscene two\n");
      git(sourcePath, "add", "-A");
      git(sourcePath, "commit", "-qm", "fixture");
      git(dir, "clone", "-q", "--no-local", sourcePath, worker);
      await writeFile(join(worker, "notes.txt"), "private edit\n");
      const samples = [];

      for (let index = 0; index < (profile ? 8 : 2); index++) {
        const local = [1, 2].includes(index % 4);

        const { provider, createContext, harness } = await setup(
          await gitHost(dir),
        );

        const start = performance.now();

        const result = await provider.create({
          ...createContext,
          pathKey: "copy-" + index,
          inputs: {
            ...createContext.inputs,
            sourcePath,
            includeLocalEdits: false,
            worktree: { branch: { kind: "named", name: "HEAD" } },
            ...(local ? { localSource: { id: "src_copy", path: worker } } : {}),
          },
        });

        const setupMs = performance.now() - start;

        if (result.status !== "created")
          throw new Error(JSON.stringify(result));
        expect(git(result.path, "rev-parse", "HEAD")).toBe(
          git(sourcePath, "rev-parse", "HEAD"),
        );
        const reads = [];

        for (let i = 0; i < 2; i++) {
          const begin = performance.now();
          const hash = digest(await readFile(join(result.path, "asset.bin")));

          const hits = (
            await readFile(join(result.path, "notes.txt"), "utf8")
          ).match(/scene/g)?.length;

          reads.push(Math.round(performance.now() - begin));
          expect(hash).toBe(digest(data));
          expect(hits).toBe(2);
        }

        const bytes = harness.experimental_hostRpcCalls
          .filter((c) => c.method === "readRelay")
          .reduce((n, c) => n + (c.input as { length: number }).length, 0);

        if (local) expect(bytes).toBe(0);
        else expect(bytes).toBeGreaterThan(0);
        samples.push({
          local,
          setupMs: Math.round(setupMs),
          reads,
          bytes,
          load: loadavg()[0],
        });
      }

      expect(await readFile(join(worker, "notes.txt"), "utf8")).toBe(
        "private edit\n",
      );

      if (profile) console.log("Worker copy results", JSON.stringify(samples));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("provisions a non-Git chat with no snapshot, file relay or Git copy-back", async () => {
    const { provider, createContext, removeContext, harness } = await setup(
      hostResponder({
        capabilities: () => ({ ...CAPABILITIES, agentWorkspace: true }),
        createAgentWorkspace: () => ({ path: COPY_PATH, identity: "verified" }),
        removeAgentWorkspace: () => ({ ok: true }),
      }),
    );

    const context = {
      ...createContext,
      inputs: {
        ...createContext.inputs,
        folderSourceId: "src_root",
        includeLocalEdits: true,
      },
    };

    expect(await provider.validate!(context)).toEqual({ action: "accept" });
    const created = await provider.create(context);
    expect(created).toMatchObject({
      status: "created",
      path: COPY_PATH,
      ownsPath: true,
    });

    if (created.status !== "created") throw new Error("Missing workspace");
    expect(
      await provider.remove({
        ...removeContext,
        resource: created.resource ?? null,
        hostId: ORIGIN,
      }),
    ).toMatchObject({ status: "failed" });
    expect(
      await provider.remove({
        ...removeContext,
        resource: created.resource ?? null,
      }),
    ).toEqual({ status: "removed" });
    expect(calls(harness)).toEqual([
      `capabilities@${TARGET}`,
      `createAgentWorkspace@${TARGET}`,
      `removeAgentWorkspace@${TARGET}`,
    ]);
  });

  it("refuses an older receiver or missing authorization without copying a folder", async () => {
    const { provider, createContext, harness } = await setup();

    const context = {
      ...createContext,
      inputs: {
        ...createContext.inputs,
        folderSourceId: "src_root",
        includeLocalEdits: false,
      },
    };

    expect(await provider.validate!(context)).toMatchObject({
      action: "refuse",
    });
    const { experimental_assertCopyAllowed: _check, ...untrusted } = context;
    expect(await provider.create(untrusted)).toMatchObject({
      status: "failed",
    });
    expect(calls(harness)).toEqual([`capabilities@${TARGET}`]);
  });
  it("checks workspace support before selecting a destination", async () => {
    const { provider, createContext, harness } = await setup(
      hostResponder({
        capabilities: ({ hostId }) => {
          if (hostId === TARGET) throw new Error("old receiver");

          return CAPABILITIES;
        },
      }),
    );

    if (!provider.validate) throw new Error("missing provider validation");
    await expect(provider.validate(createContext)).resolves.toEqual({
      action: "accept",
    });
    expect(calls(harness)).toEqual([]);
    await expect(
      provider.validate({
        ...createContext,
        inputs: { ...createContext.inputs, includeLocalEdits: false },
      }),
    ).resolves.toMatchObject({ action: "refuse" });
    expect(calls(harness)).not.toContain("createSnapshot@" + ORIGIN);
  });

  it("refuses temporary copies when prerequisites fail or target lacks setup shell", async () => {
    const { provider, createContext } = await setup(
      hostResponder({
        capabilities: ({ hostId }) =>
          hostId === TARGET
            ? { ...CAPABILITIES, setupShell: null }
            : CAPABILITIES,
        checkPrerequisites: () => ({
          ok: true,
          hasSetupHook: true,
          issues: [],
        }),
      }),
    );

    if (!provider.validate) throw new Error("missing provider validation");

    await expect(
      provider.validate({
        ...createContext,
        inputs: { ...createContext.inputs, sourceHostId: TARGET },
      }),
    ).resolves.toMatchObject({
      action: "refuse",
      message: expect.stringContaining("different machine"),
    });

    await expect(
      provider.validate({
        ...createContext,
        inputs: { ...createContext.inputs, includeLocalEdits: true },
      }),
    ).resolves.toMatchObject({
      action: "refuse",
      message: expect.stringContaining("Bash"),
    });

    const symlinkSetup = await setup(
      hostResponder({
        checkPrerequisites: () => ({
          ok: false,
          hasSetupHook: false,
          issues: [
            "Symlinks cannot be transferred automatically in a temporary copy (found: link-dir).",
          ],
        }),
      }),
    );

    await expect(
      symlinkSetup.provider.validate!({
        ...symlinkSetup.createContext,
        inputs: {
          ...symlinkSetup.createContext.inputs,
          includeLocalEdits: false,
        },
      }),
    ).resolves.toMatchObject({
      action: "refuse",
      message: expect.stringContaining("Symlinks"),
    });
  });
  it("stops a revoked copy before sending the first chunk", async () => {
    let allowed = true;

    const { provider, createContext, harness } = await setup(
      hostResponder({
        createSnapshot: () => {
          allowed = false;

          return {
            commit: COMMIT,
            workspace: WORKSPACE,
            size: 10,
            sha256: SHA,
          };
        },
      }),
    );

    const result = await provider.create({
      ...createContext,
      inputs: { ...createContext.inputs, includeLocalEdits: true },
      experimental_assertCopyAllowed() {
        if (!allowed) throw new Error("permission revoked");
      },
    });

    expect(result).toMatchObject({
      status: "failed",
      message: expect.stringContaining("permission revoked"),
    });
    expect(calls(harness)).not.toContain("appendRelay@" + TARGET);
  });
  it.each([true, false])(
    "verifies the destination and checks live edits only at capture (includeLocalEdits=%s)",
    async (includeLocalEdits) => {
      const { provider, createContext, harness } = await setup(
        hostResponder({
          createSnapshot: () => ({
            commit: COMMIT,
            workspace: WORKSPACE,
            size: 10,
            sha256: SHA,
          }),
          materialize: () => ({ path: COPY_PATH, verified: true }),
        }),
      );

      await expect(
        provider.create({
          ...createContext,
          inputs: { ...createContext.inputs, includeLocalEdits },
        }),
      ).resolves.toMatchObject({ status: "created" });
      expect(harness.experimental_hostRpcCalls).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            method: "createSnapshot",
            hostId: ORIGIN,
            input: expect.objectContaining({ includeLocalEdits }),
          }),
          expect.objectContaining({
            method: "materialize",
            hostId: TARGET,
            input: expect.objectContaining({ workspace: WORKSPACE }),
          }),
        ]),
      );
      const order = calls(harness);
      const verify = order.indexOf("verifySnapshot@" + ORIGIN);

      if (includeLocalEdits) {
        expect(verify).toBeGreaterThan(
          order.indexOf("createSnapshot@" + ORIGIN),
        );
        expect(verify).toBeLessThan(order.indexOf("readRelay@" + ORIGIN));
      } else expect(verify).toBe(-1);
    },
  );

  it.each([
    "old target",
    "old source",
    "missing trees",
    "unverified destination",
    "source race",
    "missing Windows Bash",
  ])("refuses a transfer with %s", async (reason) => {
    const { provider, createContext, harness, api } = await setup(
      hostResponder({
        capabilities: ({ hostId }) => {
          if (
            (reason === "old source" && hostId === ORIGIN) ||
            (reason === "old target" && hostId === TARGET)
          )
            throw new Error("unsupported");

          return reason === "missing Windows Bash" && hostId === TARGET
            ? { ...CAPABILITIES, platform: "win32", setupShell: null }
            : CAPABILITIES;
        },
        createSnapshot: () => ({
          commit: COMMIT,
          size: 10,
          sha256: SHA,
          ...(reason === "missing trees"
            ? {}
            : { workspace: { ...WORKSPACE, setup: true } }),
        }),
        materialize: () =>
          reason === "unverified destination"
            ? { path: COPY_PATH }
            : { path: COPY_PATH, verified: true },
        verifySnapshot: () => {
          if (reason === "source race") throw new Error("source changed");

          return { ok: true };
        },
      }),
    );

    const result = await provider.create({
      ...createContext,
      inputs: { ...createContext.inputs, includeLocalEdits: true },
    });

    expect(result).toMatchObject({ status: "failed" });

    if (reason === "missing Windows Bash")
      expect(result).toMatchObject({
        message: expect.stringContaining("Git for Windows"),
      });

    if (reason.startsWith("old "))
      expect(calls(harness)).not.toContain(`createSnapshot@${ORIGIN}`);

    if (reason !== "unverified destination")
      expect(calls(harness)).not.toContain(`appendRelay@${TARGET}`);
    await expect(
      api.storage.kv.get(`copy:${THREAD_ID}`),
    ).resolves.toBeUndefined();
  });

  it("snapshots on the original machine and builds the copy on the free one", async () => {
    const { api, harness, provider, createContext } = await setup();

    await expect(provider.create(createContext)).resolves.toEqual({
      status: "created",
      path: COPY_PATH,
      ownsPath: true,
      mergeBaseBranch: `omnyo-base/${THREAD_ID}`,
      resource: RECORD,
    });
    expect(calls(harness)).toEqual([
      `createSnapshot@${ORIGIN}`,
      `readRelay@${ORIGIN}`,
      `appendRelay@${TARGET}`,
      `materialize@${TARGET}`,
      `deleteRelay@${ORIGIN}`,
      `deleteRelay@${TARGET}`,
    ]);
    await expect(api.storage.kv.get(`copy:${THREAD_ID}`)).resolves.toEqual(
      RECORD,
    );
  });

  it.each([true, false])(
    "resumes a frozen pack only at a matching prefix (valid=%s)",
    async (valid) => {
      let disconnected = true;

      const { api, provider, createContext, harness } = await setup(
        hostResponder({
          createSnapshot: () => ({
            commit: COMMIT,
            workspace: WORKSPACE,
            sha256: SHA,
            size: 1048586,
          }),
          appendRelay: ({ input }) => {
            if (
              disconnected &&
              z.object({ offset: z.number() }).parse(input).offset > 0
            )
              throw new Error("offline");

            return { ok: true };
          },
          relayDigest: ({ hostId, input }) => {
            if (hostId === TARGET)
              return { size: 1048576, sha256: valid ? SHA : "e".repeat(64) };

            return {
              size:
                z.object({ length: z.number().optional() }).parse(input)
                  .length ?? 1048586,
              sha256: SHA,
            };
          },
          materialize: () => ({ path: COPY_PATH, verified: true }),
        }),
      );

      const context = {
        ...createContext,
        inputs: { ...createContext.inputs, includeLocalEdits: true },
      };

      expect(await provider.create(context)).toMatchObject({
        status: "failed",
      });
      expect(calls(harness)).not.toContain("deleteRelay@" + ORIGIN);
      const start = calls(harness).length;
      disconnected = false;
      expect(
        await provider.create({
          ...context,
          pathKey: "other-attempt",
          attempt: 2,
        }),
      ).toMatchObject({ status: "created", resource: { baseCommit: COMMIT } });
      const resumed = harness.experimental_hostRpcCalls.slice(start);
      expect(
        resumed.find((call) => call.method === "readRelay")?.input,
      ).toMatchObject({
        offset: valid ? 1048576 : 0,
        snapshotId: THREAD_ID + "-1",
      });
      expect(
        calls(harness).filter((c) => c.startsWith("createSnapshot")),
      ).toHaveLength(1);
      expect(
        calls(harness).filter((c) => c.startsWith("verifySnapshot")),
      ).toHaveLength(1);
      expect(calls(harness).slice(-2)).toEqual([
        "deleteRelay@" + ORIGIN,
        "deleteRelay@" + TARGET,
      ]);
      expect(await api.storage.kv.get("retry:" + THREAD_ID)).toBeUndefined();
    },
  );

  it("does not slide expiry, change destination or recapture without explicit refresh", async () => {
    vi.useFakeTimers();

    try {
      const { api, provider, createContext, harness } = await setup(
        hostResponder({
          appendRelay: () => {
            throw new Error("offline");
          },
          relayDigest: ({ hostId }) =>
            hostId === ORIGIN ? { size: 10, sha256: SHA } : null,
        }),
      );

      const key = "retry:" + THREAD_ID;
      expect(await provider.create(createContext)).toMatchObject({
        status: "failed",
      });
      await vi.advanceTimersByTimeAsync(23 * 3600000);
      expect(
        await provider.create({
          ...createContext,
          host: makeHostResponse({ id: "elsewhere" }),
        }),
      ).toMatchObject({ message: expect.stringContaining("inputs changed") });
      expect(await provider.create(createContext)).toMatchObject({
        message: expect.stringContaining("offline"),
      });
      await vi.advanceTimersByTimeAsync(3600000);
      expect(await api.storage.kv.get(key)).toBe("expired");
      expect(await provider.create(createContext)).toMatchObject({
        message: expect.stringContaining("temporary-copy refresh"),
      });
      expect(
        calls(harness).filter((c) => c.startsWith("createSnapshot")),
      ).toHaveLength(1);
      const command = ["refresh", THREAD_ID];
      expect((await harness.behavior.runCli(command)).exitCode).toBe(1);
      expect(
        (
          await harness.behavior.runCli(command, {
            experimental_callerUser: { userId: "owner", role: "owner" },
          })
        ).exitCode,
      ).toBe(0);
      expect(await api.storage.kv.get(key)).toBeUndefined();
      await provider.create(createContext);
      expect(
        calls(harness).filter((c) => c.startsWith("createSnapshot")),
      ).toHaveLength(2);
      await harness.behavior.emitThreadEvent("thread.deleted", {
        thread: createContext.thread,
      });
      expect(await api.storage.kv.get(key)).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("evicts the oldest inactive snapshot on the affected machine under disk pressure", async () => {
    let full = false;

    const { api, provider, createContext } = await setup(
      hostResponder({
        appendRelay: () => {
          throw new Error(full ? "ENOSPC" : "offline");
        },
      }),
    );

    const fail = async (id: string) =>
      provider.create({
        ...createContext,
        thread: makeThreadResponse({ id }),
        pathKey: id,
      });

    await fail("first");
    await fail("second");
    full = true;
    await fail("third");
    expect(await api.storage.kv.get("retry:first")).toBe("expired");

    for (const id of ["second", "third"])
      expect(await api.storage.kv.get("retry:" + id)).toMatchObject({
        target: TARGET,
      });
  });

  it("cleans both ends on cancellation during transfer", async () => {
    const controller = new AbortController();

    const { api, harness, provider, createContext } = await setup(
      hostResponder({
        appendRelay: () => {
          controller.abort();
          throw new Error("cancelled");
        },
      }),
    );

    await expect(
      provider.create({ ...createContext, signal: controller.signal }),
    ).rejects.toThrow("cancelled");
    expect(await api.storage.kv.get("retry:" + THREAD_ID)).toBeUndefined();
    expect(calls(harness).slice(-2)).toEqual([
      "deleteRelay@" + ORIGIN,
      "deleteRelay@" + TARGET,
    ]);
  });

  it("refuses a missing source pack without sending a fresh capture", async () => {
    const { harness, provider, createContext } = await setup(
      hostResponder({
        appendRelay: () => {
          throw new Error("offline");
        },
        relayDigest: () => null,
      }),
    );

    await provider.create(createContext);
    expect(await provider.create(createContext)).toMatchObject({
      status: "failed",
      message: expect.stringContaining("missing or damaged"),
    });
    expect(
      calls(harness).filter((c) => c.startsWith("createSnapshot")),
    ).toHaveLength(1);
  });

  it("allows a disconnected machine to reconnect before retrying the chunk", async () => {
    vi.useFakeTimers();

    try {
      let appends = 0;

      const { provider, createContext } = await setup(
        hostResponder({
          appendRelay: () => {
            if (++appends === 1) throw new Error("Host is not connected");

            return { ok: true };
          },
        }),
      );

      const result = provider.create(createContext);
      await vi.advanceTimersByTimeAsync(2000);
      expect(appends).toBe(1);
      await vi.advanceTimersByTimeAsync(500);
      expect(await result).toMatchObject({ status: "created" });
      expect(appends).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("retries a failed chunk once", async () => {
    let appends = 0;

    const { provider, createContext } = await setup(
      hostResponder({
        appendRelay: () => {
          appends += 1;

          if (appends === 1) throw new Error("connection reset");

          return { ok: true };
        },
      }),
    );

    await expect(provider.create(createContext)).resolves.toMatchObject({
      status: "created",
    });
    expect(appends).toBe(2);
  });

  it("fails visibly when the original machine cannot be reached", async () => {
    const { harness, provider, createContext } = await setup(
      hostResponder({
        createSnapshot: () => {
          throw new Error("host offline");
        },
      }),
    );

    await expect(provider.create(createContext)).resolves.toEqual({
      status: "failed",
      message: "Could not copy the project: host offline",
    });
    expect(calls(harness)).not.toContain(`materialize@${TARGET}`);
  });

  it("deletes the copy only after the original machine confirms every ref", async () => {
    const { api, harness, provider, removeContext } = await setup();
    await api.storage.kv.set(`copy:${THREAD_ID}`, RECORD);

    await expect(provider.remove(removeContext)).resolves.toEqual({
      status: "removed",
    });
    expect(calls(harness)).toEqual([
      `inspectCopy@${TARGET}`,
      `capabilities@${ORIGIN}`,
      `capabilities@${TARGET}`,
      `listSideRefs@${ORIGIN}`,
      `prepareCopyBack@${TARGET}`,
      `readRelay@${TARGET}`,
      `appendRelay@${ORIGIN}`,
      `applyCopyBack@${ORIGIN}`,
      `deleteRelay@${TARGET}`,
      `deleteRelay@${ORIGIN}`,
      `confirmCopyBack@${ORIGIN}`,
      `removeOriginCheckout@${ORIGIN}`,
      `removeCopy@${TARGET}`,
    ]);
    expect(prepareInput(harness)).toMatchObject({
      recordUnsaved: true,
      haves: [TIP],
    });
    await expect(
      api.storage.kv.get(`copy:${THREAD_ID}`),
    ).resolves.toBeUndefined();
  });

  it("tells only chats in a copy how to run steps on the original machine", async () => {
    const { harness, provider, createContext } = await setup();
    const instructions = harness.registrations.instructionProvider;

    if (instructions === null) throw new Error("No instructions provider");

    expect(instructions({ threadId: THREAD_ID, projectId: "proj-a" })).toBe(
      null,
    );

    await provider.create(createContext);

    const text = instructions({ threadId: THREAD_ID, projectId: "proj-a" });

    expect(text).toContain(
      "This chat runs in a temporary copy on Air; its original checkout is on Pro.",
    );
    expect(text).toContain(
      'omnyo temporary-copy run "$OMNYO_THREAD_ID" -- <command>',
    );
    expect(text).toContain('omnyo temporary-copy return "$OMNYO_THREAD_ID"');
    expect(text).toContain(COPY_PATH);
    expect(text).toContain("--expect-commit");
    expect(text).toContain("verifiedRef.name");
    expect(text?.length).toBeLessThanOrEqual(4096);
    expect(text).toContain("no setup hook");
    expect(text).toContain("Verify readiness");
    expect(text).toContain("exact device");
    expect(instructions({ threadId: "thr_other", projectId: "proj-a" })).toBe(
      null,
    );
  });

  it("accepts only plain file keys from the server", () => {
    expect(fileKeySchema.safeParse("thr_1-2").success).toBe(true);
    expect(fileKeySchema.safeParse("..").success).toBe(false);
    expect(fileKeySchema.safeParse(".").success).toBe(false);
    expect(fileKeySchema.safeParse("a/b").success).toBe(false);
  });

  it("keeps a copy whose saved details it cannot read", async () => {
    const { harness, provider, removeContext } = await setup();

    await expect(
      provider.remove({ ...removeContext, resource: { threadId: THREAD_ID } }),
    ).resolves.toMatchObject({ status: "failed" });
    expect(calls(harness)).not.toContain(`removeCopy@${TARGET}`);
  });

  it("deletes a copy it built when saving its record fails", async () => {
    const { api, harness, provider, createContext } = await setup();
    const save = api.storage.kv.set.bind(api.storage.kv);
    vi.spyOn(api.storage.kv, "set").mockImplementation(async (key, value) => {
      if (key.startsWith("copy:")) throw new Error("storage full");

      return save(key, value);
    });

    await expect(provider.create(createContext)).resolves.toMatchObject({
      status: "failed",
    });
    expect(calls(harness)).toContain(`removeCopy@${TARGET}`);
    await expect(
      api.storage.kv.get(`copy:${THREAD_ID}`),
    ).resolves.toBeUndefined();
  });

  it("finishes a removal whose copy is already gone", async () => {
    const { api, harness, provider, removeContext } = await setup(
      hostResponder({ inspectCopy: () => ({ exists: false }) }),
    );

    await api.storage.kv.set(`copy:${THREAD_ID}`, RECORD);

    await expect(provider.remove(removeContext)).resolves.toEqual({
      status: "removed",
    });
    expect(calls(harness)).toEqual([
      `inspectCopy@${TARGET}`,
      `capabilities@${ORIGIN}`,
      `removeOriginCheckout@${ORIGIN}`,
    ]);
    await expect(
      api.storage.kv.get(`copy:${THREAD_ID}`),
    ).resolves.toBeUndefined();
  });

  it("rechecks the copy and original refs after an interrupted deletion", async () => {
    let removals = 0;

    const { api, harness, provider, removeContext } = await setup(
      hostResponder({
        removeCopy: () => {
          removals += 1;

          if (removals === 1) throw new Error("connection reset");

          return { ok: true };
        },
      }),
    );

    await api.storage.kv.set(`copy:${THREAD_ID}`, RECORD);

    await expect(provider.remove(removeContext)).resolves.toEqual({
      status: "failed",
      message: expect.stringContaining("connection reset"),
    });
    await api.storage.kv.set(`copy:${THREAD_ID}`, {
      ...RECORD,
      removalConfirmedAt: 1,
    });

    const firstAttempt = calls(harness).length;

    await expect(provider.remove(removeContext)).resolves.toEqual({
      status: "removed",
    });
    expect(calls(harness).slice(firstAttempt)).toContain(
      `confirmCopyBack@${ORIGIN}`,
    );
    expect(harness.experimental_hostRpcCalls.at(-1)).toMatchObject({
      method: "removeCopy",
      input: {
        confirmed: {
          refs: expect.arrayContaining([{ name: "HEAD", sha: TIP }]),
        },
      },
    });
    await expect(
      api.storage.kv.get(`copy:${THREAD_ID}`),
    ).resolves.toBeUndefined();
  });

  const removalFailures: Array<{
    name: string;
    overrides: Record<string, Responder>;
  }> = [
    {
      name: "the work cannot be confirmed",
      overrides: { confirmCopyBack: () => ({ confirmed: false }) },
    },
    {
      name: "the original machine is offline",
      overrides: {
        applyCopyBack: () => {
          throw new Error("host offline");
        },
      },
    },
  ];

  it.each(removalFailures)(
    "keeps the copy when $name",
    async ({ overrides }) => {
      const { api, harness, provider, removeContext } = await setup(
        hostResponder(overrides),
      );

      await api.storage.kv.set(`copy:${THREAD_ID}`, RECORD);

      await expect(provider.remove(removeContext)).resolves.toMatchObject({
        status: "failed",
      });
      expect(calls(harness)).not.toContain(`removeCopy@${TARGET}`);
      await expect(api.storage.kv.get(`copy:${THREAD_ID}`)).resolves.toEqual(
        RECORD,
      );
    },
  );

  it("copies commits back after a turn ends", async () => {
    const { api, harness } = await setup();
    await api.storage.kv.set(`copy:${THREAD_ID}`, RECORD);

    await harness.behavior.emitThreadEvent("thread.idle", {
      thread: makeThreadResponse({ id: THREAD_ID }),
      lastAssistantText: null,
    });

    await vi.waitFor(() =>
      expect(calls(harness)).toContain(`applyCopyBack@${ORIGIN}`),
    );
    expect(prepareInput(harness)).toMatchObject({ recordUnsaved: false });
  });

  it("verifies the requested commit from a separate worktree even when the copy branch never moves", async () => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), "handoff-")));

    try {
      const sourcePath = join(dir, "origin");
      const outside = join(dir, "outside");
      git(dir, "init", "-q", sourcePath);
      git(sourcePath, "commit", "--allow-empty", "-qm", "base");
      const base = git(sourcePath, "rev-parse", "HEAD");

      const respond = await gitHost(dir);
      let loseReply = true;

      const { provider, createContext, harness } = await setup(async (call) => {
        const result = await respond(call);

        if (call.method === "confirmCopyBack" && loseReply) {
          loseReply = false;
          throw new Error("Lost confirmation");
        }

        return result;
      });

      const copy = await provider.create({
        ...createContext,
        inputs: {
          ...createContext.inputs,
          sourcePath,
          worktree: { branch: { kind: "named", name: "HEAD" } },
        },
      });

      if (copy.status !== "created") throw new Error(JSON.stringify(copy));
      git(dir, "clone", "-q", "--no-local", sourcePath, outside);
      const lane = join(dir, "lane");
      git(outside, "worktree", "add", "-qb", "fix", lane);
      await writeFile(join(lane, "fix.txt"), "verified");
      git(lane, "add", "fix.txt");
      git(lane, "commit", "-qm", "worker fix");
      const tip = git(lane, "rev-parse", "HEAD");

      const sync = () =>
        harness.behavior.runCli([
          "sync",
          THREAD_ID,
          "--expect-commit",
          tip,
          "--json",
        ]);

      const plain = await harness.behavior.runCli(["sync", THREAD_ID]);
      expect(plain.exitCode, plain.stderr).toBe(0);
      expect(plain.stdout).toContain("No new commits");
      expect(plain.stdout).toContain(base);
      const before = calls(harness).length;
      const missing = await sync();
      expect(missing.exitCode).toBe(1);
      expect(missing.stderr).toContain("outside this temporary copy");
      expect(calls(harness).slice(before)).not.toContain(
        `applyCopyBack@${ORIGIN}`,
      );

      git(
        copy.path,
        "fetch",
        "-q",
        "--no-tags",
        "--no-write-fetch-head",
        lane,
        `${tip}:refs/heads/handoff-${tip}`,
      );
      git(outside, "worktree", "remove", lane);
      expect(git(copy.path, "rev-parse", "HEAD")).toBe(base);
      const lost = await sync();
      expect(lost.exitCode).toBe(1);
      expect(lost.stderr).toContain("Lost confirmation");

      const refs = () =>
        git(sourcePath, "for-each-ref", "--format=%(objectname) %(refname)");

      const applied = refs();
      expect(
        applied.split("\n").filter((line) => line.startsWith(tip)),
      ).toHaveLength(1);
      const synced = await sync();
      expect(synced.exitCode, synced.stderr).toBe(0);
      expect(await sync()).toEqual(synced);
      expect(refs()).toBe(applied);

      const { verifiedRef } = JSON.parse(synced.stdout);
      expect(verifiedRef.sha).toBe(tip);
      expect(git(sourcePath, "rev-parse", verifiedRef.name)).toBe(tip);
      expect(git(sourcePath, "show", `${verifiedRef.name}:fix.txt`)).toBe(
        "verified",
      );
      expect(git(sourcePath, "rev-parse", "HEAD")).toBe(base);
      expect(git(sourcePath, "status", "--porcelain")).toBe("");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("refuses an unconfirmed origin even after the branch update succeeds", async () => {
    const { api, harness } = await setup(
      hostResponder({ confirmCopyBack: () => ({ confirmed: false }) }),
    );

    await api.storage.kv.set(`copy:${THREAD_ID}`, RECORD);

    const result = await harness.behavior.runCli([
      "sync",
      THREAD_ID,
      "--expect-commit",
      TIP,
    ]);

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("Could not confirm");
    expect(calls(harness)).toContain(`confirmCopyBack@${ORIGIN}`);
  });

  it("syncs on demand from the CLI", async () => {
    const { api, harness } = await setup();
    await api.storage.kv.set(`copy:${THREAD_ID}`, RECORD);

    await expect(
      harness.behavior.runCli(["sync", THREAD_ID]),
    ).resolves.toMatchObject({
      exitCode: 0,
      stdout: `Copied to omnyo/plan-thr_1 in ${SOURCE_PATH} on the original machine.`,
    });
    await expect(
      harness.behavior.runCli(["sync", "thr_other"]),
    ).resolves.toMatchObject({
      exitCode: 1,
    });
  });
});

describe("running a step on the original machine", () => {
  it("syncs, runs the command there and reports the result", async () => {
    const { api, harness } = await setup(hostResponder(), {
      output: "Xcode 27.1\n",
      exitCode: 0,
      status: "exited",
    });

    await api.storage.kv.set(`copy:${THREAD_ID}`, RECORD);

    const result = await harness.behavior.runCli([
      "run",
      THREAD_ID,
      "--",
      "xcodebuild -version",
    ]);

    expect(result).toMatchObject({ exitCode: 0 });
    expect(result.stdout).toContain("Xcode 27.1");
    expect(result.stdout).toContain(
      `Ran on Pro in ${ORIGIN_CHECKOUT}: exit 0.`,
    );
    expect(harness.sdk.callsTo("terminals.create")).toEqual([
      [
        {
          cols: 160,
          rows: 48,
          title: `Step for ${THREAD_ID}`,
          scope: { kind: "host_path", hostId: ORIGIN, cwd: ORIGIN_CHECKOUT },
          start: {
            mode: "command",
            command: expect.stringMatching(
              /^export OMNYO_THREAD_ID=thr_1;[\s\S]*; xcodebuild -version$/u,
            ),
          },
        },
      ],
    ]);
    expect(prepareInput(harness)).toMatchObject({ recordUnsaved: true });
    expect(calls(harness)).toContain(`prepareOriginCheckout@${ORIGIN}`);
    expect(calls(harness)).not.toContain(`writeOriginPack@${ORIGIN}`);
    await expect(api.storage.kv.get(`copy:${THREAD_ID}`)).resolves.toEqual({
      ...RECORD,
      originCheckout: ORIGIN_CHECKOUT,
      originBase: TIP,
    });
  });

  it("brings back commits the command made and passes on its exit code", async () => {
    const { api, harness } = await setup(
      hostResponder({
        readOriginCheckout: () => ({
          head: ORIGIN_TIP,
          changes: ["dist/x"],
          newCommits: true,
          keptAt: KEPT_REF,
        }),
      }),
      { output: "released\n", exitCode: 3, status: "exited" },
    );

    await api.storage.kv.set(`copy:${THREAD_ID}`, RECORD);

    const result = await harness.behavior.runCli([
      "run",
      THREAD_ID,
      "--",
      "pnpm",
      "private:ship",
      "--version",
      "1.0.0+private.1",
    ]);

    expect(result.exitCode).toBe(3);
    expect(result.stdout).toContain(
      `Brought back the commits it made; this copy is now at ${ORIGIN_TIP.slice(0, 12)}.`,
    );
    expect(result.stdout).toContain(
      "Uncommitted changes it left on Pro, not copied back: dist/x.",
    );
    expect(calls(harness)).toEqual(
      expect.arrayContaining([
        `writeOriginPack@${ORIGIN}`,
        `applyOriginPack@${TARGET}`,
      ]),
    );
    expect(
      harness.experimental_hostRpcCalls.find(
        (call) => call.method === "applyOriginPack",
      )?.input,
    ).toMatchObject({ tip: ORIGIN_TIP, expectedHead: TIP });
    expect(harness.sdk.callsTo("terminals.create")[0]?.[0]).toMatchObject({
      start: {
        command: expect.stringContaining(
          "; pnpm private:ship --version 1.0.0+private.1",
        ),
      },
    });
  });

  it("returns at once with the terminal id when detached, and pulls later", async () => {
    const script: TerminalScript = {
      output: "",
      exitCode: null,
      status: "running",
    };

    const { api, harness } = await setup(
      hostResponder({
        readOriginCheckout: () => ({
          head: ORIGIN_TIP,
          changes: [],
          newCommits: true,
          keptAt: KEPT_REF,
        }),
      }),
      script,
    );

    await api.storage.kv.set(`copy:${THREAD_ID}`, RECORD);

    const started = await harness.behavior.runCli([
      "run",
      THREAD_ID,
      "--detach",
      "--",
      "xcodebuild test",
    ]);

    expect(started.exitCode).toBe(0);
    expect(started.stdout).toContain("as terminal term_1");
    expect(harness.sdk.callsTo("terminals.output")).toEqual([]);

    script.status = "exited";
    const pulled = await harness.behavior.runCli(["pull", THREAD_ID]);

    expect(pulled).toMatchObject({ exitCode: 0 });
    expect(pulled.stdout).toContain(
      `this copy is now at ${ORIGIN_TIP.slice(0, 12)}`,
    );
  });

  it("fails visibly when the original machine cannot be reached", async () => {
    const { api, harness } = await setup(
      hostResponder({
        prepareOriginCheckout: () => {
          throw new Error("host offline");
        },
      }),
    );

    await api.storage.kv.set(`copy:${THREAD_ID}`, RECORD);

    const result = await harness.behavior.runCli([
      "run",
      THREAD_ID,
      "--",
      "xcodebuild -version",
    ]);

    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain("host offline");
    expect(harness.sdk.callsTo("terminals.create")).toEqual([]);
  });

  it("refuses a new step while an earlier one still runs", async () => {
    const { api, harness } = await setup(hostResponder(), {
      output: "",
      exitCode: 0,
      status: "exited",
      listed: [{ id: "term_busy", status: "running" }],
    });

    await api.storage.kv.set(`copy:${THREAD_ID}`, {
      ...RECORD,
      originCheckout: ORIGIN_CHECKOUT,
      originBase: TIP,
    });

    const result = await harness.behavior.runCli([
      "run",
      THREAD_ID,
      "--",
      "xcodebuild -version",
    ]);

    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain(
      "still running on Pro as terminal term_busy",
    );
    expect(calls(harness)).not.toContain(`prepareCopyBack@${TARGET}`);
  });

  it("brings back commits an earlier step made before resetting the checkout", async () => {
    let reads = 0;

    const { api, harness } = await setup(
      hostResponder({
        readOriginCheckout: () => {
          reads += 1;

          return reads === 1
            ? {
                head: ORIGIN_TIP,
                changes: [],
                newCommits: true,
                keptAt: KEPT_REF,
              }
            : { head: TIP, changes: [], newCommits: false, keptAt: null };
        },
      }),
      {
        output: "ok\n",
        exitCode: 0,
        status: "exited",
        listed: [{ id: "term_done", status: "exited" }],
      },
    );

    await api.storage.kv.set(`copy:${THREAD_ID}`, {
      ...RECORD,
      originCheckout: ORIGIN_CHECKOUT,
      originBase: TIP,
    });

    const result = await harness.behavior.runCli([
      "run",
      THREAD_ID,
      "--",
      "true",
    ]);

    const order = calls(harness);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Before running: Brought back the commits");
    expectBefore(
      order,
      `applyOriginPack@${TARGET}`,
      `prepareCopyBack@${TARGET}`,
    );
    expect(harness.sdk.callsTo("terminals.close")).toEqual([
      [{ terminalId: "term_done", mode: "force" }],
    ]);
  });

  it("removes the original-machine checkout before the copy", async () => {
    const { api, harness, provider, removeContext } = await setup(
      hostResponder(),
      {
        output: "",
        exitCode: 0,
        status: "exited",
        listed: [{ id: "term_old", status: "exited" }],
      },
    );

    await api.storage.kv.set(`copy:${THREAD_ID}`, {
      ...RECORD,
      originCheckout: ORIGIN_CHECKOUT,
      originBase: TIP,
    });

    await expect(provider.remove(removeContext)).resolves.toEqual({
      status: "removed",
    });

    const order = calls(harness);

    expectBefore(
      order,
      `removeOriginCheckout@${ORIGIN}`,
      `removeCopy@${TARGET}`,
    );
    expect(harness.sdk.callsTo("terminals.list")).toEqual([
      [{ scope: { kind: "host_path", hostId: ORIGIN, cwd: ORIGIN_CHECKOUT } }],
    ]);
    expect(harness.sdk.callsTo("terminals.close")).toEqual([
      [{ terminalId: "term_old", mode: "force" }],
    ]);
  });
});

describe("scoped worker handoff", () => {
  function worker() {
    const launch = vi.fn(async () => ({ id: "term_bound" }));

    const assertAllowed = vi.fn((record: unknown) => {
      if (
        !z.object({ sourceHostId: z.literal(ORIGIN) }).safeParse(record).success
      )
        throw new Error("Unexpected origin");
    });

    const ctx = {
      threadId: THREAD_ID,
      experimental_copyHandoff: { assertAllowed, launch },
    };

    return { ctx, launch, assertAllowed };
  }

  it.each(["sync", "run", "pull"])(
    "checks the serialized copy record before any %s operations",
    async (verb) => {
      const { api, harness } = await setup();
      const { ctx, launch, assertAllowed } = worker();

      const args = [
        verb,
        THREAD_ID,
        ...(verb === "run" ? ["--", "build"] : []),
      ];

      const key = `copy:${THREAD_ID}`;

      await api.storage.kv.set(key, {
        ...RECORD,
        sourceHostId: "another-host",
      });
      const refused = await harness.behavior.runCli(args, ctx);
      expect(refused.exitCode).toBe(1);
      expect(refused.stderr).toContain("Unexpected origin");
      expect(assertAllowed).toHaveBeenCalledWith(
        expect.objectContaining({ sourceHostId: "another-host" }),
      );

      await api.storage.kv.set(key, { ...RECORD, removalConfirmedAt: 1 });
      expect((await harness.behavior.runCli(args, ctx)).stderr).toContain(
        "being removed",
      );

      await api.storage.kv.set(key, RECORD);
      expect(
        (await harness.behavior.runCli(args, { ...ctx, threadId: "thr_other" }))
          .stderr,
      ).toContain("different chat");
      expect(calls(harness)).toEqual([]);
      expect(launch).not.toHaveBeenCalled();
      expect(harness.sdk.callsTo("terminals.create")).toEqual([]);
    },
  );

  it("uses the bound launcher and follows only the returned terminal", async () => {
    const { api, harness } = await setup(hostResponder(), {
      output: "ready",
      exitCode: 0,
      status: "exited",
    });

    const { ctx, launch } = worker();
    await api.storage.kv.set(`copy:${THREAD_ID}`, RECORD);

    const result = await harness.behavior.runCli(
      ["run", THREAD_ID, "--", "build", "two words"],
      ctx,
    );

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("ready");
    expect(launch).toHaveBeenCalledWith(
      expect.objectContaining({
        ...RECORD,
        originCheckout: ORIGIN_CHECKOUT,
        originBase: TIP,
      }),
      {
        mode: "command",
        command: expect.stringContaining("build 'two words'"),
      },
    );
    expect(harness.sdk.callsTo("terminals.create")).toEqual([]);
    expect(harness.sdk.callsTo("terminals.output")).toEqual([
      [{ terminalId: "term_bound", sinceSeq: 0 }],
    ]);
    expect(calls(harness)).toContain(`readOriginCheckout@${ORIGIN}`);
  });

  it("retains a detached worker step for a subsequent authorized pull", async () => {
    const { api, harness } = await setup();
    const { ctx, launch } = worker();
    const key = `copy:${THREAD_ID}`;
    await api.storage.kv.set(key, RECORD);

    const started = await harness.behavior.runCli(
      ["run", THREAD_ID, "--detach", "--", "build"],
      ctx,
    );

    expect(started.stdout).toContain("term_bound");
    expect(harness.sdk.callsTo("terminals.output")).toEqual([]);
    await expect(api.storage.kv.get(key)).resolves.toMatchObject({
      originTerminalId: "term_bound",
    });
    const pulled = await harness.behavior.runCli(["pull", THREAD_ID], ctx);
    expect(pulled.exitCode).toBe(0);
    expect(launch).toHaveBeenCalledTimes(1);
    expect(calls(harness)).toContain(`readOriginCheckout@${ORIGIN}`);
  });

  it("stops a revoked step between checkout preparation and launch", async () => {
    const { ctx, launch, assertAllowed } = worker();

    const { api, harness } = await setup(
      hostResponder({
        prepareOriginCheckout: () => {
          assertAllowed.mockImplementation(() => {
            throw new Error("access revoked");
          });

          return { path: ORIGIN_CHECKOUT, kept: null };
        },
      }),
    );

    await api.storage.kv.set(`copy:${THREAD_ID}`, RECORD);

    const result = await harness.behavior.runCli(
      ["run", THREAD_ID, "--", "build"],
      ctx,
    );

    expect(result.stderr).toContain("access revoked");
    expect(launch).not.toHaveBeenCalled();
    expect(harness.sdk.callsTo("terminals.create")).toEqual([]);
  });

  it("withholds terminal output on revocation and preserves the step for recovery", async () => {
    const { ctx, assertAllowed } = worker();

    const { api, harness } = await setup(hostResponder(), {
      get output() {
        assertAllowed.mockImplementation(() => {
          throw new Error("access revoked");
        });

        return "withheld output";
      },
      exitCode: 0,
      status: "exited",
    });

    const key = `copy:${THREAD_ID}`;
    await api.storage.kv.set(key, RECORD);

    const result = await harness.behavior.runCli(
      ["run", THREAD_ID, "--", "build"],
      ctx,
    );

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("access revoked");
    expect(result.stdout).not.toContain("withheld output");
    expect(calls(harness)).not.toContain(`readOriginCheckout@${ORIGIN}`);
    await expect(api.storage.kv.get(key)).resolves.toMatchObject({
      originTerminalId: "term_bound",
    });
  });
});

describe("keeping original-machine steps safe", () => {
  const WITH_CHECKOUT = {
    ...RECORD,
    originCheckout: ORIGIN_CHECKOUT,
    originBase: TIP,
  };

  const INCOMPLETE =
    "The step's commits build on history this copy does not have, so they cannot come back here.";

  const cannotComeBack = hostResponder({
    readOriginCheckout: () => ({
      head: ORIGIN_TIP,
      changes: [],
      newCommits: true,
      keptAt: KEPT_REF,
    }),
    applyOriginPack: () => {
      throw new Error(INCOMPLETE);
    },
  });

  it("reads the copy's record inside its queue, so a second first step waits for the first", async () => {
    const { api, harness } = await setup(hostResponder(), {
      output: "",
      exitCode: null,
      status: "running",
      listCreated: true,
    });

    await api.storage.kv.set(`copy:${THREAD_ID}`, RECORD);

    const [first, second] = await Promise.all([
      harness.behavior.runCli(["run", THREAD_ID, "--detach", "--", "build"]),
      harness.behavior.runCli(["run", THREAD_ID, "--detach", "--", "true"]),
    ]);

    expect(first.exitCode).toBe(0);
    expect(second.exitCode).not.toBe(0);
    expect(second.stderr).toContain("still running on Pro as terminal term_1");
    expect(harness.sdk.callsTo("terminals.create")).toHaveLength(1);
  });

  it("treats a step whose machine lost its connection as still running", async () => {
    const { api, harness } = await setup(hostResponder(), {
      output: "",
      exitCode: 0,
      status: "exited",
      listed: [{ id: "term_lost", status: "disconnected" }],
    });

    await api.storage.kv.set(`copy:${THREAD_ID}`, WITH_CHECKOUT);

    const result = await harness.behavior.runCli([
      "run",
      THREAD_ID,
      "--",
      "true",
    ]);

    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain(
      "lost its connection as terminal term_lost",
    );
    expect(harness.sdk.callsTo("terminals.close")).toEqual([]);
    expect(calls(harness)).not.toContain(`prepareOriginCheckout@${ORIGIN}`);
  });

  it("keeps the previous checkout when its commits cannot come back", async () => {
    const { api, harness } = await setup(cannotComeBack, {
      output: "ok\n",
      exitCode: 0,
      status: "exited",
      listed: [{ id: "term_done", status: "exited" }],
    });

    await api.storage.kv.set(`copy:${THREAD_ID}`, WITH_CHECKOUT);

    const result = await harness.behavior.runCli([
      "run",
      THREAD_ID,
      "--",
      "true",
    ]);

    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain(
      `${INCOMPLETE} They are kept at ${KEPT_REF} in ${SOURCE_PATH} on Pro.`,
    );
    expect(harness.sdk.callsTo("terminals.create")).toHaveLength(0);
    expect(calls(harness)).not.toContain(`prepareOriginCheckout@${ORIGIN}`);
  });

  it("keeps the command's exit code and says where its commits are kept when they cannot come back", async () => {
    const { api, harness } = await setup(cannotComeBack, {
      output: "pushed\n",
      exitCode: 0,
      status: "exited",
    });

    await api.storage.kv.set(`copy:${THREAD_ID}`, RECORD);

    const result = await harness.behavior.runCli([
      "run",
      THREAD_ID,
      "--",
      "git push",
    ]);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain(
      `Could not bring back the commits it made: ${INCOMPLETE} They are kept at ${KEPT_REF} in ${SOURCE_PATH} on Pro.`,
    );
  });

  it("lists uncommitted changes an earlier step left even when no commits came back", async () => {
    const { api, harness, provider, removeContext } = await setup(
      hostResponder({
        readOriginCheckout: () => ({
          head: TIP,
          changes: ["left.txt"],
          newCommits: false,
          keptAt: null,
        }),
      }),
      {
        output: "",
        exitCode: 0,
        status: "exited",
        listed: [{ id: "term_done", status: "exited" }],
      },
    );

    await api.storage.kv.set(`copy:${THREAD_ID}`, WITH_CHECKOUT);

    const text = await harness.behavior.runCli([
      "run",
      THREAD_ID,
      "--",
      "true",
    ]);

    expect(text.exitCode).not.toBe(0);
    expect(text.stderr).toContain("left.txt");

    const json = await harness.behavior.runCli([
      "run",
      THREAD_ID,
      "--json",
      "--",
      "true",
    ]);

    expect(json.exitCode).not.toBe(0);
    await expect(provider.remove(removeContext)).resolves.toMatchObject({
      status: "failed",
    });
    expect(harness.sdk.callsTo("terminals.create")).toHaveLength(0);
    expect(calls(harness)).not.toContain(`removeOriginCheckout@${ORIGIN}`);
    expect(calls(harness)).not.toContain(`removeCopy@${TARGET}`);
  });

  it("blocks an unavailable simulator before transferring files or starting a step", async () => {
    const { api, harness } = await setup(
      hostResponder({
        capabilities: () => ({ ...CAPABILITIES, iosSimulator: false }),
      }),
    );

    await api.storage.kv.set(`copy:${THREAD_ID}`, RECORD);

    const result = await harness.behavior.runCli([
      "run",
      THREAD_ID,
      "--",
      "xcrun simctl boot booted",
    ]);

    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain("iOS Simulator");
    expect(prepareInput(harness)).toBeUndefined();
    expect(harness.sdk.callsTo("terminals.create")).toHaveLength(0);
  });

  it("tracks a timed out step even when the terminal list is stale", async () => {
    const { api, harness, provider, removeContext } = await setup(
      hostResponder(),
      { output: "", exitCode: null, status: "running" },
    );

    await api.storage.kv.set(`copy:${THREAD_ID}`, RECORD);
    vi.useFakeTimers();

    try {
      const step = harness.behavior.runCli(["run", THREAD_ID, "--", "build"]);
      await vi.advanceTimersByTimeAsync(3_605_000);
      expect((await step).stdout).toContain("term_1");
    } finally {
      vi.useRealTimers();
    }

    await expect(
      api.storage.kv.get(`copy:${THREAD_ID}`),
    ).resolves.toMatchObject({ originTerminalId: "term_1" });
    await expect(provider.remove(removeContext)).resolves.toMatchObject({
      status: "failed",
    });
    expect(harness.sdk.callsTo("terminals.close")).toHaveLength(0);
    expect(calls(harness)).not.toContain(`removeCopy@${TARGET}`);
  });

  it("refuses a pull while a step still runs", async () => {
    const { api, harness } = await setup(hostResponder(), {
      output: "",
      exitCode: null,
      status: "running",
      listed: [{ id: "term_busy", status: "running" }],
    });

    await api.storage.kv.set(`copy:${THREAD_ID}`, WITH_CHECKOUT);

    const result = await harness.behavior.runCli(["pull", THREAD_ID]);

    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain(
      "still running on Pro as terminal term_busy",
    );
    expect(calls(harness)).not.toContain(`readOriginCheckout@${ORIGIN}`);
  });

  it("refuses to run while the copy is being removed", async () => {
    const { api, harness } = await setup();

    await api.storage.kv.set(`copy:${THREAD_ID}`, {
      ...WITH_CHECKOUT,
      removalConfirmedAt: 1,
    });

    const result = await harness.behavior.runCli([
      "run",
      THREAD_ID,
      "--",
      "true",
    ]);

    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain("is being removed");
    expect(calls(harness)).toEqual([]);
  });

  it("finishes a removal before a step queued behind it starts", async () => {
    const { api, harness, provider, removeContext } = await setup();
    await api.storage.kv.set(`copy:${THREAD_ID}`, RECORD);

    const removal = provider.remove(removeContext);
    const run = harness.behavior.runCli(["run", THREAD_ID, "--", "true"]);

    await expect(removal).resolves.toEqual({ status: "removed" });

    const result = await run;

    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain("is not running in a temporary copy");
    expect(calls(harness)).not.toContain(`prepareOriginCheckout@${ORIGIN}`);
  });

  it("removes the original-machine checkout even when no run was recorded", async () => {
    const { api, harness, provider, removeContext } = await setup();
    await api.storage.kv.set(`copy:${THREAD_ID}`, RECORD);

    await expect(provider.remove(removeContext)).resolves.toEqual({
      status: "removed",
    });
    expect(
      harness.experimental_hostRpcCalls.find(
        (call) => call.method === "removeOriginCheckout",
      )?.input,
    ).toEqual({ sourcePath: SOURCE_PATH, threadId: THREAD_ID });
    expect(harness.sdk.callsTo("terminals.list")).toEqual([]);
  });

  it("keeps the copy while a step's machine is reconnecting", async () => {
    const { api, harness, provider, removeContext } = await setup(
      hostResponder(),
      {
        output: "",
        exitCode: 0,
        status: "exited",
        listed: [{ id: "term_lost", status: "disconnected" }],
      },
    );

    await api.storage.kv.set(`copy:${THREAD_ID}`, WITH_CHECKOUT);

    await expect(provider.remove(removeContext)).resolves.toMatchObject({
      status: "failed",
      message: expect.stringContaining(
        "lost its connection as terminal term_lost",
      ),
    });
    expect(calls(harness)).not.toContain(`removeOriginCheckout@${ORIGIN}`);
    expect(calls(harness)).not.toContain(`removeCopy@${TARGET}`);
    expect(harness.sdk.callsTo("terminals.close")).toEqual([]);
  });
});

const terminalCommandRequestSchema = z.object({
  scope: z.object({ kind: z.literal("host_path"), cwd: z.string() }),
  start: z.object({ mode: z.literal("command"), command: z.string() }),
});

describe("finite setup hook owner V1", () => {
  it.each(["canonical", "legacy", "dual"])(
    "executes %s setup ownership before the requested command",
    async (kind) => {
      const path = await realpath(
        await mkdtemp(join(tmpdir(), "omnyo-copy-hook-")),
      );

      const canonical = join(path, ".omnyo-env-setup.sh");
      const legacy = join(path, ".bb-env-setup.sh");
      const files: { path: string; bytes: Buffer; mode: number }[] = [];

      try {
        for (const value of ["canonical", "legacy"]) {
          const file = value === "canonical" ? canonical : legacy;

          if (kind !== "dual" && value !== kind) continue;
          await writeFile(file, `printf '${value}' > hook-ran\n`, {
            mode: 0o600,
          });
          files.push({
            path: file,
            bytes: await readFile(file),
            mode: (await stat(file)).mode,
          });
        }

        const { api, harness } = await setup(
          hostResponder({
            prepareOriginCheckout: () => ({ path, kept: null }),
          }),
        );

        await api.storage.kv.set(`copy:${THREAD_ID}`, RECORD);
        await harness.behavior.runCli([
          "run",
          THREAD_ID,
          "--",
          "printf ran > command-ran",
        ]);

        const request = terminalCommandRequestSchema.parse(
          harness.sdk.callsTo("terminals.create")[0]?.[0],
        );

        expect(request.scope.cwd).toBe(path);

        const result = spawnSync("bash", ["-c", request.start.command], {
          cwd: request.scope.cwd,
          encoding: "utf8",
          env: { PATH: process.env.PATH ?? "", LC_ALL: "C" },
        });

        if (kind === "dual") {
          expect(result.status).not.toBe(0);
          expect(result.stderr).toMatch(/both.*setup|setup.*conflict/iu);
          await expect(
            readFile(join(path, "command-ran")),
          ).rejects.toMatchObject({ code: "ENOENT" });
          await expect(readFile(join(path, "hook-ran"))).rejects.toMatchObject({
            code: "ENOENT",
          });
        } else {
          expect(result.status).toBe(0);
          expect(await readFile(join(path, "hook-ran"), "utf8")).toBe(kind);
          expect(await readFile(join(path, "command-ran"), "utf8")).toBe("ran");
        }

        for (const file of files) {
          expect(await readFile(file.path)).toEqual(file.bytes);
          expect((await stat(file.path)).mode).toBe(file.mode);
        }
      } finally {
        await rm(path, { recursive: true, force: true });
      }
    },
  );

  it("keeps existing legacy base refs and opaque user branches on sync", async () => {
    const { api, harness } = await setup();

    const legacy = {
      ...RECORD,
      baseRef: `bb-base/${THREAD_ID}`,
      branch: "omnyo/plan-thr_1",
    };

    await api.storage.kv.set(`copy:${THREAD_ID}`, legacy);
    const result = await harness.behavior.runCli(["sync", THREAD_ID]);
    expect(result.exitCode).toBe(0);
    expect(prepareInput(harness)).toMatchObject({ baseRef: legacy.baseRef });
    expect(
      harness.experimental_hostRpcCalls.find(
        (call) => call.method === "applyCopyBack",
      )?.input,
    ).toMatchObject({ branch: legacy.branch });
    await expect(api.storage.kv.get(`copy:${THREAD_ID}`)).resolves.toEqual(
      legacy,
    );
  });

  it("handles the return CLI command for scheduled, returned, json, and unsupported coordinators", async () => {
    const { harness } = await setup();
    const owner = { userId: "owner-1", role: "owner" as const };

    const unsupported = await harness.behavior.runCli(["return", THREAD_ID], {
      experimental_callerUser: owner,
    });

    expect(unsupported.exitCode).toBe(1);
    expect(unsupported.stderr).toContain(
      "does not support returning temporary copies yet.",
    );

    const returnCopy = vi
      .fn()
      .mockResolvedValueOnce({
        status: "scheduled",
        originHostId: ORIGIN,
        originHostName: "Pro",
      })
      .mockResolvedValueOnce({
        status: "returned",
        originHostId: ORIGIN,
        originHostName: "Pro",
        queuedMessageId: "q_1",
      });

    const scheduled = await harness.behavior.runCli(
      ["return", THREAD_ID, "--continue", "Finish checks"],
      {
        experimental_callerUser: owner,
        threadId: THREAD_ID,
        experimental_returnTemporaryCopy: returnCopy,
      },
    );

    expect(scheduled.exitCode).toBe(0);
    expect(scheduled.stdout).toContain("Scheduled return to Pro");
    expect(returnCopy).toHaveBeenCalledWith({
      threadId: THREAD_ID,
      continuePrompt: "Finish checks",
    });

    const returned = await harness.behavior.runCli(
      ["return", THREAD_ID, "--json"],
      {
        experimental_callerUser: owner,
        threadId: THREAD_ID,
        experimental_returnTemporaryCopy: returnCopy,
      },
    );

    expect(returned.exitCode).toBe(0);
    expect(JSON.parse(returned.stdout)).toEqual({
      status: "returned",
      originHostId: ORIGIN,
      originHostName: "Pro",
      queuedMessageId: "q_1",
    });
  });
});
