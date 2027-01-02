import fs from "node:fs/promises";
import os from "node:os";
import path, { delimiter } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createUserShellEnvResolver,
  createUserShellPathResolver,
  parseUserShellEnv,
  prepareRuntimeShellEnv,
  resolvePowerShellExecutionPolicyDefault,
  resolveLocalOmnyoExecutablePath,
  type SpawnUserShellEnv,
  type SpawnUserShellEnvArgs,
  type UserShellEnvSpawnResult,
} from "./runtime-shell-env.js";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const directoryPath = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(directoryPath);

  return directoryPath;
}

interface FakeCliPackageOptions {
  executablePath?: string;
  executable?: boolean;
  writeEntry?: boolean;
  writeRuntime?: boolean;
}

interface FakeCliPackage {
  cliEntryPath: string;
  cliRuntimePath: string;
}

interface FakeShellEnvSpawn {
  calls: SpawnUserShellEnvArgs[];
  spawn: SpawnUserShellEnv;
}

interface CreateShellEnvSpawnResultArgs {
  error?: Error;
  signal?: NodeJS.Signals | null;
  status?: number | null;
  stderr?: string;
  stdout?: string;
}

interface CreateFakeShellEnvSpawnArgs {
  results: UserShellEnvSpawnResult[];
}

async function withPlatform<T>(
  platform: NodeJS.Platform,
  action: () => Promise<T>,
): Promise<T> {
  const originalDescriptor = Object.getOwnPropertyDescriptor(
    process,
    "platform",
  );

  if (!originalDescriptor) {
    throw new Error("Expected process.platform descriptor");
  }

  Object.defineProperty(process, "platform", {
    configurable: true,
    value: platform,
  });

  try {
    return await action();
  } finally {
    Object.defineProperty(process, "platform", originalDescriptor);
  }
}

async function createFakeCliPackage(
  options: FakeCliPackageOptions = {},
): Promise<FakeCliPackage> {
  const cliPackageRoot = await makeTempDir("omnyo-cli-package-");
  const executablePath = options.executablePath ?? "./dist/bin/omnyo";
  const cliEntryPath = path.resolve(cliPackageRoot, executablePath);
  const cliRuntimePath = path.resolve(cliPackageRoot, "dist/index.js");

  if (options.writeEntry ?? true) {
    await fs.mkdir(path.dirname(cliEntryPath), { recursive: true });
    await fs.writeFile(
      cliEntryPath,
      "#!/usr/bin/env node\nprocess.stdout.write('omnyo')\n",
      { mode: options.executable ? 0o755 : 0o644 },
    );
    await fs.chmod(cliEntryPath, options.executable ? 0o755 : 0o644);
  }

  if (options.writeRuntime) {
    await fs.mkdir(path.dirname(cliRuntimePath), { recursive: true });
    await fs.writeFile(
      cliRuntimePath,
      "process.stdout.write('omnyo')\n",
      "utf8",
    );
  }

  return {
    cliEntryPath,
    cliRuntimePath,
  };
}

function createShellEnvSpawnResult(
  args: CreateShellEnvSpawnResultArgs,
): UserShellEnvSpawnResult {
  return {
    ...(args.error === undefined ? {} : { error: args.error }),
    signal: args.signal ?? null,
    status: args.status ?? 0,
    stderr: args.stderr ?? "",
    stdout: args.stdout ?? "",
  };
}

function createMarkedShellEnvOutput(pathValue: string): string {
  return [
    "shell startup noise",
    "__OMNYO_SHELL_ENV_START__",
    "USER=test-user",
    `PATH=${pathValue}`,
    "__OMNYO_SHELL_ENV_END__",
    "shell shutdown noise",
  ].join("\n");
}

function createFakeShellEnvSpawn(
  args: CreateFakeShellEnvSpawnArgs,
): FakeShellEnvSpawn {
  const calls: SpawnUserShellEnvArgs[] = [];
  const results = [...args.results];

  return {
    calls,
    async spawn(spawnArgs) {
      calls.push(spawnArgs);
      const result = results.shift();

      if (!result) {
        throw new Error("Unexpected shell env spawn");
      }

      return result;
    },
  };
}

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(
    tempDirs
      .splice(0)
      .map((directoryPath) =>
        fs.rm(directoryPath, { recursive: true, force: true }),
      ),
  );
});

