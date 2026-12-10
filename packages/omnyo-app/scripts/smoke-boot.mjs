import { execFile, spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const launcherEntry = join(packageRoot, "dist", "omnyo-app.js");

const cliEntry = join(packageRoot, "dist", "omnyo.js");

const EXPECTED_DISABLED_BUILTIN_PLUGINS = ["resources", "team-chat"];

const EXPECTED_RUNNING_BUILTIN_PLUGINS = [
  "automations",
  "environment-git-worktree",
  "environment-project-checkout",
  "omnyo--provider-acp-next",
  "provider-claude-code",
  "provider-codex",
  "secrets",
];

const HEALTH_TIMEOUT_MS = 120_000;

const PLUGIN_LOAD_TIMEOUT_MS = 120_000;

const POLL_INTERVAL_MS = 50;

const STOP_TIMEOUT_MS = 15_000;

function delay(ms) {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, ms));
}

function reserveFreePort() {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();

      if (address === null || typeof address === "string") {
        server.close();
        reject(new Error("Expected a TCP address with a port"));

        return;
      }

      server.close(() => resolvePort(address.port));
    });
  });
}

async function isHealthy(serverUrl) {
  try {
    const response = await fetch(`${serverUrl}/health`, {
      signal: AbortSignal.timeout(2_000),
    });

    return response.ok && (await response.json()).ok === true;
  } catch {
    return false;
  }
}

async function runCli(args, env) {
  const { stdout } = await execFileAsync(
    process.execPath,
    [cliEntry, ...args],
    {
      env: { ...process.env, ...env },
      maxBuffer: 16 * 1024 * 1024,
      timeout: 60_000,
      windowsHide: true,
    },
  );

  return stdout;
}

async function readLocalAuthHeaders(dataDir) {
  try {
    const token = (
      await readFile(join(dataDir, "local-auth-token"), "utf8")
    ).trim();

    return token.length > 0 ? { "x-omnyo-local-token": token } : null;
  } catch {
    return null;
  }
}

async function fetchAuthedJson(url, headers) {
  const response = await fetch(url, {
    headers,
    signal: AbortSignal.timeout(2_000),
  });

  if (!response.ok) {
    throw new Error(`HTTP ${response.status} from ${url}`);
  }

  return response.json();
}

function validatePluginList(plugins, { allowMissingTeamChat = false } = {}) {
  const failed = plugins.filter(
    (plugin) =>
      plugin.status === "error" && plugin.statusDetail !== "not loaded",
  );

  if (failed.length > 0) {
    throw new Error(
      `Builtin plugins failed to load:\n${failed
        .map((plugin) => `- ${plugin.id}: ${plugin.statusDetail}`)
        .join("\n")}`,
    );
  }

  const byId = new Map(plugins.map((plugin) => [plugin.id, plugin]));

  const unexpectedlyEnabled = EXPECTED_DISABLED_BUILTIN_PLUGINS.filter((id) => {
    const plugin = byId.get(id);

    return (
      plugin !== undefined &&
      (plugin.enabled !== false || plugin.status !== "disabled")
    );
  });

  if (unexpectedlyEnabled.length > 0) {
    throw new Error(
      `Retired plugins must remain disabled: ${unexpectedlyEnabled.join(", ")}`,
    );
  }

  const teamChat = byId.get("team-chat");

  if (teamChat === undefined) {
    if (allowMissingTeamChat) {
      return ["team-chat=missing"];
    }

    throw new Error(
      "team-chat must be installed and disabled by default, got null",
    );
  }

  if (teamChat.enabled !== false || teamChat.status !== "disabled") {
    throw new Error(
      `team-chat must be installed and disabled by default, got ${JSON.stringify(teamChat)}`,
    );
  }

  return EXPECTED_RUNNING_BUILTIN_PLUGINS.filter(
    (id) => byId.get(id)?.status !== "running",
  ).map((id) => `${id}=${byId.get(id)?.status ?? "missing"}`);
}

async function waitForBuiltinPluginsAndHost(serverUrl, dataDir, launcher) {
  const deadline =
    Date.now() + Math.max(PLUGIN_LOAD_TIMEOUT_MS, HEALTH_TIMEOUT_MS);

  let lastSummary = "no plugin/host response yet";
  let pluginsReady = false;
  let hostReady = false;

  while (Date.now() <= deadline) {
    if (launcher.exitCode !== null) {
      throw new Error(`omnyo-app exited with ${launcher.exitCode} during wait`);
    }

    const headers = await readLocalAuthHeaders(dataDir);

    if (headers !== null) {
      const [pluginsResult, hostsResult] = await Promise.allSettled([
        fetchAuthedJson(`${serverUrl}/api/v1/plugins`, headers),
        fetchAuthedJson(`${serverUrl}/api/v1/hosts`, headers),
      ]);

      if (pluginsResult.status === "fulfilled") {
        const plugins = pluginsResult.value.plugins ?? [];

        const pending = validatePluginList(plugins, {
          allowMissingTeamChat: true,
        });

        if (pending.length === 0) {
          pluginsReady = true;
        } else {
          pluginsReady = false;
          lastSummary = `plugins pending: ${pending.join(", ")}`;
        }
      }

      if (hostsResult.status === "fulfilled") {
        const hosts = hostsResult.value;

        if (!Array.isArray(hosts)) {
          throw new Error(
            `Expected array from /api/v1/hosts, got ${JSON.stringify(hosts)}`,
          );
        }

        if (hosts.length > 1) {
          throw new Error(
            `Expected one connected machine, got ${JSON.stringify(hosts)}`,
          );
        }

        hostReady = hosts.length === 1 && hosts[0].status === "connected";

        if (!hostReady) {
          lastSummary = `hosts: ${JSON.stringify(hosts)}`;
        }
      }

      if (pluginsReady && hostReady) {
        return;
      }
    }

    await delay(POLL_INTERVAL_MS);
  }

  throw new Error(
    `Timed out waiting for builtin plugins and host connection: ${lastSummary}`,
  );
}

