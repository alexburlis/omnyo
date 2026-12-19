import { LINT_AND_FORMAT_TOOLS } from "./release-version-inputs.mjs";
import { posix } from "node:path";
import { isDeepStrictEqual } from "node:util";

export const MOBILE_IGNORED_DEV_DEPENDENCIES = new Set([
  ...LINT_AND_FORMAT_TOOLS,
  "vitest",
  "eas-cli",
  "typescript",
  "typescript-7",
  "@types/node",
  "@types/react",
  "@types/culori",
  "sf-symbols-typescript",
  "@omnyo/tsconfig",
]);

function unquoteYamlScalar(raw) {
  const trimmed = raw.trim();

  if (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) {
    return trimmed.slice(1, -1).replace(/''/gu, "'");
  }

  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    return trimmed.slice(1, -1).replace(/\\"/gu, '"');
  }

  return trimmed;
}

function splitKeyValueLine(content) {
  const quote = content[0];

  if (quote === "'" || quote === '"') {
    let index = 1;

    while (index < content.length) {
      if (quote === "'" && content[index] === "'") {
        if (content[index + 1] === "'") {
          index += 2;
          continue;
        }

        const rest = content.slice(index + 1);
        const colon = rest.indexOf(":");

        if (colon === -1) return null;

        return [
          unquoteYamlScalar(content.slice(0, index + 1)),
          rest.slice(colon + 1).trim(),
        ];
      }

      if (quote === '"' && content[index] === '"') {
        if (content[index - 1] === "\\") {
          index += 1;
          continue;
        }

        const rest = content.slice(index + 1);
        const colon = rest.indexOf(":");

        if (colon === -1) return null;

        return [
          unquoteYamlScalar(content.slice(0, index + 1)),
          rest.slice(colon + 1).trim(),
        ];
      }

      index += 1;
    }

    return null;
  }

  const colonIndex = content.indexOf(":");

  if (colonIndex <= 0) return null;

  return [
    content.slice(0, colonIndex).trim(),
    content.slice(colonIndex + 1).trim(),
  ];
}

function normalizeSectionKey(rawKey) {
  const trimmed = rawKey.trim();

  return trimmed.endsWith(":") ? trimmed.slice(0, -1) : trimmed;
}

function patchMatchesSnapshotKey(patchKey, patchInfo, snapshotKey) {
  if (patchInfo.hash && snapshotKey.includes(`patch_hash=${patchInfo.hash}`)) {
    return true;
  }

  return snapshotKey === patchKey || snapshotKey.startsWith(`${patchKey}(`);
}

function resolveSnapshotKey(name, version, snapshots) {
  if (snapshots.has(version)) return version;

  const direct = `${name}@${version}`;

  if (snapshots.has(direct)) return direct;

  if (version.startsWith("npm:")) {
    const stripped = version.slice(4);

    if (snapshots.has(stripped)) return stripped;
  }

  return null;
}

const PARSED_LOCKFILE_SECTIONS = new Set([
  "settings",
  "overrides",
  "patchedDependencies",
  "importers",
  "snapshots",
]);

function expectsNestedLockfileMap(section, indent) {
  if (indent === 2) {
    return (
      section === "patchedDependencies" ||
      section === "importers" ||
      section === "snapshots"
    );
  }

  if (section === "importers") return indent === 4 || indent === 6;

  if (section === "snapshots") return indent === 4;

  return false;
}

function resolveExplicitMappingPairs(pendingExplicit, line, section) {
  const { indent, key } = pendingExplicit;
  const prefix = `${" ".repeat(indent)}:`;

  if (line !== prefix && !line.startsWith(`${prefix} `)) return null;

  const rest = line.slice(prefix.length).trim();

  if (!expectsNestedLockfileMap(section, indent)) {
    return [[indent, key, rest]];
  }

  if (!rest || rest === "{}") return [[indent, key, rest]];

  const nestedPair = splitKeyValueLine(rest);

  if (!nestedPair) return null;

  return [
    [indent, key, ""],
    [indent + 2, nestedPair[0], nestedPair[1]],
  ];
}

