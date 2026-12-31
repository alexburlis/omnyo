import { posix } from "node:path";
import type {
  ObservedProcess,
  OrphanDaemon,
  OrphanDaemonDisposition,
  OrphanDaemonKind,
  ProcessRole,
} from "./contract";
import { redact } from "./lib/redact";
import { LEGACY_PROCESS_TAGS_IMPORTER_V1 } from "./legacy-process-tags-v1";

const STARTED_AT = "[A-Z][a-z]{2}\\s+[A-Z][a-z]{2}\\s+\\d{1,2}\\s+\\d{2}:\\d{2}:\\d{2}\\s+\\d{4}";

const CPU_TIME = "(?:\\d+-)?(?:\\d+:)?\\d+:\\d+(?:\\.\\d+)?";

const LINEAGE_ROW = new RegExp(`^\\s*(\\d+)\\s+(\\d+)\\s+(${STARTED_AT})\\s+(${CPU_TIME})\\s*$`);

const USAGE_ROW = new RegExp(
  `^\\s*(\\d+)\\s+(\\d+)\\s+(${STARTED_AT})\\s+(${CPU_TIME})\\s+(\\S.*?)\\s*$`,
);

const COMBINED_USAGE_ROW = new RegExp(
  `^\\s*(\\d+)\\s+(\\d+)\\s+(\\d+)\\s+(${STARTED_AT})\\s+(${CPU_TIME})\\s+(\\d+)\\s+(\\S+)\\s+(.{16})\\s(.*)$`,
);

const EXECUTABLE_ROW = new RegExp(`^\\s*(\\d+)\\s+(${STARTED_AT})\\s+(\\d+)\\s+(\\S+)\\s+(.*)$`);

const COMMAND_ROW = new RegExp(`^\\s*(\\d+)\\s+(${STARTED_AT})\\s(.*)$`);

const TAG_ROW = /^(\d+)\t([^\t]*)\t([^\t]*)\t([^\t]*)$/;

const TOP_ROW = /^\s*(\d+)\s+(\d+(?:\.\d+)?)([BKMGT]?)[+-]?\s*$/;

const THREAD_ID = /^[A-Za-z0-9_-]{1,128}$/;

const ENVIRONMENT_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

const CONTROL_CHARACTERS = /\p{Cc}/gu;

const CPU_UNIT_SECONDS = [1, 60, 3600, 86_400];

const MEMORY_UNIT_BYTES = new Map([
  ["", 1],
  ["B", 1],
  ["K", 1024],
  ["M", 1024 ** 2],
  ["G", 1024 ** 3],
  ["T", 1024 ** 4],
]);

const AGENT_EXECUTABLES = new Set(["claude", "codex"]);

const SHELL_EXECUTABLES = new Set(["zsh", "bash", "sh", "dash", "fish"]);

const SHARED_DAEMON_EXECUTABLES = new Set([
  "adb",
  "dirmngr",
  "gpg-agent",
  "keyboxd",
  "op",
  "scdaemon",
]);

const BRIDGE_WORKERS = ["omnyo-provider-bridge-worker"];

const HOST_DAEMON_MARKERS = ["omnyo-host-daemon", "host-daemon/dist/"];

export const ORPHAN_DAEMON_MIN_AGE_MS = 24 * 60 * 60 * 1000;

const COMMAND_INPUT_LIMIT = 4096;

const COMMAND_DISPLAY_LIMIT = 160;

export const READ_TAGS_PERL = String.raw`
${LEGACY_PROCESS_TAGS_IMPORTER_V1}
my $usage = $ARGV[0] eq "--usage";
shift @ARGV if $usage;
my $size = 1 << 20;
my $buffer = "\0" x $size;
for my $pid (@ARGV) {
  my $mib = pack("i3", 1, 49, $pid);
  my $length = pack("Q", $size);
  next if syscall(202, $mib, 3, $buffer, $length, 0, 0) != 0;
  my %tags;
  for my $entry (split /\0+/, substr($buffer, 4, unpack("Q", $length) - 4)) {
    read_process_tag_v1(\%tags, $entry);
    if ($usage && $entry =~ /^OMNYO_ACP_DYNAMIC_TOOL_THREAD_ID=([A-Za-z0-9_-]{1,128})$/) {
      print "!acp\t$pid\t$1\n";
    }
  }
  if (!eval { import_legacy_process_tags_v1(\%tags); 1 }) {
    print "!ownership\t$pid\n";
    next;
  }
  next unless %tags;
  print join("\t", $pid, map { $tags{$_} // "" } qw(OMNYO_THREAD_ID OMNYO_THREAD_STORAGE OMNYO_KEEP_RUNNING)), "\n";
}
`;

