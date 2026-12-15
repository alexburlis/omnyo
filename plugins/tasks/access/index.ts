import { workActors } from "../db/work-access";
import {
  experimental_getHttpCallerUser,
  experimental_getHttpCallerSurface,
  type ExperimentalPluginRpcCallerUser,
  type ExperimentalPluginRpcHandlerContext,
  type ExperimentalPluginRpcHandlersWithContext,
  type PluginApi,
  type PluginCliContext,
  type PluginRpcContract,
  type StandardSchemaV1InferInput,
  type StandardSchemaV1InferOutput,
} from "@omnyo/plugin-sdk";
import type { Task, TaskThread } from "../db";
import { OWNER_ACTIONS } from "./rules";

export type AccessRule = "open" | "member" | "owner" | "interactive";

export function requireInteractiveOwner(
  actor: WorkActor,
  ctx?: ExperimentalPluginRpcHandlerContext,
) {
  const live = ctx?.experimental_humanActionContext;

  if (
    actor.role !== "owner" ||
    actor.userId !== LOCAL_OWNER_USER_ID ||
    actor.via !== "app" ||
    ctx?.experimental_caller.kind !== "client" ||
    ctx.callerSurface !== "app" ||
    ctx.experimental_callerUser?.userId !== actor.userId ||
    ctx.experimental_callerUser.role !== "owner" ||
    ctx.experimental_signal.aborted ||
    !live?.ownerInteractive ||
    !(live.expiresAt > Date.now())
  )
    throw new WorkAccessError(
      "Confirm your owner session to review this change.",
    );

  return live;
}

export interface WorkActor {
  readonly userId: string;
  readonly role: "owner" | "admin" | "member";
  readonly displayName: string;
  readonly githubLogin: string | null;
  readonly via: "app" | "agent" | "cli" | "system";
  readonly threadId: string | null;
}

export type GuardedHandlers<Contract extends PluginRpcContract> = {
  [Method in keyof Contract]: (
    input: StandardSchemaV1InferOutput<Contract[Method]["input"]>,
    actor: WorkActor,
    ctx?: ExperimentalPluginRpcHandlerContext,
  ) =>
    | StandardSchemaV1InferInput<Contract[Method]["output"]>
    | Promise<StandardSchemaV1InferInput<Contract[Method]["output"]>>;
};

export class WorkAccessError extends Error {}

const LOCAL_OWNER_USER_ID = "local-owner";

function principalActor(
  api: PluginApi,
  principal: ExperimentalPluginRpcCallerUser,
  via: WorkActor["via"],
  threadId: string | null = null,
): WorkActor {
  if (
    (principal.userId === LOCAL_OWNER_USER_ID) !==
    (principal.role === "owner")
  )
    throw new WorkAccessError("Work caller identity is inconsistent.");

  const member = api.experimental_team
    ?.listMembers()
    .find((entry) => entry.userId === principal.userId);

  return {
    userId: principal.userId,
    role: principal.role,
    displayName:
      member?.displayName ??
      (principal.userId === LOCAL_OWNER_USER_ID ? "Owner" : principal.userId),
    githubLogin: member?.githubLogin ?? null,
    via,
    threadId,
  };
}

export function resolveRpcActor(
  api: PluginApi,
  ctx: ExperimentalPluginRpcHandlerContext,
): WorkActor {
  if (ctx.experimental_caller.kind === "plugin") {
    throw new WorkAccessError("Work does not accept calls from other plugins.");
  }

  if (ctx.experimental_callerUser == null) {
    throw new WorkAccessError("Work needs a signed-in team member.");
  }

  if (ctx.callerSurface === "plugin")
    throw new WorkAccessError("Work does not accept calls from other plugins.");

  return principalActor(api, ctx.experimental_callerUser, ctx.callerSurface);
}

export function resolveHttpActor(
  api: PluginApi,
  context: Parameters<typeof experimental_getHttpCallerUser>[0],
): WorkActor | null {
  const principal = experimental_getHttpCallerUser(context);

  const surface = experimental_getHttpCallerSurface(context);

  return principal === null || surface === "plugin"
    ? null
    : principalActor(api, principal, surface);
}

