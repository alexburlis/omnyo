import { execFile, spawn, type ChildProcess } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { withFileLock } from "@omnyo/config/file-lock";
import {
  resolveExecutable,
  resolveWorkloadQosLaunch,
} from "@omnyo/process-utils";
import type {
  ClaudeProfile,
  ClaudeProfileLoginState,
  ClaudeProfileManagementRequest,
  ClaudeProfileManagementResult,
  HostDaemonContributedEnvEntry,
} from "@omnyo/host-daemon-contract";
import { claudeProfileSchema } from "@omnyo/host-daemon-contract";
import { z } from "zod";
import { writeAtomicJson } from "./lib/atomic-json.js";
import { terminalStartCommandText } from "./terminals/terminal-shell.js";
import { runInSerialLane } from "./serial-lane.js";
import {
  ExpectedCommandDispatchError,
  type CommandDispatchOptions,
} from "./command-dispatch-support.js";

const executableVariable = "OMNYO_CLAUDE_CODE_EXECUTABLE";

const allowUnverifiedVersionVariable =
  "OMNYO_CLAUDE_PROFILES_ALLOW_UNVERIFIED_VERSION";

const MIN_CLAUDE_CODE_MAJOR = 2;

const MIN_CLAUDE_CODE_MINOR = 1;

const MIN_CLAUDE_CODE_PATCH = 331;

const claudeCodeVersionPattern =
  /^(\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)? \(Claude Code\)\s*$/u;

export function isSupportedClaudeCodeVersion(
  output: string,
  options?: { allowUnverified?: boolean },
): boolean {
  if (options?.allowUnverified === true) return output.trim().length > 0;

  const match = claudeCodeVersionPattern.exec(output.trim());

  if (match === null) return false;

  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  const prerelease = match[4];

  if (
    !Number.isSafeInteger(major) ||
    !Number.isSafeInteger(minor) ||
    !Number.isSafeInteger(patch)
  )
    return false;

  if (major !== MIN_CLAUDE_CODE_MAJOR) return false;

  if (minor > MIN_CLAUDE_CODE_MINOR) return true;

  if (minor < MIN_CLAUDE_CODE_MINOR) return false;

  if (patch > MIN_CLAUDE_CODE_PATCH) return true;

  if (patch < MIN_CLAUDE_CODE_PATCH) return false;

  return prerelease === undefined;
}

function allowsUnverifiedClaudeVersion(env: NodeJS.ProcessEnv): boolean {
  const raw = env[allowUnverifiedVersionVariable]?.trim().toLowerCase();

  return raw === "1" || raw === "true";
}

const duplicateAccountMessage =
  "This Claude account is already added. Sign in with a different account.";

const alternateEnvironment =
  /^(?:ANTHROPIC_(?:API_KEY|AUTH_TOKEN|BASE_URL|PROFILE|FEDERATION.*|CREDENTIALS.*|API_GATEWAY.*|CUSTOM_HEADERS|BEDROCK_BASE_URL|VERTEX_BASE_URL|FOUNDRY_BASE_URL)|CLAUDE_CODE_(?:OAUTH_TOKEN.*|USE_.*|API_KEY_HELPER.*)|(?:ALL|HTTP|HTTPS)_PROXY)$/iu;

const alternateSetting =
  /^(?:apiKeyHelper|awsAuthRefresh|awsCredentialExport|gcpAuthRefresh|forceLoginMethod)$/u;

const profileSchema = claudeProfileSchema
  .pick({ id: true, label: true, disabledAt: true })
  .extend({
    location: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("separate") }),
      z.object({
        kind: z.literal("existing"),
        configuration: z.string().nullable(),
        effectiveDirectory: z.string().min(1),
      }),
    ]),
    fingerprint: z.string().nullable(),
    removed: z.literal(true).optional(),
  });

const nativeStatusSchema = z.object({
  loggedIn: z.boolean(),
  authMethod: z.string(),
  apiProvider: z.string(),
  email: z.email().nullish(),
  orgId: z.string().min(1).nullish(),
  configDirectory: z.string().min(1),
  loginExpiresAt: z.iso.datetime().nullish(),
});

const settingsSchema = z
  .object({
    env: z.record(z.string(), z.unknown()).optional(),
  })
  .passthrough();

type StoredProfile = z.infer<typeof profileSchema>;

type NativeStatus = z.infer<typeof nativeStatusSchema>;

interface LaunchConfig {
  executable: string;
  env: NodeJS.ProcessEnv;
  profilePath: string;
  configDirectory?: string;
  platformDirectory: string;
}

interface LoginJob {
  state: ClaudeProfileLoginState;
  child: ChildProcess;
  locationKind: StoredProfile["location"]["kind"];
}

