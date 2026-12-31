import type { ChildProcess, StdioOptions } from "node:child_process";
import { AsyncLocalStorage } from "node:async_hooks";
import { realpathSync, statSync } from "node:fs";
import { userInfo } from "node:os";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import type { Readable, Writable } from "node:stream";
import { spawn as crossSpawn } from "cross-spawn";
import {
  resolveWorkloadQosLaunch,
  type WorkloadQosClamp,
} from "./workload-qos.js";

export interface DarwinSeatbeltSandbox {
  kind: "darwin-seatbelt";
  provisionedRootPath: string;
  homePath: string;
  tmpPath: string;
  workspacePath: string;
  readOnlyPaths: readonly string[];
  proxyUrl: string;
}

const trustedSandboxLaunch = new AsyncLocalStorage<{
  sandbox: DarwinSeatbeltSandbox;
  env: NodeJS.ProcessEnv;
  executable: { source: string; provisioned: string };
  nodeArgs?: readonly string[];
  isActive(): boolean;
}>();

export function withPortableProcessSandbox<T>(
  context: {
    sandbox: DarwinSeatbeltSandbox;
    env: NodeJS.ProcessEnv;
    executable: { source: string; provisioned: string };
    nodeArgs?: readonly string[];
    isActive(): boolean;
  },
  work: () => T,
): T {
  const current = trustedSandboxLaunch.getStore();

  if (current !== undefined && current !== context)
    throw new Error("A sandboxed run cannot replace its trusted launch scope");

  return trustedSandboxLaunch.run(context, work);
}

export function withoutPortableProcessSandbox<T>(work: () => T): T {
  return trustedSandboxLaunch.exit(work);
}

export interface PortableSpawnRequest {
  command: string;
  args: string[];
  cwd?: string;
  detached?: boolean;
  env?: NodeJS.ProcessEnv;
  qosClamp?: WorkloadQosClamp | null;
  stdio?: StdioOptions;
  sandbox?: DarwinSeatbeltSandbox;
}

export type PortableChildProcess = ChildProcess;

interface PortablePipedSpawnRequest {
  command: string;
  args: string[];
  cwd?: string;
  detached?: boolean;
  env?: NodeJS.ProcessEnv;
  qosClamp?: WorkloadQosClamp | null;
  sandbox?: DarwinSeatbeltSandbox;
}

function canonicalSandboxPath(path: string): string {
  if (!isAbsolute(path) || /[\x00-\x1f\x7f]/u.test(path)) {
    throw new Error(
      "Seatbelt paths must be absolute and contain no control characters",
    );
  }

  const canonical = realpathSync(path);

  if (canonical === "/")
    throw new Error("Seatbelt cannot grant the filesystem root");

  return canonical;
}

function isWithin(path: string, root: string): boolean {
  const suffix = relative(root, path);

  return (
    suffix === "" ||
    (!suffix.startsWith(`..${sep}`) && suffix !== ".." && !isAbsolute(suffix))
  );
}

