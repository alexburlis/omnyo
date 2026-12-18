import { execAbsoluteFileWithQos } from "./lib/exec-absolute-file.js";
import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { HOST_DAEMON_PROTOCOL_VERSION } from "@omnyo/host-daemon-contract";
import {
  readRuntimeIdentity,
  verifyWorkerRuntimeIdentity,
} from "@omnyo/server-archive";
import { writeAtomicFile } from "./lib/atomic-json.js";
import { rewriteLaunchAgentPlistForOmnyoApp } from "./macos-launch-agent-repair.js";
import {
  defaultCanonicalPath,
  defaultReaddir,
  defaultReadFile,
  findMatchingLaunchAgent,
  isMacosAppReplaced,
  standaloneBundle,
} from "./macos-permissions.js";
import {
  bundleForMode,
  currentMode,
  executableForMode,
  type MacInstallMode,
  standaloneIdentifier,
  verifyWorkerApp,
} from "./macos-worker-app.js";
import { parseLaunchdPlist } from "./server-move/service-definition.js";
import { defaultDetachedProcessSpawner } from "./server-move/service-manager.js";

export interface WorkerProfile {
  dataDir: string;
  serverUrl: string;
  hostId: string;
  port: number;
  uid: number;
}

function labelFor(profile: WorkerProfile) {
  const host = new URL(profile.serverUrl).host.replace(/[^a-zA-Z0-9.-]/gu, "-");

  return (
    "app.omnyo.host-daemon." +
    (host + "-" + profile.hostId).replace(/[^a-zA-Z0-9_-]/gu, "-")
  );
}

export function prepareWorkerSwitch(
  profile: WorkerProfile,
  content: string,
  prefix: string,
  node: string,
  mode: MacInstallMode = currentMode,
) {
  const label = labelFor(profile);
  const parsed = parseLaunchdPlist(content);

  const supervisor = join(
    prefix,
    "lib/node_modules/omnyo-app/dist/launchd-supervisor.mjs",
  );

  const env = parsed?.environment;
  const args = parsed?.programArguments;
  const source = args?.[0];

  const wrapped =
    source === executableForMode("desktop") ||
    source === executableForMode("worker");

  const native =
    source === executableForMode("worker") ||
    (!wrapped && currentMode === "worker");

  const legacySupervisor = join(profile.dataDir, "bin/launchd-supervisor.mjs");

  const existingSupervisor =
    args?.[1] === legacySupervisor ? legacySupervisor : supervisor;

  const associated = /<key>\s*AssociatedBundleIdentifiers\s*<\/key>/u.test(
    content,
  );

  const workerAssociation =
    /<key>AssociatedBundleIdentifiers<\/key>\s*<string>dev\.omnyo\.worker<\/string>/u;

  const expected = [
    ...(wrapped ? [source, existingSupervisor, "--"] : []),
    node,
    join(prefix, "bin/omnyo-app"),
    "host-daemon",
    "--auto-update",
    "--host-daemon-port",
    String(profile.port),
    "--server-url",
    args?.at(-1),
  ];

  if (
    !parsed ||
    !args ||
    !env ||
    parsed.unitName !== label ||
    (associated && (!wrapped || !native || !workerAssociation.test(content))) ||
    (wrapped && !native && env.ELECTRON_RUN_AS_NODE !== "1") ||
    (!wrapped && env.ELECTRON_RUN_AS_NODE !== undefined) ||
    env.OMNYO_DATA_DIR !== profile.dataDir ||
    env.OMNYO_APP_NPM_PREFIX !== prefix ||
    (env.OMNYO_MACOS_APP_BUNDLE !== undefined &&
      env.OMNYO_MACOS_APP_BUNDLE !== standaloneBundle) ||
    (native && !wrapped && env.OMNYO_MACOS_APP_BUNDLE !== standaloneBundle) ||
    Object.keys(env).some(
      (key) =>
        ![
          "OMNYO_DATA_DIR",
          "OMNYO_APP_NPM_PREFIX",
          native ? "OMNYO_MACOS_APP_BUNDLE" : "ELECTRON_RUN_AS_NODE",
        ].includes(key),
    ) ||
    JSON.stringify(args) !== JSON.stringify(expected) ||
    new URL(args.at(-1) ?? "").href !== new URL(profile.serverUrl).href ||
    /<key>\s*(?:Program|UserName|GroupName|Disabled|RootDirectory)\s*<\/key>/u.test(
      content,
    )
  )
    throw new Error("Unrecognized worker service");

  let plistContent = content;

  if (mode === "worker") {
    plistContent = content.replace(
      /<key>ELECTRON_RUN_AS_NODE<\/key>\s*<string>1<\/string>/u,
      "",
    );

    if (/<key>\s*ELECTRON_RUN_AS_NODE\s*<\/key>/u.test(plistContent))
      throw new Error("Unrecognized Electron service");
  } else {
    plistContent = content
      .replace(workerAssociation, "")
      .replace(
        /<key>OMNYO_MACOS_APP_BUNDLE<\/key>\s*<string>\/Applications\/OmnyoWorker\.app<\/string>/u,
        "",
      );

    if (
      /<key>\s*(?:AssociatedBundleIdentifiers|OMNYO_MACOS_APP_BUNDLE)\s*<\/key>/u.test(
        plistContent,
      )
    )
      throw new Error("Unrecognized worker ownership");
  }

  const plan = rewriteLaunchAgentPlistForOmnyoApp({
    plistContent,
    appExecutable: executableForMode(mode),
    supervisorPath:
      mode === "worker" && native && wrapped ? existingSupervisor : supervisor,
    ...(mode === "worker" && { nativeBundleIdentifier: standaloneIdentifier }),
  });

  return { ...plan, changed: plan.content !== content, source };
}