/** Parse a pnpm v9 lockfile without external YAML dependencies. Returns `null` if invalid or incomplete. */
export function parsePnpmLockfile(lockfileText) {
  if (typeof lockfileText !== "string" || !lockfileText.trim()) return null;

  const lines = lockfileText.split(/\r?\n/u);

  const versionLine = lines.find(
    (line) => line.trim() && !line.startsWith("#"),
  );

  if (!versionLine) return null;

  const versionMatch = /^lockfileVersion:\s*(.+)$/u.exec(versionLine.trim());

  if (!versionMatch) return null;

  const lockVersion = unquoteYamlScalar(versionMatch[1]);

  if (!/^9(?:\.\d+)?$/u.test(lockVersion)) return null;

  const importers = new Map();
  const snapshots = new Map();
  const patchedDependencies = new Map();
  const overrides = new Map();
  const settings = new Map();
  const seenSections = new Set();
  const packages = new Map();
  const snapshotRecords = new Map();
  const globalInputs = [];
  let recordKey = null;

  let section = null;
  let pendingExplicit = null;
  let currentPatch = null;
  let currentImporter = null;
  let currentGroup = null;
  let currentDep = null;
  let currentSnapshot = null;
  let currentSnapshotGroup = null;

  function applySectionEntry(indent, key, value) {
    if (section === "settings" && indent === 2) {
      settings.set(key, unquoteYamlScalar(value));

      return true;
    }

    if (section === "overrides" && indent === 2) {
      overrides.set(key, unquoteYamlScalar(value));

      return true;
    }

    if (section === "patchedDependencies") {
      if (indent === 2) {
        currentPatch = { key, hash: null, path: null };
        patchedDependencies.set(key, currentPatch);
      } else if (currentPatch && indent === 4) {
        if (key === "hash") currentPatch.hash = unquoteYamlScalar(value);
        else if (key === "path") currentPatch.path = unquoteYamlScalar(value);
      }

      return true;
    }

    if (section === "importers") {
      if (indent === 2) {
        const importerKey = normalizeSectionKey(key);

        currentImporter = {
          dependencies: [],
          devDependencies: [],
          optionalDependencies: [],
        };
        importers.set(importerKey, currentImporter);
        currentGroup = null;
        currentDep = null;
      } else if (currentImporter && indent === 4) {
        currentGroup = currentImporter[key] ?? null;
        currentDep = null;
      } else if (currentGroup && indent === 6) {
        currentDep = {
          name: key,
          specifier: null,
          version: null,
        };
        currentGroup.push(currentDep);
      } else if (currentDep && indent === 8) {
        if (key === "specifier")
          currentDep.specifier = unquoteYamlScalar(value);
        else if (key === "version")
          currentDep.version = unquoteYamlScalar(value);
      }

      return true;
    }

    if (section === "snapshots") {
      if (indent === 2) {
        currentSnapshot = [];
        snapshots.set(key, currentSnapshot);
        currentSnapshotGroup = null;
      } else if (currentSnapshot && indent === 4) {
        currentSnapshotGroup =
          key === "dependencies" || key === "optionalDependencies" ? key : null;
      } else if (currentSnapshot && currentSnapshotGroup && indent === 6) {
        currentSnapshot.push({
          name: key,
          version: unquoteYamlScalar(value),
        });
      }

      return true;
    }

    return true;
  }

  function isConsumedIndent(indent) {
    if (section === "settings" || section === "overrides") return indent === 2;

    if (section === "patchedDependencies") {
      return indent === 2 || (currentPatch !== null && indent === 4);
    }

    if (section === "importers") {
      if (indent === 2) return true;

      if (currentImporter && indent === 4) return true;

      if (currentGroup && indent === 6) return true;

      return currentDep !== null && indent === 8;
    }

    if (section === "snapshots") {
      if (indent === 2) return true;

      if (currentSnapshot && indent === 4) return true;

      return (
        currentSnapshot !== null &&
        currentSnapshotGroup !== null &&
        indent === 6
      );
    }

    return false;
  }

  for (const line of lines) {
    if (!line.trim() || line.startsWith("#")) continue;

    if (!line.startsWith(" ")) {
      if (pendingExplicit) return null;

      const colon = line.indexOf(":");

      if (colon <= 0) return null;

      section = line.slice(0, colon);

      if (seenSections.has(section)) return null;
      seenSections.add(section);
      recordKey = null;

      if (section !== "patchedDependencies") globalInputs.push(line);
      currentPatch = null;
      currentImporter = null;
      currentGroup = null;
      currentDep = null;
      currentSnapshot = null;
      currentSnapshotGroup = null;
      continue;
    }

    if (section === "packages" || section === "snapshots") {
      const records = section === "packages" ? packages : snapshotRecords;

      if (/^  [^ :]/u.test(line)) {
        const content = line.slice(2);
        recordKey = content.startsWith("? ")
          ? unquoteYamlScalar(content.slice(2))
          : splitKeyValueLine(content)?.[0];

        if (!recordKey || records.has(recordKey)) return null;
        records.set(recordKey, line);
      } else {
        if (!recordKey) return null;
        records.set(recordKey, records.get(recordKey) + "\n" + line);
      }
    } else if (section !== "importers" && section !== "patchedDependencies") {
      globalInputs.push(line);
    }

    if (!PARSED_LOCKFILE_SECTIONS.has(section)) continue;

    if (pendingExplicit) {
      const resolvedPairs = resolveExplicitMappingPairs(
        pendingExplicit,
        line,
        section,
      );

      if (!resolvedPairs) return null;

      pendingExplicit = null;

      for (const [entryIndent, entryKey, entryValue] of resolvedPairs) {
        applySectionEntry(entryIndent, entryKey, entryValue);
      }

      continue;
    }

    const indent = line.search(/\S/u);

    if (!isConsumedIndent(indent)) continue;

    if (
      line[indent] === "?" &&
      (line.length === indent + 1 || line[indent + 1] === " ")
    ) {
      const rawExplicit = line.slice(indent + 1).trim();

      if (!rawExplicit) return null;

      pendingExplicit = { indent, key: unquoteYamlScalar(rawExplicit) };
      continue;
    }

    const pair = splitKeyValueLine(line.slice(indent));

    if (!pair) return null;

    applySectionEntry(indent, pair[0], pair[1]);
  }

  if (
    pendingExplicit ||
    !seenSections.has("importers") ||
    !seenSections.has("snapshots")
  ) {
    return null;
  }

  return {
    importers,
    snapshots,
    patchedDependencies,
    overrides,
    settings,
    packages,
    snapshotRecords,
    globalInputs,
  };
}