describe("resolveLocalOmnyoExecutablePath", () => {
  it("resolves the canonical installed source CLI entry by default", async () => {
    const { cliRuntimePath } = await createFakeCliPackage({
      writeRuntime: true,
    });

    const expected = await fs.realpath(
      new URL("../../cli/bin/omnyo", import.meta.url),
    );

    await expect(
      resolveLocalOmnyoExecutablePath({ cliRuntimePath }),
    ).resolves.toBe(expected);
  });

  it("returns the built CLI executable path", async () => {
    const { cliEntryPath, cliRuntimePath } = await createFakeCliPackage({
      executable: true,
      writeRuntime: true,
    });

    await expect(
      resolveLocalOmnyoExecutablePath({
        cliExecutablePath: cliEntryPath,
        cliRuntimePath,
      }),
    ).resolves.toBe(cliEntryPath);
  });

  it("fails before startup when the source CLI runtime is unbuilt", async () => {
    const { cliEntryPath, cliRuntimePath } = await createFakeCliPackage({
      executable: true,
    });

    await expect(
      resolveLocalOmnyoExecutablePath({
        cliExecutablePath: cliEntryPath,
        cliRuntimePath,
      }),
    ).rejects.toThrow(
      `Missing built Omnyo CLI runtime at ${cliRuntimePath}. Build @omnyo/cli before starting the host daemon.`,
    );
  });

  it("fails clearly when the built CLI entry is missing", async () => {
    const { cliEntryPath } = await createFakeCliPackage({
      writeEntry: false,
    });

    await expect(
      resolveLocalOmnyoExecutablePath({
        cliExecutablePath: cliEntryPath,
      }),
    ).rejects.toThrow(
      `Missing built Omnyo CLI entry at ${cliEntryPath}. Build @omnyo/cli before starting the host daemon.`,
    );
  });

  it.skipIf(process.platform === "win32")(
    "fails clearly when the built CLI entry is not executable",
    async () => {
      const { cliEntryPath } = await createFakeCliPackage({
        executable: false,
      });

      await expect(
        resolveLocalOmnyoExecutablePath({
          cliExecutablePath: cliEntryPath,
        }),
      ).rejects.toThrow(
        `Resolved Omnyo CLI entry is not executable: ${cliEntryPath}. Build @omnyo/cli before starting the host daemon.`,
      );
    },
  );

  it("skips the execute-bit check on win32", async () => {
    const { cliEntryPath } = await createFakeCliPackage({
      executable: false,
    });

    await expect(
      withPlatform("win32", () =>
        resolveLocalOmnyoExecutablePath({
          cliExecutablePath: cliEntryPath,
        }),
      ),
    ).resolves.toBe(cliEntryPath);
  });
});

