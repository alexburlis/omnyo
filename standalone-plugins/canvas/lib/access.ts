import { AsyncLocalStorage } from "node:async_hooks";
import {
  experimental_getHttpCallerUser,
  experimental_getHttpCallerSurface,
  type PluginApi,
  type ExperimentalPluginRpcHandlersWithContext,
  type ExperimentalPluginRpcHandlerContext,
  type ExperimentalPluginRpcCallerUser,
  type PluginCliContext,
  type JsonValue,
} from "@omnyo/plugin-sdk";
import { z } from "zod";
import {
  rpcAccess,
  LOCAL_OWNER,
  accessRealtimeChannel,
  accessSetSchema,
  visibilitySchema,
  type AccessLevel,
  type AccessRule,
  type AccessSet,
  type CanvasAccessResult,
  type AccessListEntry,
} from "../access-contract";
import { boardAddressSchema, boardAddressKey } from "../board-contract";
import { rpcContract } from "../contract";
import { projectCanvasSchema } from "../project-contract";
import { CanvasError } from "./errors";
import type { CanvasService } from "./service";

export type Actor = {
  userId: string;
  role: "owner" | "admin" | "member";
  via: "rpc" | "http" | "agent" | "cli";
};

export type AccessTarget = { projectId: string } | { board: string };

type Source =
  | { kind: "rpc"; context: ExperimentalPluginRpcHandlerContext }
  | { kind: "http"; context: Parameters<typeof experimental_getHttpCallerUser>[0] }
  | { kind: "agent"; context: { threadId: string } }
  | {
      kind: "cli";
      context: Pick<PluginCliContext, "threadId" | "experimental_callerUser" | "callerSurface">;
    };

interface CanvasRow {
  project_id: string;
  owner_user_id: string;
  visibility: string;
  team_level: "view" | "edit";
  archived_at: number | null;
}

export const readableCanvasSql = `SELECT p.project_id, p.owner_user_id, p.visibility, p.team_level,
  CASE WHEN p.owner_user_id = :uid THEN 'owner'
       WHEN p.visibility = 'team' THEN p.team_level ELSE m.level END AS level
  FROM canvas_projects p LEFT JOIN canvas_members m ON m.project_id = p.project_id AND m.user_id = :uid
  WHERE p.owner_user_id = :uid
  OR (p.archived_at IS NULL AND :onTeam = 1 AND p.visibility = 'team')
  OR (p.archived_at IS NULL AND :onTeam = 1 AND p.visibility = 'people' AND m.user_id IS NOT NULL)`;

export class CanvasAccess {
  private scope = new AsyncLocalStorage<{
    roster?: ReturnType<NonNullable<PluginApi["experimental_team"]>["listMembers"]>;
    levels: Map<string, AccessLevel | null>;
  }>();
  private team;
  private db;
  constructor(
    private api: PluginApi,
    private service: Pick<CanvasService, "resolveBoard">,
  ) {
    if (!api.experimental_team) throw new CanvasError("Canvas sharing needs Omnyo's team API");
    this.team = api.experimental_team;
    this.db = api.storage.database();
  }
  withCall<T>(work: () => T): T {
    return this.scope.run({ levels: new Map() }, work);
  }
  private roster() {
    const scope = this.scope.getStore();

    if (!scope) return this.team.listMembers();

    return (scope.roster ??= this.team.listMembers());
  }
  private principalActor(principal: ExperimentalPluginRpcCallerUser, via: Actor["via"]): Actor {
    if ((principal.userId === LOCAL_OWNER) !== (principal.role === "owner"))
      throw new CanvasError("Canvas caller identity is inconsistent.");

    return { ...principal, via };
  }
  resolveActor(source: Extract<Source, { kind: "http" }>): Actor | null;
  resolveActor(source: Exclude<Source, { kind: "http" }>): Actor;
  resolveActor(source: Source): Actor | null {
    if (source.kind === "rpc") {
      if (
        source.context.experimental_caller?.kind === "plugin" ||
        source.context.callerSurface === "plugin"
      )
        throw new CanvasError("Canvas is not available to other plugins.");
      const user = source.context.experimental_callerUser;

      if (!user) throw new CanvasError("Authentication required");

      return this.principalActor(user, "rpc");
    }

    if (source.kind === "http") {
      if (experimental_getHttpCallerSurface(source.context) === "plugin")
        throw new CanvasError("Canvas is not available to other plugins.");
      const user = experimental_getHttpCallerUser(source.context);

      return user ? this.principalActor(user, "http") : null;
    }

    if (source.kind === "cli" && source.context.experimental_callerUser) {
      if (source.context.callerSurface === "plugin")
        throw new CanvasError("Canvas is not available to other plugins.");

      return this.principalActor(source.context.experimental_callerUser, "cli");
    }

    if (source.kind === "cli" && !source.context.threadId) {
      if ("experimental_callerUser" in source.context)
        throw new CanvasError("Authentication required");

      return { userId: LOCAL_OWNER, role: "owner", via: "cli" };
    }

    const threadId = source.context.threadId;
    const userId = threadId ? this.threadOwner(threadId) : null;

    if (userId === null) throw new CanvasError("Canvas could not identify this chat's owner");
    const member = this.roster().find((member) => member.userId === userId);

    if (userId !== LOCAL_OWNER && !member)
      throw new CanvasError("Canvas could not identify this chat's owner");

    return {
      userId,
      role: userId === LOCAL_OWNER ? "owner" : (member?.role ?? "member"),
      via: source.kind,
    };
  }

