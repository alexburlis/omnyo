import fs from "node:fs/promises";
import path from "node:path";
import { runGit, WorkspaceError } from "../git.js";
import type { RelocationSummary } from "./types.js";

const STALE_CACHE_ENTRIES = [
  "node_modules/.pnpm-workspace-state-v1.json",
  "node_modules/.experimental-vitest-cache",
  "node_modules/.vite",
  "node_modules/.cache",
] as const;

const ALLOWED_ENV_FILES: ReadonlySet<string> = new Set([
  ".env.example",
  ".env.sample",
  ".env.template",
  ".env.schema",
  ".env.1p",
]);

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function replaceWorkspaceRootReferences(
  text: string,
  workspaceRoot: string,
  replacement: string,
): { updated: string; changed: boolean } {
  const escaped = escapeRegExp(workspaceRoot);
  const pattern = new RegExp(`${escaped}(?=/|$|[:'"\\s])`, "gu");
  const updated = text.replace(pattern, replacement);

  return { updated, changed: updated !== text };
}

function isPosixShellShim(content: string): boolean {
  return (
    content.startsWith("#!/bin/sh") || content.startsWith("#!/usr/bin/env sh")
  );
}

function rewritePosixShim(
  content: string,
  binDir: string,
  workspaceRoot: string,
): { updated: string; changed: boolean } {
  if (!content.includes(workspaceRoot)) {
    return { updated: content, changed: false };
  }

  const relativeRoot = path.posix.relative(
    binDir.split(path.sep).join("/"),
    workspaceRoot.split(path.sep).join("/"),
  );

  const rootExpr =
    relativeRoot === "" ? "$basedir" : `$basedir/${relativeRoot}`;

  let withRoot = content;

  if (!withRoot.includes("omnyo_ws_root=")) {
    const cygwinEnd = "\nesac\n";
    const basedirLine = /^basedir=.*$/mu;

    if (withRoot.includes(cygwinEnd)) {
      withRoot = withRoot.replace(
        cygwinEnd,
        `\nesac\nomnyo_ws_root=$(cd "${rootExpr}" && pwd)\n`,
      );
    } else if (basedirLine.test(withRoot)) {
      withRoot = withRoot.replace(
        basedirLine,
        (match) => `${match}\nomnyo_ws_root=$(cd "${rootExpr}" && pwd)`,
      );
    } else {
      const firstNewline = withRoot.indexOf("\n");

      if (firstNewline === -1) {
        return { updated: content, changed: false };
      }

      const header = withRoot.slice(0, firstNewline + 1);
      const body = withRoot.slice(firstNewline + 1);
      const relFromSelf = relativeRoot === "" ? "." : relativeRoot;
      withRoot = `${header}omnyo_ws_root=$(cd "$(dirname "$0")/${relFromSelf}" && pwd)\n${body}`;
    }
  }

  const replaced = replaceWorkspaceRootReferences(
    withRoot,
    workspaceRoot,
    "$omnyo_ws_root",
  );

  return {
    updated: replaced.updated,
    changed: replaced.updated !== content,
  };
}

function rewriteCmdShim(
  content: string,
  binDir: string,
  workspaceRoot: string,
): { updated: string; changed: boolean } {
  if (!content.includes(workspaceRoot)) {
    return { updated: content, changed: false };
  }

  const relativeRoot = path.posix
    .relative(
      binDir.split(path.sep).join("/"),
      workspaceRoot.split(path.sep).join("/"),
    )
    .replace(/\//gu, "\\");

  const header = `SET "omnyo_ws_root=%~dp0${relativeRoot}"\r\n`;

  const withVar = content.includes("omnyo_ws_root=")
    ? content
    : `${header}${content}`;

  const replaced = replaceWorkspaceRootReferences(
    withVar,
    workspaceRoot,
    "%omnyo_ws_root%",
  );

  return { updated: replaced.updated, changed: replaced.updated !== content };
}

function rewritePs1Shim(
  content: string,
  binDir: string,
  workspaceRoot: string,
): { updated: string; changed: boolean } {
  if (!content.includes(workspaceRoot)) {
    return { updated: content, changed: false };
  }

  const relativeRoot = path.posix.relative(
    binDir.split(path.sep).join("/"),
    workspaceRoot.split(path.sep).join("/"),
  );

  const header = `$omnyo_ws_root = (Resolve-Path (Join-Path $basedir "${relativeRoot}")).Path\n`;

  const withVar = content.includes("$omnyo_ws_root")
    ? content
    : `${header}${content}`;

  const replaced = replaceWorkspaceRootReferences(
    withVar,
    workspaceRoot,
    "$omnyo_ws_root",
  );

  return { updated: replaced.updated, changed: replaced.updated !== content };
}

async function collectNodeModulesRoots(
  workspaceRoot: string,
  signal?: AbortSignal,
): Promise<string[]> {
  const roots: string[] = [];
  const queue: string[] = [workspaceRoot];
  let cursor = 0;

  while (cursor < queue.length) {
    signal?.throwIfAborted();
    const current = queue[cursor]!;
    cursor += 1;

    const entries = await fs
      .readdir(current, { withFileTypes: true })
      .catch(() => []);

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;

      if (entry.name === ".git") continue;

      if (entry.name === "node_modules") {
        roots.push(path.join(current, entry.name));
        continue;
      }

      if (
        entry.name === ".turbo" ||
        entry.name === ".next" ||
        entry.name === "dist" ||
        entry.name === "out" ||
        entry.name === ".build"
      ) {
        continue;
      }

      queue.push(path.join(current, entry.name));
    }
  }

  return roots;
}