export type LineageRow = {
  pid: number;
  ppid: number;
  startedAt: string;
  cpuSeconds: number;
};

export type ProcessTags = {
  threadId: string | null;
  storage: string | null;
  keepRequested: boolean;
};

export type ExecutableRow = {
  pid: number;
  startedAt: string;
  rssBytes: number;
  zombie: boolean;
  comm: string;
};

export type CommandRow = { pid: number; startedAt: string; command: string };

export type ProcessRow = LineageRow &
  ProcessTags & {
    details: { rssBytes: number; comm: string; command: string } | null;
  };

export type ScanContext = {
  dataDir: string;
  selfPid: number;
  unverifiedPids?: ReadonlySet<number>;
  protectedPids?: ReadonlySet<number>;
  now?: number;
  minOrphanAgeMs?: number;
};

export type ClassifiedProcess = Omit<ObservedProcess, "memoryBytes" | "memorySource"> & {
  rssBytes: number;
};

function normalizeStartedAt(value: string): string {
  return value.replace(/\s+/g, " ");
}

function parseCpuSeconds(value: string): number {
  return value
    .split(/[-:]/)
    .reverse()
    .reduce((total, part, index) => total + Number(part) * (CPU_UNIT_SECONDS[index] ?? 0), 0);
}

export function parseLineageRow(line: string): LineageRow | null {
  const match = LINEAGE_ROW.exec(line);

  if (match === null) return null;

  return {
    pid: Number(match[1]),
    ppid: Number(match[2]),
    startedAt: normalizeStartedAt(match[3] ?? ""),
    cpuSeconds: parseCpuSeconds(match[4] ?? ""),
  };
}

export type UsageRow = LineageRow & { name: string };

export type CombinedProcessRow = LineageRow & {
  pgid: number;
  rssBytes: number;
  zombie: boolean;
  ucomm: string;
  comm: string;
  command: string;
};

export function deriveCommFromCommand(ucomm: string, command: string): string {
  const name = ucomm.trim();
  const cmd = command.trimStart();

  if (cmd === "") return name || "process";

  if (name !== "") {
    if (cmd === name || cmd.startsWith(`${name} `)) return name;

    const marker = `/${name}`;
    let from = 0;

    while (from < cmd.length) {
      const index = cmd.indexOf(marker, from);

      if (index === -1) break;
      let end = index + marker.length;

      // INVARIANT: only extend past ucomm when macOS truncated it at the 16-char BSD limit.
      if (end < cmd.length && !/\s/.test(cmd[end] ?? "") && name.length >= 16) {
        while (end < cmd.length && !/\s/.test(cmd[end] ?? "")) end += 1;
      }

      if (end === cmd.length || /\s/.test(cmd[end] ?? "")) {
        return cmd.slice(0, end);
      }

      from = index + 1;
    }
  }

  return /^\S+/.exec(cmd)?.[0] ?? (name || "process");
}

export function parseCombinedUsageRow(line: string): CombinedProcessRow | null {
  const match = COMBINED_USAGE_ROW.exec(line);

  if (match === null) return null;

  const ucomm = (match[8] ?? "").trimEnd();
  const command = (match[9] ?? "").trimStart();

  return {
    pid: Number(match[1]),
    ppid: Number(match[2]),
    pgid: Number(match[3]),
    startedAt: normalizeStartedAt(match[4] ?? ""),
    cpuSeconds: parseCpuSeconds(match[5] ?? ""),
    rssBytes: Number(match[6]) * 1024,
    zombie: (match[7] ?? "").includes("Z"),
    ucomm,
    comm: deriveCommFromCommand(ucomm, command),
    command,
  };
}

export function toUsageRow(row: CombinedProcessRow): UsageRow {
  return {
    pid: row.pid,
    ppid: row.ppid,
    startedAt: row.startedAt,
    cpuSeconds: row.cpuSeconds,
    name: safeExecutableName(row.ucomm),
  };
}