interface ProfileCheck {
  key: string;
  checkedAt: number;
  profile: ClaudeProfile;
}

interface ThreadProfileUse {
  profileId: string | null;
  providerId: string | null;
  inFlight: number;
  resumable: boolean;
}

interface RootState {
  jobs: Map<string, LoginJob>;
  checks: Map<string, ProfileCheck>;
  pending: Map<string, Promise<ClaudeProfile>>;
  threadProfiles: Map<string, ThreadProfileUse>;
  disabledProfiles: Set<string>;
  stoppingThreads: Map<string, Promise<void>>;
}

const stateByRoot = new Map<string, RootState>();

const supportedExecutables = new Map<string, Promise<boolean>>();

function state(root: string): RootState {
  const retained = stateByRoot.get(root);

  if (retained !== undefined) return retained;

  const created: RootState = {
    jobs: new Map(),
    checks: new Map(),
    pending: new Map(),
    threadProfiles: new Map(),
    disabledProfiles: new Set(),
    stoppingThreads: new Map(),
  };

  stateByRoot.set(root, created);

  return created;
}

function unavailable(message: string): never {
  throw new ExpectedCommandDispatchError("command_failed", message);
}

function missing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

async function privateDirectory(dir: string, create = false): Promise<void> {
  if (create)
    await fs.mkdir(dir, { mode: 0o700 }).catch((error: unknown) => {
      if (
        !(error instanceof Error && "code" in error && error.code === "EEXIST")
      )
        throw error;
    });

  const stat = await fs.lstat(dir);

  if (
    !stat.isDirectory() ||
    stat.uid !== process.getuid?.() ||
    (stat.mode & 0o077) !== 0
  )
    unavailable("Claude account storage is unavailable on this device.");
}

let checkTimeoutMs = 20_000;

export function setClaudeCheckTimeoutForTests(ms: number): () => void {
  const previous = checkTimeoutMs;
  checkTimeoutMs = ms;

  return () => {
    checkTimeoutMs = previous;
  };
}

class ClaudeCheckTimeout extends ExpectedCommandDispatchError {
  constructor() {
    super(
      "command_failed",
      "Claude took too long to respond on this device. Try again.",
    );
  }
}

function execute(
  executable: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  cwd?: string,
): Promise<string> {
  return new Promise((done, fail) => {
    const launch = resolveWorkloadQosLaunch({
      command: executable,
      args,
      ...(cwd === undefined ? {} : { cwd }),
      env,
    });

    execFile(
      launch.command,
      launch.args,
      { env, cwd, timeout: checkTimeoutMs, maxBuffer: 32_768 },
      (error, stdout) => {
        if (
          error?.killed === true &&
          error.code !== "ERR_CHILD_PROCESS_STDIO_MAXBUFFER"
        )
          fail(new ClaudeCheckTimeout());
        else done(stdout);
      },
    );
  });
}

function supportsNativeProfiles(): boolean {
  const platform = os.platform();

  return (
    (platform === "darwin" || platform === "linux") &&
    os.userInfo().uid === process.getuid?.()
  );
}

async function nativeExecutable(
  env: NodeJS.ProcessEnv,
): Promise<string | null> {
  if (!supportsNativeProfiles()) return null;

  const userHome = env.HOME ?? os.homedir();

  const requested =
    env[executableVariable]?.trim() ||
    resolveExecutable("claude", { cwd: userHome, env }) ||
    path.join(userHome, ".local", "bin", "claude");

  if (!requested) return null;

  const real = await fs.realpath(requested).catch(() => null);

  if (real === null) return null;

  const stat = await fs.stat(real).catch(() => null);

  if (stat === null || !stat.isFile()) return null;

  const allowUnverified = allowsUnverifiedClaudeVersion(env);
  const key = `${real}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${allowUnverified ? "1" : "0"}`;
  let test = supportedExecutables.get(key);

  if (test === undefined) {
    const check = execute(real, ["--version"], env).then((output) =>
      isSupportedClaudeCodeVersion(output, { allowUnverified }),
    );

    test = check;

    supportedExecutables.clear();
    supportedExecutables.set(key, check);
    check.catch(() => {
      if (supportedExecutables.get(key) === check)
        supportedExecutables.delete(key);
    });
  }

  return (await test) ? real : null;
}

function assertDirectEnv(env: NodeJS.ProcessEnv): void {
  for (const [name, value] of Object.entries(env)) {
    if (value && alternateEnvironment.test(name))
      unavailable(
        `Remove the conflicting Claude setting ${name} or use the ordinary Claude launch.`,
      );
  }
}

