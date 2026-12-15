import { createHash } from "node:crypto";
import { and, eq, ne } from "drizzle-orm";
import { assertPublicWorkspaceRoots } from "./public-workspace-roots.js";
import {
  createEnvironment,
  countTerminalSessions,
  environmentHasLiveThreads,
  environmentRepoMembers as rows,
  projectRepoMembers as sources,
  environments,
  findProjectEnvironmentByHostPath,
  findEnvironmentPathClaim,
  getEnvironment,
  type DbConnection,
} from "@omnyo/db";
import type {
  RepositoryAction,
  RepositoryMember,
  RepositoryReport,
} from "@omnyo/server-contract";
import {
  repositoryResultSchema,
  type RepositoryRequest,
  type PinnedRepository,
} from "@omnyo/plugin-sdk/environment-provider";
import type { AppDeps } from "../../types.js";
import { suppliedWorkspacePathRefusal } from "../threads/workspace-path-claims.js";
import { ApiError } from "../../errors.js";
import {
  requireReadyEnvironment,
  requireConnectedHostSession,
  isHostConnected,
  findHostDataDir,
} from "../lib/entity-lookup.js";
import {
  getEnvironmentProvider,
  invokeEnvironmentProvider,
} from "../plugins/plugin-extension-bridge.js";
import { audienceForEnvironment } from "../../ws/audience.js";

import { readyCheckout } from "./repository-placement.js";

type Row = typeof rows.$inferSelect;

function reject(reason: string): never {
  throw new ApiError(409, "invalid_request", reason);
}

function fingerprint(input: unknown) {
  return createHash("sha256").update(JSON.stringify(input)).digest("hex");
}

function load(db: DbConnection, environmentId: string) {
  return db
    .select({ record: rows, source: sources })
    .from(rows)
    .innerJoin(
      sources,
      and(
        eq(sources.id, rows.id),
        eq(sources.hostId, rows.hostId),
        eq(sources.projectId, rows.projectId),
      ),
    )
    .where(eq(rows.environmentId, environmentId))
    .all();
}

function pinned({
  record: r,
  source: s,
}: ReturnType<typeof load>[number]): PinnedRepository {
  return {
    id: r.id,
    label: s.label,
    source: s.source,
    remote: s.remote,
    base: s.base,
    ownership: r.ownership,
    branch: r.branch,
    path: r.path,
    pin: r.pin,
    sourceIdentity: r.sourceIdentity,
  };
}

function visible(
  m: PinnedRepository,
): Omit<
  RepositoryMember,
  "state" | "revision" | "checkoutId" | "error" | "updatedAt"
> {
  return {
    id: m.id,
    label: m.label,
    source: m.source,
    remote: m.remote,
    base: m.base,
    ownership: m.ownership,
    branch: m.branch,
    path: m.path,
    pin: m.pin,
  };
}

function held(db: DbConnection, id: string) {
  return (
    environmentHasLiveThreads(db, id) ||
    countTerminalSessions(db, {
      scope: { kind: "environment", environmentId: id },
      visible: true,
    }) > 0
  );
}

const active = new Set<string>();