describe("createUserShellPathResolver", () => {
  it("settles when the shell env probe times out even if the shell ignores SIGTERM", async () => {
    const shellDir = await makeTempDir("omnyo-shell-timeout-");
    const shellPath = path.join(shellDir, "ignore-term-shell");
    await fs.writeFile(
      shellPath,
      [
        "#!/usr/bin/env node",
        'process.on("SIGTERM", () => {});',
        "setInterval(() => {}, 1000);",
        "",
      ].join("\n"),
      { mode: 0o755 },
    );
    await fs.chmod(shellPath, 0o755);

    const startedAt = Date.now();

    await expect(
      createUserShellPathResolver({
        accountShell: shellPath,
        env: { PATH: "/usr/bin" },
        platform: "linux",
        timeoutMs: 25,
      })(),
    ).resolves.toBeNull();
    expect(Date.now() - startedAt).toBeLessThan(1_000);
  });

  it("loads PATH from the configured interactive login shell", async () => {
    const shellPath = "/root/.local/bin:/usr/local/bin:/usr/bin";

    const fakeSpawn = createFakeShellEnvSpawn({
      results: [
        createShellEnvSpawnResult({
          stdout: createMarkedShellEnvOutput(shellPath),
        }),
      ],
    });

    await expect(
      createUserShellPathResolver({
        accountShell: "/usr/bin/bash",
        env: { SHELL: "/ignored-shell", PATH: "/usr/bin" },
        platform: "linux",
        spawnUserShellEnv: fakeSpawn.spawn,
        timeoutMs: 1234,
      })(),
    ).resolves.toBe(shellPath);

    expect(fakeSpawn.calls).toEqual([
      {
        command: "/usr/bin/bash",
        args: [
          "-ilc",
          "printf '%s\\n' __OMNYO_SHELL_ENV_START__; /usr/bin/env; printf '%s\\n' __OMNYO_SHELL_ENV_END__",
        ],
        env: { SHELL: "/ignored-shell", PATH: "/usr/bin" },
        timeoutMs: 1234,
      },
    ]);
  });

  it("falls back to a non-interactive login shell when the interactive probe fails", async () => {
    const shellPath = "/home/me/.local/bin:/usr/bin";

    const fakeSpawn = createFakeShellEnvSpawn({
      results: [
        createShellEnvSpawnResult({
          status: 1,
          stderr: "interactive shell failed",
        }),
        createShellEnvSpawnResult({
          stdout: createMarkedShellEnvOutput(shellPath),
        }),
      ],
    });

    await expect(
      createUserShellPathResolver({
        accountShell: "/bin/zsh",
        env: { PATH: "/usr/bin" },
        platform: "linux",
        spawnUserShellEnv: fakeSpawn.spawn,
      })(),
    ).resolves.toBe(shellPath);

    expect(fakeSpawn.calls.map((call) => call.args[0])).toEqual([
      "-ilc",
      "-lc",
    ]);
  });

  it("retains the previous PATH when a refreshed interactive probe fails", async () => {
    const interactivePath = "/home/me/.local/bin:/usr/bin";

    const fakeSpawn = createFakeShellEnvSpawn({
      results: [
        createShellEnvSpawnResult({
          stdout: createMarkedShellEnvOutput(interactivePath),
        }),
        createShellEnvSpawnResult({
          status: 1,
          stderr: "interactive shell failed",
        }),
      ],
    });

    const resolvePath = createUserShellPathResolver({
      accountShell: "/bin/zsh",
      env: { PATH: "/usr/bin" },
      platform: "linux",
      spawnUserShellEnv: fakeSpawn.spawn,
    });

    await expect(resolvePath()).resolves.toBe(interactivePath);
    await expect(resolvePath()).resolves.toBe(interactivePath);

    expect(fakeSpawn.calls.map((call) => call.args[0])).toEqual([
      "-ilc",
      "-ilc",
    ]);
  });

  it("pins fallback login mode after startup interactive probe fails and refreshes only fallback", async () => {
    const fallbackPath = "/home/me/.local/bin:/usr/bin";
    const updatedFallbackPath = "/opt/homebrew/bin:/usr/bin";

    const fakeSpawn = createFakeShellEnvSpawn({
      results: [
        createShellEnvSpawnResult({
          status: 1,
          stderr: "interactive shell timed out",
        }),
        createShellEnvSpawnResult({
          stdout: createMarkedShellEnvOutput(fallbackPath),
        }),
        createShellEnvSpawnResult({
          stdout: createMarkedShellEnvOutput(fallbackPath),
        }),
        createShellEnvSpawnResult({
          status: 1,
          stderr: "transient fallback failure",
        }),
        createShellEnvSpawnResult({
          stdout: createMarkedShellEnvOutput(updatedFallbackPath),
        }),
      ],
    });

    const resolvePath = createUserShellPathResolver({
      accountShell: "/bin/zsh",
      env: { PATH: "/usr/bin" },
      platform: "darwin",
      spawnUserShellEnv: fakeSpawn.spawn,
    });

    await expect(resolvePath()).resolves.toBe(fallbackPath);
    await expect(resolvePath()).resolves.toBe(fallbackPath);
    await expect(resolvePath()).resolves.toBe(fallbackPath);
    await expect(resolvePath()).resolves.toBe(updatedFallbackPath);

    expect(fakeSpawn.calls.map((call) => call.args[0])).toEqual([
      "-ilc",
      "-lc",
      "-lc",
      "-lc",
      "-lc",
    ]);
  });

  it("uses plain login mode for sh-compatible fallback shells", async () => {
    const fakeSpawn = createFakeShellEnvSpawn({
      results: [
        createShellEnvSpawnResult({
          stdout: createMarkedShellEnvOutput("/usr/bin:/bin"),
        }),
      ],
    });

    await expect(
      createUserShellPathResolver({
        accountShell: null,
        env: { PATH: "/usr/bin" },
        platform: "linux",
        spawnUserShellEnv: fakeSpawn.spawn,
      })(),
    ).resolves.toBe("/usr/bin:/bin");

    expect(fakeSpawn.calls[0]?.command).toBe("/bin/sh");
    expect(fakeSpawn.calls[0]?.args[0]).toBe("-lc");
  });

  it("uses zsh as the macOS fallback when the account has no shell", async () => {
    const fakeSpawn = createFakeShellEnvSpawn({
      results: [
        createShellEnvSpawnResult({
          stdout: createMarkedShellEnvOutput("/opt/homebrew/bin:/usr/bin"),
        }),
      ],
    });

    await expect(
      createUserShellPathResolver({
        accountShell: null,
        env: { PATH: "/usr/bin" },
        platform: "darwin",
        spawnUserShellEnv: fakeSpawn.spawn,
      })(),
    ).resolves.toBe("/opt/homebrew/bin:/usr/bin");

    expect(fakeSpawn.calls[0]?.command).toBe("/bin/zsh");
    expect(fakeSpawn.calls[0]?.args[0]).toBe("-ilc");
  });

  it("does not launch a registry executable from a custom environment directory", async () => {
    const fakeSpawn = createFakeShellEnvSpawn({ results: [] });

    const options = {
      env: { SystemRoot: "C:\\Users\\me\\Windows" },
      platform: "win32" as const,
      spawnUserShellEnv: fakeSpawn.spawn,
    };

    await expect(createUserShellPathResolver(options)()).resolves.toBeNull();
    await expect(
      resolvePowerShellExecutionPolicyDefault(options),
    ).resolves.toBeNull();
    expect(fakeSpawn.calls).toEqual([]);
  });

  it("reads the Windows PATH and the variables it references from the registry", async () => {
    const fakeSpawn = createFakeShellEnvSpawn({
      results: [
        createShellEnvSpawnResult({
          stdout:
            "\r\nHKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment\r\n    JAVA_HOME    REG_SZ    C:\\Program Files\\Java\\jdk-21\r\n    Path    REG_EXPAND_SZ    %SystemRoot%\\system32;C:\\Program Files\\nodejs\\;%JAVA_HOME%\\bin\r\n\r\n",
        }),
        createShellEnvSpawnResult({
          stdout:
            "\r\nHKEY_CURRENT_USER\\Environment\r\n    TOOLS    REG_EXPAND_SZ    %USERPROFILE%\\tools\r\n    Path    REG_SZ    %USERPROFILE%\\AppData\\Roaming\\npm;c:\\program files\\NODEJS;%TOOLS%\\bin\r\n\r\n",
        }),
      ],
    });

    await expect(
      createUserShellPathResolver({
        env: {
          Path: "C:\\Windows\\system32;C:\\launcher\\bin",
          SystemRoot: "C:\\Windows",
          USERPROFILE: "C:\\Users\\me",
        },
        platform: "win32",
        spawnUserShellEnv: fakeSpawn.spawn,
      })(),
    ).resolves.toBe(
      "C:\\Windows\\system32;C:\\Program Files\\nodejs\\;C:\\Program Files\\Java\\jdk-21\\bin;C:\\Users\\me\\AppData\\Roaming\\npm;C:\\Users\\me\\tools\\bin;C:\\launcher\\bin",
    );

    expect(fakeSpawn.calls.map((call) => [call.command, call.args])).toEqual([
      [
        "C:\\Windows\\System32\\reg.exe",
        [
          "query",
          "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment",
        ],
      ],
      ["C:\\Windows\\System32\\reg.exe", ["query", "HKCU\\Environment"]],
    ]);
  });

  it("keeps the Windows machine PATH when the user environment cannot be read", async () => {
    const fakeSpawn = createFakeShellEnvSpawn({
      results: [
        createShellEnvSpawnResult({
          stdout: "    Path    REG_SZ    C:\\Windows\r\n",
        }),
        createShellEnvSpawnResult({ status: 1, stdout: "" }),
      ],
    });

    await expect(
      createUserShellPathResolver({
        env: { SystemRoot: "C:\\Windows" },
        platform: "win32",
        spawnUserShellEnv: fakeSpawn.spawn,
      })(),
    ).resolves.toBe("C:\\Windows");
  });

  it("falls back to the inherited PATH when the Windows registry cannot be read", async () => {
    const fakeSpawn = createFakeShellEnvSpawn({
      results: [createShellEnvSpawnResult({ status: 1, stdout: "" })],
    });

    await expect(
      createUserShellPathResolver({
        env: { PATH: "C:\\Windows" },
        platform: "win32",
        spawnUserShellEnv: fakeSpawn.spawn,
      })(),
    ).resolves.toBeNull();
    expect(fakeSpawn.calls).toHaveLength(1);
  });
});