async function walkNodeModules(
  nodeModulesRoots: readonly string[],
  signal: AbortSignal | undefined,
  visitors: {
    onBinDir: (binDir: string) => Promise<void>;
    onSymlink: (linkPath: string, target: string) => Promise<void>;
  },
): Promise<void> {
  const queue = [...nodeModulesRoots];
  let cursor = 0;

  while (cursor < queue.length) {
    signal?.throwIfAborted();
    const current = queue[cursor]!;
    cursor += 1;

    const entries = await fs
      .readdir(current, { withFileTypes: true })
      .catch(() => []);

    for (const entry of entries) {
      const fullPath = path.join(current, entry.name);

      if (entry.isSymbolicLink()) {
        const target = await fs.readlink(fullPath);
        await visitors.onSymlink(fullPath, target);
        continue;
      }

      if (!entry.isDirectory()) continue;

      if (entry.name === ".bin" && path.basename(current) === "node_modules") {
        await visitors.onBinDir(fullPath);
        continue;
      }

      if (
        entry.name === ".experimental-vitest-cache" ||
        entry.name === ".vite" ||
        entry.name === ".cache"
      ) {
        continue;
      }

      queue.push(fullPath);
    }
  }
}

/**
 * Rewrites absolute checkout paths inside pnpm/npm .bin shims and node_modules symlinks,
 * deletes stale path-bound caches, and asserts zero checkout path references remain.
 */
export async function relocateWorkspaceDependencies(
  workspaceRoot: string,
  signal?: AbortSignal,
): Promise<RelocationSummary> {
  const canonicalRoot = await fs.realpath(workspaceRoot);
  const nodeModulesRoots = await collectNodeModulesRoots(canonicalRoot, signal);
  let rewrittenBins = 0;
  let normalizedSymlinks = 0;
  let removedStateFiles = 0;

  await walkNodeModules(nodeModulesRoots, signal, {
    async onBinDir(binDir) {
      const entries = await fs
        .readdir(binDir, { withFileTypes: true })
        .catch(() => []);

      for (const entry of entries) {
        signal?.throwIfAborted();
        const filePath = path.join(binDir, entry.name);

        if (entry.isSymbolicLink()) {
          const target = await fs.readlink(filePath);

          if (
            path.isAbsolute(target) &&
            (target === canonicalRoot ||
              target.startsWith(`${canonicalRoot}${path.sep}`))
          ) {
            const rel = path.relative(binDir, target);
            await fs.unlink(filePath);
            await fs.symlink(rel, filePath);
            normalizedSymlinks += 1;
          }

          continue;
        }

        if (!entry.isFile()) continue;

        const stat = await fs.lstat(filePath);

        if (stat.size > 1024 * 1024) continue;
        const raw = await fs.readFile(filePath);

        if (raw.includes(0)) continue;
        const content = raw.toString("utf8");

        if (!content.includes(canonicalRoot)) continue;

        const result = filePath.endsWith(".cmd")
          ? rewriteCmdShim(content, binDir, canonicalRoot)
          : filePath.endsWith(".ps1")
            ? rewritePs1Shim(content, binDir, canonicalRoot)
            : isPosixShellShim(content)
              ? rewritePosixShim(content, binDir, canonicalRoot)
              : { updated: content, changed: false };

        if (result.changed) {
          await fs.writeFile(filePath, result.updated, "utf8");
          await fs.chmod(filePath, stat.mode & 0o7777);
          rewrittenBins += 1;
        }
      }
    },
    async onSymlink(linkPath, target) {
      if (
        path.isAbsolute(target) &&
        (target === canonicalRoot ||
          target.startsWith(`${canonicalRoot}${path.sep}`))
      ) {
        const rel = path.relative(path.dirname(linkPath), target);
        await fs.unlink(linkPath);
        await fs.symlink(rel, linkPath);
        normalizedSymlinks += 1;
      }
    },
  });

  for (const relPath of STALE_CACHE_ENTRIES) {
    const target = path.join(canonicalRoot, relPath);

    const exists = await fs
      .lstat(target)
      .then(() => true)
      .catch(() => false);

    if (exists) {
      await fs.rm(target, { recursive: true, force: true });
      removedStateFiles += 1;
    }
  }

  const remaining = await findNonRelocatableReferences(canonicalRoot, signal);

  if (remaining.length > 0) {
    throw new WorkspaceError(
      "cow_relocation_failed",
      `Workspace dependencies still contain absolute checkout paths (${remaining.length}): ${remaining.slice(0, 10).join(", ")}`,
    );
  }

  return {
    rewrittenBins,
    removedStateFiles,
    normalizedSymlinks,
    verifiedClean: true,
  };
}

