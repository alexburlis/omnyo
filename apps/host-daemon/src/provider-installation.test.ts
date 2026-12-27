import path from "node:path";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import {
  ProviderInstallationInProgressError,
  providerCliEnvFromShellEnv,
  resolveManagedToolsDirs,
  resolvePrivateNpmInvocation,
  streamProviderInstallation,
  withPrivateNpmPrefix,
  type ProviderInstallationProcess,
  type ProviderInstallationProcessSpawner,
} from "./provider-installation.js";

function fakeProcess(): Omit<
  ProviderInstallationProcess,
  "stdout" | "stderr"
> & {
  stdout: PassThrough;
  stderr: PassThrough;
  close(exitCode: number): void;
} {
  const stdout = new PassThrough();
  const stderr = new PassThrough();

  let closeListener: ((exitCode: number | null, signal: null) => void) | null =
    null;

  return {
    stdout,
    stderr,
    kill: vi.fn(() => true),
    onError: vi.fn(),
    onClose(listener) {
      closeListener = listener;
    },
    close(exitCode) {
      stdout.end();
      stderr.end();
      closeListener?.(exitCode, null);
    },
  };
}

async function readEvents(stream: ReadableStream<Uint8Array>) {
  const text = await new Response(stream).text();

  return text
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

describe("streamProviderInstallation", () => {
  it("executes the provider plan and streams process output", async () => {
    const process = fakeProcess();

    const spawner: ProviderInstallationProcessSpawner = {
      spawn: vi.fn(() => process),
    };

    const stream = streamProviderInstallation({
      providerId: "example-provider",
      plan: {
        command: "example",
        args: ["upgrade"],
        displayCommand: "example upgrade",
      },
      processSpawner: spawner,
    });

    process.stdout.write("working\n");
    process.close(0);

    await expect(readEvents(stream)).resolves.toEqual([
      {
        type: "started",
        provider: "example-provider",
        command: "example upgrade",
      },
      {
        type: "output",
        provider: "example-provider",
        stream: "stdout",
        text: "working\n",
      },
      {
        type: "completed",
        provider: "example-provider",
        exitCode: 0,
        signal: null,
        success: true,
      },
    ]);
    expect(spawner.spawn).toHaveBeenCalledWith({
      command: "example",
      args: ["upgrade"],
    });
  });

  it("allows only one installation process at a time", async () => {
    const firstProcess = fakeProcess();

    const first = streamProviderInstallation({
      providerId: "first",
      plan: { command: "one", args: [], displayCommand: "one" },
      processSpawner: { spawn: () => firstProcess },
    });

    expect(() =>
      streamProviderInstallation({
        providerId: "second",
        plan: { command: "two", args: [], displayCommand: "two" },
        processSpawner: { spawn: () => fakeProcess() },
      }),
    ).toThrow(ProviderInstallationInProgressError);
    firstProcess.close(0);
    await readEvents(first);

    const secondProcess = fakeProcess();

    const second = streamProviderInstallation({
      providerId: "second",
      plan: { command: "two", args: [], displayCommand: "two" },
      processSpawner: { spawn: () => secondProcess },
    });

    secondProcess.close(0);
    await readEvents(second);
  });
});

describe("self-contained tools toolchain", () => {
  it("adds --prefix <dataDir>/tools/npm to global npm install commands", () => {
    const dataDir = path.join(path.sep, "var", "lib", "omnyo");
    const tools = resolveManagedToolsDirs(dataDir, "linux");

    expect(
      withPrivateNpmPrefix(
        {
          command: "npm",
          args: ["install", "-g", "@openai/codex@latest"],
          displayCommand: "npm install -g @openai/codex@latest",
        },
        dataDir,
        "linux",
      ),
    ).toEqual({
      command: "npm",
      args: [
        "install",
        "-g",
        "--prefix",
        tools.npmPrefix,
        "@openai/codex@latest",
      ],
      displayCommand: `npm install -g @openai/codex@latest --prefix ${tools.npmPrefix}`,
    });

    const alreadyPrefixed = {
      command: "npm",
      args: ["install", "-g", "--prefix", "/custom", "@openai/codex@latest"],
      displayCommand: "npm install -g --prefix /custom @openai/codex@latest",
    };

    expect(withPrivateNpmPrefix(alreadyPrefixed, dataDir, "linux")).toBe(
      alreadyPrefixed,
    );
  });

  it("prefers dirname(process.execPath) npm and npm-cli.js for private Node runtimes", () => {
    const winExecPath = "C:\\Program Files\\Omnyo\\node.exe";

    const winNpmCli = path.join(
      path.dirname(winExecPath),
      "node_modules",
      "npm",
      "bin",
      "npm-cli.js",
    );

    expect(
      resolvePrivateNpmInvocation("npm.cmd", ["install", "-g", "pkg"], {
        execPath: winExecPath,
        platform: "win32",
        pathExists: (candidate) => candidate === winNpmCli,
      }),
    ).toEqual({
      command: winExecPath,
      args: [winNpmCli, "install", "-g", "pkg"],
    });

    const posixExecPath = "/opt/omnyo/node/bin/node";
    const posixNpm = path.join(path.dirname(posixExecPath), "npm");

    const posixNpmCli = path.join(
      path.dirname(posixExecPath),
      "..",
      "lib",
      "node_modules",
      "npm",
      "bin",
      "npm-cli.js",
    );

    expect(
      resolvePrivateNpmInvocation("npm", ["install", "-g", "pkg"], {
        execPath: posixExecPath,
        platform: "linux",
        pathExists: (candidate) =>
          candidate === posixNpm || candidate === posixNpmCli,
      }),
    ).toEqual({
      command: posixExecPath,
      args: [posixNpmCli, "install", "-g", "pkg"],
    });

    expect(
      resolvePrivateNpmInvocation("npm", ["install", "-g", "pkg"], {
        execPath: posixExecPath,
        platform: "linux",
        pathExists: (candidate) => candidate === posixNpm,
      }),
    ).toEqual({
      command: posixNpm,
      args: ["install", "-g", "pkg"],
    });
  });

  it("prepends managed tool bins, preserves toolchain/proxy env vars, and strips npm script policy", () => {
    const dataDir = path.join(path.sep, "tmp", "omnyo-data");
    const tools = resolveManagedToolsDirs(dataDir, "linux");

    const env = providerCliEnvFromShellEnv(
      {
        PATH: "/usr/bin:/bin",
        NVM_DIR: "/home/dev/.nvm",
        FNM_DIR: "/home/dev/.fnm",
        VOLTA_HOME: "/home/dev/.volta",
        HTTP_PROXY: "http://proxy.internal:8080",
        HTTPS_PROXY: "http://proxy.internal:8443",
        CARGO_HOME: "/home/dev/.cargo",
        CODEX_HOME: "/home/dev/.codex",
        CLAUDE_CONFIG_DIR: "/home/dev/.claude",
        OMNYO_CONNECT_MACHINE_CREDENTIAL: "secret-should-strip",
        npm_config_ignore_scripts: "true",
        npm_config_allow_scripts: "foo",
        ELECTRON_RUN_AS_NODE: "1",
      },
      dataDir,
      "linux",
    );

    expect(env.PATH).toBe(
      `${tools.toolsBinDir}:${tools.npmBinDir}:/usr/bin:/bin`,
    );
    expect(env.NPM_CONFIG_PREFIX).toBe(tools.npmPrefix);
    expect(env.NVM_DIR).toBe("/home/dev/.nvm");
    expect(env.FNM_DIR).toBe("/home/dev/.fnm");
    expect(env.VOLTA_HOME).toBe("/home/dev/.volta");
    expect(env.HTTP_PROXY).toBe("http://proxy.internal:8080");
    expect(env.HTTPS_PROXY).toBe("http://proxy.internal:8443");
    expect(env.CARGO_HOME).toBe("/home/dev/.cargo");
    expect(env.CODEX_HOME).toBe("/home/dev/.codex");
    expect(env.CLAUDE_CONFIG_DIR).toBe("/home/dev/.claude");
    expect(env.OMNYO_CONNECT_MACHINE_CREDENTIAL).toBeUndefined();
    expect(env.npm_config_ignore_scripts).toBeUndefined();
    expect(env.npm_config_allow_scripts).toBeUndefined();
    expect(env.ELECTRON_RUN_AS_NODE).toBeUndefined();
  });

  it("honors explicit empty values in shellEnv instead of resurrecting process.env", () => {
    vi.stubEnv("CODEX_HOME", "/ambient/codex");

    try {
      const env = providerCliEnvFromShellEnv({
        PATH: "/usr/bin",
        CODEX_HOME: "",
      });

      expect(env.CODEX_HOME).toBe("");
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