export function combinedToProcessRow(
  row: CombinedProcessRow,
  tags: ProcessTags | undefined,
): ProcessRow {
  return {
    pid: row.pid,
    ppid: row.ppid,
    startedAt: row.startedAt,
    cpuSeconds: row.cpuSeconds,
    threadId: tags?.threadId ?? null,
    storage: tags?.storage ?? null,
    keepRequested: tags?.keepRequested ?? false,
    details: row.zombie ? null : { rssBytes: row.rssBytes, comm: row.comm, command: row.command },
  };
}

export function parseUsageRow(line: string): UsageRow | null {
  const match = USAGE_ROW.exec(line);

  if (match === null) return null;

  return {
    pid: Number(match[1]),
    ppid: Number(match[2]),
    startedAt: normalizeStartedAt(match[3] ?? ""),
    cpuSeconds: parseCpuSeconds(match[4] ?? ""),
    name: safeExecutableName(match[5] ?? ""),
  };
}

export function parseTagFailureRow(line: string): number | null {
  const match = /^!ownership\t(\d+)$/.exec(line);

  return match === null ? null : Number(match[1]);
}

export function parseTagRow(line: string): (ProcessTags & { pid: number }) | null {
  const match = TAG_ROW.exec(line);

  if (match === null) return null;

  return {
    pid: Number(match[1]),
    threadId: match[2] || null,
    storage: match[3] || null,
    keepRequested: match[4] === "1",
  };
}

export function parseExecutableRow(line: string): ExecutableRow | null {
  const match = EXECUTABLE_ROW.exec(line);

  if (match === null) return null;

  return {
    pid: Number(match[1]),
    startedAt: normalizeStartedAt(match[2] ?? ""),
    rssBytes: Number(match[3]) * 1024,
    zombie: (match[4] ?? "").includes("Z"),
    comm: match[5]?.trim() ?? "",
  };
}

export function parseCommandRow(line: string): CommandRow | null {
  const match = COMMAND_ROW.exec(line);

  if (match === null) return null;

  return {
    pid: Number(match[1]),
    startedAt: normalizeStartedAt(match[2] ?? ""),
    command: (match[3] ?? "").trimStart(),
  };
}

export function parseTopRow(line: string): { pid: number; bytes: number } | null {
  const match = TOP_ROW.exec(line);

  if (match === null) return null;

  return {
    pid: Number(match[1]),
    bytes: Math.round(Number(match[2]) * (MEMORY_UNIT_BYTES.get(match[3] ?? "") ?? 1)),
  };
}

export function joinProcessRows(
  lineage: readonly LineageRow[],
  tags: ReadonlyMap<number, ProcessTags>,
  executables: ReadonlyMap<number, ExecutableRow>,
  commands: ReadonlyMap<number, CommandRow>,
): ProcessRow[] {
  return lineage.map((row) => {
    const executable = executables.get(row.pid);
    const command = commands.get(row.pid);

    const joined =
      executable !== undefined &&
      command !== undefined &&
      executable.startedAt === row.startedAt &&
      command.startedAt === row.startedAt &&
      !executable.zombie;

    return {
      ...row,
      threadId: tags.get(row.pid)?.threadId ?? null,
      storage: tags.get(row.pid)?.storage ?? null,
      keepRequested: tags.get(row.pid)?.keepRequested ?? false,
      details: joined
        ? { rssBytes: executable.rssBytes, comm: executable.comm, command: command.command }
        : null,
    };
  });
}

function* lineage(
  start: ProcessRow,
  byPid: ReadonlyMap<number, ProcessRow>,
): Generator<ProcessRow> {
  const seen = new Set<number>();
  let current: ProcessRow | undefined = start;

  while (current !== undefined && !seen.has(current.pid)) {
    seen.add(current.pid);

    yield current;

    current = byPid.get(current.ppid);
  }
}

function executableNames(row: ProcessRow): string[] {
  if (row.details === null) return [];

  const argv0 = /^\S+/.exec(row.details.command)?.[0] ?? "";

  return [row.details.comm, argv0].map((path) => posix.basename(path).replace(/^-/, ""));
}

function isBridgeWorker(row: ProcessRow): boolean {
  const command = row.details?.command;

  return command !== undefined && BRIDGE_WORKERS.some((name) => command.includes(name));
}

function isAgent(row: ProcessRow, byPid: ReadonlyMap<number, ProcessRow>): boolean {
  if (!executableNames(row).some((name) => AGENT_EXECUTABLES.has(name))) return false;

  return [...lineage(row, byPid)].some((ancestor) => ancestor !== row && isBridgeWorker(ancestor));
}

