import { createHash, timingSafeEqual } from "node:crypto";
import { constants } from "node:fs";
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  createAgentRuntime,
  type AgentRuntime,
  type AgentRuntimeBridgeLaunch,
} from "@omnyo/agent-runtime";
import type {
  HostDaemonContributedEnvEntry,
  HostDaemonExecutionContext,
  HostDaemonIsolationReport,
} from "@omnyo/host-daemon-contract";
import {
  isSharedRunProviderRequest,
  SHARED_PROVIDER_BASE_PATH,
} from "@omnyo/host-daemon-contract";
import {
  resolveExecutable,
  spawnPortableOutputProcess,
  withPortableProcessSandbox,
} from "@omnyo/process-utils";
import {
  createDarwinAgentSandbox,
  type DarwinAgentSandbox,
} from "./agent-process-containment.js";
import {
  startMachineAuthProxy,
  type MachineAuthProxy,
} from "./machine-auth-proxy.js";
import { ExpectedCommandDispatchError } from "./command-errors.js";
import type { RuntimeManager } from "./runtime-manager.js";
import type { HostDaemonLogger } from "./logger.js";
import { importSharedWorkspace } from "./shared-workspace-import.js";

const PROVIDER_ENV = new Set([
  "ANTHROPIC_BASE_URL",
  "ANTHROPIC_AUTH_TOKEN",
  "CODEX_OPENAI_BASE_URL",
  "CODEX_POOL_AUTH_TOKEN",
]);

function denied(message: string): never {
  throw new ExpectedCommandDispatchError(
    "shared_execution_unavailable",
    message,
  );
}

function sameSecret(left: string, right: string): boolean {
  return (
    Buffer.byteLength(left) === Buffer.byteLength(right) &&
    timingSafeEqual(Buffer.from(left), Buffer.from(right))
  );
}

function safeShell(env: NodeJS.ProcessEnv): Record<string, string> {
  const result: Record<string, string> = {};

  for (const [key, value] of Object.entries(env))
    if (value !== undefined) result[key] = value;

  return result;
}

function sameBinding(
  left: HostDaemonExecutionContext,
  right: HostDaemonExecutionContext,
): boolean {
  return (
    left.runId === right.runId &&
    left.sessionId === right.sessionId &&
    left.actorUserId === right.actorUserId &&
    left.threadId === right.threadId &&
    left.sourceEnvironmentId === right.sourceEnvironmentId &&
    left.isolationMode === right.isolationMode
  );
}

type SharedRunLifecycle =
  | { kind: "active"; timer: ReturnType<typeof setTimeout> }
  | { kind: "closing"; promise: Promise<void> }
  | { kind: "close-failed" };

type HostExecutionState =
  | { kind: "unverified" }
  | { kind: "verified" }
  | {
      kind: "revoking";
      count: number;
      restoreVerified: boolean;
      tail: Promise<void>;
    };

interface SharedRun {
  context: HostDaemonExecutionContext;
  workspacePath: string;
  sandbox: DarwinAgentSandbox;
  proxy: MachineAuthProxy;
  assets: string;
  manager: RuntimeManager;
  lifecycle: SharedRunLifecycle;
  tokens: Set<string>;
  runtimes: Set<AgentRuntime>;
}

export class SharedAgentExecution {
  private readonly runs = new Map<string, SharedRun>();
  private readonly pending = new Map<
    string,
    Promise<{ workspacePath: string; runId: string; expiresAt: number }>
  >();
  private hostState: HostExecutionState = { kind: "unverified" };
  private retainedWorkspaces = false;
  workspaceRoot: string;

  constructor(
    private readonly options: {
      dataDir: string;
      bridgeBundleDir?: string;
      serverUrl: string;
      serverHeaders: Record<string, string>;
      routes?: import("./machine-routes.js").MachineRoutes;
      runtimeManager: RuntimeManager;
      getSessionId(): string | null;
      isolationMode?: "full" | "sandboxed";
      logger?: Pick<HostDaemonLogger, "warn">;
    },
  ) {
    this.workspaceRoot = path.resolve(
      path.dirname(options.dataDir),
      `${path.basename(options.dataDir)}-shared-workspaces`,
    );
  }

