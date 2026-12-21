import type {
  CheckoutReservation,
  CheckoutInspectionCommand,
} from "@omnyo/host-daemon-contract";
import { checkoutRemoteIdentity } from "@omnyo/host-daemon-contract";
import { randomUUID } from "node:crypto";
import { devNull } from "node:os";
import {
  beginCheckout,
  finishCheckout,
  type ReadCheckout,
} from "./checkout-claims.js";
import {
  digest,
  directoryIdentity,
  inspectCheckoutFiles,
  inspectionFailure,
  requireEmptyOrMissingTarget,
} from "./checkout-inspection.js";

export { checkoutClaim, inspectCheckout } from "./checkout-claims.js";

import {
  createCredentialTextRedactor,
  CREDENTIAL_REDACTION_MARKER,
} from "@omnyo/domain";
import fs from "node:fs/promises";
import path from "node:path";
import {
  runGit,
  WorkspaceError,
  type GitProcessOptions,
} from "../workspace/git.js";
import { ExpectedCommandDispatchError } from "../command-errors.js";

const PROJECT_CLONE_TIMEOUT_MS = 20 * 60 * 1000;

function normalizeProjectSlug(value: string): string {
  const slug = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 80)
    .replace(/-+$/u, "");

  return slug || "project";
}

export function resolveProjectCloneDefaultPath(
  dataDir: string,
  projectSlug: string,
): string {
  return path.resolve(dataDir, "checkouts", normalizeProjectSlug(projectSlug));
}

export async function inspectProjectPath(
  projectPath: string,
  options: GitProcessOptions = {},
): Promise<{
  path: string;
  gitRemoteUrl: string | null;
}> {
  const resolvedPath = path.resolve(projectPath);

  const result = await runGit(["remote", "get-url", "origin"], {
    cwd: resolvedPath,
    ...options,
    allowFailure: true,
  });

  const gitRemoteUrl = result.exitCode === 0 ? result.stdout.trim() : "";

  return {
    path: resolvedPath,
    gitRemoteUrl: gitRemoteUrl || null,
  };
}

interface CloneArgs {
  dataDir: string;
  projectSlug: string;
  remoteUrl: string;
  env?: NodeJS.ProcessEnv;
  targetPath?: string;
  operationId?: string;
  checkout?: CheckoutReservation;
  shellPath?: string;
  onProgress?: (line: string) => void;
  readCheckout?: ReadCheckout;
}

function conflict() {
  return new ExpectedCommandDispatchError(
    "checkout_conflict",
    "The checkout destination or its reservation changed",
  );
}

async function ensureEmpty(target: string) {
  try {
    await requireEmptyOrMissingTarget(target);
  } catch (error) {
    if (inspectionFailure(error) === "occupied")
      throw new ExpectedCommandDispatchError(
        "target_not_empty",
        "Clone target is not empty",
      );
    throw error;
  }
}

async function prepareDestination(
  command: CheckoutInspectionCommand,
  fingerprint: string,
  read: ReadCheckout,
) {
  const before = await read(command);
  const target = command.path;

  if (before.state === "blocked" && before.reason === "occupied")
    throw new ExpectedCommandDispatchError(
      "target_not_empty",
      "Clone target is not empty",
    );

  if (
    (before.state !== "missing" && before.state !== "empty") ||
    before.fingerprint !== fingerprint
  )
    throw conflict();

  if (before.state === "missing") {
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.mkdir(target, { mode: 0o700 });
  }

  const pinned = await fs.lstat(target, { bigint: true });

  if (!pinned.isDirectory() || (await fs.realpath(target)) !== target)
    throw conflict();

  if (
    before.state === "empty" &&
    digest([
      target,
      directoryIdentity(pinned),
      pinned.birthtimeNs.toString(),
    ]) !== fingerprint
  )
    throw conflict();

  await ensureEmpty(target);

  return directoryIdentity(pinned);
}

