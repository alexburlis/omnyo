import { directRecall } from "./bot-memory-direct.js";
import { checkedValue } from "./bot-memory-check.js";
import { usageForHead } from "./bot-memory-context.js";
import { Knowledge } from "./bot-memory-data.js";
import type { Library } from "./bot-memory-turn.js";
import type { BotSourceDirectory, PluginApi } from "@omnyo/plugin-sdk";
import { selectionSchema, type MemoryTarget } from "./bot-memory-contract.js";
import {
  factId,
  hash,
  targetMatches,
  type MemoryAccess,
} from "./bot-memory-data.js";
import type { MemoryOwner } from "./bot-memory-owner.js";
import { editDigest, type MemoryPorts } from "./bot-memory-rpc.js";

type Directory = NonNullable<BotSourceDirectory["knowledge"]>;

type Assignment = ReturnType<Directory["assignments"]>[number];

function revision(a: Assignment) {
  return hash([a.profileId, a.profileRevision, a.assignmentRevision]);
}

export function assignmentMemory(
  api: PluginApi,
  directory: Directory,
): MemoryPorts {
  let library: Library | undefined;

  const { ports, invalidate } = directRecall(directory, (key) =>
    resolve(
      { ownerKey: key.workspaceId, ownerUserId: key.ownerUserId },
      key,
      true,
    ),
  );

  function resolve(owner: MemoryOwner, target: MemoryTarget, reader = false) {
    const { ownerKey, ownerUserId } = owner;

    const find = () =>
      directory
        .assignments(ownerKey, ownerUserId, target.assignmentId)
        .find((a) => targetMatches(a, target));

    const a = find();

    if (!a || (reader && !a.active)) return null;
    const version = revision(a);

    const access: MemoryAccess = {
      actor: ownerUserId,
      automaticLearning: a.automaticLearning === true,
      uses(ref) {
        if (!library) return [];

        return usageForHead(new Knowledge(library.db, access), ref, (id) =>
          ports.canViewRequest(access, id),
        );
      },
      installationLimit: 32 * 1024 * 1024,
      authority: reader ? "reader" : owner.admin ? "admin" : "owner",
      revision: version,
      scope: {
        workspaceId: ownerKey,
        projectId: a.projectId,
        assignmentId: a.assignmentId,
        botId: a.profileId,
        generation: a.generation,
        audienceKind: "owner",
        audience: "private",
        epoch: a.generation,
      },
      current() {
        if (!directory.ready()) return false;
        const live = find();

        return (
          !!live &&
          live.registration === a.registration &&
          (!reader || live.active) &&
          revision(live) === version
        );
      },
      verifiedValue(e) {
        return e.issuer === "local-check"
          ? checkedValue(
              directory,
              {
                workspaceId: ownerKey,
                ownerUserId,
                projectId: a.projectId,
                assignmentId: a.assignmentId,
                generation: a.generation,
                botId: a.profileId,
                assignmentRevision: a.assignmentRevision,
                requestId: e.object,
              },
              e,
            )
          : null;
      },
      authorized(e) {
        if (e.issuer === "local-check")
          return typeof access.verifiedValue?.(e) === "string";

        if (e.issuer === "chat" && e.proof === "selection") {
          const [threadId, messageId, extra] = e.object.split("#msg=");

          if (extra !== undefined || !/^\d+:\d+$/u.test(e.authorization))
            return false;
          const [start, end] = e.authorization.split(":").map(Number);

          const pick = selectionSchema.safeParse({
            threadId,
            messageId,
            start,
            end,
            revision: e.revision,
            digest: e.digest,
          });

          return (
            pick.success &&
            !!directory.selection?.(ownerUserId, a.projectId, pick.data)
          );
        }

        return (
          e.issuer === "owner" &&
          e.proof === "explicit-edit" &&
          e.authorization === ownerUserId &&
          e.digest === e.revision
        );
      },
      invalidate() {
        invalidate(access);
        api.realtime.publish(
          "bot-knowledge-changed",
          {},
          { userIds: [ownerUserId] },
        );
      },
    };

    return {
      access,
      name: a.name,
      project: a.project,
      assignmentRevision: a.assignmentRevision,
      allowed: {
        remember: true,
        automatic: true,
        recall: true,
        reflection: !!directory.registerReflection,
      },
    };
  }

  return {
    reflection: {
      owner(owner, target) {
        const membership = () =>
          api.experimental_team
            ?.listMembers()
            .find(
              (member) =>
                member.userId === owner.ownerUserId && member.role === "owner",
            )?.membershipGeneration;

        const membershipGeneration = membership();

        if (
          membershipGeneration === undefined ||
          !Number.isSafeInteger(membershipGeneration) ||
          membershipGeneration < 0
        )
          return null;
        const live = resolve(owner, target, true);

        return (
          live && {
            ...live,
            membershipGeneration,
            access: {
              ...live.access,
              current: () =>
                live.access.current() && membership() === membershipGeneration,
            },
          }
        );
      },
    },
    turns: {
      ...ports,
      ready: directory.ready,
      owner: resolve,
      protectedThread: directory.protectedThread,
      activate(current) {
        library = current;
        ports.activate(current);
      },
    },
    ready: directory.ready,
    protectedThread: directory.protectedThread,
    destinations({ ownerKey, ownerUserId }) {
      return directory
        .assignments(ownerKey, ownerUserId)
        .map(({ assignmentId, projectId, generation }) => ({
          assignmentId,
          projectId,
          generation,
        }));
    },
    owner: resolve,
    selection(access, pick) {
      if (!access.current()) return null;

      return (
        directory.selection?.(access.actor, access.scope.projectId, pick) ??
        null
      );
    },
    verifyIntent(_caller, a, intent) {
      if (
        intent.kind !== "learn" ||
        intent.operation !== "save" ||
        intent.inputs.length !== 0 ||
        intent.outputs.length !== 1
      )
        return false;
      const { expected, fact } = intent.outputs[0]!;

      const e = fact.evidence[0];

      return (
        fact.evidence.length === 1 &&
        !!e &&
        e.issuer === "owner" &&
        a.authorized(e) &&
        e.object === factId(fact) &&
        editDigest(a, fact, expected, intent.reason) === e.digest
      );
    },
    sources: {
      resolveSource(scope) {
        if (
          scope.accountId !== "owner" ||
          scope.organizationId !== "local" ||
          scope.hostId !== "coordinator" ||
          scope.audience !== "private"
        )
          return null;

        const owner = {
          ownerKey: scope.workspaceId,
          ownerUserId: scope.principalId,
        };

        const result = resolve(owner, scope, true);

        if (!result || result.access.scope.botId !== scope.profileId)
          return null;
        const now = Date.now();

        return {
          access: result.access,
          accountId: "owner",
          accountLabel: "Private",
          organizationId: "local",
          resourceId: scope.resourceId,
          resourceLabel: result.project,
          connectionRevision: result.access.revision,
          validatedAt: now,
          validUntil: now + 60000,
        };
      },
    },
  };
}