async function readNativeStatus(
  config: LaunchConfig,
  cwd?: string,
): Promise<NativeStatus | null> {
  const output = await execute(
    config.executable,
    ["auth", "status", "--json"],
    config.env,
    cwd,
  );

  try {
    return nativeStatusSchema.safeParse(JSON.parse(output)).data ?? null;
  } catch {
    return null;
  }
}

function fingerprint(status: NativeStatus): string | null {
  if (
    !status.loggedIn ||
    status.authMethod !== "claude.ai" ||
    status.apiProvider !== "firstParty" ||
    !status.email ||
    !status.orgId
  )
    return null;

  return createHash("sha256")
    .update(JSON.stringify([status.email.toLowerCase(), status.orgId]))
    .digest("hex");
}

function profilePath(root: string, id: string): string {
  return path.join(root, claudeProfileSchema.shape.id.parse(id));
}

async function loadProfile(root: string, id: string): Promise<StoredProfile> {
  const dir = profilePath(root, id);
  await privateDirectory(dir);
  const file = path.join(dir, "profile.json");
  const stat = await fs.lstat(file);

  if (
    !stat.isFile() ||
    stat.uid !== process.getuid?.() ||
    (stat.mode & 0o077) !== 0
  )
    unavailable("Claude account metadata is unavailable.");

  const profile = profileSchema.parse(
    JSON.parse(await fs.readFile(file, "utf8")),
  );

  if (profile.id !== id) unavailable("Claude account metadata does not match.");

  return profile;
}

async function saveProfile(dir: string, profile: StoredProfile): Promise<void> {
  await writeAtomicJson(path.join(dir, "profile.json"), profile, {
    mode: 0o600,
  });
}

async function listStoredProfiles(root: string): Promise<StoredProfile[]> {
  const entries = await fs
    .readdir(root, { withFileTypes: true })
    .catch((error: unknown) => {
      if (missing(error)) return [];
      throw error;
    });

  if (entries.length > 0) await privateDirectory(root);

  const profiles = await Promise.all(
    entries
      .filter(
        (entry) =>
          entry.isDirectory() &&
          claudeProfileSchema.shape.id.safeParse(entry.name).success,
      )
      .map(({ name }) =>
        loadProfile(root, name).catch((error: unknown) => {
          if (missing(error)) return null;
          throw error;
        }),
      ),
  );

  return profiles.filter((profile) => profile !== null);
}

function withProfileIdentityLock<T>(
  root: string,
  work: () => Promise<T>,
): Promise<T> {
  return withFileLock({
    path: path.join(root, ".profile-identities.lock"),
    timeoutMs: 2_000,
    work,
  });
}

function claimProfileIdentity(
  root: string,
  profile: StoredProfile,
  identity: string,
): Promise<"ready" | "wrong-account" | "duplicate-account" | "removed"> {
  return withProfileIdentityLock(root, async () => {
    const profiles = await listStoredProfiles(root);
    const current = profiles.find(({ id }) => id === profile.id) ?? profile;

    if (current.disabledAt !== undefined)
      unavailable("This Claude account is disabled.");

    if (current.removed) return "removed";

    if (current.fingerprint !== null)
      return current.fingerprint === identity ? "ready" : "wrong-account";

    if (
      profiles.some((other) => !other.removed && other.fingerprint === identity)
    )
      return "duplicate-account";

    await saveProfile(profilePath(root, current.id), {
      ...current,
      fingerprint: identity,
    });

    return "ready";
  });
}

async function removeProfile(root: string, profileId: string): Promise<void> {
  await privateDirectory(root);
  await withProfileIdentityLock(root, async () => {
    const profile = await loadProfile(root, profileId);

    if (profile.removed) return;

    await saveProfile(profilePath(root, profileId), {
      ...profile,
      removed: true,
    });
    const retained = state(root);
    const active = retained.jobs.get(profileId);

    if (active?.state === "running") {
      active.state = "idle";
      active.child.kill("SIGTERM");
    }

    retained.checks.delete(profileId);
  });
}

async function stopProfileThread(
  options: CommandDispatchOptions,
  threadId: string,
): Promise<void> {
  const retained = state(profileRoot(options.dataDir));

  return runInSerialLane(retained.stoppingThreads, threadId, async () => {
    await Promise.all(
      options.runtimeManager
        .listThreadOwnerEntries(threadId)
        .map((entry) => entry.runtime.stopThread({ threadId })),
    );
    await options.eventSink.flush();
  });
}

