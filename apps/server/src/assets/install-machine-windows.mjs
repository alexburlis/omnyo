import { execFile, spawn } from "node:child_process";
import { createHash, createPublicKey, verify } from "node:crypto";
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, join, sep, win32 } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const PACKAGE_DOWNLOAD_TIMEOUT_MS = 300_000;

const DAEMON_WAIT_ATTEMPTS = 120;

const WAIT_PROGRESS_EVERY_ATTEMPTS = 15;

const FIRST_HOST_DAEMON_PORT = 38888;

const NATIVE_MODULES = "better-sqlite3,node-pty,@parcel/watcher";

const RUN_KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";

const INSTALLER_FILE_NAME = "install-machine-windows.mjs";

const SERVICE_FILE_NAME = "machine-service.json";

const PID_FILE_NAME = "install-daemon.pid";

const LEGACY_WORKER_ROOT_V1 = ".bb-machines";

const ATTEMPT_FILE_NAME = "host-daemon-update-attempt.json";

const INSTALLED_DIGEST_FILE_NAME = "host-artifact.sha256";

const PENDING_INSTALL_FILE_NAME = "host-daemon-pending-install.json";

const PENDING_INSTALL_TARBALL_NAME = "host-daemon-pending-install.tgz";

const SERVICE_INSTALL_EXIT_CODE = 76;

const UNSAFE_SESSION_EXIT_CODE = 77;

const DLL_INIT_FAILED_EXIT_CODE = 0xc0000142;

const POLICY_SYSTEM_KEY =
  "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\System";

const GATE_FILE_NAME = "OmnyoWorkerGate.exe";

const GATE_ATTEST_MARKER = "verified: session0 medium non-admin default-dacl";

const GATE_SELF_TEST_MARKER = "self-test ok";

const TASK_NAME_PATTERN = /^[A-Za-z0-9_.-]+$/u;

const REGULAR_WINDOWS_SID_PATTERN = /^S-(?:1-5-21|1-12-1)-(?:\d+-){3}\d+$/u;

const CRASH_RETRY_MS = 60_000;

const CRASH_RETRY_LIMIT = 5;

const RECONCILIATION_DIR_NAME = "update-reconciliations";

const INSTALLER_TIMEOUT_MS = 600_000;

const PACKAGE_RELEASE_TIMEOUT_MS = 30_000;

const NPM_RETIRED_ENTRY_PATTERN =
  /^\.(?:omnyo|omnyo-app|omnyo-host-daemon)(?:\.cmd|\.ps1)?-[A-Za-z0-9_-]{8}$/u;

const ARTIFACT_DIGEST_PATTERN = /^[a-f0-9]{64}$/u;

const ARTIFACT_SIGNATURE_MESSAGE_PREFIX = "omnyo-host-artifact-v1";

export const HOST_ARTIFACT_SIGNING_PUBLIC_KEYS = [
  "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIO7mX4VG4BJBYtyzrplzZLqkwR4wqpUBboDzocVR4Q1M",
];

const ARTIFACT_KEY_ID_PATTERN = /^[a-f0-9]{16}$/u;

const BASE64_PATTERN =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u;

const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

const USAGE = [
  "Usage:",
  "  node install-machine-windows.mjs --bootstrap-env <NAME> [--startup-mode boot|sign-in] [--host-daemon-port <port>]",
  "  node install-machine-windows.mjs --start --host-id <id> [--data-dir <path>]",
  "  node install-machine-windows.mjs --stop --host-id <id> [--data-dir <path>]",
  "  node install-machine-windows.mjs --uninstall --host-id <id> [--data-dir <path>]",
  "  node install-machine-windows.mjs --repair-runtime --host-id <id> [--data-dir <path>]",
  "  node install-machine-windows.mjs --enable-unattended --host-id <id> [--data-dir <path>]",
  "  node install-machine-windows.mjs --check-startup --host-id <id> [--data-dir <path>]",
].join("\n");

class InstallError extends Error {
  constructor(message, details = []) {
    super(message);
    this.details = details;
  }
}

class UnsafeSessionError extends InstallError {}

function step(text) {
  process.stdout.write(`  > ${text}\n`);
}

function done(text) {
  process.stdout.write(`  ok ${text}\n`);
}

function warn(text) {
  process.stdout.write(`  !  ${text}\n`);
}

function detail(text) {
  process.stdout.write(`     ${text}\n`);
}

export function parseArguments(argv) {
  if (argv.length === 2 && argv[0] === "--startup") {
    argv = [
      "--start",
      "--host-id",
      argv[1],
      "--data-dir",
      dirname(fileURLToPath(import.meta.url)),
    ];
  }

  const options = {
    action: null,
    bootstrapEnv: null,
    dataDir: null,
    hostDaemonPort: null,
    hostId: null,
    startupMode: null,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];

    const value = () => {
      const next = argv[index + 1];

      if (next === undefined || next.startsWith("--")) {
        throw new InstallError(USAGE);
      }

      index += 1;

      return next;
    };

    if (argument === "--bootstrap-env") options.bootstrapEnv = value();
    else if (argument === "--startup-mode") {
      if (options.startupMode !== null) throw new InstallError(USAGE);
      options.startupMode = value();

      if (!["boot", "sign-in"].includes(options.startupMode))
        throw new InstallError(USAGE);
    } else if (argument === "--host-daemon-port")
      options.hostDaemonPort = value();
    else if (argument === "--host-id") options.hostId = value();
    else if (argument === "--data-dir") options.dataDir = value();
    else if (
      argument === "--start" ||
      argument === "--run" ||
      argument === "--stop" ||
      argument === "--enable-unattended" ||
      argument === "--check-startup" ||
      argument === "--uninstall" ||
      argument === "--repair-runtime"
    ) {
      if (options.action !== null) throw new InstallError(USAGE);
      options.action = argument.slice(2);
    } else throw new InstallError(USAGE);
  }

  if (options.action === null) {
    if (
      options.bootstrapEnv === null ||
      options.hostId !== null ||
      options.dataDir !== null
    ) {
      throw new InstallError(USAGE);
    }
  } else if (
    options.hostId === null ||
    options.bootstrapEnv !== null ||
    options.startupMode !== null ||
    options.hostDaemonPort !== null
  ) {
    throw new InstallError(USAGE);
  }

  return options;
}

export function parseBootstrap(raw) {
  let bundle;

  try {
    bundle = JSON.parse(raw);
  } catch {
    throw new InstallError("The enrollment bundle is not valid JSON.");
  }

  if (
    bundle === null ||
    typeof bundle !== "object" ||
    typeof bundle.hostId !== "string" ||
    bundle.hostId.length === 0 ||
    typeof bundle.serverUrl !== "string"
  ) {
    throw new InstallError("The enrollment bundle is incomplete.");
  }

  let url;

  try {
    url = new URL(bundle.serverUrl);
  } catch {
    throw new InstallError("The enrollment bundle has an invalid server URL.");
  }

  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new InstallError("The enrollment bundle has an invalid server URL.");
  }

  const headers = {};

  if (bundle.headers !== null && typeof bundle.headers === "object") {
    for (const [name, value] of Object.entries(bundle.headers)) {
      if (typeof value === "string") headers[name] = value;
    }
  }

  return {
    dataDir: typeof bundle.dataDir === "string" ? bundle.dataDir : null,
    headers,
    hostId: bundle.hostId,
    reconnect: bundle.reconnect === true,
    serverUrl: url.href.replace(/\/$/u, ""),
  };
}

export function serverHostSlug(serverUrl) {
  return new URL(serverUrl).host.replace(/[^a-zA-Z0-9.-]/gu, "-");
}

export function serviceName(serverUrl, hostId) {
  const hostSlug = hostId.replace(/[^a-zA-Z0-9_.-]/gu, "-");

  return `omnyo-host-daemon-${`${serverHostSlug(serverUrl)}-${hostSlug}`.replaceAll(".", "-")}`;
}

function quotePowerShell(value) {
  return `'${value.replaceAll("'", "''")}'`;
}

export function startupCommand({ dataDir, hostId, nodePath }) {
  const home = homedir();

  function startupPath(path) {
    return path.startsWith(home + sep)
      ? `($HOME+${quotePowerShell(path.slice(home.length))})`
      : quotePowerShell(path);
  }

  const command = [
    "&",
    startupPath(nodePath),
    startupPath(join(dataDir, INSTALLER_FILE_NAME)),
    "--startup",
    quotePowerShell(hostId),
  ].join(" ");

  const line = `powershell.exe -NoProfile -NonInteractive -W Hidden -C "${command.replaceAll('"', '\\"')}"`;

  if (line.length > 260) {
    throw new InstallError(
      "The Windows sign-in command exceeds 260 characters. Use a shorter Node.js or machine directory path.",
    );
  }

  return line;
}

function readText(path) {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
}

function writeFileAtomic(path, content) {
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, content);
  renameSync(temporary, path);
}

function installedHostId(dataDir) {
  const readIdentity = (name) => {
    try {
      return readFileSync(join(dataDir, name), "utf8");
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT")
        return null;
      throw new InstallError("The existing machine identity cannot be read.");
    }
  };

  const recordedText = readIdentity("host-id");
  const recorded = recordedText?.trim() ?? "";
  const authText = readIdentity("auth.json");
  let authenticated = "";

  if (authText !== null) {
    try {
      const value = JSON.parse(authText);

      if (
        value === null ||
        typeof value !== "object" ||
        typeof value.hostId !== "string" ||
        !/^[a-zA-Z0-9_-]+$/u.test(value.hostId)
      )
        throw new Error("Invalid identity");
      authenticated = value.hostId;
    } catch {
      throw new InstallError(
        "The existing machine authentication identity is invalid.",
      );
    }
  }

  if (
    (recordedText !== null && !/^[a-zA-Z0-9_-]+$/u.test(recorded)) ||
    (recorded !== "" && authenticated !== "" && recorded !== authenticated)
  )
    throw new InstallError("The existing machine identity records disagree.");

  return recorded || authenticated;
}

function normalizeServerUrl(value) {
  const url = new URL(String(value));

  if (url.hostname === "localhost") url.hostname = "127.0.0.1";

  return url.href.replace(/\/$/u, "");
}