export function resolveToolActor(api: PluginApi, threadId: string): WorkActor {
  const userId = api.experimental_team?.getThreadOwnerUserId(threadId) ?? null;

  const member = api.experimental_team
    ?.listMembers()
    .find((entry) => entry.userId === userId);

  if (
    userId === null ||
    (userId !== LOCAL_OWNER_USER_ID && member === undefined)
  ) {
    throw new WorkAccessError(
      "This chat has no known owner, so it cannot change Work items.",
    );
  }

  return principalActor(
    api,
    { userId, role: member?.role ?? "owner" },
    "agent",
    threadId,
  );
}

export function cliActor(
  api: PluginApi,
  context?: PluginCliContext,
): WorkActor {
  if (context?.experimental_callerUser) {
    if (context.callerSurface === "plugin")
      throw new WorkAccessError(
        "Work does not accept calls from other plugins.",
      );

    return principalActor(
      api,
      context.experimental_callerUser,
      context.callerSurface ?? "cli",
      context.threadId ?? null,
    );
  }

  if (context?.threadId) return resolveToolActor(api, context.threadId);

  if (context && "experimental_callerUser" in context)
    throw new WorkAccessError("Work needs a signed-in team member.");

  return principalActor(
    api,
    { userId: LOCAL_OWNER_USER_ID, role: "owner" },
    "cli",
  );
}

export function systemActor(): WorkActor {
  return {
    userId: LOCAL_OWNER_USER_ID,
    role: "owner",
    displayName: "Work",
    githubLogin: null,
    via: "system",
    threadId: null,
  };
}

export function canRead(_actor: WorkActor): boolean {
  return true;
}

export function canWrite(_actor: WorkActor): boolean {
  return true;
}

export function canAdmin(actor: WorkActor): boolean {
  return actor.role === "owner";
}

export function canDeleteTask(
  actor: WorkActor,
  task: Pick<Task, "creatorUserId">,
): boolean {
  return canAdmin(actor) || task.creatorUserId === actor.userId;
}

export function canUnlinkChat(
  actor: WorkActor,
  taskThread: Pick<TaskThread, "ownerUserId">,
): boolean {
  return canAdmin(actor) || taskThread.ownerUserId === actor.userId;
}

export function requireAdmin(actor: WorkActor, action: string): void {
  if (!canAdmin(actor)) {
    throw new WorkAccessError(`Only the workspace owner can ${action}.`);
  }
}

export function requireDeleteTask(
  actor: WorkActor,
  task: Pick<Task, "creatorUserId" | "key">,
): void {
  if (!canDeleteTask(actor, task)) {
    throw new WorkAccessError(
      `Only the workspace owner or the person who created ${task.key} can delete it.`,
    );
  }
}

export function requireUnlinkChat(
  actor: WorkActor,
  taskThread: Pick<TaskThread, "ownerUserId">,
): void {
  if (!canUnlinkChat(actor, taskThread)) {
    throw new WorkAccessError(
      "Only the workspace owner or the chat's owner can unlink this chat.",
    );
  }
}

export function requireTeamMember(
  api: PluginApi,
  userId: string | null,
): string | null {
  if (
    userId !== null &&
    userId !== LOCAL_OWNER_USER_ID &&
    !api.experimental_team
      ?.listMembers()
      .some((entry) => entry.userId === userId)
  ) {
    throw new WorkAccessError("That person is not on this team.");
  }

  return userId;
}

export function registerGuardedRpc<Contract extends PluginRpcContract>(
  api: PluginApi,
  contract: Contract,
  rules: { readonly [Method in keyof Contract]: AccessRule },
  handlers: GuardedHandlers<Contract>,
): void {
  const wrapped: Partial<ExperimentalPluginRpcHandlersWithContext<Contract>> =
    {};

  for (const method of Object.keys(contract) as Array<keyof Contract>) {
    wrapped[method] = (input, ctx) => {
      const rule = rules[method];
      const actor = rule === "open" ? systemActor() : resolveRpcActor(api, ctx);

      if (rule === "interactive") requireInteractiveOwner(actor, ctx);

      if (rule === "owner") requireAdmin(actor, OWNER_ACTIONS[String(method)]);

      return workActors.run(actor, () => handlers[method](input, actor, ctx));
    };
  }

  api.rpc.register(
    contract,
    wrapped as ExperimentalPluginRpcHandlersWithContext<Contract>,
  );
}
