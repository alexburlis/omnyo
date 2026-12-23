import { build } from "esbuild";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import type { HostWorkspace } from "./workspace/index.js";
import type {
  HostDaemonExecutionContext,
  HostDaemonBridgeLaunch,
} from "@omnyo/host-daemon-contract";
import { SharedAgentExecution } from "./shared-agent-execution.js";
import { RuntimeManager } from "./runtime-manager.js";
import {
  dispatchCommand,
  dispatchOnlineRpcCommand,
} from "./command-dispatch.js";
import {
  makeDispatchOptions,
  createThreadStartCommand,
  createTurnSubmitCommand,
} from "../test/command/dispatch-helpers.js";

const execute = promisify(execFile);

const disposals: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const dispose of disposals.splice(0).reverse()) await dispose();
});

function workspaceFixture(workspacePath: string): HostWorkspace {
  const unavailable = async (): Promise<never> => {
    throw new Error("Fixture host operation unavailable");
  };

  return {
    path: workspacePath,
    isGitRepo: true,
    isWorktree: false,
    getDefaultBranch: unavailable,
    getCurrentBranch: unavailable,
    getHeadSha: unavailable,
    getLocalStateFingerprint: unavailable,
    getSharedGitRefsFingerprint: unavailable,
    getAdditionalWorkspaceWriteRoots: async () => [],
    getStatus: unavailable,
    getDiff: unavailable,
    diffFiles: unavailable,
    diffPatch: unavailable,
    getPullRequest: unavailable,
    runPullRequestAction: unavailable,
    commit: unavailable,
  };
}