async function daemonStatusMatches({
  hostId,
  port,
  requireConnected,
  serverUrl,
}) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/status`, {
      signal: AbortSignal.timeout(750),
    });

    if (!response.ok) return false;
    const status = await response.json();

    return (
      status !== null &&
      typeof status === "object" &&
      status.hostId === hostId &&
      normalizeServerUrl(status.serverUrl) === normalizeServerUrl(serverUrl) &&
      (!requireConnected || status.connected === true)
    );
  } catch {
    return false;
  }
}

function portIsAvailable(port) {
  return new Promise((resolve) => {
    const server = createServer();
    server.once("error", () => resolve(false));
    server.listen({ exclusive: true, host: "127.0.0.1", port }, () => {
      server.close((error) => resolve(error === undefined));
    });
  });
}

function validPort(raw) {
  const port = Number(raw);

  return String(port) === raw &&
    Number.isInteger(port) &&
    port >= 1 &&
    port <= 65535
    ? port
    : null;
}

async function chooseHostDaemonPort({ dataDir, hostId, requested, serverUrl }) {
  const portFile = join(dataDir, "host-daemon-port");

  const matches = (port) =>
    daemonStatusMatches({ hostId, port, requireConnected: false, serverUrl });

  let chosen = null;

  if (requested !== null) {
    const port = validPort(requested);

    if (port === null) {
      throw new InstallError(
        "--host-daemon-port must be an integer between 1 and 65535.",
      );
    }

    if (!(await portIsAvailable(port)) && !(await matches(port))) {
      throw new InstallError(
        `Host daemon local API port ${port} is already in use.`,
        [
          "Choose another value for --host-daemon-port and run this command again.",
        ],
      );
    }

    chosen = port;
  } else {
    const stored = validPort(readText(portFile).split(/\r?\n/u)[0] ?? "");

    if (stored !== null) {
      if ((await portIsAvailable(stored)) || (await matches(stored))) {
        chosen = stored;
      } else {
        warn(
          `Stored host-daemon port ${stored} is unavailable; assigning a new port.`,
        );
      }
    }
  }

  for (
    let port = FIRST_HOST_DAEMON_PORT;
    chosen === null && port <= 65535;
    port += 1
  ) {
    if (await portIsAvailable(port)) chosen = port;
  }

  if (chosen === null) {
    throw new InstallError("Could not find an available host-daemon port.");
  }

  writeFileAtomic(portFile, `${chosen}\n`);
  done(`Using local host-daemon port ${chosen}`);

  return chosen;
}

function npmCliPath() {
  const npmCli = join(
    dirname(process.execPath),
    "node_modules",
    "npm",
    "bin",
    "npm-cli.js",
  );

  if (!existsSync(npmCli)) {
    throw new InstallError(
      "Could not find npm alongside the running Node.js executable. Install Node.js with npm and run the Omnyo installer again.",
    );
  }

  return npmCli;
}

function runInherited(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: "inherit", ...options });
    child.once("error", reject);
    child.once("exit", (code) => resolve(code ?? 1));
  });
}

async function installPackage({ dataDir, npmPrefix, source }) {
  const args = [
    npmCliPath(),
    "install",
    "-g",
    `--allow-scripts=${NATIVE_MODULES}`,
    "--prefix",
    npmPrefix,
    source,
  ];

  rmSync(join(dataDir, "host-artifact.sha256"), { force: true });

  const code = await runInherited(process.execPath, args);

  if (code !== 0) {
    throw new InstallError(
      "Could not install omnyo-app for this machine. Check the npm error above, then run this command again.",
    );
  }
}

export function windowsCliShimDirectory({
  dataDir,
  localAppData = process.env.LOCALAPPDATA,
}) {
  return localAppData && localAppData.trim().length > 0
    ? join(localAppData.trim(), "Omnyo", "bin")
    : join(dataDir, "bin");
}

function escapeBatchQuoted(value) {
  return value.replaceAll("%", "%%").replaceAll('"', '""');
}

export function buildWindowsCliShimContent({
  cliEntryPath,
  dataDir,
  nodePath,
}) {
  const escapedNode = escapeBatchQuoted(nodePath);
  const escapedCli = escapeBatchQuoted(cliEntryPath);
  const escapedDataDir = escapeBatchQuoted(dataDir);

  return [
    "@echo off",
    "setlocal",
    "if defined OMNYO_DATA_DIR (",
    `  "${escapedNode}" "${escapedCli}" %*`,
    "  exit /b %ERRORLEVEL%",
    ")",
    `set "OMNYO_DATA_DIR=${escapedDataDir}"`,
    `"${escapedNode}" "${escapedCli}" %*`,
    "exit /b %ERRORLEVEL%",
    "",
  ].join("\r\n");
}

function isOwnedOmnyoShim(filePath) {
  try {
    const content = readFileSync(filePath, "utf8");

    return content.includes("OMNYO_DATA_DIR") && content.includes("omnyo.js");
  } catch {
    return false;
  }
}

async function addDirectoryToWindowsUserPath(shimDir) {
  const script = [
    "$target = $env:OMNYO_SHIM_DIR",
    "$key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)",
    "if (-not $key) { throw 'HKCU\\Environment is unavailable' }",
    "try {",
    "  $current = $key.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)",
    "  $kind = if ($null -ne $key.GetValue('Path', $null)) { $key.GetValueKind('Path') } else { [Microsoft.Win32.RegistryValueKind]::ExpandString }",
    "  $entries = @()",
    "  if ($current) { $entries = ([string]$current) -split ';' | Where-Object { $_ -and $_.Trim().Length -gt 0 } }",
    "  $exists = $entries | Where-Object { $_.TrimEnd('\\').ToLowerInvariant() -eq $target.TrimEnd('\\').ToLowerInvariant() }",
    "  if (-not $exists) {",
    "    $updated = (@($entries) + $target) -join ';'",
    "    $key.SetValue('Path', $updated, $kind)",
    "  }",
    "} finally { $key.Close() }",
  ].join("; ");

  await execFileAsync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", script],
    {
      env: { ...process.env, OMNYO_SHIM_DIR: shimDir },
      timeout: 15_000,
      windowsHide: true,
    },
  );
}

export async function installWindowsCliShim({
  cliEntryPath,
  dataDir,
  localAppData = process.env.LOCALAPPDATA,
  nodePath = process.execPath,
  skipPathUpdate = false,
}) {
  const shimDir = windowsCliShimDirectory({ dataDir, localAppData });
  const shimPath = join(shimDir, "omnyo.cmd");
  mkdirSync(shimDir, { recursive: true });

  if (existsSync(shimPath) && !isOwnedOmnyoShim(shimPath)) {
    return { installed: false, pathUpdated: false, shimPath };
  }

  writeFileAtomic(
    shimPath,
    buildWindowsCliShimContent({ cliEntryPath, dataDir, nodePath }),
  );

  let pathUpdated = false;

  if (!skipPathUpdate && process.platform === "win32") {
    try {
      await addDirectoryToWindowsUserPath(shimDir);
      pathUpdated = true;
    } catch {
      warn(
        `Could not add ${shimDir} to your Windows user PATH. Add it manually to run 'omnyo' from any terminal.`,
      );
    }
  }

  return { installed: true, pathUpdated, shimPath };
}

export function packageRoot(npmPrefix) {
  return join(npmPrefix, "node_modules", "omnyo-app");
}

async function readArchiveTextEntry(
  packageFile,
  entryPath,
  { maxBuffer = 1024 * 1024, tarCommand = "tar.exe" } = {},
) {
  const { stdout } = await execFileAsync(
    tarCommand,
    ["-xOf", packageFile, entryPath],
    { timeout: 15_000, maxBuffer, windowsHide: true },
  );

  return stdout;
}

async function fetchServerArtifactVersionMetadata(bootstrap) {
  let versionResponse;

  try {
    versionResponse = await fetch(`${bootstrap.serverUrl}/install/version`, {
      headers: bootstrap.headers,
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    return null;
  }

  if (!versionResponse.ok) {
    await versionResponse.body?.cancel();

    return null;
  }

  try {
    return await versionResponse.json();
  } catch {
    return null;
  }
}

export async function verifyPreparedPackageSignature({
  allowUnsigned = process.env.OMNYO_ALLOW_UNSIGNED_HOST_ARTIFACT === "1",
  bootstrap,
  expectedDigest,
  packageFile,
  response,
  signingKeys = HOST_ARTIFACT_SIGNING_PUBLIC_KEYS,
  tarCommand = "tar.exe",
}) {
  let pkg;

  try {
    const rawManifest = await readArchiveTextEntry(
      packageFile,
      "package/package.json",
      { maxBuffer: 64 * 1024, tarCommand },
    );

    pkg = JSON.parse(rawManifest);
  } catch {
    throw new InstallError(
      "The downloaded Omnyo host artifact failed release signature verification.",
    );
  }

  if (
    pkg === null ||
    typeof pkg !== "object" ||
    pkg.name !== "omnyo-app" ||
    typeof pkg.version !== "string" ||
    pkg.version.length === 0 ||
    /[\r\n]/u.test(pkg.version)
  ) {
    throw new InstallError(
      "The downloaded Omnyo host artifact failed release signature verification.",
    );
  }

  const headerSignature =
    response.headers.get("x-omnyo-artifact-signature")?.trim() ?? "";

  const headerKeyId =
    response.headers.get("x-omnyo-artifact-signature-key-id")?.trim() ?? "";

  const headerProtocolVersion =
    response.headers.get("x-omnyo-artifact-protocol-version")?.trim() ?? "";

  if ((headerSignature === "") !== (headerKeyId === "")) {
    throw new InstallError(
      "The downloaded Omnyo host artifact failed release signature verification.",
    );
  }

  let signature = headerSignature;
  let keyId = headerKeyId;
  let protocolVersion;

  if (signature === "" && keyId === "") {
    if (allowUnsigned) {
      warn(
        "Skipping release signature verification because OMNYO_ALLOW_UNSIGNED_HOST_ARTIFACT=1 is set.",
      );

      return;
    }

    const meta = await fetchServerArtifactVersionMetadata(bootstrap);

    if (
      meta === null ||
      typeof meta !== "object" ||
      meta.version !== pkg.version ||
      meta.artifactDigest !== expectedDigest ||
      !Number.isSafeInteger(meta.protocolVersion) ||
      meta.protocolVersion <= 0 ||
      (headerProtocolVersion !== "" &&
        (!/^[1-9][0-9]*$/u.test(headerProtocolVersion) ||
          Number(headerProtocolVersion) !== meta.protocolVersion)) ||
      typeof meta.artifactSignature !== "string" ||
      typeof meta.artifactSignatureKeyId !== "string"
    ) {
      throw new InstallError(
        "The downloaded Omnyo host artifact is not signed by the Omnyo release key.",
      );
    }

    signature = meta.artifactSignature;
    keyId = meta.artifactSignatureKeyId;
    protocolVersion = meta.protocolVersion;
  } else if (headerProtocolVersion !== "") {
    if (
      !/^[1-9][0-9]*$/u.test(headerProtocolVersion) ||
      !Number.isSafeInteger(Number(headerProtocolVersion))
    ) {
      throw new InstallError(
        "The downloaded Omnyo host artifact failed release signature verification.",
      );
    }

    protocolVersion = Number(headerProtocolVersion);
  } else {
    const meta = await fetchServerArtifactVersionMetadata(bootstrap);

    if (
      meta === null ||
      typeof meta !== "object" ||
      meta.version !== pkg.version ||
      meta.artifactDigest !== expectedDigest ||
      !Number.isSafeInteger(meta.protocolVersion) ||
      meta.protocolVersion <= 0 ||
      (meta.artifactSignature != null &&
        meta.artifactSignature !== signature) ||
      (meta.artifactSignatureKeyId != null &&
        meta.artifactSignatureKeyId !== keyId)
    ) {
      throw new InstallError(
        "The downloaded Omnyo host artifact failed release signature verification.",
      );
    }

    protocolVersion = meta.protocolVersion;
  }

  if (
    !verifyServerArtifactSignature(
      {
        version: pkg.version,
        protocolVersion,
        artifactDigest: expectedDigest,
        artifactSignature: signature,
        artifactSignatureKeyId: keyId,
      },
      signingKeys,
    )
  ) {
    throw new InstallError(
      "The downloaded Omnyo host artifact is not signed by the Omnyo release key.",
    );
  }
}

export async function preparePackage({
  allowUnsigned = process.env.OMNYO_ALLOW_UNSIGNED_HOST_ARTIFACT === "1",
  bootstrap,
  dataDir,
  npmPrefix,
  signingKeys = HOST_ARTIFACT_SIGNING_PUBLIC_KEYS,
  tarCommand = "tar.exe",
}) {
  const root = packageRoot(npmPrefix);
  const digestFile = join(dataDir, "host-artifact.sha256");

  const installedDigest =
    existsSync(join(root, "dist", "omnyo-app.js")) &&
    existsSync(join(root, "host-daemon", "dist", "daemon-bundle.mjs"))
      ? readText(digestFile).trim()
      : "";

  const knownDigest = /^[a-f0-9]{64}$/u.test(installedDigest)
    ? installedDigest
    : "";

  const packageUrl = `${bootstrap.serverUrl}/install/omnyo-app.tgz`;
  step("Downloading the server's omnyo-app package (timeout: 5 minutes)");
  let response;

  try {
    response = await fetch(packageUrl, {
      redirect: "error",
      headers: {
        ...bootstrap.headers,
        ...(knownDigest === ""
          ? {}
          : { "if-none-match": `"sha256-${knownDigest}"` }),
      },
      signal: AbortSignal.timeout(PACKAGE_DOWNLOAD_TIMEOUT_MS),
    });
  } catch (error) {
    throw new InstallError(
      `Could not download the server's omnyo-app package from ${packageUrl}.`,
      [error instanceof Error ? error.message : String(error)],
    );
  }

  if (response.status === 304 && knownDigest !== "") {
    done("The identical server host artifact is already installed");

    return {
      packageFile: null,
      packageDir: null,
      helperPath: join(root, "dist", "state-admission.mjs"),
      expectedDigest: knownDigest,
    };
  }

  if (response.status === 404) {
    throw new InstallError(
      "The private server does not provide its Omnyo runtime artifact.",
    );
  }

  if (!response.ok) {
    const details = [];

    try {
      const body = await response.json();

      if (body !== null && typeof body.message === "string") {
        details.push(
          `Server: ${body.message.replace(/[\x00-\x1f\x7f-\x9f]/gu, " ").slice(0, 2000)}`,
        );
      }
    } catch {}

    throw new InstallError(
      `Could not download the server's omnyo-app package from ${packageUrl} (HTTP ${response.status}).`,
      details,
    );
  }

  const tarball = Buffer.from(await response.arrayBuffer());
  const expectedDigest = response.headers.get("x-omnyo-artifact-sha256") ?? "";
  const downloadedDigest = createHash("sha256").update(tarball).digest("hex");

  if (
    !/^[a-f0-9]{64}$/u.test(expectedDigest) ||
    expectedDigest !== downloadedDigest
  ) {
    throw new InstallError(
      "The downloaded Omnyo host artifact failed SHA-256 verification.",
      [`Expected ${expectedDigest} but received ${downloadedDigest}.`],
    );
  }

  done("Downloaded the server's omnyo-app package");
  const packageDir = mkdtempSync(join(tmpdir(), "omnyo-app-"));
  const packageFile = join(packageDir, "omnyo-app.tgz");

  try {
    writeFileSync(packageFile, tarball);

    await verifyPreparedPackageSignature({
      allowUnsigned,
      bootstrap,
      expectedDigest: downloadedDigest,
      packageFile,
      response,
      signingKeys,
      tarCommand,
    });

    const helperStdout = await readArchiveTextEntry(
      packageFile,
      "package/dist/state-admission.mjs",
      { maxBuffer: 1024 * 1024, tarCommand },
    );

    if (helperStdout.length === 0)
      throw new InstallError(
        "The verified runtime archive has no installation admission owner.",
      );
    const helperPath = join(packageDir, "state-admission.mjs");
    writeFileSync(helperPath, helperStdout, { mode: 0o600 });

    return { packageFile, packageDir, helperPath, expectedDigest };
  } catch (error) {
    rmSync(packageDir, { force: true, recursive: true });
    throw error;
  }
}

async function verifyNativeModules(root) {
  try {
    await execFileAsync(process.execPath, [
      "-e",
      'const root = process.argv[1]; require(root + "/node_modules/node-pty"); require(root + "/node_modules/@parcel/watcher");',
      root,
    ]);
  } catch {
    throw new InstallError(
      "npm installed omnyo-app, but its host native add-ons (node-pty, @parcel/watcher) did not load.",
      [
        "npm did not run their install scripts. Check the npm warnings above. If they mention allowScripts or ignore-scripts, set npm_config_allow_scripts and run this command again.",
        `npm_config_allow_scripts=${NATIVE_MODULES}`,
      ],
    );
  }
}

function withoutLegacyInstallerEnvironmentV1() {
  const environment = { ...process.env };
  delete environment.BB_APP_NPM_PREFIX;
  delete environment.BB_DATA_DIR;

  return environment;
}

function daemonEnvironment({ dataDir, npmPrefix }) {
  return {
    ...withoutLegacyInstallerEnvironmentV1(),
    OMNYO_APP_NPM_PREFIX: npmPrefix,
    OMNYO_DATA_DIR: dataDir,
    OMNYO_WINDOWS_SERVICE_INSTALL: "1",
  };
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function readJsonFile(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function writeJsonAtomic(path, value) {
  writeFileAtomic(path, `${JSON.stringify(value)}\n`);
}

function escapeRegExp(value) {
  return value.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

export function installerTreeSurvivors(
  processes,
  { rootPid, startedAt, markers },
) {
  const byPid = new Map(processes.map((entry) => [entry.pid, entry]));
  const verdicts = new Map();

  const attributable = (entry) => {
    const known = verdicts.get(entry.pid);

    if (known !== undefined) return known;
    verdicts.set(entry.pid, false);
    let verdict = false;

    if (entry.created >= startedAt) {
      if (entry.pid === rootPid) verdict = true;
      else {
        const parent = byPid.get(entry.ppid);

        verdict =
          parent === undefined ||
          parent.pid === entry.pid ||
          parent.created > entry.created ||
          attributable(parent);
      }
    }

    verdicts.set(entry.pid, verdict);

    return verdict;
  };

  return processes.filter(
    (entry) =>
      attributable(entry) ||
      markers.some((marker) => marker.test(entry.commandLine)),
  );
}

const PROCESS_SNAPSHOT_SCRIPT = [
  "$ErrorActionPreference='Stop'",
  "$list = @(Get-CimInstance Win32_Process | ForEach-Object { [pscustomobject]@{ pid = [int]$_.ProcessId; ppid = [int]$_.ParentProcessId; created = $(if ($_.CreationDate) { ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() } else { 0 }); name = [string]$_.Name; executablePath = [string]$_.ExecutablePath; commandLine = [string]$_.CommandLine } })",
  "ConvertTo-Json -Compress -Depth 3 -InputObject $list",
].join("; ");

async function processSnapshot() {
  const { stdout } = await execFileAsync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", PROCESS_SNAPSHOT_SCRIPT],
    { maxBuffer: 64 * 1024 * 1024, timeout: 60_000, windowsHide: true },
  );

  const parsed = JSON.parse(stdout);

  if (!Array.isArray(parsed))
    throw new InstallError("Windows returned an invalid process list.");

  return parsed.map((entry) => ({
    pid: Number(entry.pid),
    ppid: Number(entry.ppid),
    created: Number(entry.created),
    name: String(entry.name ?? ""),
    executablePath: String(entry.executablePath ?? ""),
    commandLine: String(entry.commandLine ?? ""),
  }));
}

const LOADED_MODULE_SCRIPT = [
  "$ErrorActionPreference='Continue'",
  "$root = $env:OMNYO_PACKAGE_PREFIX",
  'Get-Process | ForEach-Object { $owner = $_; try { foreach ($module in $owner.Modules) { if ($module.FileName -and $module.FileName.StartsWith($root, [StringComparison]::OrdinalIgnoreCase)) { [Console]::Out.WriteLine("$($owner.Id)`t$($module.FileName)") } } } catch {} }',
].join("; ");

async function packageUsers(npmPrefix) {
  const prefix = npmPrefix.toLowerCase();
  const processes = await processSnapshot();

  const running = processes
    .filter(
      (entry) =>
        entry.pid !== process.pid &&
        (entry.executablePath.toLowerCase().startsWith(prefix) ||
          entry.commandLine.toLowerCase().includes(prefix)),
    )
    .map((entry) => `${entry.pid} ${entry.name}`);

  const { stdout } = await execFileAsync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", LOADED_MODULE_SCRIPT],
    {
      env: {
        ...withoutLegacyInstallerEnvironmentV1(),
        OMNYO_PACKAGE_PREFIX: npmPrefix,
      },
      maxBuffer: 16 * 1024 * 1024,
      timeout: 60_000,
      windowsHide: true,
    },
  );

  const mapped = stdout
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  return [...running, ...mapped];
}

async function waitForPackageRelease(npmPrefix) {
  const deadline = Date.now() + PACKAGE_RELEASE_TIMEOUT_MS;

  for (;;) {
    const users = await packageUsers(npmPrefix);

    if (users.length === 0) return;

    if (Date.now() >= deadline)
      throw new InstallError(
        "Processes still use the installed Omnyo runtime, so it cannot be replaced safely.",
        users.slice(0, 20),
      );
    await delay(1_000);
  }
}

async function installRuntimeArchive({ dataDir, npmPrefix, tarball, journal }) {
  const args = [
    npmCliPath(),
    "install",
    "-g",
    `--allow-scripts=${NATIVE_MODULES}`,
    "--prefix",
    npmPrefix,
    tarball,
  ];

  journal({
    treeTermination: "unverified",
    processGroupId: null,
    processPlatform: "win32",
  });
  const startedAt = Date.now() - 1_000;
  const log = openSync(join(dataDir, "logs", "machine-service.log"), "a");
  let child;

  try {
    child = spawn(process.execPath, args, {
      cwd: dataDir,
      env: withoutLegacyInstallerEnvironmentV1(),
      stdio: ["ignore", log, log],
      windowsHide: true,
    });
  } finally {
    closeSync(log);
  }

  if (child.pid !== undefined)
    journal({
      treeTermination: "unverified",
      processGroupId: child.pid,
      processPlatform: "win32",
    });

  const exited = waitForChildExit(child);
  let timedOut = false;

  const timer = setTimeout(() => {
    timedOut = true;

    if (child.pid !== undefined) void stopProcessTree(child.pid);
  }, INSTALLER_TIMEOUT_MS);

  let code;

  try {
    code = await exited;
  } finally {
    clearTimeout(timer);
  }

  const survivors = installerTreeSurvivors(await processSnapshot(), {
    rootPid: child.pid ?? -1,
    startedAt,
    markers: [new RegExp(escapeRegExp(tarball), "iu")],
  });

  if (survivors.length === 0) journal(null);

  return {
    code: timedOut ? null : code,
    rootPid: child.pid ?? null,
    startedAt,
    survivors: survivors.map((entry) => ({
      pid: entry.pid,
      ppid: entry.ppid,
      name: entry.name,
      created: entry.created,
    })),
  };
}

function readAttempt(dataDir) {
  const path = join(dataDir, ATTEMPT_FILE_NAME);

  if (!existsSync(path)) return null;

  return readJsonFile(path);
}

function attemptJournal(dataDir, base) {
  return (installer) => {
    const next = { ...base };
    delete next.installer;

    if (installer !== null) next.installer = installer;
    writeJsonAtomic(join(dataDir, ATTEMPT_FILE_NAME), next);
  };
}

async function verifyInstalledPackage(root, expectedVersion) {
  for (const file of [
    join(root, "dist", "omnyo-app.js"),
    join(root, "host-daemon", "dist", "daemon-bundle.mjs"),
  ])
    if (!existsSync(file))
      throw new InstallError(`The installed Omnyo runtime is missing ${file}.`);

  const manifest = readJsonFile(join(root, "package.json"));

  if (manifest.version !== expectedVersion)
    throw new InstallError(
      `npm installed Omnyo ${manifest.version}, not ${expectedVersion}.`,
    );

  await verifyNativeModules(root);
}

function clearPendingInstall(dataDir) {
  for (const name of [PENDING_INSTALL_FILE_NAME, PENDING_INSTALL_TARBALL_NAME])
    rmSync(join(dataDir, name), { force: true });
}

async function installPendingRuntime(dataDir, service) {
  const recordPath = join(dataDir, PENDING_INSTALL_FILE_NAME);

  if (!existsSync(recordPath)) return;

  let record;

  try {
    record = readJsonFile(recordPath);
  } catch {
    warn("Discarded an unreadable pending Omnyo update");
    clearPendingInstall(dataDir);

    return;
  }

  const tarball = join(dataDir, PENDING_INSTALL_TARBALL_NAME);

  if (
    record?.schema !== 1 ||
    record.tarball !== PENDING_INSTALL_TARBALL_NAME ||
    typeof record.version !== "string" ||
    !ARTIFACT_DIGEST_PATTERN.test(String(record.artifactDigest)) ||
    !existsSync(tarball) ||
    sha256(readFileSync(tarball)) !== record.artifactDigest
  ) {
    warn("Discarded a pending Omnyo update that failed verification");
    clearPendingInstall(dataDir);

    return;
  }

  const attempt = readAttempt(dataDir);

  if (attempt?.installer !== undefined) {
    warn(
      "A previous Omnyo installer is unverified; run --repair-runtime before installing updates",
    );
    clearPendingInstall(dataDir);

    return;
  }

  const base =
    attempt !== null &&
    attempt.version === record.version &&
    attempt.artifactDigest === record.artifactDigest
      ? attempt
      : {
          attemptedAt: record.requestedAt,
          attemptCount: 1,
          protocolVersion: record.protocolVersion,
          version: record.version,
          artifactDigest: record.artifactDigest,
        };

  try {
    step(`Installing Omnyo ${record.version} while the runtime is stopped`);
    await waitForPackageRelease(service.npmPrefix);
    rmSync(join(dataDir, INSTALLED_DIGEST_FILE_NAME), { force: true });

    const result = await installRuntimeArchive({
      dataDir,
      npmPrefix: service.npmPrefix,
      tarball,
      journal: attemptJournal(dataDir, base),
    });

    if (result.survivors.length > 0) {
      warn(
        `The Omnyo installer left ${result.survivors.length} process(es); worker admission stays held until --repair-runtime verifies them`,
      );

      return;
    }

    if (result.code !== 0) {
      warn(
        `npm could not install Omnyo ${record.version}; see machine-service.log`,
      );

      return;
    }

    await verifyInstalledPackage(
      packageRoot(service.npmPrefix),
      record.version,
    );
    writeFileAtomic(
      join(dataDir, INSTALLED_DIGEST_FILE_NAME),
      `${record.artifactDigest}\n`,
    );
    done(`Installed Omnyo ${record.version}`);
  } catch (error) {
    warn(
      `Could not install the pending Omnyo update: ${error instanceof Error ? error.message : String(error)}`,
    );
  } finally {
    clearPendingInstall(dataDir);
  }
}

function spawnDaemon({ args, dataDir, logFile, npmPrefix, root }) {
  const log = openSync(logFile, "a");

  try {
    const child = spawn(
      process.execPath,
      [join(root, "dist", "omnyo-app.js"), "host-daemon", ...args],
      {
        cwd: dataDir,
        env: daemonEnvironment({ dataDir, npmPrefix }),
        stdio: ["ignore", log, log],
        windowsHide: true,
      },
    );

    return child;
  } finally {
    closeSync(log);
  }
}

async function stopProcessTree(pid) {
  await execFileAsync("taskkill", ["/pid", String(pid), "/T", "/F"], {
    windowsHide: true,
  }).catch(() => undefined);
}

function processIsRunning(pid) {
  try {
    process.kill(pid, 0);

    return true;
  } catch {
    return false;
  }
}

async function processCommandLine(pid) {
  try {
    const { stdout } = await execFileAsync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `(Get-CimInstance Win32_Process -Filter "ProcessId = ${pid}").CommandLine`,
      ],
      { windowsHide: true },
    );

    return stdout.trim();
  } catch {
    return "";
  }
}