export async function cloneProject(
  args: CloneArgs,
): Promise<{ path: string; gitRemoteUrl: string | null }> {
  if (args.remoteUrl.trimStart().startsWith("-"))
    throw new ExpectedCommandDispatchError(
      "invalid_remote_url",
      "Git remote URL cannot start with '-'",
    );

  const targetPath =
    args.targetPath ??
    resolveProjectCloneDefaultPath(args.dataDir, args.projectSlug);

  if (!path.isAbsolute(targetPath) || targetPath !== path.resolve(targetPath))
    throw conflict();
  const remote = checkoutRemoteIdentity(args.remoteUrl);
  const reservation = args.checkout;
  const operationId = args.operationId ?? randomUUID();

  if (
    reservation &&
    (remote !== reservation.expectedRemote || !args.operationId)
  )
    throw conflict();

  if (!reservation) await ensureEmpty(targetPath);

  const scope = reservation ?? {
    ownerUserId: "legacy",
    projectId: "legacy",
    generation: operationId,
    expectedRemote: remote ?? "unsupported",
    fingerprint: digest(targetPath),
  };

  const owner = { ...scope, path: targetPath, operationId };

  if (!(await beginCheckout(args.dataDir, owner, !reservation)))
    throw conflict();
  const read = args.readCheckout ?? inspectCheckoutFiles;

  const command: CheckoutInspectionCommand = {
    type: "project.inspect_checkout",
    path: targetPath,
    generation: scope.generation,
    ownerUserId: scope.ownerUserId,
    projectId: scope.projectId,
    expectedRemote: scope.expectedRemote,
  };

  let outcome: Parameters<typeof finishCheckout>[2] = { phase: "failed" };

  try {
    let identity: string | undefined;

    if (reservation) {
      identity = await prepareDestination(
        command,
        reservation.fingerprint,
        read,
      );
    } else {
      await fs.mkdir(path.dirname(targetPath), { recursive: true });
      await ensureEmpty(targetPath);
    }

    outcome = { phase: "unknown" };

    try {
      await runClone(args, targetPath);
    } catch (error) {
      if (
        error instanceof WorkspaceError &&
        error.cause instanceof Error &&
        "treeTermination" in error.cause &&
        error.cause.treeTermination === "confirmed"
      )
        outcome = { phase: "failed" };

      if (error instanceof WorkspaceError)
        throw new ExpectedCommandDispatchError(
          error.code,
          reservation
            ? "Git could not finish this checkout"
            : safeCloneOutput(args)(error.message),
        );
      throw new ExpectedCommandDispatchError(
        "git_command_failed",
        "Git could not finish this checkout",
      );
    }

    outcome = { phase: "unowned" };

    if (!reservation)
      return await inspectProjectPath(
        targetPath,
        args.shellPath === undefined ? {} : { shellPath: args.shellPath },
      );
    const result = await read(command);

    if (
      result.state !== "ready" ||
      result.directoryIdentity !== identity ||
      result.staged ||
      result.unstaged ||
      result.untracked
    )
      throw new ExpectedCommandDispatchError(
        "checkout_incomplete",
        "Git finished but the checkout could not be verified",
      );

    outcome = { phase: "completed", fingerprint: result.fingerprint };

    return { path: targetPath, gitRemoteUrl: args.remoteUrl };
  } finally {
    await finishCheckout(args.dataDir, owner, outcome);
  }
}

function safeCloneOutput(args: CloneArgs) {
  const token = args.env?.GH_TOKEN;

  const redact = createCredentialTextRedactor(
    token
      ? [token, Buffer.from(`x-access-token:${token}`).toString("base64")]
      : [],
  );

  function safeOutput(text: string) {
    try {
      return redact(text);
    } catch {
      return CREDENTIAL_REDACTION_MARKER;
    }
  }

  return safeOutput;
}

async function runClone(args: CloneArgs, targetPath: string) {
  const redact = safeCloneOutput(args);

  const emit = (line: string) => {
    const progress =
      /^(Receiving objects|Resolving deltas|Updating files|Checking out files):\s+(\d{1,3})%/u.exec(
        line,
      );

    if (!args.checkout) args.onProgress?.(redact(line));
    else if (progress) args.onProgress?.(progress[0]);
  };

  let pendingProgress = "";

  const onStderr = (chunk: string) => {
    pendingProgress += chunk;

    for (;;) {
      const match = /\r\n|\r|\n/u.exec(pendingProgress);

      if (match === null) return;
      emit(pendingProgress.slice(0, match.index));
      pendingProgress = pendingProgress.slice(match.index + match[0].length);
    }
  };

  const filter = /^(?:https?:|ssh:|git:|[^/]+@[^:]+:)/iu.test(args.remoteUrl)
    ? ["--filter=blob:none"]
    : [];

  try {
    await runGit(
      [
        "-c",
        "checkout.workers=0",
        ...(args.checkout
          ? [
              "-c",
              "core.hooksPath=" + devNull,
              "-c",
              "http.followRedirects=false",
            ]
          : []),
        "clone",
        "--progress",
        ...filter,
        "--",
        args.remoteUrl,
        args.checkout ? "." : targetPath,
      ],
      {
        cwd: args.checkout ? targetPath : path.dirname(targetPath),
        env: args.checkout
          ? {
              ...args.env,
              GIT_CONFIG_GLOBAL: devNull,
              GIT_CONFIG_NOSYSTEM: "1",
              GIT_TERMINAL_PROMPT: "0",
              GIT_ALLOW_PROTOCOL: args.checkout.expectedRemote.startsWith(
                "local:",
              )
                ? "file"
                : "git:http:https:ssh",
            }
          : args.env,
        ...(args.shellPath !== undefined ? { shellPath: args.shellPath } : {}),
        timeoutMs: PROJECT_CLONE_TIMEOUT_MS,
        ...(args.onProgress ? { onStderr } : {}),
      },
    );
  } finally {
    if (pendingProgress.length > 0) emit(pendingProgress);
  }
}