function isSharedProcess(row: ProcessRow): boolean {
  if (row.details === null) return false;

  const { comm, command } = row.details;

  // The shared monitor can inherit a chat tag. Viewer and test launches have their own arguments.
  if (comm.endsWith("/RunShelf.app/Contents/MacOS/RunShelf"))
    return command === comm || command === comm + " --open-settings";

  return executableNames(row).some((name) => SHARED_DAEMON_EXECUTABLES.has(name));
}

function isShell(row: ProcessRow): boolean {
  return executableNames(row).some((name) => SHELL_EXECUTABLES.has(name));
}

function roleOf(row: ProcessRow, byPid: ReadonlyMap<number, ProcessRow>): ProcessRole {
  if (isAgent(row, byPid)) return "agent";

  let child = row;

  for (const ancestor of lineage(row, byPid)) {
    if (ancestor === row) continue;

    if (isAgent(ancestor, byPid)) return isShell(child) ? "workload" : "helper";

    child = ancestor;
  }

  return "workload";
}

function countingThreadId(row: ProcessRow, storageRoot: string): string | null {
  if (row.threadId === null || row.storage === null || !THREAD_ID.test(row.threadId)) return null;

  return posix.normalize(row.storage).startsWith(storageRoot) ? row.threadId : null;
}

function ownerThreadId(
  row: ProcessRow,
  byPid: ReadonlyMap<number, ProcessRow>,
  storageRoot: string,
): string | null {
  for (const ancestor of lineage(row, byPid)) {
    const threadId = countingThreadId(ancestor, storageRoot);

    if (threadId !== null) return threadId;
  }

  return null;
}

function scriptArgument(comm: string, command: string): string {
  let rest = (
    command.startsWith(comm) ? command.slice(comm.length) : command.replace(/^\S+/, "")
  ).trimStart();

  while (rest.startsWith("-")) rest = rest.replace(/^\S+\s*/, "");

  return rest;
}

function runsFromAppVersions(row: ProcessRow, appVersionsRoot: string): boolean {
  if (row.details === null) return false;

  const { comm, command } = row.details;

  return (
    comm.startsWith(appVersionsRoot) || scriptArgument(comm, command).startsWith(appVersionsRoot)
  );
}

export function withAcpUsageOwners(
  rows: ProcessRow[],
  proxyThreads: ReadonlyMap<number, string>,
  dataDir: string,
  unverifiedPids: ReadonlySet<number> = new Set(),
): ProcessRow[] {
  if (proxyThreads.size === 0) return rows;
  const byPid = new Map(rows.map((row) => [row.pid, row]));
  const owners = new Map<number, string | null>();
  const artifactRoot = dataDir + "/plugin-host-artifacts/omnyo--provider-acp-next/";

  for (const [pid, threadId] of proxyThreads) {
    const proxy = byPid.get(pid);

    if (!proxy?.details || unverifiedPids.has(pid)) continue;

    const args = scriptArgument(proxy.details.comm, proxy.details.command);

    if (
      !args.startsWith(artifactRoot) ||
      !/^[a-f0-9]{64}\/host\.mjs --mcp-stdio$/.test(args.slice(artifactRoot.length))
    )
      continue;
    const artifact = args.slice(0, -" --mcp-stdio".length);
    const agent = byPid.get(proxy.ppid);
    const worker = agent && byPid.get(agent.ppid);

    if (
      !agent?.details ||
      !worker?.details ||
      !isBridgeWorker(worker) ||
      !worker.details.command.includes(" " + artifact + " ")
    )
      continue;

    const previous = owners.get(agent.pid);
    owners.set(agent.pid, previous === undefined || previous === threadId ? threadId : null);
  }

  return rows.map((row) => {
    const threadId = owners.get(row.pid);

    if (!threadId || row.threadId !== null || row.storage !== null) return row;

    return { ...row, threadId, storage: posix.join(dataDir, "thread-storage", threadId) };
  });
}

export function safeExecutableName(executable: string): string {
  return posix.basename(executable).replace(CONTROL_CHARACTERS, "").slice(0, 255) || "process";
}