/** Walk workspace and snapshot dependencies reachable from `entryImporters` inside a parsed pnpm lockfile. */
export function collectImporterReachability(
  parsed,
  { entryImporters, devImporters = [], ignoredDevDependencies = new Set() },
) {
  if (!parsed) return null;

  const devSet = new Set(devImporters);
  const visitedImporters = new Set();
  const visitedSnapshots = new Set();
  const importerRecords = [];
  const importerQueue = [...entryImporters];
  const snapshotQueue = [];
  let complete = true;

  while (importerQueue.length > 0) {
    const importer = importerQueue.shift();

    if (visitedImporters.has(importer)) continue;

    visitedImporters.add(importer);
    const data = parsed.importers.get(importer);

    if (!data) {
      complete = false;
      continue;
    }

    const groups = [
      ["dependencies", data.dependencies],
      ["optionalDependencies", data.optionalDependencies],
    ];

    if (devSet.has(importer)) {
      groups.push([
        "devDependencies",
        data.devDependencies.filter(
          (dep) => !ignoredDevDependencies.has(dep.name),
        ),
      ]);
    }

    for (const [groupName, deps] of groups) {
      for (const dep of deps) {
        importerRecords.push(
          `${importer}|${groupName}|${dep.name}|${dep.specifier ?? ""}|${dep.version ?? ""}`,
        );

        if (!dep.version) {
          complete = false;
          continue;
        }

        if (dep.version.startsWith("link:")) {
          const target = posix.normalize(
            posix.join(importer, dep.version.slice(5)),
          );

          importerQueue.push(target);
        } else {
          const key = resolveSnapshotKey(
            dep.name,
            dep.version,
            parsed.snapshots,
          );

          if (key) snapshotQueue.push(key);
          else complete = false;
        }
      }
    }
  }

  while (snapshotQueue.length > 0) {
    const snapshotKey = snapshotQueue.shift();

    if (visitedSnapshots.has(snapshotKey)) continue;

    visitedSnapshots.add(snapshotKey);
    const deps = parsed.snapshots.get(snapshotKey);

    if (!deps) {
      complete = false;
      continue;
    }

    for (const dep of deps) {
      const key = resolveSnapshotKey(dep.name, dep.version, parsed.snapshots);

      if (key) snapshotQueue.push(key);
      else complete = false;
    }
  }

  const patchPaths = [];
  const patchedEntries = [];

  for (const [key, info] of parsed.patchedDependencies) {
    const used = [...visitedSnapshots].some((snapshotKey) =>
      patchMatchesSnapshotKey(key, info, snapshotKey),
    );

    if (!used) continue;

    if (!info.path || !info.hash) {
      complete = false;
      continue;
    }

    patchPaths.push(info.path);
    patchedEntries.push(`${key}|${info.hash}|${info.path}`);
  }

  const snapshots = [...visitedSnapshots].sort();

  return {
    complete,
    importers: importerRecords.sort(),
    snapshots,
    globalInputs: parsed.globalInputs,
    records: snapshots.map((key) => [
      parsed.snapshotRecords.get(key),
      parsed.packages.get(key.split("(", 1)[0]),
    ]),
    patchPaths: [...new Set(patchPaths)].sort(),
    patchedEntries: patchedEntries.sort(),
    overrides: [...parsed.overrides.entries()]
      .map(([k, v]) => `${k}=${v}`)
      .sort(),
  };
}