export async function inspectWorkerService(
  profile: WorkerProfile,
  mode: MacInstallMode,
) {
  const label = labelFor(profile);
  const prefix = join(await realpath(profile.dataDir), "npm");
  const root = join(prefix, "lib/node_modules/omnyo-app");

  const match = findMatchingLaunchAgent({
    homeDir: homedir(),
    dataDir: profile.dataDir,
    readdir: defaultReaddir,
    readFile: defaultReadFile,
    canonicalPath: defaultCanonicalPath,
    requireUnique: true,
  });

  const path = join(homedir(), "Library/LaunchAgents", label + ".plist");
  const info = await lstat(path);

  if (
    !match ||
    match.plistPath !== path ||
    !info.isFile() ||
    info.uid !== profile.uid ||
    (info.mode & 0o022) !== 0
  )
    throw new Error("Worker login item ownership changed");
  const before = await readFile(path, "utf8");
  const executable = executableForMode(mode);

  const plan = prepareWorkerSwitch(
    profile,
    before,
    prefix,
    process.execPath,
    mode,
  );

  const target = `gui/${profile.uid}/${label}`;

  const [identity, service, signedSupervisor] = await Promise.all([
    verifyWorkerRuntimeIdentity(root, await readRuntimeIdentity(root)),
    execAbsoluteFileWithQos("/bin/launchctl", ["print", target], {
      timeout: 5000,
    }),
    verifyWorkerApp(bundleForMode(mode)),
  ]);

  if (identity.hostDaemonProtocolVersion !== HOST_DAEMON_PROTOCOL_VERSION)
    throw new Error("Incompatible worker runtime");

  if (signedSupervisor.kind === "native") {
    if (plan.source !== executableForMode("desktop"))
      await execAbsoluteFileWithQos(executable, ["status", profile.hostId], {
        timeout: 30_000,
      });
  } else if (
    !identity.files.some(
      (f) =>
        f.path === "dist/launchd-supervisor.mjs" &&
        f.sha256 === signedSupervisor.sha256,
    )
  )
    throw new Error("Missing verified worker supervisor");
  const pid = /^\s*pid = (\d+)$/mu.exec(service.stdout)?.[1];

  if (!pid || !service.stdout.includes("path = " + path + "\n"))
    throw new Error("No running worker login item");

  const table = await execAbsoluteFileWithQos(
    "/bin/ps",
    ["-axo", "pid=,ppid=,comm="],
    {
      timeout: 5000,
      maxBuffer: 4 * 1024 * 1024,
    },
  );

  const parents = new Map<string, { parent: string; executable: string }>();

  for (const line of table.stdout.split("\n")) {
    const row = /^\s*(\d+)\s+(\d+)\s+(.+)$/u.exec(line);

    if (row?.[1] && row[2] && row[3])
      parents.set(row[1], { parent: row[2], executable: row[3] });
  }

  let cursor = String(process.pid);

  for (let depth = 0; cursor !== pid && depth < 32; depth++)
    cursor = parents.get(cursor)?.parent ?? "0";
  const current = parents.get(pid)?.executable;

  if (cursor !== pid || !current || current !== plan.source)
    throw new Error("Running service belongs to a different process");

  return {
    path,
    label,
    before,
    after: plan.content,
    executable,
    pid,
    active:
      !plan.changed &&
      current === executable &&
      !(await isMacosAppReplaced(Number(pid), executable)),
  };
}