  private get isVerified(): boolean {
    return (
      this.hostState.kind === "verified" ||
      (this.hostState.kind === "revoking" && this.hostState.restoreVerified)
    );
  }

  get isolationReport(): HostDaemonIsolationReport | undefined {
    return this.isVerified
      ? { backend: "darwin-seatbelt", version: 1, verified: true }
      : undefined;
  }

  get hasProtectedWorkspaces(): boolean {
    return this.isVerified || this.retainedWorkspaces;
  }

  activeManagers(): RuntimeManager[] {
    return [...this.runs.values()]
      .filter((run) => run.lifecycle.kind === "active")
      .map((run) => run.manager);
  }

  runtimeActivity(
    scope: Parameters<RuntimeManager["getRuntimeUpdateActivityCount"]>[0],
  ): number {
    return (
      this.pending.size +
      this.activeManagers().reduce(
        (count, manager) =>
          count + manager.getRuntimeUpdateActivityCount(scope),
        0,
      )
    );
  }

  async assertUnscopedPath(candidate: string): Promise<void> {
    if (!this.hasProtectedWorkspaces) return;
    let ancestor = candidate;

    while (true) {
      try {
        if (this.containsPath(await realpath(ancestor)))
          denied("Retained shared files require their contained run");

        return;
      } catch (error) {
        if (
          !(
            error instanceof Error &&
            "code" in error &&
            error.code === "ENOENT"
          )
        )
          throw error;
        const parent = path.dirname(ancestor);

        if (parent === ancestor) return;
        ancestor = parent;
      }
    }
  }

  containsPath(candidate: string): boolean {
    const relative = path.relative(this.workspaceRoot, path.resolve(candidate));

    return (
      relative === "" ||
      (!relative.startsWith(`..${path.sep}`) &&
        relative !== ".." &&
        !path.isAbsolute(relative))
    );
  }

  private assertContext(context: HostDaemonExecutionContext): void {
    if (
      this.hostState.kind !== "verified" ||
      context.sessionId !== this.options.getSessionId() ||
      context.expiresAt <= Date.now() ||
      context.expiresAt - Date.now() > 86_400_000 ||
      ![
        context.runId,
        context.actorUserId,
        context.threadId,
        context.sessionId,
        context.sourceEnvironmentId,
      ].every((value) => /^[a-zA-Z0-9:_-]{1,200}$/u.test(value))
    )
      denied("The shared run is not bound to this verified daemon session");
  }

  private async stageAssets(
    root: string,
  ): Promise<{ assets: string; node: string }> {
    if (this.options.bridgeBundleDir === undefined)
      denied("Shared execution requires an installed bridge bundle");

    const nodeExecutable = resolveExecutable("node", {
      cwd: path.dirname(this.options.dataDir),
      env: this.options.runtimeManager.getShellEnv(),
    });

    if (!nodeExecutable)
      denied(
        "Shared execution requires a standalone Node executable on the operator's configured tool path",
      );
    const assets = path.join(root, "runtime-assets");
    await mkdir(assets, { mode: 0o700 });
    const node = path.join(assets, "node");
    await Promise.all([
      copyFile(
        await realpath(nodeExecutable),
        node,
        constants.COPYFILE_FICLONE,
      ),
      copyFile(
        path.join(
          this.options.bridgeBundleDir,
          "omnyo-provider-bridge-worker.mjs",
        ),
        path.join(assets, "omnyo-provider-bridge-worker.mjs"),
        constants.COPYFILE_FICLONE,
      ),
    ]);
    await chmod(node, 0o500);

    return { assets, node };
  }