async function waitForConnection({ hostId, port, serverUrl, subject }) {
  step(`Waiting for ${subject} to connect (up to about 2 minutes)`);

  for (let attempt = 1; attempt <= DAEMON_WAIT_ATTEMPTS; attempt += 1) {
    if (
      await daemonStatusMatches({
        hostId,
        port,
        requireConnected: true,
        serverUrl,
      })
    ) {
      return true;
    }

    if (attempt % WAIT_PROGRESS_EVERY_ATTEMPTS === 0) {
      step(
        `Still waiting for ${subject} (${attempt}/${DAEMON_WAIT_ATTEMPTS} checks)`,
      );
    }

    await delay(1_000);
  }

  return false;
}

export function verifyEnrollment(dataDir, bootstrap) {
  try {
    const auth = readJsonFile(join(dataDir, "auth.json"));
    const config = readJsonFile(join(dataDir, "config.json"));

    if (
      readText(join(dataDir, "host-id")).trim() !== bootstrap.hostId ||
      auth.hostId !== bootstrap.hostId ||
      typeof auth.hostKey !== "string" ||
      !auth.hostKey ||
      normalizeServerUrl(config.serverUrl) !==
        normalizeServerUrl(bootstrap.serverUrl)
    )
      throw new Error("Identity mismatch");
  } catch {
    throw new InstallError("Could not verify the enrolled machine and server.");
  }

  done(`Verified membership on ${bootstrap.serverUrl} as ${bootstrap.hostId}`);
}

function readService(dataDir) {
  let text;

  try {
    text = readFileSync(join(dataDir, SERVICE_FILE_NAME), "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return null;
    throw new InstallError(
      "The existing machine service owner cannot be read.",
    );
  }

  try {
    const service = JSON.parse(text);

    if (
      service !== null &&
      typeof service === "object" &&
      typeof service.hostId === "string" &&
      typeof service.serverUrl === "string" &&
      typeof service.npmPrefix === "string" &&
      Number.isInteger(service.hostDaemonPort) &&
      service.hostDaemonPort > 0 &&
      service.hostDaemonPort <= 65535 &&
      isAbsolute(service.npmPrefix)
    ) {
      return service;
    }
  } catch {}

  throw new InstallError("The existing machine service owner is invalid.");
}

function waitForChildExit(child) {
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code) => resolve(code ?? 1));
  });
}

async function runLauncherOnce(dataDir, service) {
  const pid = Number(readText(join(dataDir, PID_FILE_NAME)).trim());

  if (Number.isInteger(pid) && pid > 1 && processIsRunning(pid)) {
    const commandLine = await processCommandLine(pid);

    if (!matchesLauncher(commandLine, service)) {
      throw new InstallError(
        "The recorded launcher does not belong to this machine service.",
      );
    }

    step("Supervising the existing machine launcher without restarting it");

    const watcher = spawn(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `$ErrorActionPreference='Stop'; try { $p=[Diagnostics.Process]::GetProcessById(${pid}); $null=$p.Handle; $p.WaitForExit(); exit $p.ExitCode } catch { [Console]::Error.WriteLine('Could not monitor the existing Omnyo launcher'); exit 1 }`,
      ],
      { stdio: ["ignore", "ignore", "inherit"], windowsHide: true },
    );

    return waitForChildExit(watcher);
  }

  await installPendingRuntime(dataDir, service);

  if (!(await portIsAvailable(service.hostDaemonPort))) {
    throw new InstallError(
      "The machine port is occupied without a verified launcher owner.",
    );
  }

  const child = spawnDaemon({
    args: [
      "--auto-update",
      "--supervise",
      "--host-daemon-port",
      String(service.hostDaemonPort),
      "--server-url",
      service.serverUrl,
    ],
    dataDir,
    logFile: join(dataDir, "logs", "machine-service.log"),
    npmPrefix: service.npmPrefix,
    root: packageRoot(service.npmPrefix),
  });

  const exit = waitForChildExit(child);

  if (child.pid !== undefined)
    writeFileAtomic(join(dataDir, PID_FILE_NAME), `${child.pid}\n`);

  return exit;
}

export async function superviseLauncher({ launch, install, retry }) {
  let failures = 0;

  for (;;) {
    const started = Date.now();
    const code = await launch();

    if (code === SERVICE_INSTALL_EXIT_CODE) {
      await install();
      continue;
    }

    if (code === 0 || !retry) return code;

    if (Date.now() - started >= CRASH_RETRY_LIMIT * CRASH_RETRY_MS)
      failures = 0;

    if (failures === CRASH_RETRY_LIMIT) return code;
    failures += 1;
    await retry({ attempt: failures, code, delayMs: CRASH_RETRY_MS });
  }
}

async function runDaemon(dataDir, service) {
  mkdirSync(join(dataDir, "logs"), { recursive: true });

  async function retry({ attempt, code, delayMs }) {
    writeFileSync(
      join(dataDir, "logs", "machine-service.log"),
      `${new Date().toISOString()} Launcher exited with code ${code}. Retrying in one minute (${attempt}/${CRASH_RETRY_LIMIT}).\n`,
      { flag: "a" },
    );
    await delay(delayMs);
    await assertInstallationAdmission(
      dataDir,
      join(packageRoot(service.npmPrefix), "dist", "state-admission.mjs"),
      true,
    );
  }

  process.exitCode = await superviseLauncher({
    launch: () => runLauncherOnce(dataDir, service),
    install: () => installPendingRuntime(dataDir, service),
    retry: service.startupOwner?.mode === "boot" ? retry : null,
  });
}

async function readManagementStatus(dataDir, service) {
  let hostKey;

  try {
    const auth = readJsonFile(join(dataDir, "auth.json"));

    if (auth?.hostId !== service.hostId || typeof auth.hostKey !== "string")
      throw new Error("mismatch");
    hostKey = auth.hostKey;
  } catch {
    throw new InstallError("This machine's credentials cannot be read.");
  }

  try {
    const response = await fetch(
      `http://127.0.0.1:${service.hostDaemonPort}/management/v1/status`,
      {
        headers: { authorization: `Bearer ${hostKey}` },
        redirect: "error",
        signal: AbortSignal.timeout(5_000),
      },
    );

    if (!response.ok) {
      await response.body?.cancel();

      return null;
    }

    return await response.json();
  } catch {
    return null;
  }
}

function statusSummary(status) {
  return status === null
    ? null
    : {
        instanceId: status.instanceId ?? null,
        runtimeVersion: status.runtimeVersion ?? null,
        protocolVersion: status.protocolVersion ?? null,
        connected: status.connected ?? null,
        admission: status.admission ?? null,
        update: status.update ?? null,
      };
}

export function readMachineHeaders(dataDir) {
  let config;

  try {
    config = readJsonFile(join(dataDir, "config.json"));
  } catch {
    throw new InstallError("This machine's server settings cannot be read.");
  }

  const headers =
    config?.serverHeaders ??
    (typeof config?.machineCredential === "string"
      ? { "x-omnyo-connect-machine": config.machineCredential }
      : {});

  if (
    typeof headers !== "object" ||
    headers === null ||
    Array.isArray(headers) ||
    !Object.values(headers).every((value) => typeof value === "string")
  )
    throw new InstallError("This machine's server headers are invalid.");

  return headers;
}

function readOpenSshString(blob, offset) {
  if (offset + 4 > blob.length) throw new Error("Malformed public key");
  const end = offset + 4 + blob.readUInt32BE(offset);

  if (end > blob.length) throw new Error("Malformed public key");

  return { value: blob.subarray(offset + 4, end), next: end };
}

function rawArtifactPublicKey(publicKey) {
  const [type, encoded] = publicKey.trim().split(/\s+/u);

  if (type !== "ssh-ed25519" || encoded === undefined)
    throw new Error("Unsupported public key");

  if (!BASE64_PATTERN.test(encoded)) throw new Error("Malformed public key");
  const blob = Buffer.from(encoded, "base64");
  const blobType = readOpenSshString(blob, 0);
  const blobKey = readOpenSshString(blob, blobType.next);

  if (
    blobType.value.toString("utf8") !== "ssh-ed25519" ||
    blobKey.value.length !== 32 ||
    blobKey.next !== blob.length
  )
    throw new Error("Malformed public key");

  return Buffer.from(blobKey.value);
}

export function verifyServerArtifactSignature(
  target,
  keys = HOST_ARTIFACT_SIGNING_PUBLIC_KEYS,
) {
  try {
    const { version, protocolVersion, artifactDigest } = target;
    const signature = target.artifactSignature;
    const keyId = target.artifactSignatureKeyId;

    if (
      typeof version !== "string" ||
      version.length === 0 ||
      /[\r\n]/u.test(version) ||
      !Number.isSafeInteger(protocolVersion) ||
      protocolVersion <= 0 ||
      !ARTIFACT_DIGEST_PATTERN.test(String(artifactDigest)) ||
      typeof keyId !== "string" ||
      !ARTIFACT_KEY_ID_PATTERN.test(keyId) ||
      typeof signature !== "string" ||
      !BASE64_PATTERN.test(signature)
    )
      return false;
    const signatureBytes = Buffer.from(signature, "base64");

    if (signatureBytes.length !== 64) return false;

    const message = Buffer.from(
      `${ARTIFACT_SIGNATURE_MESSAGE_PREFIX}\n${version}\n${protocolVersion}\n${artifactDigest}\n`,
      "utf8",
    );

    return keys.some((key) => {
      let raw;

      try {
        raw = rawArtifactPublicKey(key);
      } catch {
        return false;
      }

      if (sha256(raw).slice(0, 16) !== keyId) return false;

      return verify(
        null,
        message,
        createPublicKey({
          key: Buffer.concat([ED25519_SPKI_PREFIX, raw]),
          format: "der",
          type: "spki",
        }),
        signatureBytes,
      );
    });
  } catch {
    return false;
  }
}

function accessRefused() {
  return new InstallError(
    "The server refused this machine's access to its runtime (HTTP 403).",
  );
}

export async function downloadServerArtifact(
  serverUrl,
  headers,
  signingKeys = HOST_ARTIFACT_SIGNING_PUBLIC_KEYS,
) {
  let target;

  try {
    const response = await fetch(`${serverUrl}/install/version`, {
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    });

    if (response.status === 403) {
      await response.body?.cancel();
      throw accessRefused();
    }

    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    target = await response.json();
  } catch (error) {
    if (error instanceof InstallError) throw error;
    throw new InstallError("Could not read the server's runtime version.", [
      error instanceof Error ? error.message : String(error),
    ]);
  }

  if (
    typeof target?.version !== "string" ||
    !Number.isInteger(target.protocolVersion) ||
    !ARTIFACT_DIGEST_PATTERN.test(String(target.artifactDigest))
  )
    throw new InstallError("The server's runtime version is invalid.");

  if (!verifyServerArtifactSignature(target, signingKeys))
    throw new InstallError(
      "The server's runtime is not signed by the Omnyo release key.",
    );

  step(`Downloading the server's Omnyo ${target.version} runtime`);
  let response;

  try {
    response = await fetch(`${serverUrl}/install/omnyo-app.tgz`, {
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(PACKAGE_DOWNLOAD_TIMEOUT_MS),
    });
  } catch (error) {
    throw new InstallError("Could not download the server's runtime.", [
      error instanceof Error ? error.message : String(error),
    ]);
  }

  if (response.status === 403) {
    await response.body?.cancel();
    throw accessRefused();
  }

  if (!response.ok) {
    await response.body?.cancel();
    throw new InstallError(
      `Could not download the server's runtime (HTTP ${response.status}).`,
    );
  }

  const bytes = Buffer.from(await response.arrayBuffer());
  const digest = sha256(bytes);

  if (
    response.headers.get("x-omnyo-artifact-sha256") !== digest ||
    digest !== target.artifactDigest
  )
    throw new InstallError(
      "The downloaded runtime does not match the server's verified artifact.",
    );

  const directory = mkdtempSync(join(tmpdir(), "omnyo-repair-"));

  try {
    const tarball = join(directory, "omnyo-app.tgz");
    writeFileSync(tarball, bytes);
    const extracted = join(directory, "extracted");
    mkdirSync(extracted);
    await execFileAsync("tar.exe", ["-xzf", tarball, "-C", extracted], {
      timeout: 120_000,
      windowsHide: true,
    });
    const packageDir = join(extracted, "package");
    const helperPath = join(packageDir, "dist", "state-admission.mjs");

    if (!existsSync(helperPath))
      throw new InstallError(
        "The verified runtime archive has no installation admission owner.",
      );

    if (
      readJsonFile(join(packageDir, "package.json")).version !== target.version
    )
      throw new InstallError(
        "The verified runtime archive does not carry the server's version.",
      );

    done(`Downloaded and verified Omnyo ${target.version}`);

    return {
      directory,
      tarball,
      packageDir,
      helperPath,
      version: target.version,
      protocolVersion: target.protocolVersion,
      artifactDigest: digest,
    };
  } catch (error) {
    rmSync(directory, { force: true, recursive: true });
    throw error;
  }
}

function listFiles(root, prefix = "") {
  return readdirSync(join(root, prefix), { withFileTypes: true }).flatMap(
    (entry) => {
      const relative = prefix === "" ? entry.name : join(prefix, entry.name);

      return entry.isDirectory() ? listFiles(root, relative) : [relative];
    },
  );
}

function compareInstalledPackage(packageDir, installedRoot) {
  const files = listFiles(packageDir);

  const mismatched = files.filter((relative) => {
    const installed = join(installedRoot, relative);

    return (
      !existsSync(installed) ||
      sha256(readFileSync(installed)) !==
        sha256(readFileSync(join(packageDir, relative)))
    );
  });

  return { files: files.length, mismatched };
}

function preserveRetiredNpmEntries(npmPrefix, destination) {
  const moved = [];

  for (const [directory, label] of [
    [npmPrefix, "prefix"],
    [join(npmPrefix, "node_modules"), "node_modules"],
  ]) {
    if (!existsSync(directory)) continue;

    for (const name of readdirSync(directory)) {
      if (!NPM_RETIRED_ENTRY_PATTERN.test(name)) continue;
      const target = join(destination, label, name);
      mkdirSync(dirname(target), { recursive: true });
      renameSync(join(directory, name), target);
      moved.push(join(label, name));
    }
  }

  return moved;
}

export function repairedWorkerAdmitsCommands(status, version) {
  return (
    status !== null &&
    status.runtimeVersion === version &&
    status.connected === true &&
    status.admission?.held === false &&
    status.admission.directProbe === false &&
    status.admission.activation === false &&
    status.update?.reason !== "installer_unverified"
  );
}