export async function disableClaudeProfile(args: {
  profileId: string;
  options: CommandDispatchOptions;
}): Promise<string> {
  const root = profileRoot(args.options.dataDir);
  await privateDirectory(root);
  const retained = state(root);

  const disabledAt = await withProfileIdentityLock(root, async () => {
    const profile = await loadProfile(root, args.profileId);
    const disabledAt = profile.disabledAt ?? new Date().toISOString();

    if (profile.disabledAt === undefined)
      await saveProfile(profilePath(root, profile.id), {
        ...profile,
        disabledAt,
      });

    retained.disabledProfiles.add(profile.id);
    retained.checks.delete(profile.id);

    const login = retained.jobs.get(profile.id);

    if (login?.state === "running") {
      login.state = "idle";
      login.child.kill("SIGTERM");
    }

    return disabledAt;
  });

  await Promise.all(
    [...retained.threadProfiles].flatMap(([threadId, binding]) =>
      binding.profileId === args.profileId
        ? [stopProfileThread(args.options, threadId)]
        : [],
    ),
  );

  return disabledAt;
}

export function forgetClaudeProfileThread(args: {
  options: CommandDispatchOptions;
  threadId: string;
}): void {
  state(profileRoot(args.options.dataDir)).threadProfiles.delete(args.threadId);
}

function threadUsesProfileCredentials(args: {
  current: StoredProfile;
  existingProfileIds: ReadonlySet<string> | null;
  boundProfileId: string | null;
  providerId: string | null;
}): boolean {
  if (args.boundProfileId === args.current.id) return true;

  if (args.current.location.kind !== "existing") return false;

  if (args.boundProfileId !== null)
    return args.existingProfileIds?.has(args.boundProfileId) ?? false;

  return args.providerId === null || args.providerId === "claude-code";
}

function hasActiveChatsForProfile(args: {
  retained: RootState;
  current: StoredProfile;
  existingProfileIds: ReadonlySet<string> | null;
  options: CommandDispatchOptions;
}): boolean {
  for (const binding of args.retained.threadProfiles.values()) {
    if (
      binding.inFlight > 0 &&
      threadUsesProfileCredentials({
        current: args.current,
        existingProfileIds: args.existingProfileIds,
        boundProfileId: binding.profileId,
        providerId: binding.providerId,
      })
    )
      return true;
  }

  const activeThreadIds = new Set([
    ...args.options.runtimeManager.listActiveThreads().map((t) => t.threadId),
    ...args.options.runtimeManager
      .listOpenBackgroundWork()
      .map((w) => w.threadId),
  ]);

  for (const threadId of activeThreadIds) {
    const binding = args.retained.threadProfiles.get(threadId);

    const ownerProviderId =
      args.options.runtimeManager
        .listThreadOwnerEntries(threadId)
        .map((entry) => entry.runtime.getProviderSession(threadId)?.providerId)
        .find((id) => id !== undefined) ?? null;

    if (
      threadUsesProfileCredentials({
        current: args.current,
        existingProfileIds: args.existingProfileIds,
        boundProfileId: binding?.profileId ?? null,
        providerId: ownerProviderId ?? binding?.providerId ?? null,
      })
    )
      return true;
  }

  return false;
}

export async function withClaudeProfileUse<TResult>(args: {
  options: CommandDispatchOptions;
  threadId: string;
  context: {
    claudeProfileBinding?: { profileId: string };
    providerId?: string;
  };
  work: () => Promise<TResult>;
}): Promise<TResult> {
  const profileId = args.context.claudeProfileBinding?.profileId ?? null;
  const providerId = args.context.providerId ?? null;
  const root = profileRoot(args.options.dataDir);
  const retained = state(root);
  const existing = retained.threadProfiles.get(args.threadId);

  if (existing !== undefined && existing.profileId !== profileId)
    unavailable(
      "The Claude account binding for this chat changed or is missing.",
    );

  const binding = existing ?? {
    profileId,
    providerId,
    inFlight: 0,
    resumable: false,
  };

  if (binding.providerId === null && providerId !== null)
    binding.providerId = providerId;

  binding.inFlight += 1;
  retained.threadProfiles.set(args.threadId, binding);

  let result: TResult;

  try {
    if (profileId !== null)
      await withProfileIdentityLock(root, async () => {
        const profile = await loadProfile(root, profileId);

        if (profile.disabledAt !== undefined)
          unavailable("This Claude account is disabled.");
      });
    else if (
      providerId === "claude-code" &&
      [...retained.jobs.values()].some(
        (job) => job.state === "running" && job.locationKind === "existing",
      )
    )
      unavailable(
        "Finish signing in to the selected Claude account and try again.",
      );

    result = await args.work();
    binding.resumable = profileId !== null;
  } finally {
    try {
      if (profileId !== null && retained.disabledProfiles.has(profileId))
        await stopProfileThread(args.options, args.threadId);
    } finally {
      binding.inFlight -= 1;
      binding.resumable ||=
        profileId !== null &&
        args.options.runtimeManager.listThreadOwnerEntries(args.threadId)
          .length > 0;

      if (
        !binding.resumable &&
        binding.inFlight === 0 &&
        retained.threadProfiles.get(args.threadId) === binding
      )
        retained.threadProfiles.delete(args.threadId);
    }
  }

  if (profileId !== null && retained.disabledProfiles.has(profileId))
    unavailable("This Claude account is disabled.");

  return result;
}