  async verify(): Promise<void> {
    this.hostState = { kind: "unverified" };

    try {
      this.workspaceRoot = await realpath(this.workspaceRoot);
      this.retainedWorkspaces = true;
    } catch (error) {
      if (
        !(error instanceof Error && "code" in error && error.code === "ENOENT")
      )
        throw error;
    }

    if (this.options.isolationMode !== "sandboxed") return;

    if (
      process.platform !== "darwin" ||
      this.options.bridgeBundleDir === undefined
    )
      denied(
        "Shared execution requires Darwin, standalone Node and an installed bridge bundle",
      );

    const root = await realpath(
      await mkdtemp(path.join(tmpdir(), "omnyo-isolation-check-")),
    );

    let boundary: DarwinAgentSandbox | undefined;
    let proxy: MachineAuthProxy | undefined;

    const control = http.createServer((_request, response) =>
      response.end("forbidden"),
    );

    try {
      const workspace = path.join(root, "workspace");
      await mkdir(workspace);
      await writeFile(path.join(root, "private-fixture"), "synthetic");
      await new Promise<void>((resolve) =>
        control.listen(0, "localhost", resolve),
      );
      const address = control.address();

      if (!address || typeof address === "string")
        throw new Error("Isolation probe has no listener");
      const { assets, node } = await this.stageAssets(root);
      proxy = await startMachineAuthProxy({
        serverUrl: this.options.serverUrl,
        serverHeaders: this.options.serverHeaders,
        runScope: {
          runId: "verification",
          principalId: "verification",
          threadId: "verification",
          expiresAt: Date.now() + 30_000,
          authorizeRequest: () => false,
        },
      });
      boundary = await createDarwinAgentSandbox({
        runId: "verification",
        runRoot: root,
        workspacePath: workspace,
        proxyUrl: proxy.serverUrl,
        readOnlyPaths: [assets],
      });

      const script = `
        const fs = require("node:fs");
        const [fixturePath, proxyUrl, directUrl] = process.argv.slice(1);
        (async () => {
          let denied = false;
          try {
            fs.readFileSync(fixturePath);
          } catch {
            denied = true;
          }
          if (!denied) process.exit(31);
          fs.writeFileSync(process.env.HOME + "/probe", "allowed");
          if ((await fetch(proxyUrl)).status !== 403) process.exit(32);
          try {
            await fetch(directUrl, { signal: AbortSignal.timeout(1000) });
            process.exit(33);
          } catch {}
          process.stdout.write("verified");
        })().catch((error) => {
          process.stderr.write(String(error?.cause?.code ?? error?.message));
          process.exit(34);
        });
      `;

      const proxyUrl = proxy.connectUrl ?? proxy.serverUrl;

      const host =
        address.family === "IPv6" ? `[${address.address}]` : address.address;

      const boundaryEnv = { ...boundary.env, PATH: `${assets}:/usr/bin:/bin` };

      const child = withPortableProcessSandbox(
        {
          sandbox: boundary.sandbox,
          env: boundaryEnv,
          executable: { source: process.execPath, provisioned: node },
          isActive: () => true,
        },
        () =>
          spawnPortableOutputProcess({
            command: process.execPath,
            args: [
              "-e",
              script,
              "--",
              path.join(root, "private-fixture"),
              proxyUrl,
              `http://${host}:${address.port}`,
            ],
          }),
      );

      const output: Buffer[] = [];
      child.stdout.on("data", (data) => output.push(Buffer.from(data)));
      const stderr: Buffer[] = [];
      child.stderr.on("data", (data) => stderr.push(Buffer.from(data)));
      let timedOut = false;

      const timeout = setTimeout(() => {
        timedOut = true;
        child.kill("SIGKILL");
      }, 10_000);

      let code: number | null;

      try {
        code = await new Promise<number | null>((resolve, reject) => {
          child.once("error", reject);
          child.once("close", resolve);
        });
      } finally {
        clearTimeout(timeout);
      }

      if (timedOut)
        throw new Error(
          "Native isolation probe exceeded its execution deadline",
        );

      if (code !== 0 || Buffer.concat(output).toString() !== "verified")
        throw new Error(
          `Native isolation check did not pass (${code}): ${Buffer.concat(stderr).toString().slice(0, 2000)}`,
        );
      this.hostState = { kind: "verified" };
    } catch (error) {
      this.hostState = { kind: "unverified" };
      throw error;
    } finally {
      await proxy?.close();
      await boundary?.dispose();
      await new Promise<void>((resolve) => control.close(() => resolve()));
      await rm(root, { recursive: true, force: true });
    }
  }

