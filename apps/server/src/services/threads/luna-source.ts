import { and, desc, eq, isNull } from "drizzle-orm";
import {
  getProject,
  getThread,
  isPrivateBotThread,
  listStoredEventRows,
  threads,
  getTeamMember,
  LOCAL_OWNER_USER_ID,
  type DbConnection,
} from "@omnyo/db";
import type { BotSourceDirectory } from "@omnyo/plugin-sdk";
import { readLunaChat } from "./luna-evidence.js";
import { botDigest } from "./bot-ledger.js";

type Inspect = NonNullable<BotSourceDirectory["luna"]>["inspect"];

type Reader = Parameters<
  NonNullable<BotSourceDirectory["registerLunaSource"]>
>[0];

export function lunaEvent(
  db: DbConnection,
  threadId: string,
  sequence: number,
) {
  const [event] = listStoredEventRows(db, {
    threadId,
    afterSequence: sequence - 1,
    beforeSequence: sequence + 1,
    types: ["system/manager/user_message", "item/completed"],
    limit: 1,
  });

  if (!event || event.sequence !== sequence || event.parentToolCallId !== null)
    return null;

  return event;
}

/** Credentials and scope come from the current interactive owner. Do not retain the caller beyond this read. */
export function inspectLunaSource(
  db: DbConnection,
  workspace: string,
  projectId: string,
  source: Parameters<Inspect>[1],
  ctx: Parameters<Inspect>[2],
  resolve: (
    id: string,
  ) => { artifact: string; read: Reader | undefined } | null,
): ReturnType<Inspect> {
  const principal = ctx.experimental_callerUser;
  const sessionId = ctx.experimental_humanActionContext?.sessionId;
  const project = getProject(db, projectId);
  const member = getTeamMember(db, LOCAL_OWNER_USER_ID);

  if (
    !project ||
    !sessionId ||
    principal?.role !== "owner" ||
    principal.userId !== LOCAL_OWNER_USER_ID ||
    project.ownerUserId !== principal.userId ||
    project.deletedAt !== null ||
    !member ||
    member.role !== "owner"
  )
    return null;
  const epoch = member.membershipGeneration;

  function current() {
    const human = ctx.experimental_humanActionContext;
    const live = getProject(db, projectId);

    return (
      ctx.callerSurface === "app" &&
      ctx.experimental_caller.kind === "client" &&
      !ctx.experimental_signal.aborted &&
      human?.ownerInteractive === true &&
      "ownerKey" in human &&
      human.ownerKey === workspace &&
      human.sessionId === sessionId &&
      human.expiresAt > Date.now() &&
      live?.deletedAt === null &&
      live.ownerUserId === LOCAL_OWNER_USER_ID &&
      getTeamMember(db, LOCAL_OWNER_USER_ID)?.membershipGeneration === epoch
    );
  }

  if (!current()) return null;
  const access = { principal, sessionId, current };

  function metadata(threadId: string) {
    if (
      !current() ||
      !getThread(db, threadId) ||
      isPrivateBotThread(db, threadId)
    )
      return null;

    const item = readLunaChat(db, access, {
      threadId,
      projectId,
      content: { kind: "metadata" },
    });

    return item?.kind === "metadata" ? item : null;
  }

  const plugin =
    source.kind === "room"
      ? "team-chat"
      : source.kind === "canvas"
        ? "canvas"
        : source.kind === "github" || source.kind === "work"
          ? "tasks"
          : "automations";

  function binding() {
    if (!current()) return null;
    const owner = resolve(plugin);

    if (!owner) return null;

    if (plugin !== "automations") {
      const slice = owner.read?.(
        { projectId, kind: source.kind, ...(source.id && { id: source.id }) },
        ctx,
      );

      return (
        slice && {
          identity: [owner.artifact, slice.identity],
          read: slice.project,
        }
      );
    }

    if (source.kind === "excerpt") {
      const { id: threadId, sequence } = source;

      if (!threadId || sequence === undefined || !metadata(threadId))
        return null;

      const event = lunaEvent(db, threadId, sequence);

      if (!event) return null;
      const content = { kind: "excerpt" as const, sequence, eventId: event.id };

      return {
        identity: [owner.artifact, event.id],
        read: () => {
          const chat = readLunaChat(db, access, {
            threadId,
            projectId,
            content,
          });

          return chat ? [chat] : null;
        },
      };
    }

    return {
      identity: [owner.artifact],
      read: () =>
        source.kind === "jobs"
          ? []
          : db
              .select({ id: threads.id })
              .from(threads)
              .where(
                and(
                  eq(threads.projectId, projectId),
                  eq(threads.ownerUserId, LOCAL_OWNER_USER_ID),
                  eq(threads.visibility, "visible"),
                  isNull(threads.deletedAt),
                  isNull(threads.archivedAt),
                  isNull(threads.protectionDigest),
                  isNull(threads.protectionScopeJson),
                ),
              )
              .orderBy(desc(threads.updatedAt))
              .limit(50)
              .all()
              .flatMap(({ id }) => metadata(id) ?? []),
    };
  }

  const first = binding();

  if (!first) return null;

  const fingerprint = (identity: unknown) =>
    botDigest([workspace, projectId, source, epoch, identity]);

  const connectionRevision = fingerprint(first.identity);

  return {
    projectName: project.name,
    connectionRevision,
    project() {
      const live = binding();

      if (!live || connectionRevision !== fingerprint(live.identity))
        return null;
      const payload = live.read();

      return current() ? payload : null;
    },
    link(threadId) {
      const item = metadata(threadId);

      return item
        ? {
            path: item.path,
            status: item.status,
            pending: !!(
              item.waits.length ||
              item.questions.length ||
              item.callbacks.length
            ),
          }
        : null;
    },
  };
}