function existingSelectionMatches(
  profile: StoredProfile,
  env: NodeJS.ProcessEnv,
): boolean {
  return (
    profile.location.kind !== "existing" ||
    profile.location.configuration === (env.CLAUDE_CONFIG_DIR ?? null)
  );
}

export async function claudeSessionRoot(
  dataDir: string,
  profileId: string,
  env: NodeJS.ProcessEnv,
) {
  const root = profileRoot(dataDir);
  const profile = await loadProfile(root, profileId);

  if (!existingSelectionMatches(profile, env))
    unavailable("The existing Claude configuration changed.");

  return profile.location.kind === "separate"
    ? path.join(profilePath(root, profile.id), "claude")
    : profile.location.configuration;
}

async function launchConfig(
  root: string,
  profile: StoredProfile,
  env: NodeJS.ProcessEnv,
  executable: string,
): Promise<LaunchConfig> {
  if (!existingSelectionMatches(profile, env))
    unavailable(
      "The existing Claude configuration changed. Choose a Claude account again.",
    );

  const dir = profilePath(root, profile.id);
  const platformDirectory = path.join(dir, "platform");

  const configDirectory =
    profile.location.kind === "separate" ? path.join(dir, "claude") : undefined;

  await Promise.all([
    privateDirectory(platformDirectory),
    ...(profile.location.kind === "separate" && configDirectory !== undefined
      ? [privateDirectory(configDirectory)]
      : []),
  ]);

  if ((await fs.readdir(platformDirectory)).length !== 0)
    unavailable("The isolated Claude Platform directory is no longer empty.");

  return {
    executable,
    profilePath: dir,
    platformDirectory,
    ...(configDirectory === undefined ? {} : { configDirectory }),
    env: {
      ...env,
      ...(configDirectory === undefined
        ? {}
        : { CLAUDE_CONFIG_DIR: configDirectory }),
      ANTHROPIC_CONFIG_DIR: platformDirectory,
    },
  };
}

function profileInfo(
  profile: StoredProfile,
  status: ClaudeProfile["status"],
  loginExpiresAt: string | null = null,
): ClaudeProfile {
  return {
    id: profile.id,
    label: profile.label,
    status: profile.disabledAt === undefined ? status : "unavailable",
    loginExpiresAt,
    ...(profile.disabledAt === undefined
      ? {}
      : { disabledAt: profile.disabledAt }),
  };
}

async function inspectProfile(
  root: string,
  profile: StoredProfile,
  config: LaunchConfig,
  cwd?: string,
): Promise<ClaudeProfile> {
  let native: NativeStatus | null;

  try {
    native = await readNativeStatus(config, cwd);
  } catch (error) {
    if (error instanceof ClaudeCheckTimeout)
      return profileInfo(profile, "check-timed-out");
    throw error;
  }

  if (native === null) return profileInfo(profile, "unavailable");

  const identity = fingerprint(native);

  if (
    identity === null ||
    (native.loginExpiresAt && Date.parse(native.loginExpiresAt) <= Date.now())
  )
    return profileInfo(
      profile,
      "sign-in-required",
      native.loginExpiresAt ?? null,
    );

  const expectedDir =
    profile.location.kind === "existing"
      ? profile.location.effectiveDirectory
      : config.configDirectory;

  if (
    path.normalize(native.configDirectory) !== path.normalize(expectedDir ?? "")
  )
    return profileInfo(profile, "unavailable");

  if (profile.fingerprint !== null && identity !== profile.fingerprint)
    return profileInfo(profile, "wrong-account");

  if (profile.fingerprint === null) {
    const status = await claimProfileIdentity(root, profile, identity);

    if (status !== "ready") return profileInfo(profile, status);
  }

  return profileInfo(profile, "ready", native.loginExpiresAt ?? null);
}