  threadOwner(threadId: string): string | null {
    return this.team.getThreadOwnerUserId(threadId);
  }

  isWorkspaceOwnerChat(threadId: string): boolean {
    return this.threadOwner(threadId) === LOCAL_OWNER;
  }
  private row(projectId: string) {
    const row = this.db
      .prepare<[string], CanvasRow>(
        "SELECT project_id, owner_user_id, visibility, team_level, archived_at FROM canvas_projects WHERE project_id = ?",
      )
      .get(projectId);

    if (row && !visibilitySchema.safeParse(row.visibility).success) {
      this.api.log.warn("Canvas has an unknown visibility; treating it as private");

      return { ...row, visibility: "private" };
    }

    return row;
  }
  level(actor: Actor, projectId: string): AccessLevel | null {
    const scope = this.scope.getStore();
    const key = actor.userId + "\0" + projectId;

    if (scope?.levels.has(key)) return scope.levels.get(key) ?? null;
    const level = this.computeLevel(actor, projectId);
    scope?.levels.set(key, level);

    return level;
  }
  private computeLevel(actor: Actor, projectId: string): AccessLevel | null {
    const row = this.row(projectId);

    if (!row) return actor.userId === LOCAL_OWNER ? "owner" : null;

    if (row.owner_user_id === actor.userId) return "owner";

    if (row.visibility === "private" || row.archived_at !== null) return null;

    return (
      this.db
        .prepare<[{ uid: string; onTeam: number; projectId: string }], { level: AccessLevel }>(
          `SELECT level FROM (${readableCanvasSql}) WHERE project_id = :projectId`,
        )
        .get({
          uid: actor.userId,
          onTeam: Number(this.roster().some((member) => member.userId === actor.userId)),
          projectId,
        })?.level ?? null
    );
  }
  private projectForBoard(key: string) {
    const resolved = this.service.resolveBoard(key);

    return {
      resolved,
      projectId: this.db
        .prepare<[string], { project_id: string }>(
          "SELECT project_id FROM canvas_regions WHERE id = ?",
        )
        .get(resolved)?.project_id,
    };
  }
  boardLevel(actor: Actor, key: string): AccessLevel | null {
    const board = this.projectForBoard(key);

    if (board.projectId) return this.level(actor, board.projectId);
    const owner = this.threadOwner(board.resolved);

    return actor.userId === LOCAL_OWNER && (owner === null || owner === LOCAL_OWNER)
      ? "owner"
      : null;
  }
  ownerChat(actor: Actor, threadId: string) {
    return actor.userId === LOCAL_OWNER && this.isWorkspaceOwnerChat(threadId);
  }

