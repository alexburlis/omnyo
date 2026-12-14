import { createHash } from "node:crypto";
import { and, eq, isNull, ne } from "drizzle-orm";
import {
  environments,
  projects,
  getEnvironment,
  getHost,
  getThread,
  isPrivateBotThread,
  privateEnvironmentPrefix,
  privateEnvironmentFilter,
  type DbConnection,
  type DbQueryConnection,
} from "@omnyo/db";
import { z } from "zod";
import { ApiError } from "../../errors.js";

import {
  experimental_privateWorkspaceHostContract as contract,
  type ProtectedDirectoryKey as PrivatePlacementKey,
} from "@omnyo/plugin-sdk/host";

export type { PrivatePlacementKey };

export interface PlacementIntent {
  key: PrivatePlacementKey;
  threadId: string | null;
  ownerId: string;
  revision: string;
  need: "scoped-read" | "empty";
}

const directory = contract.protectedEmpty.output;

type Directory = z.infer<typeof directory>;

const receipt = z.strictObject({
  kind: z.literal("protected-empty"),
  digest: z.string(),
  directory: directory.nullable(),
  phase: z.enum(["preparing", "ready", "retiring", "removed", "retained"]),
});

type Receipt = z.infer<typeof receipt>;

export interface PlacementBoundary {
  verify(
    db: DbQueryConnection,
    intent: PlacementIntent,
    phase: "read" | "place" | "retire",
  ): true;
  protectedEmpty(
    key: PrivatePlacementKey,
    previous: Directory | null,
  ): Promise<Directory>;
  retireProtectedEmpty(
    key: PrivatePlacementKey,
    previous: Directory,
  ): Promise<{ removed: boolean }>;
}

function identity(intent: PlacementIntent) {
  const k = intent.key;

  return createHash("sha256")
    .update(
      JSON.stringify([
        intent.threadId,
        intent.ownerId,
        intent.revision,
        intent.need,
        k.workspaceId,
        k.assignmentId,
        k.projectId,
        k.generation,
        k.audience,
        k.hostId,
        k.operationId,
      ]),
    )
    .digest("hex");
}

export function assertNoPrivatePlacement(
  db: DbQueryConnection,
  projectId: string,
) {
  const held = db
    .select({ id: environments.id })
    .from(environments)
    .where(
      and(
        eq(environments.projectId, projectId),
        privateEnvironmentFilter,
        ne(environments.status, "destroyed"),
      ),
    )
    .get();

  if (held)
    throw new ApiError(
      409,
      "retention_changed",
      "Review private workspace cleanup before removing the project.",
    );
}