  prepare(
    context: HostDaemonExecutionContext,
    sourceWorkspacePath: string,
  ): Promise<{ workspacePath: string; runId: string; expiresAt: number }> {
    this.assertContext(context);

    const key = createHash("sha256")
      .update(
        JSON.stringify([
          context.actorUserId,
          context.threadId,
          context.sourceEnvironmentId,
        ]),
      )
      .digest("hex");

    const pending = this.pending.get(context.threadId);

    if (pending !== undefined)
      return pending
        .catch(() => undefined)
        .then(() => this.prepare(context, sourceWorkspacePath));

    const preparation = this.prepareOnce(
      context,
      sourceWorkspacePath,
      key,
    ).finally(() => this.pending.delete(context.threadId));

    this.pending.set(context.threadId, preparation);

    return preparation;
  }

  private async prepareOnce(
    context: HostDaemonExecutionContext,
    sourceWorkspacePath: string,
    key: string,
  ) {
    const current = this.runs.get(context.runId);

    if (
      current?.lifecycle.kind === "active" &&
      sameBinding(current.context, context)
    ) {
      if (context.expiresAt < current.context.expiresAt)
        denied(
          "A shared command cannot shorten or replace the active run lease",
        );

      return {
        workspacePath: current.workspacePath,
        runId: context.runId,
        expiresAt: current.context.expiresAt,
      };
    }

    const source = await this.options.runtimeManager.getOrAwait(
      context.sourceEnvironmentId,
    );

    if (
      !source ||
      this.containsPath(await realpath(source.path)) ||
      (await realpath(source.path)) !== (await realpath(sourceWorkspacePath))
    )
      denied(
        "The source must already be provisioned and allowlisted by this daemon's owner",
      );

    for (const run of this.runs.values())
      if (run.context.threadId === context.threadId) await this.closeRun(run);
    this.assertContext(context);
    await mkdir(this.workspaceRoot, { recursive: true, mode: 0o700 });
    this.workspaceRoot = await realpath(this.workspaceRoot);
    this.retainedWorkspaces = true;
    const base = await lstat(this.workspaceRoot);

    if (
      !base.isDirectory() ||
      base.uid !== process.getuid?.() ||
      (base.mode & 0o077) !== 0
    )
      denied(
        "The retained workspace base must be a private daemon-owned directory",
      );
    const root = path.join(this.workspaceRoot, key);

    const identity = JSON.stringify([
      context.actorUserId,
      context.threadId,
      context.sourceEnvironmentId,
    ]);

    let fresh = false;

    try {
      await mkdir(root, { mode: 0o700 });
      fresh = true;
    } catch (error) {
      if (
        !(error instanceof Error && "code" in error && error.code === "EEXIST")
      )
        throw error;
    }

    if (!(await lstat(root)).isDirectory())
      denied("The retained shared workspace root is unsafe");

    if (fresh)
      await writeFile(path.join(root, "identity.json"), identity, {
        mode: 0o600,
      });
    else if (
      (await readFile(path.join(root, "identity.json"), "utf8")) !== identity
    )
      denied("The retained shared workspace belongs to another actor");
    const workspacePath = path.join(root, "workspace");
    let workspaceExists = false;

    try {
      workspaceExists = (await lstat(workspacePath)).isDirectory();
    } catch (error) {
      if (
        !(error instanceof Error && "code" in error && error.code === "ENOENT")
      )
        throw error;
    }

    if (!workspaceExists)
      await importSharedWorkspace({
        sourcePath: source.path,
        workspacePath,
        scratchPath: path.join(root, "source-import"),
      });
    const privateState = await mkdtemp(path.join(root, "run-"));
    let sandbox: DarwinAgentSandbox | undefined;
    let proxy: MachineAuthProxy | undefined;
    let manager: RuntimeManager | undefined;
    let armedTimer: ReturnType<typeof setTimeout> | undefined;
    let registeredRun = false;
    const tokens = new Set<string>();

    try {
      const { assets, node } = await this.stageAssets(privateState);
      proxy = await startMachineAuthProxy({
        serverUrl: this.options.serverUrl,
        serverHeaders: this.options.serverHeaders,
        routes: this.options.routes,
        runScope: {
          ...context,
          principalId: context.actorUserId,
          authorizeRequest: ({ method, target, headers }) => {
            if (!active() || !isSharedRunProviderRequest(method, target))
              return false;
            const token = headers["x-omnyo-account-pool-token"];

            return (
              token !== undefined &&
              [...tokens].some((expected) => sameSecret(expected, token))
            );
          },
        },
      });
      sandbox = await createDarwinAgentSandbox({
        runId: context.runId,
        runRoot: root,
        workspacePath,
        proxyUrl: proxy.serverUrl,
        readOnlyPaths: [assets],
        env: {
          PATH: `${assets}:/usr/bin:/bin:/usr/sbin:/sbin`,
          OMNYO_RUN_TOKEN: proxy.runToken,
          OMNYO_CALLER_THREAD_ID: context.threadId,
        },
      });

      if (proxy.runToken === undefined)
        denied("The shared proxy did not issue a run token");
      sandbox.env.ANTHROPIC_CUSTOM_HEADERS = `X-Omnyo-Run-Token: ${proxy.runToken}`;
      const codexHome = path.join(sandbox.sandbox.homePath, ".codex");
      await mkdir(codexHome);
      await writeFile(
        path.join(codexHome, "config.toml"),
        ["omnyo-account-pool", "bb-account-pool"]
          .map(
            (provider) =>
              `[model_providers.${JSON.stringify(provider)}.http_headers]\nX-Omnyo-Run-Token = ${JSON.stringify(proxy!.runToken)}\n`,
          )
          .join("\n"),
        { mode: 0o600 },
      );
      const preload = path.join(assets, "run-http.mjs");
      await writeFile(
        preload,
        `const origin=${JSON.stringify(proxy.serverUrl)};const direct=${JSON.stringify(proxy.connectUrl ?? proxy.serverUrl)};const token=${JSON.stringify(proxy.runToken)};const original=globalThis.fetch;globalThis.fetch=(input,init)=>{const target=new URL(input instanceof Request?input.url:String(input));if(target.origin!==origin&&target.origin!==direct)return original(input,init);target.host=new URL(direct).host;const headers=new Headers(input instanceof Request?input.headers:undefined);new Headers(init?.headers).forEach((value,key)=>headers.set(key,value));headers.set('X-Omnyo-Run-Token',token);return original(input instanceof Request?new Request(target,input):target,{...init,headers})};`,
        { mode: 0o400 },
      );
      let run: SharedRun;

      const active = () =>
        run !== undefined &&
        run.lifecycle.kind === "active" &&
        run.context.sessionId === this.options.getSessionId() &&
        Date.now() < run.context.expiresAt;

      const launchContext = {
        sandbox: sandbox.sandbox,
        env: sandbox.env,
        executable: { source: process.execPath, provisioned: node },
        nodeArgs: ["--import", preload],
        isActive: active,
      };

      const runtimes = new Set<AgentRuntime>();

      const createRuntime = (
        runtimeOptions: Parameters<typeof createAgentRuntime>[0],
      ): AgentRuntime => {
        const runtime = withPortableProcessSandbox(launchContext, () =>
          createAgentRuntime({
            ...runtimeOptions,
            env: safeShell(sandbox!.env),
            shellEnv: safeShell(sandbox!.env),
            additionalWorkspaceWriteRoots: [],
            bridgeBundleDir: assets,
            skillRoots: [],
          }),
        );

        let shutdown: Promise<void> | undefined;

        const scopedRuntime = new Proxy(runtime, {
          get(target, property, receiver) {
            if (property === "updateAdditionalWorkspaceWriteRoots")
              return () => undefined;

            if (property === "shutdown")
              return () => {
                shutdown ??= Promise.resolve(
                  withPortableProcessSandbox(launchContext, () =>
                    target.shutdown(),
                  ),
                ).catch((error: unknown) => {
                  shutdown = undefined;
                  throw error;
                });

                return shutdown;
              };

            const value: unknown = Reflect.get(target, property, receiver);

            return typeof value === "function"
              ? (...args: unknown[]) =>
                  withPortableProcessSandbox(launchContext, () =>
                    Reflect.apply(value, target, args),
                  )
              : value;
          },
        });

        runtimes.add(scopedRuntime);

        return scopedRuntime;
      };

      manager = this.options.runtimeManager.forkForSharedRun({
        dataDir: sandbox.sandbox.homePath,
        workspacePath,
        bridgeBundleDir: assets,
        shellEnv: safeShell(sandbox.env),
        createRuntime,
      });

      this.assertContext(context);

      armedTimer = setTimeout(
        () => {
          void this.closeRun(run).catch(() =>
            this.options.logger?.warn(
              { runId: run.context.runId },
              "Could not stop and clean up an expired shared run",
            ),
          );
        },
        Math.max(1, context.expiresAt - Date.now()),
      );
      armedTimer.unref();

      run = {
        context: { ...context },
        workspacePath,
        sandbox,
        proxy,
        assets,
        manager,
        lifecycle: { kind: "active", timer: armedTimer },
        tokens,
        runtimes,
      };
      this.runs.set(context.runId, run);
      registeredRun = true;

      return {
        workspacePath,
        runId: context.runId,
        expiresAt: context.expiresAt,
      };
    } catch (error) {
      if (armedTimer !== undefined) clearTimeout(armedTimer);

      if (registeredRun) this.runs.delete(context.runId);
      await manager?.shutdownAll().catch(() => {});
      await proxy?.close();
      await sandbox?.dispose();
      await rm(privateState, { recursive: true, force: true });
      throw error;
    }
  }

