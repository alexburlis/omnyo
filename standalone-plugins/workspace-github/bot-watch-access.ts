import type { BotSourceScope, BotSourceCall, BotSourceDirectory } from "@omnyo/plugin-sdk";
import { z } from "zod";
import type { Target, GitHubGet } from "./bot-checks.js";

// The trusted source directory supplies the live Automations policy and grant owner.
// Never derive authority from a caller's project selection or a saved watch.
export type WatchScope = BotSourceScope;

export type WatchCall = BotSourceCall;

export type WatchGrant = Parameters<NonNullable<BotSourceDirectory["githubWatch"]>["current"]>[0];

export interface WatchAccess {
  grants: NonNullable<BotSourceDirectory["githubWatch"]>["grants"];
  current(grant: WatchGrant): boolean;
  read(call: WatchCall): Promise<{ state: "completed"; receiptId: string } | { state: "held" }>;
}

export interface WatchConnection {
  publisher?: () => Promise<{ actorId: number; installationId: number; login: string }>;
  get: GitHubGet;
  review?: (args: string[], signal: AbortSignal) => Promise<string>;
  accountId: string;
  accountLabel: string;
  organizationId: string;
  connectionRevision: string;
}

export type Connect = (
  scope: WatchScope,
  target: Target,
  signal: AbortSignal,
) => Promise<WatchConnection>;

const resource = /^github:([1-9]\d*):([a-z0-9][a-z0-9-]{0,38}\/[\w.][\w.-]{0,99})#([1-9]\d*)$/iu;

export function draftAccess(scope: WatchScope) {
  return (
    ["github.branch.push", "github.draft.open"].includes(scope.operation) &&
    scope.purpose === "reviewed-draft" &&
    !scope.unattended &&
    !scope.rule &&
    scope.audience === "private"
  );
}

export function targetFor(scope: WatchScope): Target {
  const match = resource.exec(scope.resourceId);
  const repo = match?.[2];

  if (
    !repo ||
    repo.endsWith("/.") ||
    repo.endsWith("/..") ||
    (scope.operation !== "github.checks.read" &&
      !draftAccess(scope) &&
      !(scope.operation === "github.events.receive" && scope.unattended && scope.rule) &&
      !(
        scope.operation === "github.reviews.read" &&
        scope.purpose === "private-review" &&
        !scope.unattended &&
        !scope.rule
      ) &&
      !(
        !scope.rule &&
        (((scope.operation === "github.diff.read" || scope.operation === "github.logs.read") &&
          scope.purpose === "private-ask") ||
          (scope.operation === "github.diff.read" &&
            scope.purpose === "private-pr-review" &&
            !scope.unattended))
      )) ||
    scope.audience !== "private" ||
    !scope.principalId ||
    !scope.projectId ||
    !scope.assignmentId ||
    !scope.profileId ||
    !scope.workspaceId ||
    !scope.hostId ||
    !scope.purpose.trim() ||
    !Number.isSafeInteger(scope.generation) ||
    scope.generation < 1 ||
    !Number.isSafeInteger(scope.assignmentRevision) ||
    scope.assignmentRevision < 1
  ) {
    throw new Error("Review GitHub check access for this project.");
  }

  return {
    repositoryId: z.int().positive().parse(Number(match[1])),
    repo,
    number: z.int().positive().parse(Number(match[3])),
  };
}