describe("prepareRuntimeShellEnv", () => {
  it("uses the daemon proxy URL without exporting its machine credential", () => {
    vi.stubEnv("OMNYO_CONNECT_MACHINE_CREDENTIAL", "bbcm_durable_secret");

    const env = prepareRuntimeShellEnv({
      cliExecutableDirectory: "/tmp/omnyo-bin",
      inheritedPath: "/usr/bin",
      serverUrl: "http://127.0.0.1:43123",
    });

    expect(env.OMNYO_SERVER_URL).toBe("http://127.0.0.1:43123");
    expect(env).not.toHaveProperty("OMNYO_CONNECT_MACHINE_CREDENTIAL");
  });

  it("prepends the configured CLI executable directory to PATH and sets OMNYO_CLI", () => {
    expect(
      prepareRuntimeShellEnv({
        cliExecutableDirectory: "/tmp/omnyo-bin",
        hostDaemonPort: 3002,
        inheritedPath: "/usr/bin",
        serverUrl: "http://127.0.0.1:3334",
      }),
    ).toEqual({
      PATH: `/tmp/omnyo-bin${delimiter}/usr/bin`,
      OMNYO_CLI: path.resolve("/tmp/omnyo-bin", "omnyo"),
      OMNYO_SERVER_URL: "http://127.0.0.1:3334",
      OMNYO_HOST_DAEMON_PORT: "3002",
    });
  });

  it("sets the PowerShell execution policy it is given and none otherwise", () => {
    const options = {
      cliExecutableDirectory: "C:\\omnyo",
      inheritedPath: "C:\\Windows",
      serverUrl: "http://127.0.0.1:43123",
    };

    expect(
      prepareRuntimeShellEnv({
        ...options,
        powershellExecutionPolicy: "RemoteSigned",
      }),
    ).toMatchObject({ PSExecutionPolicyPreference: "RemoteSigned" });
    expect(
      prepareRuntimeShellEnv({ ...options, powershellExecutionPolicy: null }),
    ).not.toHaveProperty("PSExecutionPolicyPreference");
    expect(prepareRuntimeShellEnv(options)).not.toHaveProperty(
      "PSExecutionPolicyPreference",
    );
  });

  it("uses an explicit cliExecutablePath for OMNYO_CLI", () => {
    expect(
      prepareRuntimeShellEnv({
        cliExecutableDirectory: "/tmp/omnyo-bin",
        cliExecutablePath: "/opt/custom/agent-cli",
        inheritedPath: "/usr/bin",
        serverUrl: "http://127.0.0.1:3334",
      }),
    ).toMatchObject({
      OMNYO_CLI: "/opt/custom/agent-cli",
      PATH: `/tmp/omnyo-bin${delimiter}/usr/bin`,
    });
  });

  it("falls back to process.env.PATH when inheritedPath is omitted", () => {
    vi.stubEnv("PATH", "/usr/local/bin:/usr/bin");

    expect(
      prepareRuntimeShellEnv({
        cliExecutableDirectory: "/tmp/omnyo-bin",
        hostDaemonPort: 3002,
        serverUrl: "http://127.0.0.1:3334",
      }),
    ).toEqual({
      PATH: `/tmp/omnyo-bin${delimiter}/usr/local/bin:/usr/bin`,
      OMNYO_CLI: path.resolve("/tmp/omnyo-bin", "omnyo"),
      OMNYO_SERVER_URL: "http://127.0.0.1:3334",
      OMNYO_HOST_DAEMON_PORT: "3002",
    });
  });

  it("omits the host daemon port when the local API is disabled", () => {
    expect(
      prepareRuntimeShellEnv({
        cliExecutableDirectory: "/tmp/omnyo-bin",
        inheritedPath: "/usr/bin",
        serverUrl: "http://127.0.0.1:3334",
      }),
    ).toEqual({
      PATH: `/tmp/omnyo-bin${delimiter}/usr/bin`,
      OMNYO_CLI: path.resolve("/tmp/omnyo-bin", "omnyo"),
      OMNYO_SERVER_URL: "http://127.0.0.1:3334",
    });
  });
});

