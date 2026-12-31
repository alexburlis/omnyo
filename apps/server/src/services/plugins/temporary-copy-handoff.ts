import { isDeepStrictEqual } from "node:util";
import { getPluginKvValue } from "@omnyo/db";
import type { PluginCliContext } from "@omnyo/plugin-sdk";
import { createTerminalRequestSchema } from "@omnyo/server-contract";
import type { Context } from "hono";
import { z } from "zod";
import { ApiError } from "../../errors.js";
import {
  getCallerHostScope,
  getRequestPrincipal,
  getVerifiedCallerThreadId,
  isWorkspaceOwner,
} from "../../request-context.js";
import type { AppDeps } from "../../types.js";
import { runWithCallerHostScope } from "../hosts/caller-host-scope.js";
import {
  bindMachineCommand,
  existingMachineCommand,
} from "../hosts/machine-access.js";
import { requirePublicThreadEnvironment } from "../lib/entity-lookup.js";
import {
  TEMPORARY_COPY_ENVIRONMENT_PROVIDER_ID,
  verifyCopySource,
} from "../threads/automatic-overflow.js";
import { assertOrdinaryThread } from "../threads/bot-guard.js";

const pluginId = "environment-temporary-copy";

const field = z.string().min(1);

/** Compare the immutable copy identity separately from mutable checkout and terminal state. */
const identity = z.object({
  threadId: field,
  sourceHostId: field,
  sourcePath: field,
  targetHostId: field,
  path: field,
  branch: field,
  baseRef: field,
  baseCommit: field,
  removalConfirmedAt: z.never().optional(),
});

const inputsSchema = z.object({
  sourceHostId: field,
  sourcePath: field,
  folderSourceId: z.never().optional(),
  includeLocalEdits: z.boolean().optional(),
});

const prepared = z.object({ originCheckout: field });

function denied(): never {
  throw new ApiError(
    403,
    "copy_handoff_forbidden",
    "Temporary copy handoff requires this active chat's copy and existing command access to its original machine.",
  );
}

function allowedCommand(argv: string[], threadId: string) {
  const [action, id, ...rest] = argv;

  if (id !== threadId) return false;

  if (action === "sync" || action === "pull")
    return rest.length === 0 || (rest.length === 1 && rest[0] === "--json");

  if (action !== "run") return false;
  const separator = rest.indexOf("--");

  return (
    separator >= 0 &&
    separator < rest.length - 1 &&
    rest
      .slice(0, separator)
      .every((flag) => flag === "--detach" || flag === "--json")
  );
}

export function authorizeCopyHandoff(
  deps: AppDeps,
  context: Context,
  argv: string[],
  caller: { threadId?: unknown; projectId?: unknown },
): Required<
  Pick<PluginCliContext, "threadId" | "projectId" | "experimental_copyHandoff">
> {
  const principal = getRequestPrincipal(context);
  const scope = getCallerHostScope(context);
  const threadId = getVerifiedCallerThreadId(context)?.trim() ?? "";

  if (
    !threadId ||
    !isWorkspaceOwner(principal) ||
    scope?.source !== "machine" ||
    caller.threadId !== threadId ||
    !allowedCommand(argv, threadId)
  )
    return denied();

  const { db } = deps;
  const { userId: ownerUserId } = principal;

  function verify() {
    context.req.raw.signal.throwIfAborted();

    const { thread, environment: env } = requirePublicThreadEnvironment(
      db,
      threadId,
      ownerUserId,
    );

    assertOrdinaryThread(db, thread.id);
    const copy = identity.safeParse(env.resource).data;

    const selection = env.environmentProviderSelection;
    const inputs = inputsSchema.safeParse(selection?.inputs).data;

    if (
      !copy ||
      !inputs ||
      selection?.machine.type !== "existing" ||
      selection.machine.hostId !== env.hostId ||
      thread.status !== "active" ||
      thread.visibility !== "visible" ||
      thread.projectId !== env.projectId ||
      (caller.projectId !== undefined &&
        caller.projectId !== thread.projectId) ||
      env.status !== "ready" ||
      env.teardownStatus !== null ||
      env.retireAt !== null ||
      !env.providerOwnsPath ||
      !env.isGitRepo ||
      env.environmentProviderPluginId !== pluginId ||
      env.environmentProviderId !== TEMPORARY_COPY_ENVIRONMENT_PROVIDER_ID ||
      copy.threadId !== thread.id ||
      copy.targetHostId !== env.hostId ||
      copy.path !== env.path ||
      copy.sourceHostId !== inputs.sourceHostId ||
      copy.sourcePath !== inputs.sourcePath
    )
      return denied();

    const access = existingMachineCommand(context, deps, copy.sourceHostId);

    if (!access || access.threadId !== thread.id) return denied();

    verifyCopySource(deps, {
      projectId: thread.projectId,
      ownerUserId,
      hostId: env.hostId,
      inputs:
        inputs.includeLocalEdits === undefined
          ? selection.inputs
          : {
              sourceHostId: inputs.sourceHostId,
              sourcePath: inputs.sourcePath,
              includeLocalEdits: inputs.includeLocalEdits,
            },
      ...(inputs.includeLocalEdits !== undefined
        ? { automaticOrigin: copy.sourceHostId }
        : {}),
    });

    let stored: unknown;

    try {
      stored = JSON.parse(
        getPluginKvValue(db, pluginId, "copy:" + thread.id) ?? "null",
      );
    } catch {
      return denied();
    }

    if (!isDeepStrictEqual(copy, identity.safeParse(stored).data))
      return denied();

    return {
      copy,
      stored,
      access,
      environmentId: env.id,
      projectId: thread.projectId,
    };
  }

  const initial = verify();
  let launched = false;

  function check(record: unknown) {
    const current = verify();

    if (
      current.environmentId !== initial.environmentId ||
      current.projectId !== initial.projectId ||
      current.access.decisionId !== initial.access.decisionId ||
      !isDeepStrictEqual(current.copy, initial.copy) ||
      !isDeepStrictEqual(current.copy, identity.safeParse(record).data)
    )
      return denied();

    return current;
  }

  return {
    threadId,
    projectId: initial.projectId,
    experimental_copyHandoff: {
      assertAllowed(record) {
        check(record);
      },
      async launch(record, start) {
        const { stored, access, copy } = check(record);
        const cwd = prepared.safeParse(stored).data?.originCheckout;

        if (
          launched ||
          argv[0] !== "run" ||
          !cwd ||
          cwd !== prepared.safeParse(record).data?.originCheckout ||
          !(start.mode === "command" || start.mode === "argv")
        )
          return denied();
        launched = true;
        const hostId = copy.sourceHostId;

        const payload = createTerminalRequestSchema.parse({
          cols: 160,
          rows: 48,
          title: "Step for " + threadId,
          target: { kind: "host_path", hostId, cwd },
          start,
        });

        const session = await runWithCallerHostScope(
          { source: "thread", allowedHostIds: new Set([hostId]) },
          () =>
            deps.terminalSessions.createTerminal({
              ownerUserId,
              payload,
              remoteCommandThreadId: threadId,
            }),
        );

        bindMachineCommand(deps, session.id, access);

        return { id: session.id };
      },
    },
  };
}