async function repairRuntime(dataDir, service) {
  const attemptPath = join(dataDir, ATTEMPT_FILE_NAME);

  const attemptBytes = existsSync(attemptPath)
    ? readFileSync(attemptPath)
    : null;

  let attempt = null;

  try {
    attempt = attemptBytes === null ? null : JSON.parse(attemptBytes);
  } catch {
    throw new InstallError("The update attempt journal is unreadable.");
  }

  if (
    attempt?.installer?.treeTermination !== "unverified" ||
    attempt.installer.processPlatform !== "win32" ||
    !Number.isFinite(attempt.attemptedAt)
  )
    throw new InstallError(
      "This machine has no unverified Windows installer to repair.",
    );

  const attemptSha = sha256(attemptBytes);

  step("Checking that the worker is idle");
  const status = await readManagementStatus(dataDir, service);

  if (status === null) {
    if (
      await daemonStatusMatches({
        hostId: service.hostId,
        port: service.hostDaemonPort,
        requireConnected: false,
        serverUrl: service.serverUrl,
      })
    )
      throw new InstallError(
        "The worker is running but did not report its admission status.",
      );
  } else {
    const activity = status.admission?.activity;

    if (status.hostId !== service.hostId)
      throw new InstallError("The running worker belongs to another host.");

    if (
      activity === null ||
      typeof activity !== "object" ||
      Object.values(activity).some((count) => count !== 0)
    )
      throw new InstallError(
        "The worker is still running work; repair it once it is idle.",
        [JSON.stringify(activity)],
      );

    if (status.update?.reason !== "installer_unverified")
      throw new InstallError(
        "The running worker does not report an unverified installer.",
      );
  }

  done("The worker is idle");

  step("Checking that the recorded installer left no processes");
  const startedAt = attempt.attemptedAt - 1_000;
  const before = await processSnapshot();

  const leftovers = installerTreeSurvivors(before, {
    rootPid: attempt.installer.processGroupId ?? -1,
    startedAt,
    markers: [/(?:omnyo|bb)-app-update-\d+\.tgz/iu],
  });

  if (leftovers.length > 0)
    throw new InstallError(
      "Processes from the failed installer may still be running; nothing was changed.",
      leftovers
        .slice(0, 20)
        .map((entry) => `${entry.pid} ${entry.name} (parent ${entry.ppid})`),
    );

  done(
    `No process started since the failed installer lacks a live owner (${before.length} processes checked)`,
  );

  const artifact = await downloadServerArtifact(
    service.serverUrl,
    readMachineHeaders(dataDir),
  );

  try {
    await assertInstallationAdmission(dataDir, artifact.helperPath, true);

    const reconciliation = join(
      dataDir,
      RECONCILIATION_DIR_NAME,
      `${String(attempt.version ?? "unknown").replaceAll(/[^A-Za-z0-9.+-]/gu, "_")}-${attemptSha.slice(0, 16)}`,
    );

    if (existsSync(join(reconciliation, "result.json")))
      throw new InstallError(
        "This installer attempt was already reconciled; its journal changed afterwards.",
      );
    mkdirSync(reconciliation, { recursive: true });
    const originalPath = join(reconciliation, "attempt.original.json");

    if (!existsSync(originalPath)) writeFileSync(originalPath, attemptBytes);
    else if (sha256(readFileSync(originalPath)) !== attemptSha)
      throw new InstallError(
        "The preserved installer journal differs from the current one.",
      );

    const installerCopy = join(dataDir, INSTALLER_FILE_NAME);
    const previousInstaller = join(reconciliation, "installer.previous.mjs");

    if (existsSync(installerCopy) && !existsSync(previousInstaller))
      copyFileSync(installerCopy, previousInstaller);

    writeJsonAtomic(join(reconciliation, "proof-before.json"), {
      schema: 1,
      checkedAt: new Date().toISOString(),
      hostId: service.hostId,
      attemptSHA: attemptSha,
      installer: attempt.installer,
      windowStartedAt: startedAt,
      processesChecked: before.length,
      installerProcesses: 0,
      worker: statusSummary(status),
      target: {
        version: artifact.version,
        protocolVersion: artifact.protocolVersion,
        artifactDigest: artifact.artifactDigest,
      },
    });

    step("Stopping the worker so its runtime files are released");
    await stopService(dataDir, service);
    await waitForPackageRelease(service.npmPrefix);
    done("No process uses the installed runtime");

    const retired = preserveRetiredNpmEntries(
      service.npmPrefix,
      join(reconciliation, "npm-retired"),
    );

    if (retired.length > 0)
      done(`Preserved ${retired.length} entries npm had moved aside`);

    step(`Installing Omnyo ${artifact.version} while the runtime is stopped`);
    rmSync(join(dataDir, INSTALLED_DIGEST_FILE_NAME), { force: true });
    const repairJournal = join(reconciliation, "repair-install.json");

    const install = await installRuntimeArchive({
      dataDir,
      npmPrefix: service.npmPrefix,
      tarball: artifact.tarball,
      journal: (installer) =>
        writeJsonAtomic(repairJournal, {
          schema: 1,
          version: artifact.version,
          installer,
        }),
    });

    if (install.survivors.length > 0)
      throw new InstallError(
        "The repair installer left processes; the worker stays stopped.",
        install.survivors.map((entry) => `${entry.pid} ${entry.name}`),
      );

    if (install.code !== 0)
      throw new InstallError(
        "npm could not install the server's runtime; the worker stays stopped.",
        [`See ${join(dataDir, "logs", "machine-service.log")}`],
      );

    const root = packageRoot(service.npmPrefix);
    await verifyInstalledPackage(root, artifact.version);
    const inventory = compareInstalledPackage(artifact.packageDir, root);

    if (inventory.mismatched.length > 0)
      throw new InstallError(
        "The installed runtime differs from the verified archive; the worker stays stopped.",
        inventory.mismatched.slice(0, 20),
      );

    writeFileAtomic(
      join(dataDir, INSTALLED_DIGEST_FILE_NAME),
      `${artifact.artifactDigest}\n`,
    );
    done(
      `Installed runtime matches all ${inventory.files} files of the verified archive`,
    );

    const reconciledAttempt = {
      attemptedAt: Date.now(),
      attemptCount: 1,
      protocolVersion: artifact.protocolVersion,
      version: artifact.version,
      artifactDigest: artifact.artifactDigest,
    };

    writeJsonAtomic(join(reconciliation, "acknowledgement.json"), {
      schema: 1,
      acknowledgedAt: new Date().toISOString(),
      originalAttemptSHA: attemptSha,
      installerProcessesAbsent: true,
      repairInstallerRootPid: install.rootPid,
      repairInstallerProcessesAbsent: true,
      preservedNpmEntries: retired,
      installedVersion: artifact.version,
      artifactDigest: artifact.artifactDigest,
      installedFilesVerified: inventory.files,
    });
    writeJsonAtomic(attemptPath, reconciledAttempt);

    const installerSource = fileURLToPath(import.meta.url);

    if (
      !existsSync(installerCopy) ||
      realpathSync(installerSource).toLowerCase() !==
        realpathSync(installerCopy).toLowerCase()
    )
      copyFileSync(installerSource, installerCopy);

    step("Starting the worker");
    await startService(dataDir, service);
    const after = await readManagementStatus(dataDir, service);

    const admitted = repairedWorkerAdmitsCommands(after, artifact.version);

    writeJsonAtomic(join(reconciliation, "result.json"), {
      schema: 1,
      completedAt: new Date().toISOString(),
      status: admitted ? "reconciled" : "started-without-admission",
      hostId: service.hostId,
      worker: statusSummary(after),
    });

    if (!admitted)
      throw new InstallError(
        "The worker started but does not report open command admission.",
        [JSON.stringify(statusSummary(after))],
      );

    done(
      `Worker ${service.hostId} runs Omnyo ${artifact.version} with command admission open`,
    );
    detail(`Evidence: ${reconciliation}`);
  } finally {
    rmSync(artifact.directory, { force: true, recursive: true });
  }
}

export function startupMode(previous, preference, reconnect = false) {
  if (
    preference != null &&
    (reconnect || !["boot", "sign-in"].includes(preference))
  )
    throw new InstallError(
      "Only a new enrollment can choose boot or sign-in startup.",
    );

  if (previous?.startupOwner && preference === "sign-in")
    throw new InstallError(
      "This machine already has a scheduled startup owner.",
    );

  if (
    previous?.startupOwner ||
    (reconnect && previous && !previous.startupPending)
  )
    return "preserve";

  return preference ?? "boot";
}

function assertWorkerReady(service, status) {
  if (
    !status ||
    status.hostId !== service.hostId ||
    normalizeServerUrl(status.serverUrl) !==
      normalizeServerUrl(service.serverUrl) ||
    !status.runtimeVersion ||
    !status.instanceId ||
    status.automaticUpdates !== true ||
    !repairedWorkerAdmitsCommands(status, status.runtimeVersion)
  )
    throw new InstallError(
      "Could not verify this machine's connection, automatic updates and command admission.",
    );
}

export function assertMigrationIdle(service, status) {
  assertWorkerReady(service, status);
  const { activity, blockers } = status.admission;

  if (
    !["idle", "current"].includes(status.update?.phase) ||
    !Array.isArray(blockers) ||
    blockers.length ||
    !activity ||
    !["commands", "runtimes", "terminals", "pluginHosts", "interactions"].every(
      (key) => activity[key] === 0,
    ) ||
    Object.values(activity).some((count) => count !== 0)
  )
    throw new InstallError(
      "Startup migration requires an idle worker. Close active Omnyo terminals and wait for work and updates to finish.",
    );
}

export async function activateBootTask(transition, effects) {
  if (transition === "migrate") await effects.checkIdle();
  await effects.register();
  let phase = "registered";

  try {
    if (transition === "migrate") {
      await effects.checkIdle();
      await effects.stopPrevious();
      phase = "stopped";
    }

    await effects.startAndVerify();

    if (transition === "migrate") await effects.retireSignIn();
  } catch (error) {
    await effects.removeTask();

    if (phase === "stopped") await effects.restorePrevious();
    throw error;
  }
}

function serviceArguments(dataDir, hostId) {
  return [
    join(dataDir, INSTALLER_FILE_NAME),
    "--run",
    "--host-id",
    hostId,
    "--data-dir",
    dataDir,
  ];
}

export async function launchSupervisor(dataDir, hostId) {
  const log = openSync(join(dataDir, "logs", "machine-service.log"), "a");

  try {
    const child = spawn(process.execPath, serviceArguments(dataDir, hostId), {
      cwd: dataDir,
      detached: true,
      stdio: ["ignore", log, log],
      windowsHide: true,
    });

    await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("spawn", resolve);
    });
    child.unref();
  } catch (error) {
    throw new InstallError("Could not start the Omnyo host daemon.", [
      `Could not launch the Node.js supervisor (${error.code ?? "unknown error"}).`,
    ]);
  } finally {
    closeSync(log);
  }
}