  canReadAsset(actor: Actor, assetId: string): boolean {
    return this.withCall(() =>
      this.db
        .prepare<[string], { thread_id: string }>(
          "SELECT DISTINCT thread_id FROM nodes WHERE asset_id = ?",
        )
        .all(assetId)
        .some(({ thread_id }) => this.boardLevel(actor, thread_id) !== null),
    );
  }
  private targetLevel(actor: Actor, target: AccessTarget) {
    return "projectId" in target
      ? this.level(actor, target.projectId)
      : this.boardLevel(actor, target.board);
  }
  canRead(actor: Actor, target: AccessTarget) {
    return this.targetLevel(actor, target) !== null;
  }
  canWrite(actor: Actor, target: AccessTarget) {
    const level = this.targetLevel(actor, target);

    return level === "owner" || level === "edit";
  }
  canAdmin(actor: Actor, target: AccessTarget) {
    return this.targetLevel(actor, target) === "owner";
  }
  requireRead(actor: Actor, target: AccessTarget) {
    if (!this.canRead(actor, target)) throw new CanvasError("Canvas not found");
  }
  requireWrite(actor: Actor, target: AccessTarget) {
    this.requireRead(actor, target);

    if (!this.canWrite(actor, target))
      throw new CanvasError("You can view this canvas but not edit it.");
  }
  requireAdmin(actor: Actor, target: AccessTarget) {
    this.requireRead(actor, target);

    if (!this.canAdmin(actor, target)) throw new CanvasError("Only the canvas owner can do that.");
  }
  requireWorkspaceOwner(actor: Actor) {
    if (actor.userId !== LOCAL_OWNER)
      throw new CanvasError("Only the workspace owner can change data sources.");
  }
  requireBoard(actor: Actor, key: string, level: "view" | "edit") {
    if (level === "edit") this.requireWrite(actor, { board: key });
    else this.requireRead(actor, { board: key });
  }
  private clean(projectId: string) {
    const ids = [...new Set([LOCAL_OWNER, ...this.roster().map((member) => member.userId)])];
    this.db
      .prepare<[string, string]>(
        "DELETE FROM canvas_members WHERE project_id = ? AND user_id NOT IN (SELECT value FROM json_each(?))",
      )
      .run(projectId, JSON.stringify(ids));
  }
  projectAudience(projectId: string): string[] {
    const row = this.row(projectId);

    if (!row) return [LOCAL_OWNER];
    const roster = this.roster();

    const ids =
      row.visibility === "team"
        ? roster.map((member) => member.userId)
        : row.visibility === "people"
          ? this.db
              .prepare<[string], { user_id: string }>(
                "SELECT user_id FROM canvas_members WHERE project_id = ?",
              )
              .all(projectId)
              .filter((person) => roster.some((member) => member.userId === person.user_id))
              .map((person) => person.user_id)
          : [];

    return [...new Set([row.owner_user_id, ...ids])];
  }
  boardAudience(key: string) {
    const board = this.projectForBoard(key);

    return board.projectId ? this.projectAudience(board.projectId) : [LOCAL_OWNER];
  }
  get(actor: Actor, projectId: string): CanvasAccessResult {
    this.requireRead(actor, { projectId });
    const row = this.row(projectId);
    const ownerUserId = row?.owner_user_id ?? LOCAL_OWNER;
    const level = this.level(actor, projectId);

    if (!level) throw new CanvasError("Canvas not found");

    if (level === "owner") this.clean(projectId);
    const roster = this.roster();
    const visibility = visibilitySchema.parse(row?.visibility ?? "private");

    const people =
      visibility === "people"
        ? this.db
            .prepare<[string], { user_id: string; level: "view" | "edit" }>(
              "SELECT user_id, level FROM canvas_members WHERE project_id = ?",
            )
            .all(projectId)
            .flatMap((person) => {
              const member = roster.find((member) => member.userId === person.user_id);

              return member && member.userId !== ownerUserId
                ? [
                    {
                      userId: member.userId,
                      displayName: member.displayName,
                      handle: member.handle,
                      avatarUrl: member.avatarUrl,
                      level: person.level,
                    },
                  ]
                : [];
            })
        : [];

    return {
      projectId,
      ownerUserId,
      ownerName: roster.find((member) => member.userId === ownerUserId)?.displayName ?? null,
      visibility,
      teamLevel: row?.team_level ?? "edit",
      people,
      peopleCount: this.projectAudience(projectId).length,
      level,
      roster:
        level === "owner"
          ? roster.map(({ userId, displayName, handle, avatarUrl, role }) => ({
              userId,
              displayName,
              handle,
              avatarUrl,
              role,
            }))
          : null,
    };
  }
  async list(actor: Actor): Promise<AccessListEntry[]> {
    const ids = this.db
      .prepare<[{ uid: string; onTeam: number }], { project_id: string }>(readableCanvasSql)
      .all({
        uid: actor.userId,
        onTeam: Number(this.roster().some((member) => member.userId === actor.userId)),
      });

    const projects = await this.api.sdk.projects.list({ includePersonal: true });

    return ids.flatMap(({ project_id }) => {
      if (!this.level(actor, project_id)) return [];
      const { people: _people, roster: _roster, ...access } = this.get(actor, project_id);

      return [
        {
          ...access,
          projectName: projects.find((project) => project.id === project_id)?.name ?? null,
        },
      ];
    });
  }
  pruneMember(userId: string) {
    const projects = this.db
      .prepare<[string], { project_id: string }>(
        "DELETE FROM canvas_members WHERE user_id = ? RETURNING project_id",
      )
      .all(userId);

    for (const { project_id: projectId } of projects) {
      const audience = this.projectAudience(projectId);
      publishTo(this.api, accessRealtimeChannel, { projectId }, audience);
    }

    return { ok: true } as const;
  }
  set(actor: Actor, raw: AccessSet): CanvasAccessResult {
    const scope = this.scope.getStore();

    if (scope) {
      scope.roster = undefined;
      scope.levels.clear();
    }

    this.requireRead(actor, { projectId: raw.projectId });

    if (!this.canAdmin(actor, { projectId: raw.projectId }))
      throw new CanvasError("Only the canvas owner can change sharing.");
    this.scope.getStore()?.levels.clear();
    const input = accessSetSchema.parse(raw);
    const roster = this.roster();
    const ownerId = this.row(input.projectId)?.owner_user_id ?? LOCAL_OWNER;
    const members = input.visibility === "people" ? (input.members ?? []) : [];

    if (input.visibility === "people" && !members.length)
      throw new CanvasError("Choose at least one person.");
    const seen = new Set<string>();

    for (const member of members) {
      if (member.userId === ownerId) throw new CanvasError("The owner already has access.");

      if (seen.has(member.userId)) throw new CanvasError("Each person can be listed once.");

      if (!roster.some((person) => person.userId === member.userId))
        throw new CanvasError("That person isn't on your team.");
      seen.add(member.userId);
    }

    const before = this.projectAudience(input.projectId);

    const result = this.db.transaction(() => {
      this.db
        .prepare<[string, string | null, string]>(
          "UPDATE canvas_projects SET visibility = ?, team_level = COALESCE(?, team_level) WHERE project_id = ?",
        )
        .run(input.visibility, input.teamLevel ?? null, input.projectId);
      this.db
        .prepare<[string]>("DELETE FROM canvas_members WHERE project_id = ?")
        .run(input.projectId);

      for (const member of members)
        this.db
          .prepare<[string, string, string]>(
            "INSERT INTO canvas_members(project_id, user_id, level, created_at) VALUES (?, ?, ?, unixepoch())",
          )
          .run(input.projectId, member.userId, member.level);

      return this.get(actor, input.projectId);
    })();

    const audience = [...new Set([...before, ...this.projectAudience(input.projectId)])];
    publishTo(this.api, accessRealtimeChannel, { projectId: input.projectId }, audience);
    publishTo(this.api, "canvas.project.changed", { projectId: input.projectId }, audience);

    return result;
  }
}