async function readSettingFingerprint(file: string): Promise<string> {
  const stat = await fs.stat(file).catch((error: unknown) => {
    if (missing(error)) return null;
    throw error;
  });

  if (stat === null) return "absent";

  if (!stat.isFile() || stat.size > 256 * 1024)
    unavailable("Claude settings could not be verified for this chat.");

  const source = await fs.readFile(file, "utf8");

  const parsed = (() => {
    try {
      return settingsSchema.safeParse(JSON.parse(source));
    } catch {
      return null;
    }
  })();

  if (!parsed?.success)
    unavailable("Claude settings could not be verified for this chat.");

  for (const key of Object.keys(parsed.data)) {
    if (
      alternateSetting.test(key) &&
      !(key === "forceLoginMethod" && parsed.data[key] === "claudeai")
    )
      unavailable(`The Claude settings include a conflicting ${key}.`);
  }

  for (const name of Object.keys(parsed.data.env ?? {})) {
    if (
      alternateEnvironment.test(name) ||
      name === "CLAUDE_CONFIG_DIR" ||
      name === "ANTHROPIC_CONFIG_DIR" ||
      name === executableVariable
    )
      unavailable(`The Claude settings include a conflicting ${name}.`);
  }

  return `${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
}

async function metadataKey(file: string): Promise<string> {
  const stat = await fs.lstat(file).catch((error: unknown) => {
    if (missing(error)) return null;
    throw error;
  });

  return stat === null
    ? "absent"
    : `${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
}

async function checkedProfile(args: {
  root: string;
  stored: StoredProfile;
  config: LaunchConfig;
  cwd?: string;
  force?: boolean;
}): Promise<ClaudeProfile> {
  const { root, stored, config, cwd } = args;

  if (stored.disabledAt !== undefined)
    return profileInfo(stored, "unavailable");

  const configDir =
    config.configDirectory ??
    (stored.location.kind === "existing"
      ? stored.location.effectiveDirectory
      : null);

  if (configDir === null) return profileInfo(stored, "unavailable");

  const projectSettings =
    cwd === undefined
      ? []
      : [
          path.join(cwd, ".claude", "settings.json"),
          path.join(cwd, ".claude", "settings.local.json"),
        ];

  const [userSettings, credentials, nativeConfig] = await Promise.all([
    readSettingFingerprint(path.join(configDir, "settings.json")),
    metadataKey(path.join(configDir, ".credentials.json")),
    metadataKey(
      path.join(
        stored.location.kind === "existing" &&
          stored.location.configuration === null
          ? (config.env.HOME ?? os.homedir())
          : configDir,
        ".claude.json",
      ),
    ),
    ...projectSettings.map(readSettingFingerprint),
  ]);

  const key = JSON.stringify([
    stored.fingerprint,
    config.executable,
    userSettings,
    credentials,
    nativeConfig,
  ]);

  const retained = state(root);
  const index = stored.id;
  const current = retained.checks.get(index);
  const now = Date.now();

  if (
    !args.force &&
    current?.key === key &&
    current.profile.status === "ready" &&
    now - current.checkedAt < 60_000 &&
    (current.profile.loginExpiresAt === null ||
      Date.parse(current.profile.loginExpiresAt) > now)
  )
    return current.profile;

  const pendingKey = JSON.stringify([index, key]);
  const pending = retained.pending.get(pendingKey);

  if (pending !== undefined) return pending;

  const operation = inspectProfile(root, stored, config, config.profilePath)
    .then((profile) => {
      retained.checks.set(index, { key, profile, checkedAt: Date.now() });

      return profile;
    })
    .finally(() => retained.pending.delete(pendingKey));

  retained.pending.set(pendingKey, operation);

  return operation;
}

function profileRoot(dataDir: string): string {
  return path.join(dataDir, "native-claude-profiles");
}

function inheritedEnvironment(
  options: CommandDispatchOptions,
): NodeJS.ProcessEnv {
  return { ...process.env, ...options.runtimeManager.getShellEnv() };
}

export async function manageClaudeProfiles(
  request: ClaudeProfileManagementRequest,
  options: CommandDispatchOptions,
): Promise<ClaudeProfileManagementResult> {
  if (request.action === "disable") {
    const disabledAt = await disableClaudeProfile({
      profileId: request.profileId,
      options,
    });

    return { action: "disable", profileId: request.profileId, disabledAt };
  }

  const root = profileRoot(options.dataDir);

  if (request.action === "remove") {
    await removeProfile(root, request.profileId);

    return { action: "remove", profileId: request.profileId };
  }

  const env = inheritedEnvironment(options);
  const executable = await nativeExecutable(env);

  if (request.action === "list") {
    if (executable === null && !supportsNativeProfiles())
      return { action: "list", supported: false, profiles: [] };

    const profiles = await Promise.all(
      (await listStoredProfiles(root))
        .filter((profile) => !profile.removed)
        .map(async (profile) => {
          if (executable === null || profile.disabledAt !== undefined)
            return profileInfo(profile, "unavailable");

          try {
            assertDirectEnv(env);
            const config = await launchConfig(root, profile, env, executable);

            return await checkedProfile({ root, stored: profile, config });
          } catch {
            return profileInfo(profile, "unavailable");
          }
        }),
    );

    return {
      action: "list",
      supported: executable !== null,
      profiles: profiles.filter((profile) => profile.status !== "removed"),
    };
  }

  if (executable === null)
    unavailable("Native Claude accounts are unavailable on this device.");

  assertDirectEnv(env);
  await privateDirectory(root, request.action === "add");

  if (request.action === "add") {
    const id = randomUUID();
    const dir = profilePath(root, id);
    await fs.mkdir(dir, { mode: 0o700 });
    const platformDirectory = path.join(dir, "platform");
    await privateDirectory(platformDirectory, true);

    let profile: StoredProfile = {
      id,
      label: request.label,
      location: { kind: "separate" },
      fingerprint: null,
    };

    if (request.adoptExisting) {
      const native = await readNativeStatus({
        executable,
        profilePath: dir,
        platformDirectory,
        env: { ...env, ANTHROPIC_CONFIG_DIR: platformDirectory },
      });

      const identity = native === null ? null : fingerprint(native);

      if (
        identity === null ||
        native === null ||
        (env.CLAUDE_CONFIG_DIR && !path.isAbsolute(env.CLAUDE_CONFIG_DIR))
      )
        unavailable(
          "Sign in to Claude on this device before using the existing login.",
        );
      profile = {
        ...profile,
        location: {
          kind: "existing",
          configuration: env.CLAUDE_CONFIG_DIR ?? null,
          effectiveDirectory: native.configDirectory,
        },
      };
      const status = await claimProfileIdentity(root, profile, identity);

      if (status === "duplicate-account") {
        await fs.rmdir(platformDirectory);
        await fs.rmdir(dir);
        unavailable(duplicateAccountMessage);
      }

      if (status !== "ready")
        unavailable("The Claude account changed during setup. Try again.");
      profile = { ...profile, fingerprint: identity };
    } else {
      await privateDirectory(path.join(dir, "claude"), true);
      await saveProfile(dir, profile);
    }

    const config = await launchConfig(root, profile, env, executable);

    return {
      action: "add",
      profile: await checkedProfile({ root, stored: profile, config }),
    };
  }

  const stored = await loadProfile(root, request.profileId);

  if (stored.disabledAt !== undefined) {
    if (request.action === "status")
      return { action: "status", profile: profileInfo(stored, "unavailable") };

    unavailable("This Claude account is disabled.");
  }

  if (stored.removed) {
    if (request.action === "status")
      return { action: "status", profile: profileInfo(stored, "removed") };

    unavailable("This Claude account was removed.");
  }

  const config = await launchConfig(root, stored, env, executable);
  const retained = state(root);
  const active = retained.jobs.get(stored.id);

  if (request.action === "status")
    return {
      action: "status",
      profile: await checkedProfile({ root, stored, config, force: true }),
    };

  if (request.action === "loginCancel" && active?.state === "running") {
    active.state = "idle";
    active.child.kill("SIGTERM");
  }

  let localSignInCommand: string | undefined;

  if (request.action === "loginStart")
    await withProfileIdentityLock(root, async () => {
      const current = await loadProfile(root, stored.id);

      if (current.disabledAt !== undefined)
        unavailable("This Claude account is disabled.");

      if (current.removed) unavailable("This Claude account was removed.");

      const active = retained.jobs.get(current.id);

      if (active?.state === "running") return;

      if (
        active !== undefined &&
        active.child.exitCode === null &&
        active.child.signalCode === null
      )
        unavailable("Claude sign-in is still closing. Try again in a moment.");

      const existingProfileIds =
        current.fingerprint !== null && current.location.kind === "existing"
          ? new Set(
              (await listStoredProfiles(root))
                .filter((profile) => profile.location.kind === "existing")
                .map((profile) => profile.id),
            )
          : null;

      if (
        current.fingerprint !== null &&
        hasActiveChatsForProfile({
          retained,
          current,
          existingProfileIds,
          options,
        })
      )
        unavailable(
          "Wait for this Claude account's chats to finish before signing in again.",
        );

      const args = ["auth", "login", "--claudeai"];

      if (os.platform() === "linux") {
        const configDir = config.env.CLAUDE_CONFIG_DIR;

        const posix = (argv: string[]) =>
          terminalStartCommandText("posix", { mode: "argv", argv });

        const login = posix([
          "env",
          "-u",
          "CLAUDE_CONFIG_DIR",
          ...(configDir ? ["CLAUDE_CONFIG_DIR=" + configDir] : []),
          "ANTHROPIC_CONFIG_DIR=" + config.platformDirectory,
          config.executable,
          ...args,
        ]);

        localSignInCommand =
          "(" + posix(["cd", "--", config.profilePath]) + " && " + login + ")";
        retained.checks.delete(stored.id);

        return;
      }

      const launch = resolveWorkloadQosLaunch({
        command: config.executable,
        args,
        cwd: config.profilePath,
        env: config.env,
      });

      const child = spawn(launch.command, launch.args, {
        cwd: config.profilePath,
        env: config.env,
        stdio: "ignore",
        timeout: 180_000,
      });

      const job: LoginJob = {
        state: "running",
        child,
        locationKind: current.location.kind,
      };

      retained.jobs.set(stored.id, job);
      retained.checks.clear();
      child.once("error", () => {
        if (job.state === "running") job.state = "failed";
      });
      child.once("exit", (code) => {
        if (job.state === "running")
          job.state = code === 0 ? "finished" : "failed";
        retained.checks.clear();
      });
    });

  const loginState = retained.jobs.get(stored.id)?.state ?? "idle";

  return {
    action: request.action,
    profile:
      loginState === "running"
        ? profileInfo(stored, "sign-in-required")
        : await checkedProfile({
            root,
            stored,
            config,
            force: loginState === "finished",
          }),
    loginState,
    ...(localSignInCommand === undefined ? {} : { localSignInCommand }),
  };
}

export async function withClaudeProfileEnvironment(args: {
  options: CommandDispatchOptions;
  allowRemoved?: boolean;
  context: {
    claudeProfileBinding?: { profileId: string };
    providerId: string;
    contributedEnv: HostDaemonContributedEnvEntry[];
    workspaceContext?: { workspacePath: string };
  };
}): Promise<HostDaemonContributedEnvEntry[]> {
  const { context, options } = args;

  if (context.claudeProfileBinding === undefined) return context.contributedEnv;

  if (context.providerId !== "claude-code")
    unavailable("Native Claude accounts require the Claude provider.");

  const env = inheritedEnvironment(options);
  assertDirectEnv(env);

  for (const entry of context.contributedEnv) {
    if (
      alternateEnvironment.test(entry.name) ||
      [
        "CLAUDE_CONFIG_DIR",
        "ANTHROPIC_CONFIG_DIR",
        executableVariable,
        allowUnverifiedVersionVariable,
        "PATH",
        "HOME",
        "XDG_CONFIG_HOME",
      ].includes(entry.name)
    )
      unavailable(`The chat environment includes a conflicting ${entry.name}.`);
  }

  const executable = await nativeExecutable(env);

  if (executable === null)
    unavailable("Native Claude accounts are unavailable on this device.");

  const root = profileRoot(options.dataDir);
  await privateDirectory(root);

  const stored = await loadProfile(
    root,
    context.claudeProfileBinding.profileId,
  );

  if (stored.disabledAt !== undefined)
    unavailable("This Claude account is disabled.");

  if (stored.removed && (!args.allowRemoved || stored.fingerprint === null))
    unavailable("This Claude account was removed.");

  if (state(root).jobs.get(stored.id)?.state === "running")
    unavailable(
      "Finish signing in to the selected Claude account and try again.",
    );

  const config = await launchConfig(root, stored, env, executable);

  const status = await checkedProfile({
    root,
    stored,
    config,
    ...(context.workspaceContext === undefined
      ? {}
      : { cwd: context.workspaceContext.workspacePath }),
  });

  if (status.status === "wrong-account")
    unavailable(
      "Claude signed in to a different account. Sign in again with the account this chat uses.",
    );

  if (status.status === "duplicate-account")
    unavailable(duplicateAccountMessage);

  if (status.status === "check-timed-out")
    unavailable(
      "Claude took too long to check the account this chat uses. Try again.",
    );

  if (status.status !== "ready")
    unavailable("Sign in again to the Claude account this chat uses.");

  if ((await loadProfile(root, stored.id)).disabledAt !== undefined)
    unavailable("This Claude account is disabled.");

  const binding = {
    [executableVariable]: executable,
    ...(config.configDirectory === undefined
      ? {}
      : { CLAUDE_CONFIG_DIR: config.configDirectory }),
    ANTHROPIC_CONFIG_DIR: config.platformDirectory,
  };

  return [
    ...context.contributedEnv,
    ...Object.entries(binding).map(
      ([name, value]): HostDaemonContributedEnvEntry => ({
        name,
        value,
        source: { core: "machine-environment" },
        reason: "Selected native Claude account",
      }),
    ),
  ];
}
