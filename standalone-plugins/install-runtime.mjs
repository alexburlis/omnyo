import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { constants, existsSync } from "node:fs";
import { copyFile, mkdir, readFile, readdir, realpath, rm, rmdir, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { isDeepStrictEqual, parseArgs, promisify } from "node:util";

const runAsync = promisify(execFile);

const { values } = parseArgs({
  args: process.argv.slice(2).filter((value) => value !== "--"),
  options: {
    plugin: { type: "string" },
    root: { type: "string" },
    machine: { type: "string" },
    "snapshot-file": { type: "string" },
    "local-copy": { type: "boolean", default: false },
    reload: { type: "boolean", default: false },
    disabled: { type: "boolean", default: false },
    "preserve-state": { type: "boolean", default: false },
    "recover-provisioning": { type: "string" },
    "recover-stalled-run": { type: "string" },
    "recover-stranded-run": { type: "string" },
    "recover-interactive-batch": { type: "string" },
  },
});

const hostId = values.machine;
if (!hostId || hostId.startsWith("--")) {
  throw new Error(
    "Usage: node standalone-plugins/install-runtime.mjs --plugin <name> --machine <host-id>",
  );
}

const standaloneRoot = import.meta.dirname;
let root;
if (values.root) {
  root = resolve(values.root);
} else if (values.plugin) {
  if (!/^[a-z][a-z0-9-]*$/u.test(values.plugin)) {
    throw new Error("Select a valid plugin folder with --plugin");
  }
  root = resolve(standaloneRoot, values.plugin);
} else {
  const parent = resolve(import.meta.dirname, "..");
  if (existsSync(join(process.cwd(), "package.json"))) {
    root = resolve(process.cwd());
  } else if (existsSync(join(parent, "package.json"))) {
    root = parent;
  } else {
    throw new Error("Select a plugin folder with --plugin <name> or --root <path>");
  }
}

const packageJsonPath = join(root, "package.json");
const sourceManifest = existsSync(packageJsonPath)
  ? JSON.parse(await readFile(packageJsonPath, "utf8"))
  : null;
const runtimeConfig = sourceManifest?.runtimePackage ?? {};

const pluginId =
  runtimeConfig.pluginId ??
  values.plugin ??
  (typeof sourceManifest?.name === "string"
    ? sourceManifest.name.replace(/^omnyo-plugin-/u, "")
    : values["preserve-state"] || values.disabled
      ? "sentry"
      : root.split(/[\\/]/u).pop());

const isSentry = pluginId === "sentry";
const preserveState = Boolean(values["preserve-state"]);
const recoveryThread = values["recover-provisioning"] ?? null;
const stalledRunId = values["recover-stalled-run"] ?? null;
const strandedRunId = values["recover-stranded-run"] ?? null;
const interactiveBatchId = values["recover-interactive-batch"] ?? null;

if (
  interactiveBatchId !== null &&
  (!isSentry || !preserveState || !/^batch_[a-z0-9_]+$/u.test(interactiveBatchId) ||
    recoveryThread !== null || stalledRunId !== null || strandedRunId !== null)
) {
  throw new Error("Interactive batch recovery requires --preserve-state and one exact Sentry batch ID");
}

if (isSentry) {
  if (
    stalledRunId !== null &&
    (!preserveState || !/^run_[a-z0-9_]+$/u.test(stalledRunId) || recoveryThread !== null)
  ) {
    throw new Error("Stalled queue recovery requires --preserve-state and one exact run ID");
  }
  if (
    strandedRunId !== null &&
    (!preserveState ||
      !/^run_[a-z0-9_]+$/u.test(strandedRunId) ||
      recoveryThread !== null ||
      stalledRunId !== null)
  ) {
    throw new Error("Stranded run recovery requires --preserve-state and one exact run ID");
  }
  if (recoveryThread !== null && (!preserveState || !recoveryThread.startsWith("thr_"))) {
    throw new Error("Provisioning recovery requires --preserve-state and an exact thread ID");
  }
  if (!values.disabled && !preserveState) {
    throw new Error(
      "Use --disabled for initial installation or --preserve-state for an approved update",
    );
  }
}

const useLocalCopy = Boolean(values["local-copy"] || runtimeConfig.installMode === "local-copy");
const useMove = runtimeConfig.installMode === "move";

if (useLocalCopy) {
  if (!process.env.OMNYO_SERVER_URL) {
    throw new Error("Run this installer in a coordinator-local Omnyo terminal");
  }
  const endpoint = new URL(process.env.OMNYO_SERVER_URL);
  if (
    process.platform !== "darwin" ||
    !["127.0.0.1", "localhost", "[::1]"].includes(endpoint.hostname)
  ) {
    throw new Error("Run this installer locally on the selected Mac coordinator");
  }
}

function api(argv, input) {
  return execFileSync("omnyo", argv, {
    encoding: "utf8",
    input,
    maxBuffer: 64 * 1024 * 1024,
  });
}

function parsePluginList(raw) {
  const parsed = JSON.parse(raw);
  return Array.isArray(parsed) ? parsed : (parsed.plugins ?? []);
}

const status = JSON.parse(api(["status", "--json"]));
if (!status.dataDir) {
  throw new Error("The connected server did not report its data directory");
}

const hosts = JSON.parse(api(["machine", "list", "--json"]));
if (!hosts.some((host) => host.id === hostId && host.status === "connected")) {
  throw new Error("The selected machine must be connected");
}

const pointerPath = values["snapshot-file"]
  ? resolve(root, values["snapshot-file"])
  : join(root, "dist/runtime-current.json");
const pointer = JSON.parse(await readFile(pointerPath, "utf8"));

if (!values["snapshot-file"]) {
  if (
    !/^[a-f0-9]{20}$/u.test(pointer.build) ||
    pointer.directory !== join(root, "dist/runtime", pointer.build)
  ) {
    throw new Error("Invalid local runtime package pointer");
  }
}

const pluginsDir = join(status.dataDir, "plugins");
const base = join(pluginsDir, "local-builds", pluginId);
const cohort = join(pluginsDir, "cache/identity-v1", pluginId);
const destination = join(base, pointer.build);

const installedPlugins = parsePluginList(api(["plugin", "list", "--json"]));
const previous = installedPlugins.find((plugin) => plugin.id === pluginId);

const canonicalRoot = await realpath(root).catch(() => root);
const checkoutDirs = [...new Set([root, canonicalRoot])];

const isOwnedInstall = (plugin) => {
  const fromLocalBuild =
    /^[a-f0-9]{20}$/u.test(relative(base, plugin.rootDir)) ||
    resolve(plugin.rootDir).startsWith(base + sep) ||
    (typeof plugin.source === "string" && plugin.source.startsWith("path:" + base + "/"));
  const fromCheckout = checkoutDirs.some(
    (dir) =>
      plugin.source === "path:" + dir &&
      (plugin.rootDir === dir || /^[a-f0-9]{64}$/u.test(relative(cohort, plugin.rootDir))),
  );
  if (plugin.provenance && plugin.provenance !== "direct") return false;
  return fromLocalBuild || fromCheckout;
};

if (previous && !isOwnedInstall(previous)) {
  throw new Error(`Another owner already installed plugin id ${pluginId}`);
}

function threadDeleted(threadId) {
  try {
    api(["thread", "show", threadId, "--json"]);
    return false;
  } catch (error) {
    try {
      const output = JSON.parse(error.stdout ?? "");
      return output?.ok === false && output.error?.code === "thread_not_found";
    } catch {
      return false;
    }
  }
}

function hasSettledQueue(existing, excludedRunId = null) {
  const noExecution = existing.runs.every(
    (run) =>
      (excludedRunId !== null && run.id === excludedRunId) ||
      ["local-ready", "pr-open", "no-fix", "needs-evidence", "cancelled", "failed"].includes(
        run.state,
      ) ||
      (run.state === "queued" && run.threadId === null && run.spawnRequestedAt === null),
  );
  const safeBatches = (existing.batches ?? []).every((batch) =>
    ["waiting", "complete", "failed", "cancelled"].includes(batch.state),
  );

  return noExecution && safeBatches;
}

function validateStalledRecovery(existing) {
  if (existing.runs.length >= 100) {
    throw new Error("Stalled queue recovery requires a complete retained-run inventory");
  }
  const retained = existing.runs.find((run) => run.id === stalledRunId);
  const native = retained?.threadId
    ? JSON.parse(api(["thread", "show", retained.threadId, "--json"])).thread
    : null;
  const verified =
    retained?.state === "local-ready" &&
    retained.result?.outcome === "fix-ready" &&
    /^[a-f0-9]{40}$/u.test(retained.result?.commit ?? "") &&
    retained.verification?.head === retained.result.commit &&
    Array.isArray(retained.verification?.checks) &&
    retained.verification.checks.length > 0 &&
    retained.verification.checks.every((check) => check.exitCode === 0);

  if (
    !verified ||
    !hasSettledQueue(existing) ||
    native?.id !== retained.threadId ||
    native.originPluginId !== "sentry" ||
    native.status !== "idle" ||
    native.queuedMessageCount !== 0 ||
    native.activeBackgroundAgentCount !== 0
  ) {
    throw new Error(
      "Stalled queue recovery needs a verified idle result and no active or uncertain execution",
    );
  }
  return true;
}

function validateStrandedRecovery(existing) {
  if (existing.runs.length >= 100) {
    throw new Error("Stranded run recovery requires a complete retained-run inventory");
  }
  const stranded = existing.runs.find((run) => run.id === strandedRunId);
  const task = JSON.parse(
    api(["plugin", "run", "sentry", "workflow", "status", "--json"]),
  ).tasks?.find((value) => value.runId === strandedRunId);

  if (
    !["preparing", "investigating", "verifying", "publishing"].includes(stranded?.state) ||
    task?.status !== "blocked" ||
    !task.steps?.every((step) => ["complete", "cancelled"].includes(step.state)) ||
    !hasSettledQueue(existing, strandedRunId) ||
    !stranded.threadId ||
    !threadDeleted(stranded.threadId)
  ) {
    throw new Error(
      "Stranded run recovery needs a blocked workflow run whose chat was deleted and no other active or uncertain execution",
    );
  }
  return true;
}

function validateInteractiveBatchRecovery(existing) {
  const refuse = () => {
    throw new Error(
      "Interactive batch recovery needs a complete native inventory, an interactive-only provider rejected before creation, and no active or uncertain execution",
    );
  };
  if (
    !Array.isArray(existing.runs) ||
    existing.runs.length >= 100 ||
    !Array.isArray(existing.batches) ||
    existing.batches.length >= 50
  )
    refuse();

  const batch = existing.batches.find((value) => value.id === interactiveBatchId);
  if (
    !batch ||
    batch.state !== "planning" ||
    batch.threadId !== null ||
    batch.hostId !== hostId ||
    batch.projectId !== status.project?.id ||
    typeof batch.spawnRequestedAt !== "string" ||
    !Number.isFinite(Date.parse(batch.spawnRequestedAt)) ||
    !Array.isArray(batch.runIds) ||
    batch.runIds.length !== 0 ||
    typeof batch.model?.providerId !== "string" ||
    existing.batches.some(
      (value) =>
        value.id !== batch.id && !["complete", "failed", "cancelled"].includes(value.state),
    ) ||
    existing.runs.some(
      (run) =>
        !["local-ready", "pr-open", "no-fix", "needs-evidence", "cancelled", "failed"].includes(
          run.state,
        ),
    )
  )
    refuse();

  const providers = JSON.parse(api(["provider", "list", "--machine", hostId, "--json"]));
  if (
    !Array.isArray(providers) ||
    !providers.some(
      (provider) =>
        provider.id === batch.model.providerId &&
        provider.available === true &&
        provider.capabilities?.interactiveOnly === true,
    )
  )
    refuse();

  const threads = JSON.parse(
    api(["thread", "list", "--project", batch.projectId, "--include-hidden", "--json"]),
  );
  const environments = JSON.parse(
    api([
      "environment",
      "list",
      "--project",
      batch.projectId,
      "--host",
      hostId,
      "--provider",
      "sentry-project",
      "--limit",
      "1000",
      "--json",
    ]),
  );
  if (
    !Array.isArray(threads) ||
    threads.length >= 1000 ||
    !Array.isArray(environments) ||
    environments.length >= 1000
  )
    refuse();

  const knownThreads = new Set(
    [
      ...existing.runs.map((run) => run.threadId),
      ...existing.batches.map((value) => value.threadId),
    ].filter(Boolean),
  );
  for (const thread of threads) {
    if (
      thread.projectId !== batch.projectId ||
      !(thread.originPluginId === null || typeof thread.originPluginId === "string")
    )
      refuse();
    if (thread.originPluginId !== "sentry") continue;
    // Even a retained unbound thread could own a launch outside the plugin's recorded intent.
    if (!thread.environmentId || !knownThreads.has(thread.id)) refuse();
    const native = JSON.parse(api(["thread", "show", thread.id, "--json"])).thread;
    if (
      native?.id !== thread.id ||
      native.projectId !== batch.projectId ||
      native.originPluginId !== "sentry" ||
      !["idle", "error"].includes(native.status) ||
      native.queuedMessageCount !== 0 ||
      native.activeBackgroundAgentCount !== 0
    )
      refuse();
  }
  for (const environment of environments) {
    const owner = existing.batches.find(
      (value) => value.id === environment.environmentProviderSelection?.inputs?.batchId,
    );
    if (
      environment.hostId !== hostId ||
      environment.projectId !== batch.projectId ||
      environment.environmentProviderId !== "sentry-project" ||
      !["ready", "error", "destroyed"].includes(environment.status) ||
      !owner ||
      owner.id === batch.id ||
      !["complete", "failed", "cancelled"].includes(owner.state)
    )
      refuse();
  }
  return batch.id;
}

if (interactiveBatchId && !previous) {
  throw new Error("Interactive batch recovery requires an existing Sentry installation");
}

let previousSentryStatus = null;
if (isSentry && previous) {
  const existing = JSON.parse(api(["plugin", "run", "sentry", "status", "--json"]));
  let recoverableBatchId = null;
  let recoverableQueue = false;
  if (stalledRunId) recoverableQueue = validateStalledRecovery(existing);
  if (strandedRunId) recoverableQueue = validateStrandedRecovery(existing);
  if (interactiveBatchId) recoverableBatchId = validateInteractiveBatchRecovery(existing);
  if (recoveryThread) {
    const batch = existing.batches?.find((value) => value.threadId === recoveryThread);
    const native = JSON.parse(api(["thread", "show", recoveryThread, "--json"]));
    if (
      !batch ||
      batch.state !== "planning" ||
      batch.runIds.length ||
      native.thread.originPluginId !== "sentry" ||
      native.thread.projectId !== batch.projectId ||
      native.thread.status !== "error" ||
      native.thread.environmentId !== null ||
      native.thread.queuedMessageCount ||
      native.thread.activeBackgroundAgentCount
    ) {
      throw new Error(
        "Recovery target must be a Sentry coordinator that failed before workspace binding, without workers or queued work",
      );
    }
    recoverableBatchId = batch.id;
  }
  if (
    (!preserveState && existing.routes.some((route) => route.enabled)) ||
    (!recoverableQueue &&
      existing.batches?.some(
        (batch) =>
          batch.id !== recoverableBatchId &&
          !["complete", "failed", "cancelled"].includes(batch.state),
      )) ||
    (!recoverableQueue &&
      existing.runs.some((run) =>
        ["queued", "preparing", "investigating", "verifying", "publishing"].includes(run.state),
      ))
  ) {
    throw new Error(
      "Settle existing Sentry work before replacing runtime artifacts; enabled watching may be preserved only with --preserve-state",
    );
  }
  previousSentryStatus = existing;
}

const buildJsonPath = join(pointer.directory, "build.json");
const buildManifest = existsSync(buildJsonPath)
  ? JSON.parse(await readFile(buildJsonPath, "utf8"))
  : null;

const files = [];
async function collect(directory, prefix = "") {
  for (const item of await readdir(directory, { withFileTypes: true })) {
    const name = prefix ? `${prefix}/${item.name}` : item.name;
    if (item.isDirectory()) await collect(join(directory, item.name), name);
    else if (item.isFile()) files.push(name);
    else throw new Error("Runtime packages must contain only regular files");
  }
}
await collect(pointer.directory);
files.sort();

if (buildManifest) {
  const expected = [...Object.keys(buildManifest.hashes), "build.json"].sort();
  if (
    buildManifest.build !== pointer.build ||
    (pointer.version && buildManifest.version !== pointer.version) ||
    JSON.stringify(expected) !== JSON.stringify(files)
  ) {
    throw new Error("The local runtime package does not match its build manifest");
  }
}

const transferred = [];

if (useLocalCopy) {
  await mkdir(base, { recursive: true });
  const ownedBase = await realpath(base);
  for (const name of files) {
    const bytes = await readFile(join(pointer.directory, name));
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    if (buildManifest && name !== "build.json" && buildManifest.hashes[name] !== sha256) {
      throw new Error(`Local runtime digest mismatch: ${name}`);
    }
    const target = resolve(destination, name);
    if (!target.startsWith(destination + sep)) throw new Error("Runtime path escapes its package");
    await mkdir(dirname(target), { recursive: true });
    const parent = await realpath(dirname(target));
    if (!parent.startsWith(ownedBase + sep)) throw new Error("Runtime destination escapes its store");
    try {
      await copyFile(join(pointer.directory, name), target, constants.COPYFILE_EXCL);
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
    const actualHash = createHash("sha256")
      .update(await readFile(target))
      .digest("hex");
    if (actualHash !== sha256) throw new Error(`Runtime transfer digest mismatch: ${name}`);
    transferred.push({ name, sha256 });
  }
} else if (useMove) {
  const home = dirname(status.dataDir);
  if (relative(home, pointer.directory).startsWith("..")) {
    throw new Error(`The local runtime package must be inside ${home}`);
  }
  const digests = new Map();
  for (const name of files) {
    const sha256 = createHash("sha256")
      .update(await readFile(join(pointer.directory, name)))
      .digest("hex");
    if (buildManifest && name !== "build.json" && buildManifest.hashes[name] !== sha256) {
      throw new Error(`Local runtime digest mismatch: ${name}`);
    }
    digests.set(name, sha256);
  }
  api(["file", "mkdir", base, "--host", hostId, "--root", pluginsDir, "--recursive", "--json"]);
  api(["file", "move", pointer.directory, destination, "--host", hostId, "--root", home, "--json"]);
  const pending = [...files];
  const received = new Map();
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      for (let name = pending.shift(); name !== undefined; name = pending.shift()) {
        const { stdout } = await runAsync(
          "omnyo",
          ["file", "read", join(destination, name), "--host", hostId, "--root", pluginsDir, "--json"],
          { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
        );
        received.set(name, JSON.parse(stdout).sha256);
      }
    }),
  );
  for (const name of files) {
    if (received.get(name) !== digests.get(name)) {
      throw new Error(`Runtime transfer digest mismatch: ${name}`);
    }
    transferred.push({ name, sha256: received.get(name) });
  }
} else {
  async function writeRemote(name, bytes) {
    const argv = [
      "file",
      "write",
      join(destination, name),
      "--host",
      hostId,
      "--root",
      pluginsDir,
      "--create-parents",
      "--stdin",
      "--json",
    ];
    for (let attempt = 1; ; attempt++) {
      try {
        return JSON.parse(api(argv, bytes.toString("utf8")));
      } catch (error) {
        if (attempt === 3) throw error;
        await new Promise((r) => setTimeout(r, 2000 * attempt));
      }
    }
  }
  for (const name of files) {
    const bytes = await readFile(join(pointer.directory, name));
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    if (buildManifest && name !== "build.json" && buildManifest.hashes[name] !== sha256) {
      throw new Error(`Local runtime digest mismatch: ${name}`);
    }
    const result = await writeRemote(name, bytes);
    if (result.outcome !== "written" || result.sha256 !== sha256) {
      throw new Error(`Runtime transfer digest mismatch: ${name}`);
    }
    transferred.push({ name, sha256 });
  }
}