async function stopProcessTree(child) {
  if (child.exitCode !== null || child.signalCode !== null) {
    return;
  }

  const exited = new Promise((resolveExit) => child.once("exit", resolveExit));

  if (process.platform === "win32") {
    await execFileAsync("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
      windowsHide: true,
    }).catch(() => undefined);
  } else {
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {
      child.kill("SIGTERM");
    }
  }

  let timer;

  try {
    await Promise.race([
      exited,
      new Promise((_, reject) => {
        timer = setTimeout(
          () =>
            reject(new Error("omnyo-app did not exit after it was stopped")),
          STOP_TIMEOUT_MS,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function createIsolatedHomeEnv(home) {
  const homeEnv = {
    HOME: home,
    USERPROFILE: home,
    APPDATA: join(home, "AppData", "Roaming"),
    XDG_CONFIG_HOME: join(home, ".config"),
    CLAUDE_CONFIG_DIR: join(home, ".claude"),
    CODEX_HOME: join(home, ".codex"),
    PI_CODING_AGENT_DIR: join(home, ".pi", "agent"),
  };

  for (const directory of Object.values(homeEnv)) {
    await mkdir(directory, { recursive: true });
  }

  return homeEnv;
}

async function removeDirectory(directory) {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      await rm(directory, { force: true, recursive: true });

      return;
    } catch (error) {
      if (attempt === 19) {
        throw error;
      }

      await delay(50);
    }
  }
}

const dataDir = await mkdtemp(join(tmpdir(), "omnyo-app-boot-smoke-"));

const homeDir = await mkdtemp(join(tmpdir(), "omnyo-app-boot-smoke-home-"));

const homeEnv = await createIsolatedHomeEnv(homeDir);

const serverPort = await reserveFreePort();

const daemonPort = await reserveFreePort();

const serverUrl = `http://127.0.0.1:${serverPort}`;

const cliEnv = {
  OMNYO_DATA_DIR: dataDir,
  OMNYO_HOST_DAEMON_PORT: String(daemonPort),
  OMNYO_SENTRY_DSN: "",
  OMNYO_SERVER_URL: serverUrl,
  OMNYO_TELEMETRY: "false",
  OMNYO_VAULT_KEY_STORE: "key-file",
};

let output = "";

const launcher = spawn(
  process.execPath,
  [
    launcherEntry,
    "--data-dir",
    dataDir,
    "--server-port",
    String(serverPort),
    "--host-daemon-port",
    String(daemonPort),
    "--bundled",
  ],
  {
    detached: process.platform !== "win32",
    env: {
      ...process.env,
      ...homeEnv,
      OMNYO_SENTRY_DSN: "",
      OMNYO_TELEMETRY: "false",
      OMNYO_VAULT_KEY_STORE: "key-file",
      NODE_ENV: "production",
    },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  },
);

launcher.stdout.on("data", (chunk) => (output += chunk.toString("utf8")));

launcher.stderr.on("data", (chunk) => (output += chunk.toString("utf8")));

try {
  const healthDeadline = Date.now() + HEALTH_TIMEOUT_MS;

  while (!(await isHealthy(serverUrl))) {
    if (launcher.exitCode !== null) {
      throw new Error(
        `omnyo-app exited with ${launcher.exitCode} before /health`,
      );
    }

    if (Date.now() > healthDeadline) {
      throw new Error("Timed out waiting for the Omnyo server /health");
    }

    await delay(POLL_INTERVAL_MS);
  }

  process.stdout.write(
    `omnyo-app boot smoke: server healthy at ${serverUrl}\n`,
  );

  await waitForBuiltinPluginsAndHost(serverUrl, dataDir, launcher);

  const [status, pluginListRaw, machineListRaw] = await Promise.all([
    runCli(["status"], cliEnv),
    runCli(["plugin", "list", "--json"], cliEnv),
    runCli(["machine", "list", "--json"], cliEnv),
  ]);

  if (!status.includes(dataDir)) {
    throw new Error(`omnyo status did not report the data dir:\n${status}`);
  }

  process.stdout.write(
    "omnyo-app boot smoke: bundled Omnyo CLI answered status\n",
  );

  const plugins = JSON.parse(pluginListRaw).plugins ?? [];
  const pendingPlugins = validatePluginList(plugins);

  if (pendingPlugins.length > 0) {
    throw new Error(
      `Bundled CLI reported non-running plugins: ${pendingPlugins.join(", ")}`,
    );
  }

  process.stdout.write(
    `omnyo-app boot smoke: ${plugins.length} plugins listed, expected builtins running\n`,
  );

  const hosts = JSON.parse(machineListRaw);

  if (hosts.length !== 1 || hosts[0].status !== "connected") {
    throw new Error(
      `Expected one connected machine, got ${JSON.stringify(hosts)}`,
    );
  }

  process.stdout.write("omnyo-app boot smoke: host daemon connected\n");
} catch (error) {
  process.stderr.write(`omnyo-app output:\n${output}\n`);
  throw error;
} finally {
  await stopProcessTree(launcher);
  await Promise.all([removeDirectory(dataDir), removeDirectory(homeDir)]);
}

if (await isHealthy(serverUrl)) {
  throw new Error(
    "The Omnyo server kept answering after omnyo-app was stopped",
  );
}

process.stdout.write("omnyo-app boot smoke: passed\n");