export function displayCommand(comm: string, command: string): string {
  const name = posix.basename(comm) || "process";

  const args = (command.startsWith(comm) ? command.slice(comm.length) : command.replace(/^\S+/, ""))
    .slice(0, COMMAND_INPUT_LIMIT)
    .replace(CONTROL_CHARACTERS, " ")
    .trim();

  const visible = [name];

  for (const token of args.split(/\s+/)) {
    if (token === "") continue;

    if (ENVIRONMENT_ASSIGNMENT.test(token)) {
      visible.push(`${token.slice(0, token.indexOf("="))}=<redacted>`, "…");
      break;
    }

    visible.push(token);
  }

  const text = redact(visible.join(" "));

  return text.length > COMMAND_DISPLAY_LIMIT
    ? `${text.slice(0, COMMAND_DISPLAY_LIMIT - 1)}…`
    : text;
}

export function classifyProcesses(
  rows: readonly ProcessRow[],
  context: ScanContext,
): ClassifiedProcess[] {
  const byPid = new Map(rows.map((row) => [row.pid, row]));
  const storageRoot = `${context.dataDir}/thread-storage/`;
  const appVersionsRoot = `${context.dataDir}/app-versions/`;
  const self = byPid.get(context.selfPid);

  const protectedPids = new Set(
    self === undefined ? [context.selfPid] : [...lineage(self, byPid)].map((row) => row.pid),
  );

  return rows.flatMap((row) => {
    if (row.details === null || protectedPids.has(row.pid)) return [];

    if ([...lineage(row, byPid)].some((ancestor) => context.unverifiedPids?.has(ancestor.pid)))
      return [];

    if (runsFromAppVersions(row, appVersionsRoot)) return [];

    if (isSharedProcess(row)) return [];

    const threadId = ownerThreadId(row, byPid, storageRoot);

    if (threadId === null) return [];

    return [
      {
        pid: row.pid,
        startedAt: row.startedAt,
        ppid: row.ppid,
        threadId,
        role: roleOf(row, byPid),
        executable: redact(posix.basename(row.details.comm) || "process"),
        command: displayCommand(row.details.comm, row.details.command),
        cpuSeconds: row.cpuSeconds,
        keepRequested: [...lineage(row, byPid)].some((ancestor) => ancestor.keepRequested),
        rssBytes: row.details.rssBytes,
      },
    ];
  });
}

export function withMemory(
  processes: readonly ClassifiedProcess[],
  footprints: ReadonlyMap<number, number>,
): ObservedProcess[] {
  return processes.map(({ rssBytes, ...process }) => {
    const footprint = process.role === "workload" ? footprints.get(process.pid) : undefined;

    return footprint === undefined
      ? { ...process, memoryBytes: rssBytes, memorySource: "rss" }
      : { ...process, memoryBytes: footprint, memorySource: "footprint" };
  });
}

export function daemonDataDir(pluginDataDir: string): string | null {
  return /^(.+)\/plugins\/[^/]+\/host-data\/?$/.exec(pluginDataDir)?.[1] ?? null;
}

function isHostDaemon(row: ProcessRow, appVersionsRoot: string): boolean {
  if (runsFromAppVersions(row, appVersionsRoot)) return true;

  const command = row.details?.command ?? "";

  return HOST_DAEMON_MARKERS.some((marker) => command.includes(marker));
}

function orphanDaemonKindOf(row: ProcessRow): OrphanDaemonKind | null {
  if (row.details === null) return null;

  const names = executableNames(row);
  const command = row.details.command;

  if (names.includes("node") && /\balex-tools-broker\b/.test(command)) {
    return "alex-tools-broker";
  }

  if (names.includes("codex") && /\bapp-server\b/.test(command)) {
    return "codex-app-server";
  }

  return null;
}

function collectSubtreePids(rootPid: number, rows: readonly ProcessRow[]): number[] {
  const childrenByParent = new Map<number, number[]>();

  for (const row of rows) {
    const list = childrenByParent.get(row.ppid);

    if (list) list.push(row.pid);
    else childrenByParent.set(row.ppid, [row.pid]);
  }

  const ordered: number[] = [];
  const visited = new Set<number>();

  function visit(pid: number): void {
    if (visited.has(pid)) return;
    visited.add(pid);

    for (const child of childrenByParent.get(pid) ?? []) visit(child);

    ordered.push(pid);
  }

  visit(rootPid);

  return ordered;
}

type OrphanDispositionResult = {
  ageSeconds: number | null;
  disposition: OrphanDaemonDisposition;
};