if (isSentry) {
  if (stalledRunId) {
    validateStalledRecovery(JSON.parse(api(["plugin", "run", "sentry", "status", "--json"])));
  }
  if (strandedRunId) {
    validateStrandedRecovery(JSON.parse(api(["plugin", "run", "sentry", "status", "--json"])));
  }
  if (interactiveBatchId) {
    validateInteractiveBatchRecovery(JSON.parse(api(["plugin", "run", "sentry", "status", "--json"])));
  }
}

const installed = JSON.parse(api(["plugin", "install", "path:" + destination, "--yes", "--json"]));
if (installed.ok === false || (installed.plugin && installed.plugin.source !== "path:" + destination)) {
  throw new Error(`The ${pluginId} installation did not report the transferred package`);
}

if (values.reload || runtimeConfig.reloadAfterInstall === true) {
  api(["plugin", "reload", pluginId, "--json"]);
}

const current = parsePluginList(api(["plugin", "list", "--json"])).find(
  (plugin) => plugin.id === pluginId,
);
const allowedStatuses = Array.isArray(runtimeConfig.allowedInstalledStatuses)
  ? runtimeConfig.allowedInstalledStatuses
  : ["running"];

if (
  !current ||
  !allowedStatuses.includes(current.status) ||
  current.source !== "path:" + destination ||
  (pointer.version && current.version && current.version !== pointer.version)
) {
  throw new Error(`${pluginId} did not start from the exact transferred package`);
}