describe("resolvePowerShellExecutionPolicyDefault", () => {
  const notConfigured = createShellEnvSpawnResult({ status: 1, stdout: "" });

  const windowsEnv = {
    PATH: "C:\\Windows\\system32;C:\\Program Files\\PowerShell\\7\\",
    SystemRoot: "C:\\Windows",
    USERPROFILE: "C:\\Users\\me",
  };

  it("offers RemoteSigned when neither the user nor the machine chose a policy", async () => {
    const fakeSpawn = createFakeShellEnvSpawn({
      results: [notConfigured, notConfigured],
    });

    const readPaths: string[] = [];

    await expect(
      resolvePowerShellExecutionPolicyDefault({
        env: windowsEnv,
        platform: "win32",
        readTextFile: async (filePath) => {
          readPaths.push(filePath);

          return null;
        },
        spawnUserShellEnv: fakeSpawn.spawn,
      }),
    ).resolves.toBe("RemoteSigned");

    expect(fakeSpawn.calls.map((call) => call.args)).toEqual([
      [
        "query",
        "HKCU\\Software\\Microsoft\\PowerShell\\1\\ShellIds\\Microsoft.PowerShell",
        "/v",
        "ExecutionPolicy",
      ],
      [
        "query",
        "HKLM\\SOFTWARE\\Microsoft\\PowerShell\\1\\ShellIds\\Microsoft.PowerShell",
        "/v",
        "ExecutionPolicy",
      ],
    ]);
    expect(readPaths).toEqual([
      "C:\\Users\\me\\Documents\\PowerShell\\powershell.config.json",
      "C:\\Program Files\\PowerShell\\7\\powershell.config.json",
    ]);
  });

  it("leaves a policy the user or machine set in the registry alone", async () => {
    for (const results of [
      [
        createShellEnvSpawnResult({
          stdout: "    ExecutionPolicy    REG_SZ    AllSigned\r\n",
        }),
      ],
      [
        notConfigured,
        createShellEnvSpawnResult({
          stdout: "    ExecutionPolicy    REG_SZ    Restricted\r\n",
        }),
      ],
    ]) {
      await expect(
        resolvePowerShellExecutionPolicyDefault({
          env: windowsEnv,
          platform: "win32",
          readTextFile: async () => null,
          spawnUserShellEnv: createFakeShellEnvSpawn({ results }).spawn,
        }),
      ).resolves.toBeNull();
    }
  });

  it("leaves a policy set in a PowerShell 7 configuration file alone", async () => {
    await expect(
      resolvePowerShellExecutionPolicyDefault({
        env: windowsEnv,
        platform: "win32",
        readTextFile: async (filePath) =>
          filePath.includes("Documents")
            ? '{"Microsoft.PowerShell:ExecutionPolicy":"AllSigned"}'
            : null,
        spawnUserShellEnv: createFakeShellEnvSpawn({
          results: [notConfigured, notConfigured],
        }).spawn,
      }),
    ).resolves.toBeNull();
  });

  it("offers nothing when the variable is already set, the registry cannot be read, or the host is not Windows", async () => {
    const neverSpawn = createFakeShellEnvSpawn({ results: [] });
    await expect(
      resolvePowerShellExecutionPolicyDefault({
        env: { ...windowsEnv, PSEXECUTIONPOLICYPREFERENCE: "AllSigned" },
        platform: "win32",
        spawnUserShellEnv: neverSpawn.spawn,
      }),
    ).resolves.toBeNull();
    await expect(
      resolvePowerShellExecutionPolicyDefault({
        env: windowsEnv,
        platform: "linux",
        spawnUserShellEnv: neverSpawn.spawn,
      }),
    ).resolves.toBeNull();
    expect(neverSpawn.calls).toEqual([]);
    await expect(
      resolvePowerShellExecutionPolicyDefault({
        env: windowsEnv,
        platform: "win32",
        readTextFile: async () => null,
        spawnUserShellEnv: createFakeShellEnvSpawn({
          results: [
            createShellEnvSpawnResult({
              error: new Error("spawn reg.exe ENOENT"),
              status: null,
            }),
          ],
        }).spawn,
      }),
    ).resolves.toBeNull();
  });
});