function orphanDispositionOf(
  root: ProcessRow,
  memberRows: readonly ProcessRow[],
  context: ScanContext,
  now: number,
  minAgeMs: number,
): OrphanDispositionResult {
  const startedMs = Date.parse(root.startedAt);
  const ageMs = Number.isNaN(startedMs) ? null : Math.max(0, now - startedMs);
  const ageSeconds = ageMs === null ? null : Math.round(ageMs / 1000);

  if (memberRows.some((row) => row.keepRequested)) {
    return { ageSeconds, disposition: { kind: "held", reason: "keep-requested" } };
  }

  if (memberRows.some((row) => context.unverifiedPids?.has(row.pid))) {
    return { ageSeconds, disposition: { kind: "held", reason: "unverified-ownership" } };
  }

  if (ageMs === null) {
    return { ageSeconds, disposition: { kind: "held", reason: "unknown-age" } };
  }

  if (ageMs <= minAgeMs) {
    return { ageSeconds, disposition: { kind: "held", reason: "too-young" } };
  }

  const kind = orphanDaemonKindOf(root);

  return {
    ageSeconds,
    disposition: {
      kind: "reap-eligible",
      reason:
        kind === "alex-tools-broker"
          ? "Orphaned ppid=1 alex-tools-broker Node tree older than 24h"
          : "Orphaned standalone codex app-server daemon older than 24h",
    },
  };
}

/**
 * Detect orphaned `ppid=1` `alex-tools-broker` Node trees and standalone `codex app-server` daemons
 * that are not owned by an active Omnyo host-daemon, bridge worker, or tracked thread.
 */
export function detectOrphanDaemons(
  rows: readonly ProcessRow[],
  context: ScanContext,
  footprints: ReadonlyMap<number, number> = new Map(),
): OrphanDaemon[] {
  const byPid = new Map(rows.map((row) => [row.pid, row]));
  const storageRoot = `${context.dataDir}/thread-storage/`;
  const appVersionsRoot = `${context.dataDir}/app-versions/`;
  const now = context.now ?? Date.now();
  const minAgeMs = context.minOrphanAgeMs ?? ORPHAN_DAEMON_MIN_AGE_MS;
  const self = byPid.get(context.selfPid);

  const protectedIds = new Set(
    self === undefined ? [context.selfPid] : [...lineage(self, byPid)].map((row) => row.pid),
  );

  for (const pid of context.protectedPids ?? []) protectedIds.add(pid);

  const found: OrphanDaemon[] = [];

  for (const row of rows) {
    if (row.details === null || row.ppid !== 1 || protectedIds.has(row.pid)) continue;

    const kind = orphanDaemonKindOf(row);

    if (kind === null) continue;

    if (ownerThreadId(row, byPid, storageRoot) !== null) continue;

    const chain = [...lineage(row, byPid)];

    if (
      chain.some(
        (ancestor) =>
          ancestor !== row && (isBridgeWorker(ancestor) || isHostDaemon(ancestor, appVersionsRoot)),
      )
    ) {
      continue;
    }

    const members = collectSubtreePids(row.pid, rows).filter((pid) => !protectedIds.has(pid));

    if (members.length === 0) continue;

    const memberRows = members.flatMap((pid) => {
      const member = byPid.get(pid);

      return member?.details ? [member] : [];
    });

    if (memberRows.length === 0) continue;

    if (
      members.some((pid) => {
        const member = byPid.get(pid);

        return member !== undefined && ownerThreadId(member, byPid, storageRoot) !== null;
      })
    ) {
      continue;
    }

    let memoryBytes = 0;
    let measuredFootprint = 0;

    for (const member of memberRows) {
      const footprint = footprints.get(member.pid);

      if (footprint !== undefined) {
        memoryBytes += footprint;
        measuredFootprint += 1;
      } else {
        memoryBytes += member.details?.rssBytes ?? 0;
      }
    }

    const { ageSeconds, disposition } = orphanDispositionOf(
      row,
      memberRows,
      context,
      now,
      minAgeMs,
    );

    found.push({
      pid: row.pid,
      startedAt: row.startedAt,
      kind,
      ppid: row.ppid,
      executable: redact(posix.basename(row.details.comm) || "process"),
      command: displayCommand(row.details.comm, row.details.command),
      members,
      memoryBytes,
      memorySource: measuredFootprint === memberRows.length ? "footprint" : "rss",
      ageSeconds,
      disposition,
    });
  }

  return found;
}