export function publishTo(api: PluginApi, channel: string, payload: JsonValue, userIds: string[]) {
  api.realtime.publish(channel, payload, { userIds });
}

type RpcInput = z.output<(typeof rpcContract)[keyof typeof rpcContract]["input"]>;

type RpcOutput = z.output<(typeof rpcContract)[keyof typeof rpcContract]["output"]>;

const projectInput = z.object({ projectId: z.string() });

const threadInput = z.object({ threadId: z.string() });

export function guardRpc(
  access: CanvasAccess,
  projects: {
    replayTouchesOwnerState(projectId: string, action: "undo" | "redo", changeId?: string): boolean;
  },
  handlers: ExperimentalPluginRpcHandlersWithContext<typeof rpcContract>,
): ExperimentalPluginRpcHandlersWithContext<typeof rpcContract> {
  const entries = Object.entries(handlers).map(([method, handler]) => [
    method,
    async (input: RpcInput, context: ExperimentalPluginRpcHandlerContext) =>
      access.withCall(async () => {
        if (
          method === "members.prune" &&
          context.experimental_caller.kind === "plugin" &&
          context.experimental_caller.pluginId === "__omnyo_core_team__"
        ) {
          return handlers["members.prune"](
            rpcContract["members.prune"].input.parse(input),
            context,
          );
        }

        const actor = access.resolveActor({ kind: "rpc", context });
        // oxlint-disable-next-line anti-slop/require-safety-comment-for-type-assertion -- Object.entries enumerates only the typed handler keys.
        const methodKey = method as keyof typeof rpcAccess;
        const rule: AccessRule = rpcAccess[methodKey];

        if (rule.kind === "coreTeam") throw new CanvasError("Canvas not found");
        let target: AccessTarget | undefined;

        if ("target" in rule)
          target =
            rule.target === "project"
              ? { projectId: projectInput.parse(input).projectId }
              : { board: boardAddressKey(boardAddressSchema.parse(input)) };

        if (rule.kind === "read" && target) access.requireRead(actor, target);

        if ((rule.kind === "write" || rule.kind === "replay") && target)
          access.requireWrite(actor, target);

        if (rule.kind === "canvasOwner" && target) access.requireAdmin(actor, target);

        if (rule.kind === "workspaceOwner" && target) {
          access.requireRead(actor, target);
          access.requireWorkspaceOwner(actor);
          access.requireWrite(actor, target);
        }

        if (
          rule.kind === "ownerChat" &&
          !access.ownerChat(
            actor,
            method === "mode.off"
              ? boardAddressKey(boardAddressSchema.parse(input))
              : threadInput.parse(input).threadId,
          )
        )
          throw new CanvasError("Canvas not found");

        if (rule.kind === "sharing") {
          const projectId = projectInput.parse(input).projectId;
          access.requireRead(actor, { projectId });

          if (!access.canAdmin(actor, { projectId }))
            throw new CanvasError("Only the canvas owner can change sharing.");

          if (context.callerSurface !== "app")
            throw new CanvasError("Change canvas sharing in the Omnyo app.");
        }

        if (
          rule.kind === "replay" &&
          target &&
          "projectId" in target &&
          !access.canAdmin(actor, target)
        ) {
          const replay = z.object({ changeId: z.string().optional() }).parse(input);

          if (
            projects.replayTouchesOwnerState(
              target.projectId,
              method === "project.undo" ? "undo" : "redo",
              replay.changeId,
            )
          )
            throw new CanvasError("Only the canvas owner can do that.");
        }

        // oxlint-disable-next-line anti-slop/require-safety-comment-for-type-assertion -- SAFETY: The host validates the method input and the original handler retains that contract key.
        const invoke = handler as (
          input: RpcInput,
          ctx: ExperimentalPluginRpcHandlerContext,
        ) => RpcOutput | Promise<RpcOutput>;

        const result = await invoke(input, context);

        const canvas =
          rpcContract[methodKey].output === projectCanvasSchema
            ? projectCanvasSchema.safeParse(result)
            : null;

        if (canvas?.success && access.level(actor, canvas.data.projectId) !== "owner") {
          return {
            ...canvas.data,
            chats: [],
            sections: canvas.data.sections.map((section) => ({ ...section, originThreadId: null })),
            views: canvas.data.views.map((view) =>
              view.anchorKind === "chat" ? { ...view, anchorId: null } : view,
            ),
          };
        }

        return result;
      }),
  ]);

  // oxlint-disable-next-line anti-slop/require-safety-comment-for-type-assertion -- Every handler is wrapped once with unchanged method keys and contract outputs.
  return Object.fromEntries(entries) as ExperimentalPluginRpcHandlersWithContext<
    typeof rpcContract
  >;
}