export function createDarwinSeatbeltProfile(
  sandbox: DarwinSeatbeltSandbox,
): string {
  const root = canonicalSandboxPath(sandbox.provisionedRootPath);
  const hostHome = realpathSync(userInfo().homedir);
  const usersRoot = "/Users";

  const rootStats = statSync(root);

  const protectedRoots = [
    ".omnyo",
    ".ssh",
    ".config/gh",
    "Library/Keychains",
  ].map((path) => join(hostHome, path));

  if (
    isWithin(hostHome, root) ||
    (isWithin(root, usersRoot) && !isWithin(root, hostHome)) ||
    !rootStats.isDirectory() ||
    rootStats.uid !== process.getuid?.() ||
    (rootStats.mode & 0o077) !== 0 ||
    protectedRoots.some((path) => isWithin(root, path) || isWithin(path, root))
  ) {
    throw new Error(
      "Seatbelt requires a private provisioned run root owned by the host user outside other user homes",
    );
  }

  const writable = [
    sandbox.homePath,
    sandbox.tmpPath,
    sandbox.workspacePath,
  ].map(canonicalSandboxPath);

  const readOnly = sandbox.readOnlyPaths.map(canonicalSandboxPath);
  const proxy = new URL(sandbox.proxyUrl);

  if (
    proxy.protocol !== "http:" ||
    proxy.hostname !== "localhost" ||
    !proxy.port ||
    proxy.username ||
    proxy.password ||
    proxy.pathname !== "/" ||
    proxy.search ||
    proxy.hash
  ) {
    throw new Error("Seatbelt requires one explicit loopback HTTP proxy port");
  }

  for (const path of writable) {
    if (!isWithin(path, root) || path === root)
      throw new Error(
        "Seatbelt writable paths must be inside the provisioned run root",
      );

    if (!statSync(path).isDirectory())
      throw new Error("Seatbelt writable paths must be directories");
  }

  for (const path of readOnly) {
    if (isWithin(hostHome, path) || !isWithin(path, root) || path === root)
      throw new Error("Seatbelt cannot grant host or other user home roots");
  }

  const ancestors = new Set<string>();

  for (const granted of [...writable, ...readOnly]) {
    let current = dirname(granted);

    while (true) {
      ancestors.add(current);
      const parent = dirname(current);

      if (parent === current) break;
      current = parent;
    }
  }

  return [
    "(version 1)",
    "(deny default)",
    '(import "dyld-support.sb")',
    `(allow file-read-metadata ${[...ancestors].map((path) => `(literal ${JSON.stringify(path)})`).join(" ")})`,
    "(allow process-exec process-fork)",
    "(allow signal (target same-sandbox))",
    '(allow sysctl-read (sysctl-name-regex #"^hw\\.") (sysctl-name "kern.osrelease" "kern.ostype" "kern.osversion" "kern.version" "kern.hostname" "kern.maxfilesperproc"))',
    '(allow file-read* file-map-executable (subpath "/System/Library") (subpath "/System/Volumes/Preboot/Cryptexes/OS") (subpath "/usr/lib") (subpath "/usr/bin") (subpath "/usr/share") (subpath "/bin") (subpath "/sbin") (subpath "/Library/Apple"))',
    '(allow file-read* file-write* (literal "/dev/null") (literal "/dev/zero"))',
    '(allow file-read* (literal "/dev/random") (literal "/dev/urandom"))',
    '(allow file-read* (literal "/private/var/select/sh") (literal "/private/etc/ssl/openssl.cnf") (literal "/private/etc/ssl/cert.pem"))',
    ...writable.map(
      (path) =>
        `(allow file-read* file-write* file-map-executable (subpath ${JSON.stringify(path)}))`,
    ),
    ...readOnly.map(
      (path) =>
        `(allow file-read* file-map-executable (subpath ${JSON.stringify(path)}))`,
    ),
    ...protectedRoots.map(
      (path) =>
        `(deny file-read* file-write* (subpath ${JSON.stringify(path)}))`,
    ),
    '(deny file-read* file-write* (subpath "/Library/Keychains"))',
    `(allow network-outbound (remote ip ${JSON.stringify(`localhost:${proxy.port}`)}))`,
  ].join("\n");
}

export function createDarwinSandboxEnvironment(args: {
  sandbox: DarwinSeatbeltSandbox;
  env: NodeJS.ProcessEnv;
}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};

  for (const name of [
    "PATH",
    "LANG",
    "LC_ALL",
    "LC_CTYPE",
    "TERM",
    "COLORTERM",
    "TZ",
    "NO_COLOR",
    "FORCE_COLOR",
  ]) {
    if (args.env[name] !== undefined) env[name] = args.env[name];
  }

  for (const name of [
    "OMNYO_RUN_TOKEN",
    "OMNYO_CALLER_THREAD_ID",
    "ANTHROPIC_BASE_URL",
    "ANTHROPIC_AUTH_TOKEN",
    "ANTHROPIC_CUSTOM_HEADERS",
    "CODEX_OPENAI_BASE_URL",
    "CODEX_POOL_AUTH_TOKEN",
  ]) {
    if (args.env[name] !== undefined) env[name] = args.env[name];
  }

  const home = canonicalSandboxPath(args.sandbox.homePath);
  const temporary = canonicalSandboxPath(args.sandbox.tmpPath);

  return {
    ...env,
    HOME: home,
    CFFIXED_USER_HOME: home,
    TMPDIR: `${temporary}${sep}`,
    TMP: temporary,
    TEMP: temporary,
    XDG_CONFIG_HOME: `${home}/.config`,
    XDG_CACHE_HOME: `${home}/.cache`,
    XDG_DATA_HOME: `${home}/.local/share`,
    XDG_STATE_HOME: `${home}/.local/state`,
    OMNYO_AGENT_ISOLATION_MODE: "sandboxed",
    OMNYO_SERVER_URL: args.sandbox.proxyUrl,
  };
}