export const workerDigest = (data: string) =>
  createHash("sha256").update(data).digest("hex");

export const workerRestartScript = String.raw`set -eu
domain=$1 label=$2 plist=$3 dir=$4 old=$5 new=$6 expected=$7
target="$domain/$label"
matches() {
  [ -f "$1" ] && [ ! -L "$1" ] && [ "$(shasum -a 256 < "$1" | cut -d ' ' -f 1)" = "$2" ]
}
replace() {
  matches "$plist" "$1" && matches "$dir/$2" "$3" || return 1
  temp=$(mktemp "$plist.XXXXXX")
  cp "$dir/$2" "$temp" && chmod 600 "$temp" && matches "$temp" "$3" && matches "$plist" "$1" && mv "$temp" "$plist"
}
bootstrap() {
  for i in 1 2 3 4 5; do
    launchctl bootstrap "$domain" "$plist" && return 0
    sleep 1
  done
  return 1
}
launchctl print "$target" | grep -Eq "^[[:space:]]*pid = $expected$" || exit 1
replace "$old" next "$new"
if ! launchctl bootout "$target"; then
  replace "$new" original "$old"
  exit 1
fi
if bootstrap; then
  for i in $(seq 1 90); do
    [ ! -d "$dir/decision" ] || exit 0
    sleep 1
  done
fi
mkdir "$dir/decision" || exit 0
matches "$plist" "$new" && matches "$dir/original" "$old" || exit 1
if launchctl print "$target" >/dev/null 2>&1; then
  [ "$(launchctl print "$target" | sed -n 's/^[[:space:]]*program = //p')" = "$8" ] || exit 1
  launchctl bootout "$target"
fi
replace "$new" original "$old"
bootstrap
`;

export async function startWorkerSwitch(
  profile: WorkerProfile,
  plan: Awaited<ReturnType<typeof inspectWorkerService>>,
  dir: string,
) {
  await mkdir(dir, { mode: 0o700 });
  await Promise.all([
    writeAtomicFile(join(dir, "original"), plan.before, { sync: true }),
    writeAtomicFile(join(dir, "next"), plan.after, { sync: true }),
  ]);
  await execAbsoluteFileWithQos("/usr/bin/plutil", [
    "-lint",
    join(dir, "next"),
  ]);
  await defaultDetachedProcessSpawner({
    command: "/bin/sh",
    args: [
      "-c",
      workerRestartScript,
      "omnyo-worker-setup",
      `gui/${profile.uid}`,
      plan.label,
      plan.path,
      dir,
      workerDigest(plan.before),
      workerDigest(plan.after),
      plan.pid,
      plan.executable,
    ],
    env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin" },
    logPath: join(dir, "restart.log"),
  });
}