/**
 * Verifies that no .bin shim or node_modules symlink still embeds the given checkout path.
 */
export async function findNonRelocatableReferences(
  workspaceRoot: string,
  signal?: AbortSignal,
): Promise<string[]> {
  const canonicalRoot = await fs.realpath(workspaceRoot);
  const nodeModulesRoots = await collectNodeModulesRoots(canonicalRoot, signal);
  const offending: string[] = [];

  await walkNodeModules(nodeModulesRoots, signal, {
    async onBinDir(binDir) {
      const entries = await fs
        .readdir(binDir, { withFileTypes: true })
        .catch(() => []);

      for (const entry of entries) {
        signal?.throwIfAborted();
        const filePath = path.join(binDir, entry.name);

        if (entry.isSymbolicLink()) {
          const target = await fs.readlink(filePath);

          if (
            path.isAbsolute(target) &&
            (target === canonicalRoot ||
              target.startsWith(`${canonicalRoot}${path.sep}`))
          ) {
            offending.push(path.relative(canonicalRoot, filePath));
          }

          continue;
        }

        if (!entry.isFile()) continue;
        const stat = await fs.lstat(filePath);

        if (stat.size > 1024 * 1024) continue;
        const raw = await fs.readFile(filePath);

        if (raw.includes(0)) continue;

        if (raw.toString("utf8").includes(canonicalRoot)) {
          offending.push(path.relative(canonicalRoot, filePath));
        }
      }
    },
    async onSymlink(linkPath, target) {
      if (
        path.isAbsolute(target) &&
        (target === canonicalRoot ||
          target.startsWith(`${canonicalRoot}${path.sep}`))
      ) {
        offending.push(path.relative(canonicalRoot, linkPath));
      }
    },
  });

  return offending;
}

function isSecretFilename(relativePath: string): boolean {
  const base = path.posix.basename(relativePath);

  if (base === ".env") {
    return true;
  }

  if (base.startsWith(".env.")) {
    if (ALLOWED_ENV_FILES.has(base) || base.endsWith(".1p")) {
      return false;
    }

    return true;
  }

  if (
    base.endsWith(".pem") ||
    base.endsWith(".key") ||
    base.endsWith(".p12") ||
    base.endsWith(".pfx") ||
    base === "id_rsa" ||
    base === "id_ed25519" ||
    base === ".netrc"
  ) {
    return true;
  }

  return false;
}

/**
 * Audits untracked and ignored files in a candidate base image and fails closed if secrets exist.
 */
export async function auditBaseImageForSecrets(
  workspaceRoot: string,
  signal?: AbortSignal,
): Promise<void> {
  const result = await runGit(
    ["ls-files", "--others", "--ignored", "--exclude-standard", "-z"],
    {
      cwd: workspaceRoot,
      signal,
      maxOutputBytes: 64 * 1024 * 1024,
    },
  );

  const paths = result.stdout.split("\0").filter(Boolean);
  const flagged: string[] = [];

  for (const relPath of paths) {
    signal?.throwIfAborted();

    if (
      relPath.includes("/node_modules/") ||
      relPath.startsWith("node_modules/")
    ) {
      continue;
    }

    if (isSecretFilename(relPath)) {
      flagged.push(relPath);
      continue;
    }

    if (path.posix.basename(relPath) === ".npmrc") {
      const fullPath = path.join(workspaceRoot, relPath);
      const text = await fs.readFile(fullPath, "utf8").catch(() => "");

      if (/_authToken|_auth\s*=/u.test(text)) {
        flagged.push(relPath);
      }
    }
  }

  if (flagged.length > 0) {
    throw new WorkspaceError(
      "cow_secret_in_base",
      `Refusing to seal base image containing potential secret files: ${flagged.slice(0, 10).join(", ")}`,
    );
  }
}