interface PortablePipedChildProcess extends PortableChildProcess {
  stdin: Writable;
  stdout: Readable;
  stderr: Readable;
}

interface PortableOutputChildProcess extends PortableChildProcess {
  stdin: null;
  stdout: Readable;
  stderr: Readable;
}

export function spawnPortableProcess(
  request: PortableSpawnRequest,
): PortableChildProcess {
  const trusted = trustedSandboxLaunch.getStore();

  if (trusted !== undefined && !trusted.isActive())
    throw new Error("The sandboxed run lease is no longer active");

  if (
    trusted !== undefined &&
    request.sandbox !== undefined &&
    trusted.sandbox !== request.sandbox
  )
    throw new Error("A sandboxed process cannot replace its assigned boundary");
  const sandbox = trusted?.sandbox ?? request.sandbox;

  if (sandbox !== undefined && process.platform !== "darwin") {
    throw new Error(
      "Darwin Seatbelt containment is unavailable on this platform",
    );
  }

  if (
    sandbox !== undefined &&
    request.stdio !== undefined &&
    request.stdio !== "pipe" &&
    request.stdio !== "ignore"
  ) {
    const stdio = request.stdio;

    if (
      !Array.isArray(stdio) ||
      stdio.length > 3 ||
      stdio.some(
        (entry) =>
          entry !== undefined &&
          entry !== null &&
          entry !== "pipe" &&
          entry !== "ignore",
      )
    ) {
      throw new Error(
        "Sandboxed processes cannot inherit host descriptors or IPC channels",
      );
    }
  }

  const env =
    sandbox === undefined
      ? request.env
      : createDarwinSandboxEnvironment({
          sandbox,
          env: trusted?.env ?? request.env ?? {},
        });

  const cwd =
    sandbox === undefined
      ? request.cwd
      : canonicalSandboxPath(request.cwd ?? sandbox.workspacePath);

  if (
    sandbox !== undefined &&
    cwd !== undefined &&
    !isWithin(cwd, canonicalSandboxPath(sandbox.workspacePath))
  ) {
    throw new Error(
      "Sandboxed process cwd must be inside its assigned workspace",
    );
  }

  const launch = resolveWorkloadQosLaunch({
    command:
      trusted !== undefined && request.command === trusted.executable.source
        ? trusted.executable.provisioned
        : request.command,
    args:
      trusted !== undefined && request.command === trusted.executable.source
        ? [...(trusted.nodeArgs ?? []), ...request.args]
        : request.args,
    ...(cwd === undefined ? {} : { cwd }),
    ...(env === undefined ? {} : { env }),
    ...(request.qosClamp === undefined ? {} : { qosClamp: request.qosClamp }),
  });

  const command =
    sandbox === undefined ? launch.command : "/usr/bin/sandbox-exec";

  const launchArgs =
    sandbox === undefined
      ? launch.args
      : [
          "-p",
          createDarwinSeatbeltProfile(sandbox),
          launch.command,
          ...launch.args,
        ];

  return crossSpawn(command, launchArgs, {
    cwd,
    detached: request.detached,
    env,
    stdio: request.stdio,
    windowsHide: true,
  });
}

function assertPortablePipedProcess(
  child: PortableChildProcess,
): asserts child is PortablePipedChildProcess {
  if (!child.stdin || !child.stdout || !child.stderr) {
    throw new Error("Portable child process did not attach piped stdio");
  }
}

function assertPortableOutputProcess(
  child: PortableChildProcess,
): asserts child is PortableOutputChildProcess {
  if (child.stdin || !child.stdout || !child.stderr) {
    throw new Error("Portable child process did not attach output-only stdio");
  }
}

export function spawnPortablePipedProcess(
  request: PortablePipedSpawnRequest,
): PortablePipedChildProcess {
  const child = spawnPortableProcess({
    ...request,
    stdio: ["pipe", "pipe", "pipe"],
  });

  assertPortablePipedProcess(child);

  return child;
}

export function spawnPortableOutputProcess(
  request: PortablePipedSpawnRequest,
): PortableOutputChildProcess {
  const child = spawnPortableProcess({
    ...request,
    stdio: ["ignore", "pipe", "pipe"],
  });

  assertPortableOutputProcess(child);

  return child;
}
