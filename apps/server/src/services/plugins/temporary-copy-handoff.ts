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
  resolveInteractiveCommandSubject,
} from "../hosts/machine-access.js";
import { requirePublicThreadEnvironment } from "../lib/entity-lookup.js";
import {
  TEMPORARY_COPY_ENVIRONMENT_PROVIDER_ID,
  verifyCopySource,
} from "../threads/automatic-overflow.js";
import { assertOrdinaryThread } from "../threads/bot-guard.js";
import { readTemporaryCopyReturnOrigin } from "../threads/idle-move.js";
import { requestTemporaryCopyReturn } from "../threads/temporary-copy-return.js";
import { activeAgentAutomation } from "./active-agent-automation.js";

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

  if (action === "sync" || action === "pull") {
    if (rest[0] === "--json") rest.shift();
    else if (rest.at(-1) === "--json") rest.pop();

    if (rest.length === 0) return true;

    return (
      action === "sync" &&
      rest.length === 2 &&
      rest[0] === "--expect-commit" &&
      /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(rest[1]!)
    );
  }

  if (action === "return") {
    let seenContinue = false;

    for (let i = 0; i < rest.length; i += 1) {
      const token = rest[i]!;

      if (token === "--json") continue;

      if (token === "--continue") {
        const value = rest[i + 1];

        if (seenContinue || value === undefined || value.trim().length === 0)
          return false;
        seenContinue = true;
        i += 1;
        continue;
      }

      if (token.startsWith("--continue=")) {
        const value = token.slice("--continue=".length);

        if (seenContinue || value.trim().length === 0) return false;
        seenContinue = true;
        continue;
      }

      return false;
    }

    return true;
  }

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
): Required<Pick<PluginCliContext, "threadId" | "projectId">> &
  Pick<
    PluginCliContext,
    "experimental_copyHandoff" | "experimental_returnTemporaryCopy"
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

  if (argv[0] === "return") {
    context.req.raw.signal.throwIfAborted();

    if (activeAgentAutomation(deps, threadId) !== null) return denied();

    const { thread, environment: env } = requirePublicThreadEnvironment(
      db,
      threadId,
      ownerUserId,
    );

    assertOrdinaryThread(db, thread.id);

    if (
      thread.status !== "active" ||
      thread.visibility !== "visible" ||
      thread.archivedAt !== null ||
      thread.deletedAt !== null ||
      thread.projectId !== env.projectId ||
      (caller.projectId !== undefined &&
        caller.projectId !== thread.projectId) ||
      env.status !== "ready" ||
      env.teardownStatus !== null ||
      env.retireAt !== null ||
      env.environmentProviderPluginId !== pluginId ||
      env.environmentProviderId !== TEMPORARY_COPY_ENVIRONMENT_PROVIDER_ID ||
      readTemporaryCopyReturnOrigin(db, thread, env) === null
    )
      return denied();

    return {
      threadId,
      projectId: thread.projectId,
      experimental_returnTemporaryCopy: (input) => {
        if (input.threadId !== threadId) return denied();

        return requestTemporaryCopyReturn(deps, {
          threadId: input.threadId,
          ownerUserId,
          ...(input.continuePrompt === undefined
            ? {}
            : { continuePrompt: input.continuePrompt }),
        });
      },
    };
  }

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

    if (inputs.includeLocalEdits !== undefined) {
      verifyCopySource(deps, {
        projectId: thread.projectId,
        ownerUserId,
        hostId: env.hostId,
        inputs: {
          sourceHostId: inputs.sourceHostId,
          sourcePath: inputs.sourcePath,
          includeLocalEdits: inputs.includeLocalEdits,
        },
        automaticOrigin: copy.sourceHostId,
      });
    }

    const grant = existingMachineCommand(context, deps, copy.sourceHostId);

    let access:
      | {
          kind: "grant";
          grant: { threadId: string; decisionId: string; runId: string | null };
          key: string;
        }
      | { kind: "overflow"; threadId: string; key: string };

    if (grant && grant.threadId === thread.id) {
      access = {
        kind: "grant",
        grant,
        key: "grant:" + grant.decisionId,
      };
    } else if (inputs.includeLocalEdits !== undefined) {
      const interactive = resolveInteractiveCommandSubject(
        context,
        deps,
        copy.sourceHostId,
      );

      if (!interactive || interactive.threadId !== thread.id) return denied();
      access = {
        kind: "overflow",
        threadId: thread.id,
        key: "overflow:" + copy.sourceHostId,
      };
    } else {
      return denied();
    }

    if (inputs.includeLocalEdits === undefined) {
      verifyCopySource(deps, {
        projectId: thread.projectId,
        ownerUserId,
        hostId: env.hostId,
        inputs: selection.inputs,
      });
    }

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
      current.access.key !== initial.access.key ||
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

        if (access.kind === "grant") {
          bindMachineCommand(deps, session.id, access.grant);
        }

        return { id: session.id };
      },
    },
  };
}