  require(
    context: HostDaemonExecutionContext,
    threadId: string,
    workspacePath: string,
  ): SharedRun {
    this.assertContext(context);
    const run = this.runs.get(context.runId);

    if (
      run?.lifecycle.kind !== "active" ||
      threadId !== context.threadId ||
      !sameBinding(run.context, context) ||
      run.context.expiresAt !== context.expiresAt ||
      run.workspacePath !== workspacePath
    )
      denied("The command has no matching prepared run boundary");

    return run;
  }

  forThread(threadId: string): SharedRun | undefined {
    return [...this.runs.values()].find(
      (run) => run.context.threadId === threadId,
    );
  }

  environment(
    run: SharedRun,
    entries: readonly HostDaemonContributedEnvEntry[],
  ): HostDaemonContributedEnvEntry[] {
    return entries
      .filter(
        (entry) =>
          "plugin" in entry.source &&
          entry.source.plugin === "account-pool" &&
          PROVIDER_ENV.has(entry.name),
      )
      .map((entry) => {
        if (entry.name.endsWith("TOKEN")) {
          if (
            typeof entry.value !== "string" ||
            !entry.value.startsWith("run1.")
          )
            denied(
              "Shared providers require a signed run-scoped pool credential",
            );
          run.tokens.add(entry.value);

          return entry;
        }

        if (
          typeof entry.value === "string" ||
          !entry.value.serverPath.startsWith(SHARED_PROVIDER_BASE_PATH)
        )
          denied("Shared provider egress must use the scoped pool route");

        return {
          ...entry,
          value: new URL(
            entry.value.serverPath,
            run.proxy.connectUrl ?? run.proxy.serverUrl,
          ).toString(),
        };
      });
  }