function sameSortedArrays(left, right) {
  if (left.length !== right.length) return false;

  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }

  return true;
}

function lockfileImpact(before, after, changedPatchPaths) {
  if (!before?.complete || !after?.complete) {
    return {
      complete: false,
      lockfileChanged: true,
      affectedPatchPaths: [...changedPatchPaths],
    };
  }

  const lockfileChanged =
    !sameSortedArrays(before.importers, after.importers) ||
    !sameSortedArrays(before.snapshots, after.snapshots) ||
    !sameSortedArrays(before.globalInputs, after.globalInputs) ||
    !isDeepStrictEqual(before.records, after.records) ||
    !sameSortedArrays(before.patchedEntries, after.patchedEntries);

  const reachablePatches = new Set([...before.patchPaths, ...after.patchPaths]);

  const affectedPatchPaths = changedPatchPaths.filter((path) =>
    reachablePatches.has(path),
  );

  return {
    complete: true,
    lockfileChanged,
    affectedPatchPaths,
  };
}

export function mobileLockfileImpact(
  beforeLockText,
  afterLockText,
  changedPatchPaths = [],
) {
  const scope = {
    entryImporters: ["apps/mobile"],
    devImporters: ["apps/mobile"],
    ignoredDevDependencies: MOBILE_IGNORED_DEV_DEPENDENCIES,
  };

  return lockfileImpact(
    collectImporterReachability(parsePnpmLockfile(beforeLockText), scope),
    collectImporterReachability(parsePnpmLockfile(afterLockText), scope),
    changedPatchPaths,
  );
}

export const desktopBuildRoots = [
  "apps/desktop",
  "packages/omnyo-app",
  "apps/app",
  "apps/server",
  "apps/cli",
  "apps/host-daemon",
  "packages/bundled-plugins",
];

const releaseRoots = new Map([
  ["desktop", desktopBuildRoots],
  ["omnyo-landing", ["apps/web"]],
  [
    "omnyo-demo",
    [
      "apps/app",
      "packages/plugin-build",
      "packages/plugin-sdk",
      "standalone-plugins/chat-topics",
    ],
  ],
  ["omnyo-relay", ["apps/relay"]],
  [
    "relay-assets",
    ["apps/app", "packages/plugin-registry", "packages/plugin-build"],
  ],
]);

export function createReleaseDependencyMatcher(readLock) {
  const revisions = new Map();
  const impacts = new Map();

  function reachability(revision, scope) {
    if (!revisions.has(revision)) {
      revisions.set(revision, {
        lock: parsePnpmLockfile(readLock(revision)),
        scopes: new Map(),
      });
    }

    const { lock, scopes } = revisions.get(revision);

    if (!lock) return null;

    if (!scopes.has(scope)) {
      const roots = releaseRoots.get(scope);

      if (!roots || !lock.importers.has(roots[0])) return null;

      const entryImporters = [".", ...roots].filter((path) =>
        lock.importers.has(path),
      );

      scopes.set(
        scope,
        collectImporterReachability(lock, {
          entryImporters,
          devImporters: lock.importers.keys(),
          ignoredDevDependencies: LINT_AND_FORMAT_TOOLS,
        }),
      );
    }

    return scopes.get(scope);
  }

  return (path, base, head, scope) => {
    if (path !== "pnpm-lock.yaml" && !path.startsWith("patches/")) return true;
    const key = [base, head, scope, path].join("|");

    if (!impacts.has(key)) {
      const impact = lockfileImpact(
        reachability(base, scope),
        reachability(head, scope),
        [path],
      );

      impacts.set(
        key,
        path === "pnpm-lock.yaml"
          ? impact.lockfileChanged
          : impact.affectedPatchPaths.length > 0,
      );
    }

    return impacts.get(key);
  };
}