export async function repositoryAction(
  deps: Pick<AppDeps, "db" | "hub">,
  environmentId: string,
  owner: string,
  action: RepositoryAction,
  signal: AbortSignal,
): Promise<RepositoryReport> {
  const { db } = deps;

  const anchor = requireReadyEnvironment(
    db,
    environmentId,
    owner,
    "repository-management",
  );

  const { hostId, projectId } = anchor;

  const list = (): RepositoryReport => {
    const connected = isHostConnected(deps, hostId);

    const members = load(db, environmentId)
      .filter(({ record }) => record.state !== "retired")
      .map((row) => {
        const r = row.record;
        const target = r.checkoutId ? getEnvironment(db, r.checkoutId) : null;

        const abandoned =
          (r.state === "creating" || r.state === "retiring") &&
          !active.has(r.id);

        const replaced =
          hostId !== r.hostId ||
          projectId !== r.projectId ||
          (r.state === "ready" && !readyCheckout(r, target));

        const state =
          abandoned || replaced
            ? ("uncertain" as const)
            : !connected
              ? ("offline" as const)
              : r.state;

        return {
          ...visible(pinned(row)),
          revision: r.revision,
          updatedAt: r.updatedAt,
          checkoutId: state === "ready" ? r.checkoutId : null,
          state,
          error:
            abandoned || replaced
              ? "Confirm ownership on the original machine before continuing."
              : !connected
                ? "Reconnect the original machine to continue."
                : r.error,
        };
      });

    return {
      members,
      ready: members.length > 1 && members.every((m) => m.state === "ready"),
    };
  };

  if (action.action === "list") return list();
  const session = requireConnectedHostSession(deps, hostId, owner);

  function checkHost() {
    const current = requireReadyEnvironment(
      db,
      environmentId,
      owner,
      "repository-management",
    );

    if (
      current.hostId !== hostId ||
      current.path !== anchor.path ||
      current.projectId !== projectId ||
      requireConnectedHostSession(deps, hostId, owner).id !== session.id
    )
      reject("Machine or workspace changed. Review again.");
  }

  function checkSource(path: string) {
    const refusal = suppliedWorkspacePathRefusal(db, {
      hostId,
      projectId,
      path,
      dataDir: findHostDataDir(deps, hostId),
    });

    if (refusal) reject(refusal);
  }

  function checkDestination(path: string) {
    if (
      findEnvironmentPathClaim(db, hostId, path, null) ||
      findProjectEnvironmentByHostPath(db, projectId, hostId, path)
    )
      reject(
        "The destination belongs to another operation. Select another root.",
      );
  }

  const provider = getEnvironmentProvider("git-worktree");
  const operation = provider?.provider.experimental_repository;

  if (!operation || provider?.pluginId !== "environment-git-worktree")
    reject("Update or enable the Worktree provider on this machine.");

  async function call(request: RepositoryRequest) {
    checkHost();

    const paths =
      request.kind === "preview"
        ? request.members.map((m) => m.source)
        : [request.member.source, request.member.path];

    assertPublicWorkspaceRoots(deps, hostId, paths);

    const result = await invokeEnvironmentProvider(
      provider!,
      "repository " + request.kind,
      () => operation!({ hostId, request, signal }),
    );

    if (!result.ok)
      reject("The worktree provider did not confirm the operation.");
    checkHost();
    assertPublicWorkspaceRoots(deps, hostId, paths);
    const value = repositoryResultSchema.safeParse(result.value);

    if (!value.success)
      reject("The worktree provider returned an unsupported result.");

    return value.data;
  }

  if (action.action === "preview" || action.action === "reserve") {
    if (
      load(db, environmentId).some(({ record }) => record.state !== "retired")
    )
      reject("This environment already has repositories.");

    if (
      db
        .select({ id: rows.id })
        .from(rows)
        .where(eq(rows.checkoutId, environmentId))
        .get()
    )
      reject("Choose a parent environment, not a member.");

    if (
      new Set(action.members.map((m) => m.label.toLowerCase())).size !==
      action.members.length
    )
      reject("Choose different repository labels.");
    const generation = load(db, environmentId).length;

    const drafts = action.members.map((m, i) => ({
      ...m,
      id: memberId([environmentId, projectId, hostId, generation, m, i]),
    }));

    for (const draft of drafts) checkSource(draft.source);
    const preview = await call({ kind: "preview", members: drafts });

    if (preview.kind !== "preview")
      reject(
        "message" in preview
          ? preview.message
          : "Expected a repository preview.",
      );

    if (
      preview.members.length !== drafts.length ||
      preview.members.some((m, i) => m.id !== drafts[i]?.id)
    )
      reject("The repository preview changed.");

    assertPublicWorkspaceRoots(
      deps,
      hostId,
      preview.members.flatMap((m) => [m.source, m.path]),
    );

    const token = fingerprint([
      owner,
      hostId,
      session.id,
      environmentId,
      preview.members,
    ]);

    for (const m of preview.members) {
      checkSource(m.source);
      checkDestination(m.path);

      if (
        db
          .select({ id: rows.id })
          .from(rows)
          .where(
            and(
              eq(rows.hostId, hostId),
              eq(rows.path, m.path),
              ne(rows.state, "retired"),
            ),
          )
          .get()
      )
        reject(m.label + " is already assigned. Select another root.");
    }

    if (action.action === "preview")
      return {
        ready: false,
        token,
        members: preview.members.map((m) => ({
          ...visible(m),
          state: "planned",
          updatedAt: Date.now(),
          revision: 0,
          checkoutId: null,
          error: null,
        })),
      };

    if (action.token !== token)
      reject("Base, paths or machine changed. Preview again.");
    db.transaction(
      (tx) => {
        if (
          tx
            .select({ id: rows.id })
            .from(rows)
            .where(
              and(
                eq(rows.environmentId, environmentId),
                ne(rows.state, "retired"),
              ),
            )
            .get()
        )
          reject("Another review was already applied.");

        for (const m of preview.members) {
          const key = { projectId, hostId, id: m.id };
          tx.insert(sources)
            .values({
              ...key,
              label: m.label,
              source: m.source,
              remote: m.remote,
              base: m.base,
            })
            .run();
          tx.insert(rows)
            .values({
              ...key,
              environmentId,
              pin: m.pin,
              path: m.path,
              sourceIdentity: m.sourceIdentity,
              ownership: m.ownership,
              branch: m.branch,
              state: "planned",
              revision: 1,
              updatedAt: Date.now(),
            })
            .run();
        }
      },
      { behavior: "immediate" },
    );

    return list();
  }

  const found = load(db, environmentId).find((x) => x.record.id === action.id);

  if (
    !found ||
    found.record.revision !== action.revision ||
    found.record.hostId !== hostId ||
    found.record.projectId !== projectId
  )
    reject("The selected repository changed. Refresh first.");

  const r = found.record,
    member = pinned(found);

  const guard = (rev: number) =>
    and(
      eq(rows.environmentId, environmentId),
      eq(rows.id, r.id),
      eq(rows.revision, rev),
    );

  function claim(state: "creating" | "retiring") {
    const changed = db
      .update(rows)
      .set({
        state,
        error: null,
        revision: r.revision + 1,
        updatedAt: Date.now(),
      })
      .where(guard(r.revision))
      .run();

    if (!changed.changes)
      reject("Another operation started. Refresh this repository.");
    active.add(r.id);
  }

  function settle(
    state: Row["state"],
    error: string | null,
    receipt = r.receipt,
    checkoutId = r.checkoutId,
  ) {
    const change = db
      .update(rows)
      .set({
        state,
        error,
        receipt,
        checkoutId,
        revision: r.revision + 2,
        updatedAt: Date.now(),
      })
      .where(guard(r.revision + 1))
      .run();

    if (!change.changes) reject("The repository changed during the operation.");
  }

  if (action.action === "retain") {
    if (
      r.state === "creating" ||
      r.state === "retiring" ||
      r.state === "uncertain" ||
      r.state === "retired"
    )
      reject("Review unresolved checkouts on the original machine.");

    if (r.checkoutId && held(db, r.checkoutId))
      reject("Close active chats or terminals before unlinking.");

    if (
      !db
        .update(rows)
        .set({
          state: "retired",
          error: "Checkout retained",
          revision: r.revision + 1,
          updatedAt: Date.now(),
          checkoutId: null,
        })
        .where(guard(r.revision))
        .run().changes
    )
      reject("Refresh the repository.");

    return list();
  }

  if (action.action === "prepare" || action.action === "retry") {
    if (
      r.state !== (action.action === "prepare" ? "planned" : "failed") ||
      r.receipt ||
      r.checkoutId
    )
      reject("Only an unclaimed, planned or failed checkout can be prepared.");
    checkSource(member.source);
    checkDestination(member.path);
    claim("creating");

    try {
      const result = await call({ kind: "prepare", member });

      if (result.kind === "ready") {
        db.transaction(
          (tx) => {
            checkSource(member.source);
            checkDestination(r.path);

            const target = createEnvironment(tx, deps.hub, {
              projectId,
              hostId,
              path: r.path,
              isGitRepo: true,
              status: "ready",
              name: member.label,
              branchName: r.branch,
              baseBranch: member.base,
              providerOwnsPath: false,
            });

            settle("ready", null, result.receipt, target.id);
          },
          { behavior: "immediate" },
        );
      } else if ("message" in result) settle(result.kind, result.message);
      else settle("uncertain", "Creation could not be verified.");
    } catch {
      settle(
        "uncertain",
        "Creation was interrupted. Verify the registration on the original machine.",
      );
    } finally {
      active.delete(r.id);
    }

    return list();
  }

  if (r.state !== "ready" || !r.receipt || !r.checkoutId)
    reject("This checkout is not ready.");
  const checkout = requireReadyEnvironment(db, r.checkoutId, owner);
  checkSource(member.source);

  const status = await call({
    kind: "inspect",
    member,
    receipt: r.receipt,
    expectedHead: null,
  });

  const latest = load(db, environmentId).find(
    (x) => x.record.id === r.id,
  )?.record;

  if (
    !latest ||
    latest.revision !== r.revision ||
    latest.checkoutId !== r.checkoutId ||
    !readyCheckout(latest, getEnvironment(db, r.checkoutId))
  )
    reject("This repository changed during inspection. Refresh first.");

  if (status.kind !== "inspected") {
    db.update(rows)
      .set({
        state: "uncertain",
        error: "Reconcile the checkout and receipt on the original machine.",
        updatedAt: Date.now(),
        revision: r.revision + 1,
      })
      .where(guard(r.revision))
      .run();

    return list();
  }

  const retain =
    r.ownership === "adopt"
      ? "Adopted checkout"
      : status.dirty
        ? "Local changes"
        : held(db, r.checkoutId)
          ? "Active chat or terminal"
          : null;

  const observation = {
    id: r.id,
    head: status.head,
    dirty: status.dirty,
    branch: status.branch,
    ahead: status.ahead,
    behind: status.behind,
    checkedAt: Date.now(),
    retain,
  };

  const token = fingerprint([
    owner,
    session.id,
    environmentId,
    r.id,
    r.revision,
    r.receipt,
    status,
  ]);

  if (action.action !== "remove")
    return {
      ...list(),
      observation,
      ...(action.action === "reviewRemoval" && !retain ? { token } : {}),
    };

  if (retain || token !== action.token)
    reject(retain ?? "The checkout changed. Review cleanup again.");
  claim("retiring");

  try {
    const result = await call({
      kind: "remove",
      member,
      receipt: r.receipt,
      expectedHead: status.head,
    });

    if (result.kind === "removed") {
      db.transaction((tx) => {
        tx.update(environments)
          .set({ status: "destroyed", path: null, updatedAt: Date.now() })
          .where(eq(environments.id, checkout.id))
          .run();
        settle("retired", null);
      });
      deps.hub.notifyEnvironment(
        checkout.id,
        ["metadata-changed"],
        audienceForEnvironment(db, checkout.id),
      );
    } else if (result.kind === "failed") settle("ready", result.message);
    else settle("uncertain", "Verify the checkout before using it again.");
  } catch {
    settle("uncertain", "Removal could not be confirmed.");
  } finally {
    active.delete(r.id);
  }

  return list();
}

function memberId(key: unknown) {
  const hash = fingerprint(key);

  return [
    hash.slice(0, 8),
    hash.slice(8, 12),
    "4" + hash.slice(13, 16),
    "8" + hash.slice(17, 20),
    hash.slice(20, 32),
  ].join("-");
}