  async bridge(
    run: SharedRun,
    bridge: AgentRuntimeBridgeLaunch,
  ): Promise<AgentRuntimeBridgeLaunch> {
    if (!/^[a-zA-Z0-9_-]+$/u.test(bridge.pluginId))
      denied("Unsupported shared provider identifier");
    const artifactPath = path.join(run.assets, `${bridge.source.digest}.mjs`);
    await copyFile(
      bridge.source.artifactPath,
      artifactPath,
      constants.COPYFILE_FICLONE,
    );
    const dataDir = path.join(run.sandbox.sandbox.homePath, bridge.pluginId);
    await mkdir(dataDir, { recursive: true, mode: 0o700 });

    const cli = bridge.pluginId.includes("claude")
      ? "claude"
      : bridge.pluginId.includes("codex")
        ? "codex"
        : undefined;

    if (cli !== undefined) await this.stageNativeCli(run, cli);

    return {
      ...bridge,
      dataDir,
      source: { ...bridge.source, artifactPath },
      envPassthrough: [],
    };
  }

  private async stageNativeCli(
    run: SharedRun,
    name: "claude" | "codex",
  ): Promise<void> {
    const executable = resolveExecutable(name, {
      cwd: run.workspacePath,
      env: this.options.runtimeManager.getShellEnv(),
    });

    if (!executable)
      denied("The selected native provider is not installed on this host");
    const resolved = await realpath(executable);
    const triple = `${process.arch === "arm64" ? "aarch64" : "x86_64"}-apple-darwin`;

    const candidates =
      name === "codex"
        ? [
            resolved,
            path.resolve(
              path.dirname(resolved),
              `../vendor/${triple}/codex/codex`,
            ),
            path.resolve(
              path.dirname(resolved),
              `../../codex-darwin-${process.arch}/vendor/${triple}/codex/codex`,
            ),
          ]
        : [resolved];

    for (const candidate of candidates) {
      let file;

      try {
        file = await open(candidate, "r");
        const magic = Buffer.alloc(4);
        await file.read(magic, 0, 4, 0);

        if (
          ![
            "cffaedfe",
            "feedfacf",
            "cafebabe",
            "bebafeca",
            "cafebabf",
          ].includes(magic.toString("hex"))
        )
          continue;
        await copyFile(
          candidate,
          path.join(run.assets, name),
          constants.COPYFILE_FICLONE,
        );
        await chmod(path.join(run.assets, name), 0o500);

        return;
      } catch (error) {
        if (
          !(
            error instanceof Error &&
            "code" in error &&
            error.code === "ENOENT"
          )
        )
          throw error;
      } finally {
        await file?.close();
      }
    }

    denied(
      "Shared execution requires an installed standalone native provider binary",
    );
  }