export function createPrivatePlacement(
  db: DbConnection,
  boundary: PlacementBoundary,
) {
  function authorize(
    tx: DbQueryConnection,
    intent: PlacementIntent,
    phase: "read" | "place" | "retire",
  ) {
    if (
      phase !== "retire" &&
      !tx
        .select({ id: projects.id })
        .from(projects)
        .where(
          and(
            eq(projects.id, intent.key.projectId),
            eq(projects.ownerUserId, intent.ownerId),
            isNull(projects.deletedAt),
          ),
        )
        .get()
    )
      throw new Error("Private project unavailable.");

    if (phase !== "read")
      contract.protectedEmpty.input.parse({ key: intent.key, previous: null });
    const thread = intent.threadId ? getThread(tx, intent.threadId) : null;

    if (
      intent.threadId !== null &&
      (!thread ||
        thread.ownerUserId !== intent.ownerId ||
        thread.projectId !== intent.key.projectId ||
        !isPrivateBotThread(tx, thread.id) ||
        (phase !== "retire" &&
          (thread.deletedAt !== null || thread.archivedAt !== null)))
    )
      throw new Error("Private placement unavailable.");
    const host = getHost(tx, intent.key.hostId);

    if (
      !host ||
      host.destroyedAt !== null ||
      host.ownerUserId !== intent.ownerId
    )
      throw new Error("Original host unavailable.");

    if (boundary.verify(tx, intent, phase) !== true)
      throw new Error("Placement needs current authorization.");
  }

  function reserve(intent: PlacementIntent, retire: boolean) {
    const { key } = intent;
    const digest = identity(intent);
    const id = privateEnvironmentPrefix + z.uuid().parse(key.operationId);

    return db.transaction(
      (tx) => {
        authorize(tx, intent, retire ? "retire" : "place");
        const row = getEnvironment(tx, id);

        if (row) {
          const stored = receipt.parse(row.resource);

          if (
            row.hostId !== key.hostId ||
            row.projectId !== key.projectId ||
            stored.digest !== digest
          )
            throw new Error(
              "Placement changed. Review the original operation.",
            );

          if (retire && stored.phase === "removed") return { id, stored };

          if (
            (stored.phase !== "ready" &&
              !(retire && stored.phase === "retained")) ||
            !stored.directory
          )
            throw new Error("Check the original host receipt before retrying.");

          if (retire) {
            tx.update(environments)
              .set({
                resource: { ...stored, phase: "retiring" },
                path: null,
                status: "provisioning",
                updatedAt: Date.now(),
              })
              .where(eq(environments.id, id))
              .run();
          }

          return { id, stored };
        }

        if (retire) throw new Error("No owned directory to retire.");

        const stored: Receipt = {
          kind: "protected-empty",
          digest,
          phase: "preparing",
          directory: null,
        };

        const now = Date.now();
        tx.insert(environments)
          .values({
            id,
            projectId: key.projectId,
            hostId: key.hostId,
            ownerThreadId: intent.threadId,
            providerOwnsPath: true,
            environmentProviderId: "personal-workspace",
            environmentProviderPluginId: "environment-personal-workspace",
            environmentProviderInstanceKey: id,
            status: "creating",
            resource: stored,
            createdAt: now,
            updatedAt: now,
          })
          .run();

        return { id, stored };
      },
      { behavior: "immediate" },
    );
  }

  function update(
    intent: PlacementIntent,
    id: string,
    phase: Receipt["phase"],
    value: Directory,
  ) {
    return db.transaction(
      (tx) => {
        const row = getEnvironment(tx, id);
        const stored = receipt.parse(row?.resource);

        if (
          !row ||
          row.ownerThreadId !== intent.threadId ||
          row.hostId !== intent.key.hostId ||
          stored.digest !== identity(intent) ||
          stored.phase !== (phase === "ready" ? "preparing" : "retiring")
        )
          throw new Error("Placement receipt changed.");
        tx.update(environments)
          .set({
            status:
              phase === "ready"
                ? "ready"
                : phase === "removed"
                  ? "destroyed"
                  : "error",
            path: phase === "ready" ? value.path : null,
            resource: { ...stored, phase, directory: value },
            ...(phase === "removed"
              ? { ownerThreadId: null, teardownStatus: "removed" as const }
              : {}),
            updatedAt: Date.now(),
          })
          .where(
            and(
              eq(environments.id, id),
              intent.threadId === null
                ? isNull(environments.ownerThreadId)
                : eq(environments.ownerThreadId, intent.threadId),
            ),
          )
          .run();
      },
      { behavior: "immediate" },
    );
  }

  async function place(intent: PlacementIntent) {
    if (intent.need === "scoped-read") {
      authorize(db, intent, "read");

      return { kind: "scoped-read" as const };
    }

    const { id, stored } = reserve(intent, false);

    const value = directory.parse(
      await boundary.protectedEmpty(intent.key, stored.directory),
    );

    if (stored.directory === null) update(intent, id, "ready", value);
    else if (
      stored.directory.path !== value.path ||
      stored.directory.identity !== value.identity
    )
      throw new Error("Original directory changed.");
    authorize(db, intent, "place");
    const live = receipt.parse(getEnvironment(db, id)?.resource);

    if (live.phase !== "ready" || live.digest !== identity(intent))
      throw new Error("Directory no longer available.");

    return { kind: "empty" as const, environmentId: id, directory: value };
  }

  async function retire(intent: PlacementIntent) {
    if (intent.need === "scoped-read") return;
    const { id, stored } = reserve(intent, true);

    if (stored.phase === "removed") return;

    if (!stored.directory) throw new Error("Missing host identity.");

    let result: { removed: boolean };

    try {
      result = await boundary.retireProtectedEmpty(
        intent.key,
        stored.directory,
      );
    } catch (error) {
      update(intent, id, "retained", stored.directory);
      throw error;
    }

    update(
      intent,
      id,
      result.removed ? "removed" : "retained",
      stored.directory,
    );

    if (!result.removed)
      throw new Error("Files retained. Inspect the workspace before retrying.");
  }

  return { place, retire };
}