describe("shell env preservation and managed tools PATH", () => {
  it("parses and preserves toolchain and proxy variables alongside PATH with a 10s default timeout", async () => {
    const stdout = [
      "__OMNYO_SHELL_ENV_START__",
      "PATH=/opt/nvm/bin:/usr/bin",
      "NPM_CONFIG_PREFIX=/home/dev/.npm-global",
      "NVM_DIR=/home/dev/.nvm",
      "FNM_DIR=/home/dev/.fnm",
      "VOLTA_HOME=/home/dev/.volta",
      "HTTP_PROXY=http://proxy.internal:8080",
      "HTTPS_PROXY=http://proxy.internal:8443",
      "CARGO_HOME=/home/dev/.cargo",
      "CODEX_HOME=/home/dev/.codex",
      "CLAUDE_CONFIG_DIR=/home/dev/.claude",
      "UNRELATED_SECRET=drop-me",
      "__OMNYO_SHELL_ENV_END__",
    ].join("\n");

    expect(parseUserShellEnv(stdout)).toEqual({
      path: "/opt/nvm/bin:/usr/bin",
      vars: {
        NPM_CONFIG_PREFIX: "/home/dev/.npm-global",
        NVM_DIR: "/home/dev/.nvm",
        FNM_DIR: "/home/dev/.fnm",
        VOLTA_HOME: "/home/dev/.volta",
        HTTP_PROXY: "http://proxy.internal:8080",
        HTTPS_PROXY: "http://proxy.internal:8443",
        CARGO_HOME: "/home/dev/.cargo",
        CODEX_HOME: "/home/dev/.codex",
        CLAUDE_CONFIG_DIR: "/home/dev/.claude",
      },
    });

    const fakeSpawn = createFakeShellEnvSpawn({
      results: [createShellEnvSpawnResult({ stdout })],
    });

    const resolved = await createUserShellEnvResolver({
      accountShell: "/bin/bash",
      env: { PATH: "/usr/bin" },
      platform: "linux",
      spawnUserShellEnv: fakeSpawn.spawn,
    })();

    expect(fakeSpawn.calls[0]?.timeoutMs).toBe(10_000);
    expect(resolved.vars.CODEX_HOME).toBe("/home/dev/.codex");
    expect(resolved.vars.UNRELATED_SECRET).toBeUndefined();
  });

  it("prepends <dataDir>/tools/bin and <dataDir>/tools/npm/bin and forwards preserved vars", () => {
    const dataDir = path.join(path.sep, "var", "omnyo");

    const npmBin =
      process.platform === "win32"
        ? path.join(dataDir, "tools", "npm")
        : path.join(dataDir, "tools", "npm", "bin");

    const env = prepareRuntimeShellEnv({
      cliExecutableDirectory: "/tmp/omnyo-bin",
      dataDir,
      inheritedPath: "/usr/bin",
      inheritedShellVars: {
        NPM_CONFIG_PREFIX: "/home/dev/.npm-global",
        CODEX_HOME: "/home/dev/.codex",
        CLAUDE_CONFIG_DIR: "/home/dev/.claude",
        HTTPS_PROXY: "http://proxy.internal:8443",
        IGNORED_VAR: "no",
      },
      serverUrl: "http://127.0.0.1:3334",
    });

    expect(env.PATH).toBe(
      [
        "/tmp/omnyo-bin",
        path.join(dataDir, "tools", "bin"),
        npmBin,
        "/usr/bin",
      ].join(delimiter),
    );
    expect(env.NPM_CONFIG_PREFIX).toBe("/home/dev/.npm-global");
    expect(env.CODEX_HOME).toBe("/home/dev/.codex");
    expect(env.CLAUDE_CONFIG_DIR).toBe("/home/dev/.claude");
    expect(env.HTTPS_PROXY).toBe("http://proxy.internal:8443");
    expect(env).not.toHaveProperty("IGNORED_VAR");
  });
});