function serviceCommandLine(dataDir, hostId) {
  if (!/^[a-zA-Z0-9_.-]+$/u.test(hostId) || /["\r\n\0]/u.test(dataDir))
    throw new InstallError("Invalid Windows machine task arguments.");

  return serviceArguments(dataDir, hostId)
    .map((part) => `"${part}"`)
    .join(" ");
}

function parseRegDword(output, valueName) {
  const match = new RegExp(
    String.raw`^\s*${escapeRegExp(valueName)}\s+REG_DWORD\s+0x([0-9a-fA-F]+)\s*$`,
    "mu",
  ).exec(output);

  return match ? Number.parseInt(match[1], 16) : null;
}

export function parseAdminProtectionPolicy(
  enableLuaOutput,
  approvalModeOutput,
) {
  return (
    parseRegDword(enableLuaOutput, "EnableLUA") === 1 &&
    parseRegDword(approvalModeOutput, "TypeOfAdminApprovalMode") === 2
  );
}

async function isAdminProtectionEnabled() {
  const queryValue = (name) =>
    execFileAsync("reg.exe", ["query", POLICY_SYSTEM_KEY, "/v", name], {
      windowsHide: true,
    })
      .then(({ stdout }) => stdout)
      .catch(() => "");

  const [enableLuaOutput, approvalModeOutput] = await Promise.all([
    queryValue("EnableLUA"),
    queryValue("TypeOfAdminApprovalMode"),
  ]);

  return parseAdminProtectionPolicy(enableLuaOutput, approvalModeOutput);
}

export function bootGatePath(
  taskName,
  programFiles = process.env.ProgramW6432 ||
    process.env.ProgramFiles ||
    "C:\\Program Files",
) {
  if (!TASK_NAME_PATTERN.test(taskName))
    throw new InstallError("Invalid Windows machine task name.");

  const base = programFiles.replace(/[\\/]+$/u, "");

  if (!win32.isAbsolute(base) || /["\r\n\0]/u.test(base))
    throw new InstallError("Invalid Windows Program Files directory.");

  return `${base}\\Omnyo\\Workers\\${taskName}\\${GATE_FILE_NAME}`;
}

export function bootGateSource({ sid, nodePath, dataDir, hostId }) {
  if (!REGULAR_WINDOWS_SID_PATTERN.test(sid))
    throw new InstallError(
      "Use a regular Windows account to set up this machine.",
    );

  if (!nodePath || /["\r\n\0]/u.test(nodePath))
    throw new InstallError("Invalid Node.js executable path.");

  const targetArgs = serviceCommandLine(dataDir, hostId);
  const b64 = (value) => Buffer.from(value, "utf8").toString("base64");

  return [
    "using System;",
    "using System.ComponentModel;",
    "using System.IO;",
    "using System.Reflection;",
    "using System.Runtime.InteropServices;",
    "using System.Security.AccessControl;",
    "using System.Security.Principal;",
    "using System.Text;",
    "",
    "internal static class OmnyoSession0Gate",
    "{",
    `    private static readonly string WorkerSid = Decode("${b64(sid)}");`,
    `    private static readonly string TargetExe = Decode("${b64(nodePath)}");`,
    `    private static readonly string TargetArgs = Decode("${b64(targetArgs)}");`,
    `    private static readonly string TargetDir = Decode("${b64(dataDir)}");`,
    "",
    "    private static string Decode(string value)",
    "    {",
    "        return Encoding.UTF8.GetString(Convert.FromBase64String(value));",
    "    }",
    "",
    "    private const uint TOKEN_QUERY = 0x0008;",
    "    private const uint TOKEN_DUPLICATE = 0x0002;",
    "    private const uint TOKEN_ASSIGN_PRIMARY = 0x0001;",
    "    private const uint TOKEN_ADJUST_DEFAULT = 0x0080;",
    "    private const uint TOKEN_ADJUST_SESSIONID = 0x0100;",
    "    private const uint DISABLE_MAX_PRIVILEGE = 0x1;",
    "    private const uint LUA_TOKEN = 0x4;",
    "    private const int TokenGroups = 2;",
    "    private const int TokenPrivileges = 3;",
    "    private const int TokenOwner = 4;",
    "    private const int TokenDefaultDacl = 6;",
    "    private const int TokenSessionId = 12;",
    "    private const int TokenElevation = 20;",
    "    private const int TokenIntegrityLevel = 25;",
    "    private const uint SE_GROUP_ENABLED = 0x00000004;",
    "    private const uint SE_GROUP_INTEGRITY = 0x00000020;",
    "    private const uint SE_GROUP_LOGON_ID = 0xC0000000;",
    "    private const uint DETACHED_PROCESS = 0x00000008;",
    "    private const uint CREATE_SUSPENDED = 0x00000004;",
    "    private const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000;",
    "    private const int JobObjectExtendedLimitInformation = 9;",
    "    private const uint INFINITE = 0xFFFFFFFF;",
    "    private const uint SDDL_REVISION_1 = 1;",
    "    private const int ERROR_INSUFFICIENT_BUFFER = 122;",
    "",
    "    [StructLayout(LayoutKind.Sequential)]",
    "    private struct SID_AND_ATTRIBUTES { public IntPtr Sid; public uint Attributes; }",
    "",
    "    [StructLayout(LayoutKind.Sequential)]",
    "    private struct TOKEN_MANDATORY_LABEL { public SID_AND_ATTRIBUTES Label; }",
    "",
    "    [StructLayout(LayoutKind.Sequential)]",
    "    private struct TOKEN_OWNER { public IntPtr Owner; }",
    "",
    "    [StructLayout(LayoutKind.Sequential)]",
    "    private struct TOKEN_DEFAULT_DACL { public IntPtr DefaultDacl; }",
    "",
    "    [StructLayout(LayoutKind.Sequential)]",
    "    private struct LUID { public uint LowPart; public int HighPart; }",
    "",
    "    [StructLayout(LayoutKind.Sequential)]",
    "    private struct LUID_AND_ATTRIBUTES { public LUID Luid; public uint Attributes; }",
    "",
    "    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]",
    "    private struct STARTUPINFO",
    "    {",
    "        public int cb;",
    "        public string lpReserved;",
    "        public string lpDesktop;",
    "        public string lpTitle;",
    "        public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;",
    "        public short wShowWindow, cbReserved2;",
    "        public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;",
    "    }",
    "",
    "    [StructLayout(LayoutKind.Sequential)]",
    "    private struct PROCESS_INFORMATION",
    "    {",
    "        public IntPtr hProcess, hThread;",
    "        public uint dwProcessId, dwThreadId;",
    "    }",
    "",
    "    [StructLayout(LayoutKind.Sequential)]",
    "    private struct JOBOBJECT_BASIC_LIMIT_INFORMATION",
    "    {",
    "        public long PerProcessUserTimeLimit, PerJobUserTimeLimit;",
    "        public uint LimitFlags;",
    "        public UIntPtr MinimumWorkingSetSize, MaximumWorkingSetSize;",
    "        public uint ActiveProcessLimit;",
    "        public UIntPtr Affinity;",
    "        public uint PriorityClass, SchedulingClass;",
    "    }",
    "",
    "    [StructLayout(LayoutKind.Sequential)]",
    "    private struct IO_COUNTERS",
    "    {",
    "        public ulong ReadOperationCount, WriteOperationCount, OtherOperationCount;",
    "        public ulong ReadTransferCount, WriteTransferCount, OtherTransferCount;",
    "    }",
    "",
    "    [StructLayout(LayoutKind.Sequential)]",
    "    private struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION",
    "    {",
    "        public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;",
    "        public IO_COUNTERS IoInfo;",
    "        public UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemoryUsed, PeakJobMemoryUsed;",
    "    }",
    "",
    '    [DllImport("kernel32.dll")]',
    "    private static extern IntPtr GetCurrentProcess();",
    "",
    '    [DllImport("kernel32.dll", SetLastError = true)]',
    "    private static extern bool CloseHandle(IntPtr handle);",
    "",
    '    [DllImport("kernel32.dll", SetLastError = true)]',
    "    private static extern IntPtr LocalFree(IntPtr mem);",
    "",
    '    [DllImport("kernel32.dll", SetLastError = true)]',
    "    private static extern IntPtr CreateJobObjectW(IntPtr attrs, string name);",
    "",
    '    [DllImport("kernel32.dll", SetLastError = true)]',
    "    private static extern bool SetInformationJobObject(IntPtr job, int infoClass, IntPtr info, uint infoLength);",
    "",
    '    [DllImport("kernel32.dll", SetLastError = true)]',
    "    private static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);",
    "",
    '    [DllImport("kernel32.dll", SetLastError = true)]',
    "    private static extern uint ResumeThread(IntPtr thread);",
    "",
    '    [DllImport("kernel32.dll", SetLastError = true)]',
    "    private static extern bool TerminateProcess(IntPtr process, uint exitCode);",
    "",
    '    [DllImport("kernel32.dll", SetLastError = true)]',
    "    private static extern uint WaitForSingleObject(IntPtr handle, uint millis);",
    "",
    '    [DllImport("kernel32.dll", SetLastError = true)]',
    "    private static extern bool GetExitCodeProcess(IntPtr process, out uint exitCode);",
    "",
    '    [DllImport("advapi32.dll", SetLastError = true)]',
    "    private static extern bool OpenProcessToken(IntPtr process, uint desiredAccess, out IntPtr token);",
    "",
    '    [DllImport("advapi32.dll", SetLastError = true)]',
    "    private static extern bool GetTokenInformation(IntPtr token, int infoClass, IntPtr info, uint length, out uint returnLength);",
    "",
    '    [DllImport("advapi32.dll", SetLastError = true)]',
    "    private static extern bool SetTokenInformation(IntPtr token, int infoClass, IntPtr info, uint length);",
    "",
    '    [DllImport("advapi32.dll", SetLastError = true)]',
    "    private static extern bool CreateRestrictedToken(",
    "        IntPtr existingToken, uint flags,",
    "        uint disableSidCount, IntPtr sidsToDisable,",
    "        uint deletePrivilegeCount, IntPtr privilegesToDelete,",
    "        uint restrictedSidCount, IntPtr sidsToRestrict,",
    "        out IntPtr newToken);",
    "",
    '    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]',
    "    private static extern bool ConvertStringSidToSidW(string stringSid, out IntPtr sid);",
    "",
    '    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]',
    "    private static extern bool ConvertSidToStringSidW(IntPtr sid, out IntPtr stringSid);",
    "",
    '    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]',
    "    private static extern bool ConvertStringSecurityDescriptorToSecurityDescriptorW(",
    "        string stringSd, uint revision, out IntPtr sd, out uint sdSize);",
    "",
    '    [DllImport("advapi32.dll", SetLastError = true)]',
    "    private static extern bool GetSecurityDescriptorDacl(",
    "        IntPtr sd, out bool daclPresent, out IntPtr dacl, out bool daclDefaulted);",
    "",
    '    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]',
    "    private static extern bool LookupPrivilegeNameW(",
    "        string systemName, ref LUID luid, StringBuilder name, ref uint cchName);",
    "",
    '    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]',
    "    private static extern bool CreateProcessAsUserW(",
    "        IntPtr token, string applicationName, StringBuilder commandLine,",
    "        IntPtr processAttributes, IntPtr threadAttributes, bool inheritHandles,",
    "        uint creationFlags, IntPtr environment, string currentDirectory,",
    "        ref STARTUPINFO startupInfo, out PROCESS_INFORMATION processInfo);",
    "",
    '    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]',
    "    private static extern bool CreateProcessW(",
    "        string applicationName, StringBuilder commandLine,",
    "        IntPtr processAttributes, IntPtr threadAttributes, bool inheritHandles,",
    "        uint creationFlags, IntPtr environment, string currentDirectory,",
    "        ref STARTUPINFO startupInfo, out PROCESS_INFORMATION processInfo);",
    "",
    "    private static IntPtr QueryTokenBuffer(IntPtr token, int infoClass)",
    "    {",
    "        uint needed;",
    "        GetTokenInformation(token, infoClass, IntPtr.Zero, 0, out needed);",
    "        int err = Marshal.GetLastWin32Error();",
    "        if (err != ERROR_INSUFFICIENT_BUFFER || needed == 0)",
    "            throw new Win32Exception(err);",
    "        IntPtr buffer = Marshal.AllocHGlobal((int)needed);",
    "        if (!GetTokenInformation(token, infoClass, buffer, needed, out needed))",
    "        {",
    "            int err2 = Marshal.GetLastWin32Error();",
    "            Marshal.FreeHGlobal(buffer);",
    "            throw new Win32Exception(err2);",
    "        }",
    "        return buffer;",
    "    }",
    "",
    "    private static string SidToString(IntPtr sid)",
    "    {",
    "        IntPtr ptr;",
    "        if (!ConvertSidToStringSidW(sid, out ptr))",
    "            throw new Win32Exception(Marshal.GetLastWin32Error());",
    "        try { return Marshal.PtrToStringUni(ptr); }",
    "        finally { LocalFree(ptr); }",
    "    }",
    "",
    "    private static string FindLogonSid(IntPtr token)",
    "    {",
    "        IntPtr buf = QueryTokenBuffer(token, TokenGroups);",
    "        try",
    "        {",
    "            int count = Marshal.ReadInt32(buf);",
    "            IntPtr cursor = IntPtr.Add(buf, IntPtr.Size);",
    "            int stride = Marshal.SizeOf(typeof(SID_AND_ATTRIBUTES));",
    "            for (int i = 0; i < count; i++)",
    "            {",
    "                SID_AND_ATTRIBUTES entry = (SID_AND_ATTRIBUTES)Marshal.PtrToStructure(",
    "                    IntPtr.Add(cursor, i * stride), typeof(SID_AND_ATTRIBUTES));",
    "                if ((entry.Attributes & SE_GROUP_LOGON_ID) == SE_GROUP_LOGON_ID)",
    "                    return SidToString(entry.Sid);",
    "            }",
    "            return null;",
    "        }",
    "        finally { Marshal.FreeHGlobal(buf); }",
    "    }",
    "",
    "    private static IntPtr BuildReducedToken(IntPtr sourceToken)",
    "    {",
    "        IntPtr baSid = IntPtr.Zero, localAdminSid = IntPtr.Zero, mediumSid = IntPtr.Zero, userSid = IntPtr.Zero;",
    "        IntPtr sd = IntPtr.Zero, denyBuf = IntPtr.Zero, reduced = IntPtr.Zero;",
    "        try",
    "        {",
    '            if (!ConvertStringSidToSidW("S-1-5-32-544", out baSid) ||',
    '                !ConvertStringSidToSidW("S-1-5-114", out localAdminSid) ||',
    '                !ConvertStringSidToSidW("S-1-16-8192", out mediumSid) ||',
    "                !ConvertStringSidToSidW(WorkerSid, out userSid))",
    "                throw new Win32Exception(Marshal.GetLastWin32Error());",
    "",
    "            int entrySize = Marshal.SizeOf(typeof(SID_AND_ATTRIBUTES));",
    "            denyBuf = Marshal.AllocHGlobal(entrySize * 2);",
    "            Marshal.StructureToPtr(new SID_AND_ATTRIBUTES { Sid = baSid, Attributes = 0 }, denyBuf, false);",
    "            Marshal.StructureToPtr(new SID_AND_ATTRIBUTES { Sid = localAdminSid, Attributes = 0 }, IntPtr.Add(denyBuf, entrySize), false);",
    "",
    "            if (!CreateRestrictedToken(sourceToken, DISABLE_MAX_PRIVILEGE | LUA_TOKEN, 2, denyBuf, 0, IntPtr.Zero, 0, IntPtr.Zero, out reduced))",
    "                throw new Win32Exception(Marshal.GetLastWin32Error());",
    "",
    "            IntPtr labelBuf = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(TOKEN_MANDATORY_LABEL)));",
    "            try",
    "            {",
    "                Marshal.StructureToPtr(new TOKEN_MANDATORY_LABEL { Label = new SID_AND_ATTRIBUTES { Sid = mediumSid, Attributes = SE_GROUP_INTEGRITY } }, labelBuf, false);",
    "                if (!SetTokenInformation(reduced, TokenIntegrityLevel, labelBuf, (uint)Marshal.SizeOf(typeof(TOKEN_MANDATORY_LABEL))))",
    "                    throw new Win32Exception(Marshal.GetLastWin32Error());",
    "            }",
    "            finally { Marshal.FreeHGlobal(labelBuf); }",
    "",
    "            IntPtr ownerBuf = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(TOKEN_OWNER)));",
    "            try",
    "            {",
    "                Marshal.StructureToPtr(new TOKEN_OWNER { Owner = userSid }, ownerBuf, false);",
    "                if (!SetTokenInformation(reduced, TokenOwner, ownerBuf, (uint)Marshal.SizeOf(typeof(TOKEN_OWNER))))",
    "                    throw new Win32Exception(Marshal.GetLastWin32Error());",
    "            }",
    "            finally { Marshal.FreeHGlobal(ownerBuf); }",
    "",
    "            string logonSid = FindLogonSid(reduced);",
    '            string daclSddl = "D:(A;;GA;;;" + WorkerSid + ")(A;;GA;;;SY)" +',
    '                (string.IsNullOrEmpty(logonSid) ? "" : "(A;;GXGR;;;" + logonSid + ")");',
    "            uint sdSize;",
    "            if (!ConvertStringSecurityDescriptorToSecurityDescriptorW(daclSddl, SDDL_REVISION_1, out sd, out sdSize))",
    "                throw new Win32Exception(Marshal.GetLastWin32Error());",
    "            bool present, defaulted;",
    "            IntPtr daclPtr;",
    "            if (!GetSecurityDescriptorDacl(sd, out present, out daclPtr, out defaulted) || !present || daclPtr == IntPtr.Zero)",
    '                throw new InvalidOperationException("Failed to build default DACL.");',
    "",
    "            IntPtr daclBuf = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(TOKEN_DEFAULT_DACL)));",
    "            try",
    "            {",
    "                Marshal.StructureToPtr(new TOKEN_DEFAULT_DACL { DefaultDacl = daclPtr }, daclBuf, false);",
    "                if (!SetTokenInformation(reduced, TokenDefaultDacl, daclBuf, (uint)Marshal.SizeOf(typeof(TOKEN_DEFAULT_DACL))))",
    "                    throw new Win32Exception(Marshal.GetLastWin32Error());",
    "            }",
    "            finally { Marshal.FreeHGlobal(daclBuf); }",
    "",
    "            IntPtr result = reduced;",
    "            reduced = IntPtr.Zero;",
    "            return result;",
    "        }",
    "        finally",
    "        {",
    "            if (reduced != IntPtr.Zero) CloseHandle(reduced);",
    "            if (denyBuf != IntPtr.Zero) Marshal.FreeHGlobal(denyBuf);",
    "            if (sd != IntPtr.Zero) LocalFree(sd);",
    "            if (baSid != IntPtr.Zero) LocalFree(baSid);",
    "            if (localAdminSid != IntPtr.Zero) LocalFree(localAdminSid);",
    "            if (mediumSid != IntPtr.Zero) LocalFree(mediumSid);",
    "            if (userSid != IntPtr.Zero) LocalFree(userSid);",
    "        }",
    "    }",
    "",
    "    private static void VerifyReducedToken(IntPtr token, bool requireSession0)",
    "    {",
    "        uint ret;",
    "        IntPtr sessionBuf = Marshal.AllocHGlobal(4);",
    "        try",
    "        {",
    "            if (!GetTokenInformation(token, TokenSessionId, sessionBuf, 4, out ret))",
    "                throw new Win32Exception(Marshal.GetLastWin32Error());",
    "            if (requireSession0 && Marshal.ReadInt32(sessionBuf) != 0)",
    '                throw new InvalidOperationException("Token is not in Session 0.");',
    "        }",
    "        finally { Marshal.FreeHGlobal(sessionBuf); }",
    "",
    "        IntPtr elevBuf = Marshal.AllocHGlobal(4);",
    "        try",
    "        {",
    "            if (!GetTokenInformation(token, TokenElevation, elevBuf, 4, out ret))",
    "                throw new Win32Exception(Marshal.GetLastWin32Error());",
    "            if (Marshal.ReadInt32(elevBuf) != 0)",
    '                throw new InvalidOperationException("Token is still elevated.");',
    "        }",
    "        finally { Marshal.FreeHGlobal(elevBuf); }",
    "",
    "        IntPtr ilBuf = QueryTokenBuffer(token, TokenIntegrityLevel);",
    "        try",
    "        {",
    "            TOKEN_MANDATORY_LABEL label = (TOKEN_MANDATORY_LABEL)Marshal.PtrToStructure(ilBuf, typeof(TOKEN_MANDATORY_LABEL));",
    "            string ilSid = SidToString(label.Label.Sid);",
    '            if (ilSid != "S-1-16-8192")',
    '                throw new InvalidOperationException("Unexpected integrity level: " + ilSid);',
    "        }",
    "        finally { Marshal.FreeHGlobal(ilBuf); }",
    "",
    "        IntPtr grpBuf = QueryTokenBuffer(token, TokenGroups);",
    "        try",
    "        {",
    "            int count = Marshal.ReadInt32(grpBuf);",
    "            IntPtr cursor = IntPtr.Add(grpBuf, IntPtr.Size);",
    "            int stride = Marshal.SizeOf(typeof(SID_AND_ATTRIBUTES));",
    "            for (int i = 0; i < count; i++)",
    "            {",
    "                SID_AND_ATTRIBUTES entry = (SID_AND_ATTRIBUTES)Marshal.PtrToStructure(",
    "                    IntPtr.Add(cursor, i * stride), typeof(SID_AND_ATTRIBUTES));",
    "                string gsid = SidToString(entry.Sid);",
    '                if ((gsid == "S-1-5-32-544" || gsid == "S-1-5-114") && (entry.Attributes & SE_GROUP_ENABLED) != 0)',
    '                    throw new InvalidOperationException("Admin group still enabled: " + gsid);',
    "            }",
    "        }",
    "        finally { Marshal.FreeHGlobal(grpBuf); }",
    "",
    "        IntPtr privBuf = QueryTokenBuffer(token, TokenPrivileges);",
    "        try",
    "        {",
    "            int count = Marshal.ReadInt32(privBuf);",
    "            IntPtr cursor = IntPtr.Add(privBuf, 4);",
    "            int stride = Marshal.SizeOf(typeof(LUID_AND_ATTRIBUTES));",
    "            for (int i = 0; i < count; i++)",
    "            {",
    "                LUID_AND_ATTRIBUTES entry = (LUID_AND_ATTRIBUTES)Marshal.PtrToStructure(",
    "                    IntPtr.Add(cursor, i * stride), typeof(LUID_AND_ATTRIBUTES));",
    "                uint len = 128;",
    "                var sb = new StringBuilder((int)len);",
    "                if (!LookupPrivilegeNameW(null, ref entry.Luid, sb, ref len))",
    "                    throw new Win32Exception(Marshal.GetLastWin32Error());",
    '                if (!string.Equals(sb.ToString(), "SeChangeNotifyPrivilege", StringComparison.OrdinalIgnoreCase))',
    '                    throw new InvalidOperationException("Unexpected privilege remaining: " + sb.ToString());',
    "            }",
    "        }",
    "        finally { Marshal.FreeHGlobal(privBuf); }",
    "",
    "        IntPtr daclBuf = QueryTokenBuffer(token, TokenDefaultDacl);",
    "        try",
    "        {",
    "            TOKEN_DEFAULT_DACL td = (TOKEN_DEFAULT_DACL)Marshal.PtrToStructure(daclBuf, typeof(TOKEN_DEFAULT_DACL));",
    "            if (td.DefaultDacl == IntPtr.Zero)",
    '                throw new InvalidOperationException("Missing TokenDefaultDacl.");',
    "            byte[] rawAcl = new byte[(ushort)Marshal.ReadInt16(td.DefaultDacl, 2)];",
    "            Marshal.Copy(td.DefaultDacl, rawAcl, 0, rawAcl.Length);",
    "            RawAcl acl = new RawAcl(rawAcl, 0);",
    "            bool hasWorkerFull = false;",
    "            foreach (GenericAce ace in acl)",
    "            {",
    "                CommonAce cace = ace as CommonAce;",
    "                if (cace != null && cace.AceType == AceType.AccessAllowed &&",
    "                    cace.SecurityIdentifier.Value == WorkerSid &&",
    "                    ((uint)cace.AccessMask & 0x10000000u) != 0)",
    "                    hasWorkerFull = true;",
    "            }",
    "            if (!hasWorkerFull)",
    '                throw new InvalidOperationException("TokenDefaultDacl lacks worker user full access.");',
    "        }",
    "        finally { Marshal.FreeHGlobal(daclBuf); }",
    "    }",
    "",
    "    private static int RunInJob(IntPtr token, string exe, string args, string dir, bool useAsUser, Action onResumed)",
    "    {",
    "        IntPtr job = CreateJobObjectW(IntPtr.Zero, null);",
    "        if (job == IntPtr.Zero) return 79;",
    "        try",
    "        {",
    "            var ext = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();",
    "            ext.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;",
    "            int extSize = Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION));",
    "            IntPtr extBuf = Marshal.AllocHGlobal(extSize);",
    "            try",
    "            {",
    "                Marshal.StructureToPtr(ext, extBuf, false);",
    "                if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, extBuf, (uint)extSize))",
    "                    return 80;",
    "            }",
    "            finally { Marshal.FreeHGlobal(extBuf); }",
    "",
    "            var si = new STARTUPINFO();",
    "            si.cb = Marshal.SizeOf(typeof(STARTUPINFO));",
    '            si.lpDesktop = "";',
    '            var cmd = new StringBuilder(string.IsNullOrEmpty(args) ? "\\"" + exe + "\\"" : "\\"" + exe + "\\" " + args);',
    "            PROCESS_INFORMATION pi;",
    "            bool started = useAsUser",
    "                ? CreateProcessAsUserW(token, exe, cmd, IntPtr.Zero, IntPtr.Zero, false, DETACHED_PROCESS | CREATE_SUSPENDED, IntPtr.Zero, dir, ref si, out pi)",
    "                : CreateProcessW(exe, cmd, IntPtr.Zero, IntPtr.Zero, false, DETACHED_PROCESS | CREATE_SUSPENDED, IntPtr.Zero, dir, ref si, out pi);",
    "            if (!started) return Marshal.GetLastWin32Error();",
    "",
    "            try",
    "            {",
    "                if (!AssignProcessToJobObject(job, pi.hProcess)) { TerminateProcess(pi.hProcess, 81); return 81; }",
    "                if (ResumeThread(pi.hThread) == 0xFFFFFFFF) { TerminateProcess(pi.hProcess, 82); return 82; }",
    "                CloseHandle(pi.hThread); pi.hThread = IntPtr.Zero;",
    "                if (onResumed != null) onResumed();",
    "                WaitForSingleObject(pi.hProcess, INFINITE);",
    "                uint exitCode;",
    "                if (!GetExitCodeProcess(pi.hProcess, out exitCode)) return 83;",
    "                return unchecked((int)exitCode);",
    "            }",
    "            finally",
    "            {",
    "                if (pi.hThread != IntPtr.Zero) CloseHandle(pi.hThread);",
    "                if (pi.hProcess != IntPtr.Zero) CloseHandle(pi.hProcess);",
    "            }",
    "        }",
    "        finally { CloseHandle(job); }",
    "    }",
    "",
    "    public static int Main(string[] args)",
    "    {",
    "        try",
    "        {",
    "            var identity = WindowsIdentity.GetCurrent();",
    "            if (!string.Equals(identity.User.Value, WorkerSid, StringComparison.OrdinalIgnoreCase))",
    `                return ${UNSAFE_SESSION_EXIT_CODE};`,
    "",
    '            bool selfTest = args.Length == 1 && args[0] == "--self-test";',
    '            bool attest = args.Length == 1 && args[0] == "--attest";',
    '            bool limited = args.Length == 1 && args[0] == "--limited";',
    "            if (!selfTest && !attest && !limited && args.Length != 0)",
    "                return 2;",
    "",
    "            IntPtr token;",
    "            uint access = (attest || limited)",
    "                ? TOKEN_QUERY",
    "                : (TOKEN_QUERY | TOKEN_DUPLICATE | TOKEN_ASSIGN_PRIMARY | TOKEN_ADJUST_DEFAULT | TOKEN_ADJUST_SESSIONID);",
    "            if (!OpenProcessToken(GetCurrentProcess(), access, out token))",
    "                return 78;",
    "",
    "            try",
    "            {",
    "                if (attest)",
    "                {",
    "                    VerifyReducedToken(token, true);",
    `                    Console.WriteLine("${GATE_ATTEST_MARKER}");`,
    "                    return 0;",
    "                }",
    "",
    "                if (limited)",
    "                {",
    "                    VerifyReducedToken(token, true);",
    "                    CloseHandle(token); token = IntPtr.Zero;",
    "                    return RunInJob(IntPtr.Zero, TargetExe, TargetArgs, TargetDir, false, null);",
    "                }",
    "",
    "                IntPtr reduced = BuildReducedToken(token);",
    "                try",
    "                {",
    "                    VerifyReducedToken(reduced, !selfTest);",
    "                    if (selfTest)",
    "                    {",
    `                        Console.WriteLine("${GATE_SELF_TEST_MARKER}");`,
    "                        return 0;",
    "                    }",
    "",
    "                    string selfExe = Assembly.GetExecutingAssembly().Location;",
    "                    if (string.IsNullOrEmpty(selfExe) || !File.Exists(selfExe))",
    "                        return 85;",
    "",
    '                    return RunInJob(reduced, selfExe, "--limited", Path.GetDirectoryName(selfExe), true, () =>',
    "                    {",
    "                        if (reduced != IntPtr.Zero) { CloseHandle(reduced); reduced = IntPtr.Zero; }",
    "                        if (token != IntPtr.Zero) { CloseHandle(token); token = IntPtr.Zero; }",
    "                    });",
    "                }",
    "                finally { if (reduced != IntPtr.Zero) CloseHandle(reduced); }",
    "            }",
    "            finally { if (token != IntPtr.Zero) CloseHandle(token); }",
    "        }",
    "        catch (InvalidOperationException ex)",
    "        {",
    "            Console.Error.WriteLine(ex.Message);",
    `            return ${UNSAFE_SESSION_EXIT_CODE};`,
    "        }",
    "        catch (Exception ex)",
    "        {",
    '            Console.Error.WriteLine(ex.GetType().Name + ": " + ex.Message);',
    "            return 84;",
    "        }",
    "    }",
    "}",
    "",
  ].join("\n");
}

export function bootOwner(dataDir, gate = null) {
  return {
    version: 1,
    mode: "boot",
    nodePath: process.execPath,
    taskPath: "\\",
    taskName: `Omnyo-Worker-${sha256(dataDir.toLowerCase()).slice(0, 24)}`,
    ...(gate ? { gatePath: gate.path, gateSha256: gate.sha256 } : {}),
  };
}

export function bootTaskXml(dataDir, hostId, sid, options = {}) {
  if (!REGULAR_WINDOWS_SID_PATTERN.test(sid))
    throw new InstallError(
      "Use a regular Windows account to set up this machine.",
    );

  const xml = (value) =>
    value
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;");

  const gatePath = options.gatePath ?? null;

  if (gatePath !== null) {
    if (!win32.isAbsolute(gatePath) || /["\r\n\0]/u.test(gatePath))
      throw new InstallError("Invalid Windows startup gate path.");

    serviceCommandLine(dataDir, hostId);
  }

  const action =
    gatePath !== null
      ? `<Command>${xml(gatePath)}</Command><WorkingDirectory>${xml(win32.dirname(gatePath))}</WorkingDirectory>`
      : `<Command>${xml(process.execPath)}</Command><Arguments>${xml(serviceCommandLine(dataDir, hostId))}</Arguments><WorkingDirectory>${xml(dataDir)}</WorkingDirectory>`;

  return `<Task version="1.3" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <Triggers><BootTrigger><Enabled>true</Enabled></BootTrigger></Triggers>
  <Principals><Principal id="Worker"><UserId>${sid}</UserId><LogonType>S4U</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <StartWhenAvailable>true</StartWhenAvailable>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <RestartOnFailure><Interval>PT1M</Interval><Count>999</Count></RestartOnFailure>
  </Settings>
  <Actions Context="Worker"><Exec>${action}</Exec></Actions>
</Task>`;
}

const windowsIdentity = `
$identity=[Security.Principal.WindowsIdentity]::GetCurrent()
$sid=$identity.User.Value
$admin=([Security.Principal.WindowsPrincipal]::new($identity)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
`;

async function workerSid(requireBackground = false) {
  const { stdout } = await execFileAsync(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      windowsIdentity +
        `
if($admin -or (${requireBackground ? "$true" : "$false"} -and [Diagnostics.Process]::GetCurrentProcess().SessionId -ne 0)){exit ${UNSAFE_SESSION_EXIT_CODE}}
[Console]::Write($sid)`,
    ],
    { windowsHide: true },
  ).catch((error) => {
    if (error.code !== UNSAFE_SESSION_EXIT_CODE)
      throw new InstallError("Could not verify the Windows worker account.");
    throw new UnsafeSessionError(
      requireBackground
        ? "The worker requires a limited Windows background session."
        : "Run Omnyo setup from regular, non-administrator PowerShell.",
    );
  });

  return stdout.trim();
}

export function bootRegistrationScript(dataDir, hostId, sid, options = {}) {
  const adminProtection = options.adminProtection === true;
  const name = bootOwner(dataDir).taskName;

  const gatePath = adminProtection
    ? (options.gatePath ?? bootGatePath(name))
    : null;

  const task = bootTaskXml(dataDir, hostId, sid, gatePath ? { gatePath } : {});

  const launcher = join(dataDir, INSTALLER_FILE_NAME);

  if (
    !existsSync(launcher) ||
    !readFileSync(launcher).equals(readFileSync(fileURLToPath(import.meta.url)))
  )
    throw new InstallError(
      "The installed Windows launcher is missing or differs from setup. Reconnect this machine to refresh it before enabling boot startup.",
    );

  if (!adminProtection) {
    return `
$ErrorActionPreference='Stop'
${windowsIdentity}
if(!$admin -or $sid -ne '${sid}'){exit 2}
$tasks=[Activator]::CreateInstance([Type]::GetTypeFromProgID('Schedule.Service'))
$tasks.Connect()
$xml=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(task).toString("base64")}'))
try {
  $null=$tasks.GetFolder('\\').RegisterTask('${name}',$xml,2,$sid,$null,2,"D:P(A;;FA;;;SY)(A;;FA;;;BA)(A;;FA;;;$sid)")
} catch {
  exit ($_.Exception.GetBaseException().HResult)
}
exit 0`;
  }

  const gateSourcePath = options.gateSourcePath;
  const gateSourceSha256 = options.gateSourceSha256;

  if (
    typeof gateSourcePath !== "string" ||
    gateSourcePath.length === 0 ||
    /[\r\n\0]/u.test(gateSourcePath) ||
    typeof gateSourceSha256 !== "string" ||
    !ARTIFACT_DIGEST_PATTERN.test(gateSourceSha256)
  )
    throw new InstallError("Missing verified Windows startup gate source.");

  const b64 = (value) => Buffer.from(value, "utf8").toString("base64");

  return `
$ErrorActionPreference='Stop'
Set-StrictMode -Version Latest
${windowsIdentity}
$workerSid='${sid}'
$policyKey='HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\System'
$lua=[Microsoft.Win32.Registry]::GetValue($policyKey,'EnableLUA',0)
$mode=[Microsoft.Win32.Registry]::GetValue($policyKey,'TypeOfAdminApprovalMode',0)
if(!$admin -or $lua -ne 1 -or $mode -ne 2 -or ![Environment]::UserInteractive -or [Diagnostics.Process]::GetCurrentProcess().SessionId -eq 0){exit 2}
if($sid -ne $workerSid -and $identity.Name -inotlike "$($env:COMPUTERNAME)\\ADMIN_*"){exit 2}
$owner=[Security.Principal.SecurityIdentifier]::new($workerSid).Translate([Security.Principal.NTAccount]).Value
$name='${name}'
$tasks=[Activator]::CreateInstance([Type]::GetTypeFromProgID('Schedule.Service'))
$tasks.Connect()
$root=$tasks.GetFolder('\\')
if(@($root.GetTasks(1) | Where-Object {$_.Name -eq $name}).Count -ne 0){exit 241}
$pf=[Environment]::GetFolderPath('ProgramFiles')
if(!$pf -or ([IO.File]::GetAttributes($pf) -band [IO.FileAttributes]::ReparsePoint)){exit 92}
$omnyoRoot=Join-Path $pf 'Omnyo'
$workersRoot=Join-Path $omnyoRoot 'Workers'
$gateDir=Join-Path $workersRoot $name
$gateExe=Join-Path $gateDir '${GATE_FILE_NAME}'
$expectedGate=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64(gatePath)}'))
if($gateExe -ine $expectedGate){exit 92}
$sourcePath=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64(gateSourcePath)}'))
$sourceBytes=[IO.File]::ReadAllBytes($sourcePath)
$sha=[Security.Cryptography.SHA256]::Create()
try {
  $digest=[BitConverter]::ToString($sha.ComputeHash($sourceBytes)).Replace('-','').ToLowerInvariant()
  if($digest -cne '${gateSourceSha256}'){exit 91}
} finally { $sha.Dispose() }
$fw=if([Environment]::Is64BitOperatingSystem){'Framework64'}else{'Framework'}
$csc=Join-Path ([Environment]::GetFolderPath('Windows')) "Microsoft.NET\\$fw\\v4.0.30319\\csc.exe"
if(![IO.File]::Exists($csc) -or ([IO.File]::GetAttributes($csc) -band [IO.FileAttributes]::ReparsePoint)){exit 97}
$createdGate=$false
$registered=$false
$localCredential=$null
try {
  foreach($dir in @($omnyoRoot,$workersRoot,$gateDir)){
    if([IO.Directory]::Exists($dir)){
      if([IO.File]::GetAttributes($dir) -band [IO.FileAttributes]::ReparsePoint){exit 93}
    } else {
      $null=[IO.Directory]::CreateDirectory($dir)
      if($dir -eq $gateDir){$createdGate=$true}
    }
  }
  $aces="(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;0x1200a9;;;$workerSid)"
  $sddl="O:BAD:P$aces"
  $part=[Security.AccessControl.AccessControlSections]'Owner,Access'
  $acl=New-Object Security.AccessControl.DirectorySecurity
  $acl.SetSecurityDescriptorSddlForm($sddl,$part)
  [IO.Directory]::SetAccessControl($gateDir,$acl)
  $got=[IO.Directory]::GetAccessControl($gateDir)
  $rules=@($got.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]))
  $expected=@("S-1-5-18|2032127","S-1-5-32-544|2032127","$workerSid|1179817") | Sort-Object
  $actual=@($rules | Where-Object { !$_.IsInherited -and $_.AccessControlType -eq 'Allow' -and $_.InheritanceFlags -eq 'ContainerInherit, ObjectInherit' -and $_.PropagationFlags -eq 'None' } | ForEach-Object { "$($_.IdentityReference.Value)|$([int]$_.FileSystemRights)" }) | Sort-Object
  if($got.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne 'S-1-5-32-544' -or !$got.AreAccessRulesProtected -or $rules.Count -ne 3 -or ($actual -join ',') -ne ($expected -join ',')){exit 94}
  $cs=Join-Path $gateDir 'OmnyoWorkerGate.cs'
  foreach($f in @($cs,$gateExe)){
    if([IO.File]::Exists($f)){
      if([IO.File]::GetAttributes($f) -band [IO.FileAttributes]::ReparsePoint){exit 95}
      [IO.File]::Delete($f)
    }
  }
  [IO.File]::WriteAllBytes($cs,$sourceBytes)
  & $csc /nologo /optimize+ /target:exe /platform:anycpu "/out:$gateExe" $cs | Out-Null
  $cscExit=$LASTEXITCODE
  if([IO.File]::Exists($cs)){[IO.File]::Delete($cs)}
  if($cscExit -ne 0 -or ![IO.File]::Exists($gateExe)){exit 98}
  if([IO.File]::GetAttributes($gateExe) -band [IO.FileAttributes]::ReparsePoint){exit 95}
  $xml=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64(task)}'))
  try {
    $localCredential=$Host.UI.PromptForCredential('Omnyo - Windows Task Scheduler',"Register the limited Omnyo boot task once. Enter the Windows password for $owner to verify S4U logon (not saved).",$owner,'',[Management.Automation.PSCredentialTypes]::Generic,[Management.Automation.PSCredentialUIOptions]::ReadOnlyUserName)
  } catch { exit 248 }
  if($null -eq $localCredential -or $localCredential.Password.Length -eq 0){exit 247}
  $entered=$localCredential.UserName
  $leaf=$owner.Split('\\')[-1]
  if($entered -in @($leaf,".\\$leaf","\\$leaf")){$entered=$owner}
  if($entered -ine $owner){exit 245}
  if([Security.Principal.NTAccount]::new($entered).Translate([Security.Principal.SecurityIdentifier]).Value -ne $workerSid){exit 246}
  $null=$root.RegisterTask($name,$xml,18,$owner,$localCredential.GetNetworkCredential().Password,2,"D:P(A;;FA;;;SY)(A;;FA;;;BA)(A;;GRGXSD;;;$workerSid)")
  $registered=$true
  exit 0
} catch {
  exit ($_.Exception.GetBaseException().HResult)
} finally {
  if($null -ne $localCredential){$localCredential.Password.Dispose()}
  $localCredential=$null
  if(!$registered -and $createdGate -and [IO.Directory]::Exists($gateDir)){
    try { [IO.Directory]::Delete($gateDir,$true) } catch {}
  }
}`;
}

async function verifyBootGate(startupOwner, { attest = false } = {}) {
  const gatePath = startupOwner.gatePath;

  if (
    !existsSync(gatePath) ||
    realpathSync(gatePath).toLowerCase() !== gatePath.toLowerCase() ||
    sha256(readFileSync(gatePath)) !== startupOwner.gateSha256
  )
    throw new InstallError("The protected Windows startup program differs.");

  if (!attest) return;

  try {
    const { stdout } = await execFileAsync(gatePath, ["--attest"], {
      windowsHide: true,
      timeout: 10_000,
    });

    if (stdout.trim() !== GATE_ATTEST_MARKER)
      throw new Error("Unexpected attestation output");
  } catch {
    throw new UnsafeSessionError(
      "Windows Session 0 reduced token could not be verified.",
    );
  }
}

async function registerBootTask(dataDir, service, options = {}) {
  const adminProtection = options.adminProtection === true;
  const sid = await workerSid();
  let stageDir = null;
  let registration;

  const gatePath = adminProtection
    ? (options.gatePath ?? bootGatePath(bootOwner(dataDir).taskName))
    : null;

  try {
    if (adminProtection) {
      stageDir = mkdtempSync(join(dataDir, ".gate-build-"));
      const gateSourcePath = join(stageDir, "OmnyoWorkerGate.cs");

      const gateSource = bootGateSource({
        sid,
        nodePath: process.execPath,
        dataDir,
        hostId: service.hostId,
      });

      const gateSourceBytes = Buffer.from(gateSource, "utf8");
      writeFileSync(gateSourcePath, gateSourceBytes);
      registration = bootRegistrationScript(dataDir, service.hostId, sid, {
        adminProtection: true,
        gatePath,
        gateSourcePath,
        gateSourceSha256: sha256(gateSourceBytes),
      });
      step(
        "Approve Windows Administrator Protection once, then enter your Windows password once in the local credential dialog (verified for S4U and not saved).",
      );
    } else {
      registration = bootRegistrationScript(dataDir, service.hostId, sid);
      step(
        "Approve Windows Task Scheduler setup once for this account. The worker runs with limited permissions.",
      );
    }

    const encodedRegistration = Buffer.from(registration, "utf16le").toString(
      "base64",
    );

    const runAsArgs = adminProtection
      ? `-NoProfile -STA -EncodedCommand ${encodedRegistration}`
      : `-NoProfile -NonInteractive -EncodedCommand ${encodedRegistration}`;

    const windowStyle = adminProtection ? "-WindowStyle Normal " : "";

    await execFileAsync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `$ErrorActionPreference='Stop'; try { $p=Start-Process -FilePath "$PSHOME\\powershell.exe" -Verb RunAs ${windowStyle}-WorkingDirectory ([Environment]::SystemDirectory) -Wait -PassThru -ArgumentList '${runAsArgs}' } catch { $cause=$_.Exception.GetBaseException(); if($cause.NativeErrorCode -eq 1223){exit 1223}; exit ($cause.HResult) }; exit $p.ExitCode`,
      ],
      { windowsHide: true },
    );

    if (!adminProtection) return null;

    const unregisterFailedTask = async () => {
      const taskName = bootOwner(dataDir).taskName;
      await execFileAsync(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          "Unregister-ScheduledTask -TaskName $env:MACHINE_SERVICE_TASK_NAME -TaskPath '\\' -Confirm:$false -ErrorAction SilentlyContinue",
        ],
        {
          windowsHide: true,
          env: { ...process.env, MACHINE_SERVICE_TASK_NAME: taskName },
        },
      ).catch(() => undefined);
    };

    try {
      if (
        !existsSync(gatePath) ||
        realpathSync(gatePath).toLowerCase() !== gatePath.toLowerCase()
      )
        throw new InstallError(
          "Windows did not install the protected Session 0 startup gate.",
        );

      const { stdout } = await execFileAsync(gatePath, ["--self-test"], {
        windowsHide: true,
        timeout: 10_000,
      }).catch(() => {
        throw new InstallError(
          "The protected Session 0 startup gate failed its reduced-token self-test.",
        );
      });

      if (stdout.trim() !== GATE_SELF_TEST_MARKER)
        throw new InstallError(
          "The protected Session 0 startup gate failed its reduced-token self-test.",
        );

      return {
        path: gatePath,
        sha256: sha256(readFileSync(gatePath)),
      };
    } catch (error) {
      await unregisterFailedTask();
      throw error;
    }
  } catch (error) {
    if (error instanceof InstallError) throw error;

    const reasons = {
      91: "The Windows startup gate source failed digest verification.",
      92: "Windows Program Files path verification failed for the startup gate.",
      93: "Refused to install the startup gate through a Windows reparse point.",
      94: "Could not lock permissions on the Windows startup gate directory.",
      95: "Refused to overwrite a Windows reparse point for the startup gate.",
      97: "Could not find the built-in .NET Framework compiler (csc.exe) needed for Administrator Protection boot setup.",
      98: "Could not compile the Windows Session 0 startup gate.",
      241: "A scheduled task with this machine's name already exists. Nothing changed.",
      245: "Windows returned a different account in the credential dialog. No task was registered.",
      246: "The account entered in the credential dialog did not match this Windows user.",
      247: "Windows credential prompt was cancelled. No boot task was registered.",
      248: "Windows credential dialog was unavailable. Re-run from interactive PowerShell.",
    };

    if (Object.hasOwn(reasons, error.code))
      throw new InstallError(reasons[error.code]);

    if (error.code >>> 0 === 0x8007052e)
      throw new InstallError(
        "Windows declined the account password for S4U task registration (0x8007052e). Verify the local Windows password or use --startup-mode sign-in.",
      );

    if (error.code === 1223)
      throw new InstallError(
        "Windows administrator approval was cancelled. No boot task was registered.",
      );

    const result = Number.isInteger(error.code)
      ? `0x${(error.code >>> 0).toString(16).padStart(8, "0")}`
      : "unavailable";

    throw new InstallError(
      error.code === 2
        ? adminProtection
          ? "Approve setup with this Windows account's Administrator Protection prompt."
          : "Approve setup with the same Windows account."
        : `Windows did not register the Omnyo boot task (result ${result}). Check account policy and existing tasks.`,
    );
  } finally {
    if (stageDir !== null) rmSync(stageDir, { force: true, recursive: true });
  }
}

async function controlScheduledService(
  dataDir,
  service,
  action,
  nextHostId = service.hostId,
) {
  const startupOwner = service.startupOwner;

  if (
    startupOwner !== undefined &&
    (startupOwner === null ||
      startupOwner.version !== 1 ||
      typeof startupOwner.taskName !== "string" ||
      typeof startupOwner.taskPath !== "string" ||
      typeof startupOwner.nodePath !== "string" ||
      realpathSync(startupOwner.nodePath).toLowerCase() !==
        realpathSync(process.execPath).toLowerCase())
  )
    throw new InstallError(
      "Use the verified existing Windows startup owner and Node runtime.",
    );

  const boot = startupOwner?.mode === "boot";

  const gated =
    startupOwner?.gatePath !== undefined ||
    startupOwner?.gateSha256 !== undefined;

  if (
    boot &&
    (startupOwner.taskName !== bootOwner(dataDir).taskName ||
      startupOwner.taskPath !== "\\")
  )
    throw new InstallError(
      "The boot task does not belong to this machine profile.",
    );

  if (
    gated &&
    (!boot ||
      typeof startupOwner.gatePath !== "string" ||
      typeof startupOwner.gateSha256 !== "string" ||
      !ARTIFACT_DIGEST_PATTERN.test(startupOwner.gateSha256) ||
      !win32.isAbsolute(startupOwner.gatePath) ||
      startupOwner.gatePath.toLowerCase() !==
        bootGatePath(startupOwner.taskName).toLowerCase())
  )
    throw new InstallError(
      "Use the verified existing Windows startup owner and Node runtime.",
    );

  if (gated) {
    if (action === "rebind")
      throw new InstallError(
        "A protected Windows boot worker cannot be rebound to another host ID without removing the previous task first.",
      );

    if (action !== "remove") await verifyBootGate(startupOwner);
  }

  const script = [
    "$ErrorActionPreference='Stop'",
    "$candidates=if($env:MACHINE_SERVICE_TASK_NAME){@(Get-ScheduledTask -TaskName $env:MACHINE_SERVICE_TASK_NAME -TaskPath $env:MACHINE_SERVICE_TASK_PATH)}else{@(Get-ScheduledTask)}",
    "$tasks=@($candidates | Where-Object { @($_.Actions).Count -eq 1 -and $_.Actions[0].Execute -eq $env:MACHINE_SERVICE_NODE -and [string]$_.Actions[0].Arguments -eq [string]$env:MACHINE_SERVICE_ARGUMENTS })",
    "if($env:MACHINE_SERVICE_TASK_NAME -and $tasks.Count -ne 1){throw 'The verified Windows startup owner changed'}",
    "if($tasks.Count -gt 1){throw 'Conflicting machine service startup tasks'}",
    "if($tasks.Count -eq 0){[Console]::Write('false');exit 0}",
    "$task=$tasks[0]",
    ...(boot
      ? [
          "$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value",
          "$user=$task.Principal.UserId",
          "if($user -notlike 'S-1-*'){$user=([Security.Principal.NTAccount]::new($user)).Translate([Security.Principal.SecurityIdentifier]).Value}",
          "if($user -ne $sid -or $task.Principal.RunLevel -ne 'Limited' -or $task.Principal.LogonType -ne 'S4U' -or $task.Actions[0].WorkingDirectory -ne $env:MACHINE_SERVICE_DIR){throw 'Unexpected Windows worker identity or working directory'}",
          "$settings=$task.Settings",
          "if(@($task.Triggers).Count -ne 1 -or $task.Triggers[0].CimClass.CimClassName -ne 'MSFT_TaskBootTrigger' -or !$task.Triggers[0].Enabled -or !$settings.StartWhenAvailable -or $settings.ExecutionTimeLimit -ne 'PT0S' -or $settings.RestartCount -ne 999 -or $settings.RestartInterval -ne 'PT1M' -or $settings.MultipleInstances -ne 'IgnoreNew' -or $settings.DisallowStartIfOnBatteries -or $settings.StopIfGoingOnBatteries){throw 'Windows boot or recovery settings changed'}",
          "if($env:MACHINE_SERVICE_ACTION -eq 'verify' -and $task.State -ne 'Running'){throw 'Windows boot task is not running'}",
          "if($env:MACHINE_SERVICE_ACTION -eq 'diagnose'){" +
            "$info=Get-ScheduledTaskInfo -InputObject $task; " +
            "$time=$info.LastRunTime.ToUniversalTime().ToString('s',[Globalization.CultureInfo]::InvariantCulture); " +
            "[Console]::Write(('{0}|{1}|{2}Z' -f $task.State,$info.LastTaskResult,$time)); exit 0}",
        ]
      : []),
    "if($env:MACHINE_SERVICE_ACTION -eq 'rebind'){$task.Actions[0].Arguments=$env:MACHINE_SERVICE_NEXT_ARGUMENTS; Set-ScheduledTask -TaskName $task.TaskName -TaskPath $task.TaskPath -Action $task.Actions | Out-Null}",
    "if($env:MACHINE_SERVICE_ACTION -eq 'start'){if($task.State -eq 'Disabled'){Enable-ScheduledTask -TaskName $task.TaskName -TaskPath $task.TaskPath | Out-Null}; if($task.State -ne 'Running'){Start-ScheduledTask -TaskName $task.TaskName -TaskPath $task.TaskPath}}",
    "if($env:MACHINE_SERVICE_ACTION -eq 'stop'){if(!$env:MACHINE_SERVICE_GATED){Disable-ScheduledTask -TaskName $task.TaskName -TaskPath $task.TaskPath | Out-Null; Stop-ScheduledTask -TaskName $task.TaskName -TaskPath $task.TaskPath} elseif($task.State -eq 'Running'){Stop-ScheduledTask -TaskName $task.TaskName -TaskPath $task.TaskPath}}",
    "if($env:MACHINE_SERVICE_ACTION -eq 'remove'){Unregister-ScheduledTask -TaskName $task.TaskName -TaskPath $task.TaskPath -Confirm:$false}",
    "[Console]::Write('true')",
  ].join("; ");

  const { stdout } = await execFileAsync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", script],
    {
      windowsHide: true,
      ...(action === "diagnose" ? { timeout: 5_000 } : {}),
      env: {
        ...process.env,
        MACHINE_SERVICE_NODE: gated ? startupOwner.gatePath : process.execPath,
        MACHINE_SERVICE_DIR: gated
          ? win32.dirname(startupOwner.gatePath)
          : dataDir,
        MACHINE_SERVICE_ARGUMENTS: gated
          ? ""
          : serviceCommandLine(dataDir, service.hostId),
        MACHINE_SERVICE_NEXT_ARGUMENTS: serviceCommandLine(dataDir, nextHostId),
        MACHINE_SERVICE_ACTION: action,
        MACHINE_SERVICE_GATED: gated ? "1" : "",
        MACHINE_SERVICE_TASK_NAME: startupOwner?.taskName ?? "",
        MACHINE_SERVICE_TASK_PATH: startupOwner?.taskPath ?? "",
      },
    },
  );

  if (action === "diagnose") return describeTaskTimeout(stdout);

  if (stdout.trim() !== "true" && stdout.trim() !== "false") {
    throw new InstallError("Windows returned an invalid startup task result.");
  }

  return stdout.trim() === "true";
}

export async function readBootTaskStatus(dataDir, service) {
  if (service.startupOwner?.mode !== "boot") return null;

  return controlScheduledService(dataDir, service, "diagnose").catch(
    () => null,
  );
}

export function describeTaskTimeout(stdout) {
  const result =
    /^(Ready|Running|Queued|Disabled)\|(\d{1,10})\|(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ)$/.exec(
      stdout.trim(),
    );

  if (
    !result ||
    Number(result[2]) > 0xffffffff ||
    !Number.isFinite(Date.parse(result[3])) ||
    new Date(result[3]).toISOString().replace(".000Z", "Z") !== result[3]
  )
    return null;
  const [, state, code, time] = result;

  if (state === "Running" || state === "Queued")
    return `Windows task state at timeout was ${state}.`;

  const numericCode = Number(code);

  const reason =
    numericCode === UNSAFE_SESSION_EXIT_CODE
      ? " The installer returns 77 for an elevated worker or a session other than Session 0."
      : numericCode === DLL_INIT_FAILED_EXIT_CODE
        ? " Exit 3221225794 (0xC0000142) indicates a Session 0 process initialization failure, commonly caused by a restricted token whose TokenDefaultDacl lacks the worker account."
        : "";

  return `Windows task state at timeout was ${state}. Last recorded result ${code} for the run at ${time}.${reason}`;
}

async function checkBootWorker(dataDir, service) {
  await controlScheduledService(dataDir, service, "verify");
  const pid = Number(readText(join(dataDir, PID_FILE_NAME)).trim());

  if (!Number.isSafeInteger(pid) || pid <= 1)
    throw new InstallError("The scheduled launcher has no verified process.");

  const gateCheck = service.startupOwner?.gatePath
    ? `$grandparent=Get-CimInstance Win32_Process -Filter "ProcessId = $($parent.ParentProcessId)"
if(!$grandparent -or $grandparent.SessionId -ne 0 -or $grandparent.ExecutablePath -ine $env:MACHINE_SERVICE_GATE -or !$grandparent.CommandLine.TrimEnd().EndsWith('--limited')){exit 1}`
    : "";

  const { stdout } = await execFileAsync(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `
$ErrorActionPreference='Stop'
$child=Get-CimInstance Win32_Process -Filter "ProcessId = ${pid}"
$parent=Get-CimInstance Win32_Process -Filter "ProcessId = $($child.ParentProcessId)"
if($child.SessionId -ne 0 -or $parent.SessionId -ne 0 -or $parent.ExecutablePath -ine $env:MACHINE_SERVICE_NODE -or !$parent.CommandLine.EndsWith($env:MACHINE_SERVICE_ARGUMENTS) -or !$child.CommandLine.Contains($env:MACHINE_SERVICE_ENTRY)){exit 1}
${gateCheck}
[Console]::Write('ok')`,
    ],
    {
      windowsHide: true,
      env: {
        ...process.env,
        MACHINE_SERVICE_NODE: process.execPath,
        MACHINE_SERVICE_GATE: service.startupOwner?.gatePath ?? "",
        MACHINE_SERVICE_ENTRY: join(
          packageRoot(service.npmPrefix),
          "dist",
          "omnyo-app.js",
        ),
        MACHINE_SERVICE_ARGUMENTS: serviceCommandLine(dataDir, service.hostId),
      },
    },
  );

  if (stdout.trim() !== "ok")
    throw new InstallError("Could not verify the Session 0 launcher.");
  assertWorkerReady(service, await readManagementStatus(dataDir, service));
  done(
    "Verified boot startup, Session 0, connection, command admission and automatic updates",
  );
}

async function startService(dataDir, service) {
  const status = {
    hostId: service.hostId,
    port: service.hostDaemonPort,
    serverUrl: service.serverUrl,
  };

  if (await controlScheduledService(dataDir, service, "start")) {
    if (
      !(await waitForConnection({
        ...status,
        subject: "the scheduled host daemon",
      }))
    ) {
      const details = [];

      if (service.startupOwner?.mode === "boot") {
        const observed = await readBootTaskStatus(dataDir, service);

        details.push(observed ?? "Windows startup task status unavailable.");
      }

      throw new InstallError(
        "The scheduled host daemon did not connect before timeout.",
        details,
      );
    }

    if (service.startupOwner?.mode === "boot")
      await checkBootWorker(dataDir, service);
    done("Scheduled host daemon connected");

    return;
  }

  if (await daemonStatusMatches({ ...status, requireConnected: false })) {
    done("The host daemon is already running");

    return;
  }

  rmSync(join(dataDir, PID_FILE_NAME), { force: true });

  await launchSupervisor(dataDir, service.hostId);

  if (!(await waitForConnection({ ...status, subject: "the host daemon" }))) {
    throw new InstallError(
      `The Omnyo host daemon did not connect to ${service.serverUrl}.`,
      [`See ${join(dataDir, "logs", "machine-service.log")}`],
    );
  }

  done("Host daemon connected");
}

function matchesLauncher(commandLine, service) {
  const entry = join(packageRoot(service.npmPrefix), "dist", "omnyo-app.js");

  return (
    commandLine
      .replaceAll("/", "\\")
      .toLowerCase()
      .includes(entry.toLowerCase()) &&
    commandLine.includes("host-daemon") &&
    new RegExp(
      String.raw`(?:^|\s)(?:"--host-daemon-port"|--host-daemon-port)\s+(?:"${service.hostDaemonPort}"|${service.hostDaemonPort})(?=\s|$)`,
      "u",
    ).test(commandLine)
  );
}

async function stopService(dataDir, service, beforeMigrationStop) {
  const pid = Number(readText(join(dataDir, PID_FILE_NAME)).trim());
  const running = Number.isInteger(pid) && pid > 1 && processIsRunning(pid);

  if (running) {
    const commandLine = await processCommandLine(pid);

    if (!matchesLauncher(commandLine, service)) {
      throw new InstallError(
        `Process ${pid} recorded in ${join(dataDir, PID_FILE_NAME)} is not this machine's host daemon.`,
      );
    }

    if (beforeMigrationStop) await beforeMigrationStop();
    else await controlScheduledService(dataDir, service, "stop");

    if (processIsRunning(pid)) await stopProcessTree(pid);
  } else {
    if (beforeMigrationStop)
      throw new InstallError("The previous launcher exited during migration.");
    await controlScheduledService(dataDir, service, "stop");
  }

  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (
      !(await daemonStatusMatches({
        hostId: service.hostId,
        port: service.hostDaemonPort,
        requireConnected: false,
        serverUrl: service.serverUrl,
      }))
    ) {
      rmSync(join(dataDir, PID_FILE_NAME), { force: true });
      done("Stopped the host daemon");

      return;
    }

    await delay(500);
  }

  throw new InstallError(
    "An Omnyo host daemon that this installer did not start is still running on this machine's port.",
    [
      `Stop the process listening on port ${service.hostDaemonPort}, then run this command again.`,
    ],
  );
}

async function registerSignIn(dataDir, service) {
  await execFileAsync(
    "reg.exe",
    [
      "add",
      RUN_KEY,
      "/v",
      serviceName(service.serverUrl, service.hostId),
      "/t",
      "REG_SZ",
      "/d",
      startupCommand({
        dataDir,
        hostId: service.hostId,
        nodePath: process.execPath,
      }),
      "/f",
    ],
    { windowsHide: true },
  );
}

async function unregisterStartup(dataDir, service) {
  await controlScheduledService(dataDir, service, "remove");
  await removeSignInEntry(service);
}

async function removeSignInEntry(service, required = false) {
  await execFileAsync(
    "reg.exe",
    [
      "delete",
      RUN_KEY,
      "/v",
      serviceName(service.serverUrl, service.hostId),
      "/f",
    ],
    { windowsHide: true },
  ).catch((error) => {
    if (required) throw error;
  });
}

async function verifySignInEntry(dataDir, service) {
  const name = serviceName(service.serverUrl, service.hostId);

  const command = startupCommand({
    dataDir,
    hostId: service.hostId,
    nodePath: process.execPath,
  });

  const { stdout } = await execFileAsync(
    "reg.exe",
    ["query", RUN_KEY, "/v", name],
    { windowsHide: true },
  );

  if (!stdout.trimEnd().endsWith(`REG_SZ    ${command}`))
    throw new InstallError(
      "This machine's sign-in command or Node runtime changed.",
    );
}

async function enableUnattended(dataDir, service, transition) {
  if (service.startupOwner?.mode === "boot") {
    await checkBootWorker(dataDir, service);

    return;
  }

  if (await controlScheduledService(dataDir, service, "exists"))
    throw new InstallError(
      "A scheduled task already owns this worker. Leave that task in place and verify its startup settings.",
    );
  const adminProtection = await isAdminProtectionEnabled();
  const baseOwner = bootOwner(dataDir);
  const gatePath = adminProtection ? bootGatePath(baseOwner.taskName) : null;
  let next = { ...service, startupOwner: baseOwner };
  delete next.startupPending;
  const serviceFile = join(dataDir, SERVICE_FILE_NAME);
  let instance;

  const checkIdle = async () => {
    await verifySignInEntry(dataDir, service);
    const current = await readManagementStatus(dataDir, service);
    assertMigrationIdle(service, current);

    if (instance && current.instanceId !== instance)
      throw new InstallError("The running worker changed during setup.");
    instance = current.instanceId;
  };

  await activateBootTask(transition, {
    checkIdle,
    async register() {
      const gate = await registerBootTask(dataDir, service, {
        adminProtection,
        gatePath,
      });

      if (gate !== null) {
        next = { ...service, startupOwner: bootOwner(dataDir, gate) };
        delete next.startupPending;
      }
    },
    async stopPrevious() {
      await controlScheduledService(dataDir, next, "exists");
      await stopService(dataDir, service, checkIdle);
    },
    async startAndVerify() {
      writeJsonAtomic(serviceFile, next);
      await startService(dataDir, next);
    },
    async retireSignIn() {
      await verifySignInEntry(dataDir, service);
      await removeSignInEntry(service, true);
    },
    async removeTask() {
      await controlScheduledService(dataDir, next, "stop");
      await controlScheduledService(dataDir, next, "remove");

      if (
        readService(dataDir)?.startupOwner?.taskName ===
        next.startupOwner.taskName
      )
        writeJsonAtomic(serviceFile, service);
    },
    restorePrevious: () => startService(dataDir, service),
  });
}

function findInstallation(hostId, requestedDataDir) {
  const candidates =
    requestedDataDir !== null
      ? [requestedDataDir]
      : (() => {
          return [".omnyo-machines", LEGACY_WORKER_ROOT_V1].flatMap((root) => {
            const machinesDir = join(homedir(), root);

            if (!existsSync(machinesDir)) return [];

            return readdirSync(machinesDir).map((name) =>
              join(machinesDir, name),
            );
          });
        })();

  const installations = [];

  for (const dataDir of candidates) {
    const service = readService(dataDir);

    if (service !== null && service.hostId === hostId) {
      installations.push({ dataDir, service });
    }
  }

  if (installations.length === 1) return installations[0];

  if (installations.length > 1) {
    throw new InstallError(
      "Several profiles claim this machine. Pass --data-dir to choose one.",
    );
  }

  throw new InstallError(
    `Machine ${hostId} is not installed on this computer.`,
  );
}

export function legacyProfileRemoval(dataDir, hostId) {
  if (!dataDir.split(/[\\/]/u).includes(LEGACY_WORKER_ROOT_V1)) return null;

  return removalCommand(join(dataDir, INSTALLER_FILE_NAME), hostId);
}

function removalCommand(installer, hostId) {
  return `& ${quotePowerShell(process.execPath)} ${quotePowerShell(installer)} --uninstall --host-id ${hostId}`;
}

async function assertInstallationAdmission(dataDir, helperPath, forStart) {
  const admission = await import(pathToFileURL(helperPath).href);

  if (forStart) await admission.assertInstallationStateForStart(dataDir);
  else await admission.assertInstallationState(dataDir);
}

async function runLifecycle(options) {
  const { dataDir, service } = findInstallation(
    options.hostId,
    options.dataDir,
  );

  const removal = legacyProfileRemoval(dataDir, options.hostId);

  if (removal !== null) {
    throw new InstallError(
      "An older installer owns this profile. Remove it with that installer's own copy, then enroll this machine again.",
      [removal],
    );
  }

  if (options.action === "repair-runtime") {
    await repairRuntime(dataDir, service);

    return;
  }

  if (options.action === "run" && service.startupOwner?.mode === "boot") {
    await workerSid(true);

    if (service.startupOwner.gatePath)
      await verifyBootGate(service.startupOwner, { attest: true });
  }

  await assertInstallationAdmission(
    dataDir,
    join(packageRoot(service.npmPrefix), "dist", "state-admission.mjs"),
    true,
  );

  if (
    service.startupPending &&
    (options.action === "run" || options.action === "start")
  )
    throw new InstallError(
      "Boot setup is incomplete. Run --enable-unattended for this machine.",
    );

  if (options.action === "run") {
    await runDaemon(dataDir, service);

    return;
  }

  if (
    options.action === "enable-unattended" ||
    options.action === "check-startup"
  ) {
    verifyEnrollment(dataDir, service);
    const root = realpathSync(dataDir);

    if (options.action === "enable-unattended") {
      await enableUnattended(
        root,
        service,
        service.startupPending ? "new" : "migrate",
      );
    } else if (service.startupOwner?.mode === "boot") {
      await checkBootWorker(root, service);
    } else {
      await verifySignInEntry(root, service);
      const status = await readManagementStatus(root, service);
      assertWorkerReady(service, status);
      done("Verified sign-in startup, connection and automatic updates");
      detail(
        `Worker activity ${JSON.stringify(status.admission.activity)}. Update phase ${status.update?.phase}.`,
      );
    }

    return;
  }

  if (options.action === "start") {
    await startService(dataDir, service);

    return;
  }

  await stopService(dataDir, service);

  if (options.action === "uninstall") {
    await unregisterStartup(dataDir, service);
    rmSync(dataDir, {
      force: true,
      maxRetries: 20,
      recursive: true,
      retryDelay: 250,
    });
    done(`Removed machine ${options.hostId} from this computer`);
  }
}

export function enrollmentService(dataDir, bootstrap) {
  const existingHostId = installedHostId(dataDir);

  if (bootstrap.reconnect && existingHostId !== bootstrap.hostId) {
    throw new InstallError(
      `Machine ${bootstrap.hostId} is not installed in ${dataDir} on this computer.`,
      [
        `Run this command on the computer where machine ${bootstrap.hostId} runs.`,
      ],
    );
  }

  const previousService = readService(dataDir);

  if (
    previousService !== null &&
    (previousService.hostId !== (existingHostId || bootstrap.hostId) ||
      normalizeServerUrl(previousService.serverUrl) !==
        normalizeServerUrl(bootstrap.serverUrl))
  )
    throw new InstallError(
      "The existing machine service belongs to another host or server route.",
    );

  if (existingHostId && existingHostId !== bootstrap.hostId) {
    let previousUrl;

    try {
      previousUrl = normalizeServerUrl(
        readJsonFile(join(dataDir, "config.json")).serverUrl,
      );
    } catch {
      throw new InstallError("Cannot verify the existing machine server.");
    }

    if (previousUrl !== normalizeServerUrl(bootstrap.serverUrl))
      throw new InstallError("The existing machine belongs to another server.");
  }

  return previousService;
}

async function runInstall(options) {
  const rawBootstrap = process.env[options.bootstrapEnv];
  delete process.env[options.bootstrapEnv];

  if (rawBootstrap === undefined) {
    throw new InstallError(`${options.bootstrapEnv} is not set.`);
  }

  const bootstrap = parseBootstrap(rawBootstrap);
  process.stdout.write("\n  Omnyo machine setup\n\n");
  step(
    `Setting up this machine as ${bootstrap.hostId} for ${bootstrap.serverUrl}`,
  );

  const [major, minor] = process.versions.node.split(".").map(Number);

  if (major < 22 || (major === 22 && minor < 19)) {
    throw new InstallError(
      `Node.js ${process.versions.node} is too old; omnyo-app requires Node.js 22.19 or newer (22.19, 24, and 26 are tested).`,
    );
  }

  const configuredDataDir = process.env.OMNYO_DATA_DIR?.trim();

  const dataDir =
    configuredDataDir !== undefined && configuredDataDir.length > 0
      ? configuredDataDir
      : (bootstrap.dataDir ??
        join(
          homedir(),
          ".omnyo-machines",
          serverHostSlug(bootstrap.serverUrl),
        ));

  if (!isAbsolute(dataDir)) {
    throw new InstallError("OMNYO_DATA_DIR must be an absolute path.");
  }

  const legacyDataDir = join(
    homedir(),
    LEGACY_WORKER_ROOT_V1,
    serverHostSlug(bootstrap.serverUrl),
  );

  const canonicalDefault = join(
    homedir(),
    ".omnyo-machines",
    serverHostSlug(bootstrap.serverUrl),
  );

  if (
    dataDir === canonicalDefault &&
    existsSync(legacyDataDir) &&
    readdirSync(legacyDataDir).length > 0
  ) {
    throw new InstallError(
      `An old worker profile still exists at ${legacyDataDir}. Remove it, then enroll this machine again.`,
      [legacyProfileRemoval(legacyDataDir, "<machine-id>")],
    );
  }

  const previousService = enrollmentService(dataDir, bootstrap);
  await workerSid();

  const mode = startupMode(
    previousService,
    options.startupMode,
    bootstrap.reconnect,
  );

  const preparedPackage = await preparePackage({
    bootstrap,
    dataDir,
    npmPrefix: join(dataDir, "npm"),
  });

  try {
    await assertInstallationAdmission(
      dataDir,
      preparedPackage.helperPath,
      false,
    );
    mkdirSync(join(dataDir, "logs"), { recursive: true });
    rmSync(join(dataDir, "machine-suspended"), { force: true });
    const canonicalDataDir = realpathSync(dataDir);
    const npmPrefix = join(canonicalDataDir, "npm");
    const root = packageRoot(npmPrefix);

    if (previousService === null && mode === "sign-in") {
      startupCommand({
        dataDir: canonicalDataDir,
        hostId: bootstrap.hostId,
        nodePath: process.execPath,
      });
    } else if (previousService !== null) {
      step("Stopping the host daemon before updating it");
      await stopService(canonicalDataDir, previousService);
    }

    const port = await chooseHostDaemonPort({
      dataDir: canonicalDataDir,
      hostId: bootstrap.hostId,
      requested: options.hostDaemonPort,
      serverUrl: bootstrap.serverUrl,
    });

    if (preparedPackage.packageFile !== null) {
      step("Installing the server's omnyo-app build");
      await installPackage({
        dataDir: canonicalDataDir,
        npmPrefix,
        source: preparedPackage.packageFile,
      });
      writeFileAtomic(
        join(canonicalDataDir, "host-artifact.sha256"),
        preparedPackage.expectedDigest + "\n",
      );
      done("Installed the server's omnyo-app build");
    }

    if (!existsSync(join(root, "dist", "omnyo-app.js"))) {
      throw new InstallError(
        `npm installed omnyo-app, but did not create the expected package at ${root}.`,
      );
    }

    await verifyNativeModules(root);

    const enrollCode = await runInherited(
      process.execPath,
      [
        join(root, "dist", "omnyo.js"),
        "machine",
        "enroll",
        "--bootstrap-env",
        "OMNYO_ENROLLMENT",
      ],
      {
        env: {
          ...daemonEnvironment({ dataDir: canonicalDataDir, npmPrefix }),
          OMNYO_ENROLLMENT: rawBootstrap,
        },
      },
    );

    if (enrollCode !== 0) {
      throw new InstallError("Could not enroll this machine with the server.");
    }

    verifyEnrollment(canonicalDataDir, bootstrap);

    if (previousService && previousService.hostId !== bootstrap.hostId) {
      await controlScheduledService(
        canonicalDataDir,
        previousService,
        "rebind",
        bootstrap.hostId,
      );
      await removeSignInEntry(previousService);
    }

    const service = {
      ...(mode === "boot" && !previousService?.startupOwner
        ? { startupPending: true }
        : {}),
      ...(previousService?.startupOwner
        ? { startupOwner: previousService.startupOwner }
        : {}),
      hostDaemonPort: port,
      hostId: bootstrap.hostId,
      npmPrefix,
      serverUrl: bootstrap.serverUrl,
    };

    writeFileAtomic(
      join(canonicalDataDir, SERVICE_FILE_NAME),
      `${JSON.stringify(service, null, 2)}\n`,
    );
    const installerCopy = join(canonicalDataDir, INSTALLER_FILE_NAME);
    const installerSource = fileURLToPath(import.meta.url);

    if (installerSource !== installerCopy) {
      copyFileSync(installerSource, installerCopy);
    }

    step("Starting the host daemon");
    const bootCommand = `& ${quotePowerShell(process.execPath)} ${quotePowerShell(installerCopy)} --enable-unattended --host-id ${quotePowerShell(bootstrap.hostId)}`;

    if (service.startupPending) {
      detail(`If setup stops, retry with ${bootCommand}`);
      await enableUnattended(canonicalDataDir, service, "new");
    } else {
      await startService(canonicalDataDir, service);

      if (
        !(await controlScheduledService(canonicalDataDir, service, "exists"))
      ) {
        await registerSignIn(canonicalDataDir, service);
        await verifySignInEntry(canonicalDataDir, service);
        assertWorkerReady(
          service,
          await readManagementStatus(canonicalDataDir, service),
        );
        done("The host daemon starts when you sign in to Windows");
        detail(`To switch to boot startup later, run ${bootCommand}`);
      }
    }

    const cliEntryPath = join(root, "dist", "omnyo.js");

    try {
      const shimResult = await installWindowsCliShim({
        cliEntryPath,
        dataDir: canonicalDataDir,
        nodePath: process.execPath,
      });

      if (shimResult.installed) {
        done(`Installed omnyo CLI shim at ${shimResult.shimPath}`);
      }
    } catch {
      warn(
        "Could not install the omnyo PATH shim. You can still invoke it with the command below.",
      );
    }

    detail(
      `Omnyo CLI for this machine: & ${quotePowerShell(process.execPath)} ${quotePowerShell(cliEntryPath)}`,
    );
    detail(
      `To remove this machine: ${removalCommand(installerCopy, bootstrap.hostId)}`,
    );
  } finally {
    if (preparedPackage.packageDir !== null)
      rmSync(preparedPackage.packageDir, { force: true, recursive: true });
  }
}

async function main() {
  const options = parseArguments(process.argv.slice(2));

  if (process.platform !== "win32") {
    throw new InstallError(
      "This installer supports Windows only. Use install.sh on macOS and Linux.",
    );
  }

  process.env.PATH = `${dirname(process.execPath)};${process.env.PATH ?? ""}`;

  if (options.action === null) {
    await runInstall(options);
  } else {
    await runLifecycle(options);
  }
}

function isMainModule() {
  if (process.argv[1] === undefined) return false;

  try {
    return (
      realpathSync(fileURLToPath(import.meta.url)).toLowerCase() ===
      realpathSync(process.argv[1]).toLowerCase()
    );
  } catch {
    return false;
  }
}

if (isMainModule()) {
  main().catch((error) => {
    process.stderr.write(
      `  x  ${error instanceof Error ? error.message : String(error)}\n`,
    );

    if (error instanceof InstallError) {
      for (const line of error.details) process.stderr.write(`     ${line}\n`);
    }

    process.exitCode =
      error instanceof UnsafeSessionError ? UNSAFE_SESSION_EXIT_CODE : 1;
  });
}