let extraReceiptFields = {};
if (isSentry) {
  const configured = JSON.parse(api(["plugin", "run", "sentry", "status", "--json"]));
  const normalizeRoutes = (routes) =>
    routes.map((route) => ({
      ...route,
      watch: route.watch ?? true,
      levels: route.levels ?? ["error", "fatal"],
      publisher: route.publisher ?? "personal",
    }));
  const configuredPolicies = (policies) =>
    policies.map(({ projectId, autoSolve, dailyLimit }) => ({ projectId, autoSolve, dailyLimit }));

  if (
    preserveState &&
    previousSentryStatus &&
    (!isDeepStrictEqual(normalizeRoutes(configured.routes), normalizeRoutes(previousSentryStatus.routes)) ||
      !isDeepStrictEqual(
        configuredPolicies(configured.projectPolicies),
        configuredPolicies(previousSentryStatus.projectPolicies),
      ))
  ) {
    throw new Error("Existing watched routes or auto-solve policies changed during installation");
  }
  if (!preserveState && configured.routes.some((route) => route.enabled)) {
    throw new Error("Disabled installation invariant failed");
  }
  extraReceiptFields = {
    allRoutesDisabled: configured.routes.every((route) => !route.enabled),
    preservedState: preserveState,
    recoveredStalledRun: stalledRunId,
    interactiveBatchRecovery: interactiveBatchId,
  };
}

const receipt = {
  ...(pointer.sourceCommit ? { sourceCommit: pointer.sourceCommit } : {}),
  destination,
  hostId,
  build: pointer.build,
  ...(pointer.version ? { version: pointer.version } : {}),
  files: transferred,
  previous: previous
    ? { source: previous.source, rootDir: previous.rootDir, version: previous.version }
    : null,
  installed,
  status: current.status,
  ...(current.app ? { appBundle: current.app.bundle } : {}),
  ...extraReceiptFields,
};

const evidenceDir = join(root, "docs/evidence");
await mkdir(evidenceDir, { recursive: true });
await writeFile(join(evidenceDir, "runtime-install.json"), JSON.stringify(receipt, null, 2) + "\n");

if (useMove) {
  await rm(join(root, "dist/runtime-current.json"), { force: true });
  const runtimeDir = join(root, "dist/runtime");
  if (existsSync(runtimeDir) && (await readdir(runtimeDir)).length === 0) {
    await rmdir(runtimeDir);
  }
}

console.log(
  JSON.stringify({
    plugin: pluginId,
    destination,
    build: pointer.build,
    status: current.status,
    ...extraReceiptFields,
  }),
);