  async closeRun(run: SharedRun): Promise<void> {
    if (run.lifecycle.kind === "closing") {
      return run.lifecycle.promise;
    }

    if (run.lifecycle.kind === "active") {
      clearTimeout(run.lifecycle.timer);
    }

    const promise = (async () => {
      await run.proxy.close();
      await Promise.all([...run.runtimes].map((runtime) => runtime.shutdown()));
      await run.manager.shutdownAll();
      await run.sandbox.dispose();
      await rm(path.dirname(run.assets), { recursive: true, force: true });
      this.runs.delete(run.context.runId);
    })().catch((error: unknown) => {
      run.lifecycle = { kind: "close-failed" };
      throw error;
    });

    run.lifecycle = { kind: "closing", promise };

    return promise;
  }

  revokeAll(): Promise<void> {
    const previous = this.hostState;

    const restoreVerified =
      previous.kind === "revoking"
        ? previous.restoreVerified
        : previous.kind === "verified";

    const count = previous.kind === "revoking" ? previous.count + 1 : 1;

    const closingRuns = [...this.runs.values()].map((run) =>
      this.closeRun(run),
    );

    const pendingSnapshot = [...this.pending.values()];

    const current = Promise.all(closingRuns)
      .then(async () => {
        await Promise.allSettled(pendingSnapshot);
      })
      .finally(() => {
        if (this.hostState.kind === "revoking") {
          const remaining = this.hostState.count - 1;
          this.hostState =
            remaining > 0
              ? { ...this.hostState, count: remaining }
              : this.hostState.restoreVerified
                ? { kind: "verified" }
                : { kind: "unverified" };
        }
      });

    const tail =
      previous.kind === "revoking"
        ? Promise.allSettled([previous.tail, current]).then(() => undefined)
        : current;

    this.hostState = {
      kind: "revoking",
      count,
      restoreVerified,
      tail,
    };

    return current;
  }
}