describe.runIf(process.platform === "darwin")("shared daemon execution", () => {
  it("runs an ordinary provider bridge in a dedicated Seatbelt context with only synthetic pool egress", async () => {
    const root = await realpath(
      await mkdtemp(path.join(tmpdir(), "omnyo-shared-runtime-test-")),
    );

    disposals.push(() => rm(root, { recursive: true, force: true }));
    const privateHome = path.join(root, "host-home");
    const sourcePath = path.join(root, "source");
    const bundle = path.join(root, "bundles");
    await Promise.all([mkdir(privateHome), mkdir(sourcePath), mkdir(bundle)]);
    const privateGh = path.join(privateHome, "gh-fixture");
    await mkdir(privateGh);

    const gitEnv = {
      PATH: "/usr/bin:/bin",
      HOME: privateHome,
      GH_CONFIG_DIR: privateGh,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_SYSTEM: "/dev/null",
      GIT_AUTHOR_NAME: "Fixture",
      GIT_AUTHOR_EMAIL: "fixture@users.invalid",
      GIT_COMMITTER_NAME: "Fixture",
      GIT_COMMITTER_EMAIL: "fixture@users.invalid",
    };

    await execute("/usr/bin/git", ["init", "--quiet", sourcePath], {
      env: gitEnv,
    });
    await writeFile(path.join(sourcePath, "source.txt"), "tracked fixture");
    await writeFile(
      path.join(root, "host-private-fixture"),
      "synthetic private",
    );
    await execute("/usr/bin/git", ["-C", sourcePath, "add", "source.txt"], {
      env: gitEnv,
    });
    await execute(
      "/usr/bin/git",
      ["-C", sourcePath, "commit", "--quiet", "-m", "fixture"],
      { env: gitEnv },
    );
    await build({
      entryPoints: {
        "omnyo-provider-bridge-worker": fileURLToPath(
          import.meta
            .resolve("@omnyo/provider-bridge-protocol/bridge-worker-entry"),
        ),
        "scripted-echo-provider": fileURLToPath(
          new URL(
            "../../../tests/scripted-echo-provider/src/provider-bridge.ts",
            import.meta.url,
          ),
        ),
      },
      outdir: bundle,
      outExtension: { ".js": ".mjs" },
      platform: "node",
      format: "esm",
      target: "node22",
      bundle: true,
      conditions: ["source"],
      banner: {
        js: "import{createRequire as fixtureRequire}from'node:module';const require=fixtureRequire(import.meta.url);",
      },
      logLevel: "silent",
    });
    const received: http.IncomingHttpHeaders[] = [];

    const upstream = http.createServer((request, response) => {
      received.push(request.headers);
      response.end('{"data":[]}');
    });

    await new Promise<void>((resolve) =>
      upstream.listen(0, "localhost", resolve),
    );
    disposals.push(
      () => new Promise<void>((resolve) => upstream.close(() => resolve())),
    );
    const address = upstream.address();

    if (!address || typeof address === "string")
      throw new Error("Missing fixture upstream");

    const manager = new RuntimeManager({
      dataDir: path.join(root, "daemon"),
      shellEnv: {
        ...gitEnv,
        PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`,
      },
      provisionWorkspace: async ({ path: target }) => workspaceFixture(target),
    });

    disposals.push(() => manager.shutdownAll());
    await manager.ensureEnvironment({
      environmentId: "source-environment",
      workspacePath: sourcePath,
    });

    const controller = new SharedAgentExecution({
      dataDir: path.join(root, "daemon"),
      bridgeBundleDir: bundle,
      serverUrl: `http://localhost:${address.port}`,
      serverHeaders: { "x-omnyo-connect-machine": "synthetic-machine" },
      runtimeManager: manager,
      getSessionId: () => "session-fixture",
      isolationMode: "sandboxed",
    });

    disposals.push(() => controller.revokeAll());
    await controller.verify();
    expect(controller.isolationReport).toEqual({
      backend: "darwin-seatbelt",
      version: 1,
      verified: true,
    });

    const personal = new SharedAgentExecution({
      dataDir: path.join(root, "personal", "nonexistent", "daemon"),
      serverUrl: `http://localhost:${address.port}`,
      serverHeaders: {},
      runtimeManager: manager,
      getSessionId: () => "session-fixture",
    });

    await personal.verify();
    expect(personal.hasProtectedWorkspaces).toBe(false);
    expect(personal.isolationReport).toBeUndefined();

    const context: HostDaemonExecutionContext = {
      isolationMode: "sandboxed",
      runId: "run-fixture",
      sessionId: "session-fixture",
      actorUserId: "member-fixture",
      threadId: "thread-fixture",
      sourceEnvironmentId: "source-environment",
      expiresAt: Date.now() + 60_000,
    };

    const prepared = await controller.prepare(context, sourcePath);

    const run = controller.require(
      context,
      context.threadId,
      prepared.workspacePath,
    );

    const token = `run1.${randomUUID()}`;

    const fixtureBridge = await readFile(
      path.join(bundle, "scripted-echo-provider.mjs"),
      "utf8",
    );

    const hostPrivateFile = path.join(root, "host-private-fixture");

    const firstProofFile = path.join(
      prepared.workspacePath,
      "runtime-proof.json",
    );

    const script =
      fixtureBridge +
      `
      const fixtureFs = await import("node:fs");
      const originalFixtureLine = experimental_providerBridge.handleLine;
      function readDenied(file) {
        try {
          fixtureFs.readFileSync(file);
          return false;
        } catch (error) {
          return error.code === "EPERM" || error.code === "EACCES";
        }
      }
      experimental_providerBridge.handleLine = async line => {
        const request = JSON.parse(line);
        if (request.method === "thread/start") {
          const env = request.params?.options?.envVars;
          if (!env?.CODEX_POOL_AUTH_TOKEN || !env?.CODEX_OPENAI_BASE_URL ||
              !env?.ANTHROPIC_AUTH_TOKEN || !env?.ANTHROPIC_BASE_URL) {
            throw Error("Missing contributed credentials");
          }
          const privateDenied = readDenied(${JSON.stringify(hostPrivateFile)});
          const crossActorDenied = process.cwd() === ${JSON.stringify(prepared.workspacePath)}
            || readDenied(${JSON.stringify(firstProofFile)});
          if (!privateDenied || !crossActorDenied) throw Error("Missing filesystem boundary");
          const catalog = await fetch(env.CODEX_OPENAI_BASE_URL + "/models", {
            headers: {authorization: "Bearer " + env.CODEX_POOL_AUTH_TOKEN},
          });
          const anthropic = await fetch(env.ANTHROPIC_BASE_URL + "/v1/messages", {
            method: "POST",
            headers: {"x-api-key": env.ANTHROPIC_AUTH_TOKEN, "content-type": "application/json"},
            body: JSON.stringify({model: "fixture", messages: [], max_tokens: 1}),
          });
          if (catalog.status !== 200 || anthropic.status !== 200) throw Error("Pool denied");
          fixtureFs.writeFileSync("runtime-proof.json", JSON.stringify({
            privateDenied, crossActorDenied, contributedCredentials: true,
            home: process.env.HOME, processId: process.pid,
          }));
        }
        return originalFixtureLine(line);
      };
    `;

    const artifact = path.join(root, "fixture-provider.mjs");
    await writeFile(artifact, script);
    const digest = createHash("sha256").update(script).digest("hex");

    const bridge: HostDaemonBridgeLaunch = {
      pluginId: "provider-scripted-echo",
      source: {
        kind: "artifact",
        digest,
        byteLength: Buffer.byteLength(script),
      },
      capabilities: {
        providerInstallation: false,
        supportsServiceTier: false,
        permissionModes: ["full", "auto", "accept-edits"],
        supportsThreadArchive: true,
        supportsThreadRename: true,
        fork: "checkpoint",
      },
      providerOptions: {},
      envPassthrough: [],
    };

    const options = makeDispatchOptions({
      runtimeManager: manager,
      dataDir: path.join(root, "daemon"),
      threadStorageRootPath: path.join(root, "threads"),
    });

    options.sharedExecution = controller;
    options.fetchPluginHostArtifact = async () =>
      new Uint8Array(Buffer.from(script));

    const executionOptions = {
      model: "fixture",
      serviceTier: "default",
      reasoningLevel: "medium",
      providerOptions: {},
      permissionMode: "full",
      permissionScope: "full",
      approvalReviewer: null,
      permissionEscalation: null,
    } as const;

    const contributedEnv = [
      {
        name: "CODEX_POOL_AUTH_TOKEN",
        value: token,
        source: { plugin: "account-pool" },
        reason: "fixture",
      },
      {
        name: "CODEX_OPENAI_BASE_URL",
        value: { serverPath: "/api/v1/plugins/account-pool/http/v1" },
        source: { plugin: "account-pool" },
        reason: "fixture",
      },
      {
        name: "ANTHROPIC_AUTH_TOKEN",
        value: token,
        source: { plugin: "account-pool" },
        reason: "fixture",
      },
      {
        name: "ANTHROPIC_BASE_URL",
        value: { serverPath: "/api/v1/plugins/account-pool/http" },
        source: { plugin: "account-pool" },
        reason: "fixture",
      },
    ];

    const started = await dispatchCommand(
      createThreadStartCommand({
        environmentId: "shared-environment",
        threadId: context.threadId,
        executionContext: context,
        workspaceContext: { workspacePath: prepared.workspacePath },
        projectId: "project-fixture",
        providerId: "fixture",
        bridgeLaunch: bridge,
        options: executionOptions,
        instructions: "Fixture",
        dynamicTools: [],
        contributedEnv,
        injectedSkillSources: [],
        input: [{ type: "text", text: "fixture", mentions: [] }],
      }),
      options,
    );

    const proof = JSON.parse(
      await readFile(
        path.join(prepared.workspacePath, "runtime-proof.json"),
        "utf8",
      ),
    );

    expect(proof.privateDenied).toBe(true);
    expect(proof.home).toBe(run.sandbox.sandbox.homePath);
    expect(received).toHaveLength(2);
    expect(received[0]?.["x-omnyo-account-pool-token"]).toBe(token);
    expect(received[0]?.["x-omnyo-run-token"]).toBeUndefined();

    const again = await controller.prepare(
      { ...context, expiresAt: context.expiresAt + 1000 },
      sourcePath,
    );

    expect(again.expiresAt).toBe(context.expiresAt);
    expect(
      controller.require(context, context.threadId, prepared.workspacePath),
    ).toBe(run);
    expect(run.manager).not.toBe(manager);
    const entry = await run.manager.getOrAwait("shared-environment");

    if (entry === undefined) throw new Error("Missing dedicated runtime");
    await entry.runtime.waitForActiveTurn(context.threadId, {
      timeoutMs: 5_000,
    });

    const follow = createTurnSubmitCommand({
      environmentId: "shared-environment",
      threadId: context.threadId,
      requestValue: 2,
      bridgeLaunch: bridge,
      options: executionOptions,
    });

    follow.resumeContext = {
      ...follow.resumeContext,
      executionContext: context,
      workspaceContext: { workspacePath: prepared.workspacePath },
      projectId: "project-fixture",
      providerId: "fixture",
      providerThreadId: started.providerThreadId,
      bridgeLaunch: bridge,
      contributedEnv,
    };
    await dispatchCommand(follow, options);
    expect(
      JSON.parse(
        await readFile(
          path.join(prepared.workspacePath, "runtime-proof.json"),
          "utf8",
        ),
      ).processId,
    ).toBe(proof.processId);
    expect(received).toHaveLength(2);

    const otherContext = {
      ...context,
      actorUserId: "other-member",
      threadId: "other-thread",
      runId: "other-run",
    };

    const other = await controller.prepare(otherContext, sourcePath);
    expect(other.workspacePath).not.toBe(prepared.workspacePath);

    const otherCredential = `run1.${randomUUID()}`;

    const otherContributions = contributedEnv.map((entry) =>
      entry.name.endsWith("TOKEN")
        ? { ...entry, value: otherCredential }
        : entry,
    );

    await dispatchCommand(
      createThreadStartCommand({
        environmentId: "other-environment",
        threadId: otherContext.threadId,
        executionContext: otherContext,
        workspaceContext: { workspacePath: other.workspacePath },
        projectId: "project-fixture",
        providerId: "fixture",
        bridgeLaunch: bridge,
        options: executionOptions,
        instructions: "Fixture",
        contributedEnv: otherContributions,
      }),
      options,
    );

    const otherProof = JSON.parse(
      await readFile(
        path.join(other.workspacePath, "runtime-proof.json"),
        "utf8",
      ),
    );

    expect(otherProof.processId).not.toBe(proof.processId);
    expect(otherProof.home).not.toBe(proof.home);
    expect(otherProof.crossActorDenied).toBe(true);
    expect(received).toHaveLength(4);
    expect(received[2]?.["x-omnyo-run-principal-id"]).toBe("other-member");
    expect(received[2]?.["x-omnyo-account-pool-token"]).toBe(otherCredential);
    expect(() =>
      controller.require(
        otherContext,
        context.threadId,
        prepared.workspacePath,
      ),
    ).toThrow("matching prepared");
    await expect(
      dispatchOnlineRpcCommand(
        {
          type: "host.read_file",
          path: path.join(prepared.workspacePath, "source.txt"),
        },
        options,
      ),
    ).rejects.toMatchObject({ code: "shared_execution_unavailable" });
    const oldProxy = run.proxy.serverUrl;
    const oldToken = run.proxy.runToken ?? "";
    await dispatchCommand(
      {
        type: "thread.stop",
        environmentId: "shared-environment",
        threadId: context.threadId,
        intent: "interrupt",
      },
      options,
    );
    expect(controller.forThread(context.threadId)).toBeUndefined();
    await expect(
      fetch(oldProxy, { headers: { "x-omnyo-run-token": oldToken } }),
    ).rejects.toThrow();

    const restarted = await controller.prepare(
      { ...context, runId: "run-restarted" },
      sourcePath,
    );

    expect(restarted.workspacePath).toBe(prepared.workspacePath);
    expect(
      controller.require(
        { ...context, runId: "run-restarted" },
        context.threadId,
        restarted.workspacePath,
      ).sandbox.sandbox.homePath,
    ).not.toBe(run.sandbox.sandbox.homePath);
    await controller.revokeAll();
    expect(
      await readFile(path.join(prepared.workspacePath, "source.txt"), "utf8"),
    ).toBe("tracked fixture");

    const disabled = new SharedAgentExecution({
      dataDir: path.join(root, "daemon"),
      serverUrl: `http://localhost:${address.port}`,
      serverHeaders: {},
      runtimeManager: manager,
      getSessionId: () => "session-fixture",
    });

    await disabled.verify();
    expect(disabled.isolationReport).toBeUndefined();
    expect(disabled.hasProtectedWorkspaces).toBe(true);
  }, 30_000);
});

describe("SharedAgentExecution lifecycle state machine", () => {
  it("keeps revoking locked across overlapping revokeAll calls, preserves Seatbelt verification, and keeps closing runs visible to forThread", async () => {
    const manager = {
      getRuntimeUpdateActivityCount: () => 0,
      shutdownAll: async () => {},
    } as unknown as RuntimeManager;

    const controller = new SharedAgentExecution({
      dataDir: "/tmp/omnyo-shared-unit",
      serverUrl: "http://127.0.0.1:1",
      serverHeaders: {},
      runtimeManager: manager,
      getSessionId: () => "sess-1",
    });

    const internal = controller as unknown as {
      hostState: { kind: string };
      runs: Map<string, unknown>;
    };

    internal.hostState = { kind: "verified" };

    let releaseFirst!: () => void;
    let releaseSecond!: () => void;
    const firstClose = new Promise<void>((r) => (releaseFirst = r));
    const secondClose = new Promise<void>((r) => (releaseSecond = r));

    const makeRun = (
      runId: string,
      threadId: string,
      closePromise: Promise<void>,
    ) => ({
      context: {
        runId,
        threadId,
        sessionId: "sess-1",
        actorUserId: "u1",
        sourceEnvironmentId: "env1",
        isolationMode: "sandboxed" as const,
        expiresAt: Date.now() + 60_000,
      },
      workspacePath: `/tmp/ws/${runId}`,
      assets: `/tmp/assets/${runId}`,
      proxy: { close: () => closePromise },
      runtimes: new Set(),
      manager: { shutdownAll: async () => {} },
      sandbox: { dispose: async () => {} },
      tokens: new Set(),
      lifecycle: {
        kind: "active" as const,
        timer: setTimeout(() => {}, 60_000),
      },
    });

    const run1 = makeRun("r1", "t1", firstClose);
    const run2 = makeRun("r2", "t2", secondClose);
    internal.runs.set("r1", run1);
    const revoke1 = controller.revokeAll();
    expect(controller.isolationReport).toEqual({
      backend: "darwin-seatbelt",
      version: 1,
      verified: true,
    });
    expect(controller.hasProtectedWorkspaces).toBe(true);
    expect(controller.activeManagers()).toEqual([]);
    expect(controller.forThread("t1")).toBe(run1);
    expect(() =>
      controller.require(run1.context, "t1", run1.workspacePath),
    ).toThrow("not bound");
    expect(() =>
      controller.prepare(
        {
          ...run1.context,
          runId: "r3",
          threadId: "t3",
        },
        "/tmp/src",
      ),
    ).toThrow();

    internal.runs.set("r2", run2);
    const revoke2 = controller.revokeAll();
    releaseFirst();
    await revoke1;

    expect(controller.forThread("t2")).toBe(run2);
    expect(() =>
      controller.require(run2.context, "t2", run2.workspacePath),
    ).toThrow("not bound");

    releaseSecond();
    await revoke2;
    expect(internal.hostState.kind).toBe("verified");
  });
});
