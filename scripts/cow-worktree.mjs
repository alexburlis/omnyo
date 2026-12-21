#!/usr/bin/env node
import { homedir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import {
  CowWorkspaceEngine,
  readInstanceMountMetadataForWorktree,
} from "../packages/environment-provider-host/src/cow-workspace/index.ts";

function defaultCowRoot() {
  const dataDir =
    process.env.OMNYO_DATA_DIR?.trim() || path.join(homedir(), ".omnyo");

  return path.join(dataDir, "cow-workspaces");
}

function parseVirtualSizeBytes(raw) {
  if (!raw) return undefined;
  const match = /^(\d+(?:\.\d+)?)\s*(k|m|g|t)?b?$/iu.exec(raw.trim());

  if (!match) {
    throw new Error(`Invalid --size value: ${raw}`);
  }

  const amount = Number(match[1]);
  const unit = (match[2] ?? "").toLowerCase();

  const multipliers = {
    "": 1,
    k: 1024,
    m: 1024 ** 2,
    g: 1024 ** 3,
    t: 1024 ** 4,
  };

  return Math.round(amount * multipliers[unit]);
}

function usage() {
  return [
    "Usage: pnpm worktree <command> [options]",
    "",
    "Commands:",
    "  status [--source <repo>] [--cow-root <dir>] [--json]",
    "  base prepare [--source <repo>] [--ref <ref>] [--deps auto|always|never] [--size <size>] [--cow-root <dir>] [--json]",
    "  base list [--source <repo>] [--cow-root <dir>] [--json]",
    "  base prune [--source <repo>] [--keep <n>] [--cow-root <dir>] [--json]",
    "  create <name> [--source <repo>] [--branch <branch>] [--base <ref>] [--root <dir>] [--deps auto|always|never] [--cow-root <dir>] [--json]",
    "  verify <path-or-id> [--cow-root <dir>] [--json]",
    "  remove <path-or-id> [--force] [--cow-root <dir>] [--json]",
    "  recover [--cow-root <dir>] [--json]",
  ].join("\n");
}

function output(value, asJson, formatter) {
  if (asJson) {
    console.log(JSON.stringify(value, null, 2));

    return;
  }

  console.log(formatter(value));
}

async function main() {
  const rawArgs = process.argv.slice(2);

  if (
    rawArgs.length === 0 ||
    rawArgs.includes("--help") ||
    rawArgs.includes("-h")
  ) {
    console.log(usage());

    return;
  }

  const { values, positionals } = parseArgs({
    args: rawArgs,
    allowPositionals: true,
    options: {
      source: { type: "string" },
      ref: { type: "string" },
      deps: { type: "string" },
      size: { type: "string" },
      keep: { type: "string" },
      branch: { type: "string" },
      base: { type: "string" },
      root: { type: "string" },
      "cow-root": { type: "string" },
      force: { type: "boolean" },
      json: { type: "boolean" },
    },
  });

  const cowRoot = path.resolve(values["cow-root"] ?? defaultCowRoot());
  const sourcePath = path.resolve(values.source ?? process.cwd());
  const asJson = Boolean(values.json);

  const engine = new CowWorkspaceEngine({
    cowRoot,
    onProgress: asJson ? undefined : (message) => console.error(message),
  });

  const [cmd, sub, third] = positionals;

  if (cmd === "status") {
    const status = await engine.status();
    output(
      status,
      asJson,
      (s) =>
        `Backend: ${s.selectedBackend.kind} (${s.selectedBackend.supported ? "supported" : "unsupported"})\nReason: ${s.selectedBackend.reason}\nBases: ${s.basesCount}\nInstances: ${s.instancesCount}\nCorrupt manifests: ${s.corruptManifests.length}\nRoot: ${s.cowRoot}`,
    );

    return;
  }

  if (cmd === "base" && sub === "prepare") {
    const deps = values.deps ?? "auto";

    if (deps !== "auto" && deps !== "always" && deps !== "never") {
      throw new Error("--deps must be auto, always, or never");
    }

    const base = await engine.prepareBaseImage({
      sourcePath,
      ref: values.ref,
      prepareDependencies: deps,
      virtualSizeBytes: parseVirtualSizeBytes(values.size),
    });

    output(
      base,
      asJson,
      (b) =>
        `Sealed ${b.baseId}\n  backend: ${b.backendKind}\n  commit: ${b.sealedCommit}\n  physicalBytes: ${b.physicalBytes}\n  dependenciesPrepared: ${b.dependenciesPrepared}`,
    );

    return;
  }

  if (cmd === "base" && sub === "list") {
    const listed = await engine.listBases(
      values.source ? sourcePath : undefined,
    );

    output(
      listed,
      asJson,
      (res) =>
        res.bases
          .map(
            (b) =>
              `${b.baseId}\t${b.phase}\t${b.backendKind}\t${b.sealedCommit.slice(0, 10)}\t${Math.round(b.physicalBytes / (1024 * 1024))} MiB`,
          )
          .join("\n") || "No base images found.",
    );

    return;
  }

  if (cmd === "base" && sub === "prune") {
    const keepCount =
      values.keep !== undefined ? Number.parseInt(values.keep, 10) : 2;

    const pruned = await engine.pruneBases({
      sourcePath: values.source ? sourcePath : undefined,
      keepCount,
    });

    output(
      pruned,
      asJson,
      (p) =>
        `Removed: ${p.removed.length}\nKept: ${p.kept.length}\nSkipped (in use): ${p.skippedInUse.length}`,
    );

    return;
  }

  if (cmd === "create") {
    const name = sub ?? third;

    if (!name) {
      throw new Error("Usage: pnpm worktree create <name> [options]");
    }

    const repoName = path.basename(sourcePath);

    const rootDir = path.resolve(
      values.root ?? path.join(homedir(), "worktrees", repoName),
    );

    const targetPath = path.join(rootDir, name, repoName);
    const branchName = values.branch ?? `cow/${name}`;
    const deps = values.deps ?? "auto";

    if (deps !== "auto" && deps !== "always" && deps !== "never") {
      throw new Error("--deps must be auto, always, or never");
    }

    const instance = await engine.forkWorkspace({
      sourcePath,
      targetPath,
      branchName,
      baseRef: values.base ?? "HEAD",
      prepareDependencies: deps,
      basePolicy: "prepare-if-missing",
    });

    output(
      instance,
      asJson,
      (ws) =>
        `Created ${ws.instanceId}\n  path: ${ws.worktreePath}\n  branch: ${ws.branchName ?? "(detached)"}\n  base: ${ws.baseId}\n  backend: ${ws.backendKind}\n  setupSatisfied: ${ws.setupSatisfied}`,
    );

    return;
  }

  if (cmd === "verify") {
    const target = sub;

    if (!target) {
      throw new Error("Usage: pnpm worktree verify <path-or-id> [options]");
    }

    const meta = await readInstanceMountMetadataForWorktree(target).catch(
      () => null,
    );

    const activeEngine = meta
      ? new CowWorkspaceEngine({ cowRoot: meta.cowRoot })
      : engine;

    const result = await activeEngine.verifyWorkspace(
      meta?.instanceId ?? target,
    );

    output(
      result,
      asJson,
      (r) =>
        `${r.ok ? "OK" : "FAIL"} ${r.instanceId}\n  path: ${r.worktreePath}\n  mounted: ${r.mounted}\n  gitRegistered: ${r.gitRegistered}\n  relocationClean: ${r.relocationClean}\n  privateBytes: ${r.imageStorage.privateBytes} (${r.imageStorage.privateBytesSource})\n  basePhysicalBytes: ${r.basePhysicalBytes}${r.issues.length ? `\n  issues: ${r.issues.join("; ")}` : ""}`,
    );

    if (!result.ok) {
      process.exitCode = 1;
    }

    return;
  }

  if (cmd === "remove") {
    const target = sub;

    if (!target) {
      throw new Error(
        "Usage: pnpm worktree remove <path-or-id> [--force] [options]",
      );
    }

    const meta = await readInstanceMountMetadataForWorktree(target).catch(
      () => null,
    );

    const activeEngine = meta
      ? new CowWorkspaceEngine({ cowRoot: meta.cowRoot })
      : engine;

    await activeEngine.retireWorkspace({
      targetOrId: meta?.instanceId ?? target,
      force: Boolean(values.force),
    });
    output({ removed: true, target }, asJson, () => `Removed ${target}`);

    return;
  }

  if (cmd === "recover") {
    const result = await engine.reconcileAll();
    output(
      result,
      asJson,
      (r) =>
        `Remounted: ${r.remounted.length}\nCleaned: ${r.cleaned.length}\nRetired: ${r.retired.length}\nHeld: ${r.held.length}\nCorrupt manifests: ${r.corruptManifests.length}`,
    );

    return;
  }

  throw new Error(`Unknown command: ${rawArgs.join(" ")}\n\n${usage()}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
