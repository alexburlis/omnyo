import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import type Database from "better-sqlite3";
import type {
  InvestigationApi,
  PluginApi,
  ExperimentalPluginRpcHandlerContext as Context,
} from "@omnyo/plugin-sdk";
import type { DraftAuthority } from "./bot-draft-publication.js";
import { draftBinding, draftIntent, type DraftBinding } from "./bot-draft-contract.js";
import { fingerprint, type LaunchClaims } from "./launch-claims.js";
import type { WatchConnection, WatchScope } from "./bot-watch-access.js";

type Retained = ReturnType<NonNullable<InvestigationApi["privatePatches"]>>[number];

const unavailable = () =>
  new Error("Review the original private fix, its branch and both publication grants.");

export function privateDraftAuthority(
  api: PluginApi,
  db: Database.Database,
  claims: LaunchClaims,
  connect: (scope: WatchScope, signal: AbortSignal) => Promise<WatchConnection>,
): DraftAuthority | undefined {
  const core = api.experimental_investigations;
  const access = api.experimental_botSources?.githubWatch;

  const patches = core?.privatePatches,
    read = core?.readPrivatePatch,
    link = core?.linkDraft;

  if (!patches || !access || !read || !link) return;

  const current = (requestId: string, ctx: Context) => {
    const items = patches({ requestId }, ctx);

    if (items.length !== 1 || !items[0]) throw unavailable();

    return items[0];
  };

  const permission = (item: Retained) => {
    const { patch: p, scope: s } = item;

    if (item.expiresAt <= Date.now()) return;

    const reference = {
      kind: "private",
      requestId: p.requestId,
      assignmentId: p.assignmentId,
      generation: p.generation,
    };

    const claim = claims.operation("automations:" + fingerprint(reference));

    if (
      !claim ||
      claim.token !== item.claimId ||
      claim.state !== "settled" ||
      claim.source !== "automations" ||
      claim.purpose !== "fix" ||
      claim.project_id !== p.projectId ||
      claim.repository_id !== p.repositoryId ||
      claim.head !== p.head ||
      claim.pr_number !== p.number ||
      claim.repo.toLowerCase() !== p.repo.toLowerCase() ||
      claims.owner({ repo: p.repo, repositoryId: p.repositoryId, head: p.head, prNumber: p.number })
    )
      return;

    function find(operation: "github.branch.push" | "github.draft.open") {
      const rows = access!.grants(p.principalId, p.repo, p.number, operation).filter((g) => {
        const a = g.scope;

        return (
          g.duration === "project" &&
          g.expiresAt &&
          g.expiresAt > Date.now() &&
          g.connectionRevision === item.connectionRevision &&
          a.operation === operation &&
          a.purpose === "reviewed-draft" &&
          !a.rule &&
          !a.unattended &&
          a.assignmentId === s.assignmentId &&
          a.generation === s.generation &&
          a.assignmentRevision === s.assignmentRevision &&
          a.profileId === s.profileId &&
          a.audience === s.audience &&
          a.principalId === s.principalId &&
          a.workspaceId === s.workspaceId &&
          a.projectId === s.projectId &&
          a.hostId === s.hostId &&
          a.accountId === s.accountId &&
          a.organizationId === s.organizationId &&
          a.resourceId === s.resourceId &&
          access!.current(g)
        );
      });

      return rows.length === 1 ? rows[0] : undefined;
    }

    const push = find("github.branch.push"),
      draft = find("github.draft.open");

    if (!push?.expiresAt || !draft?.expiresAt || push.grantId === draft.grantId) return;

    return {
      pushGrant: push.grantId + ":" + push.grantRevision,
      draftGrant: draft.grantId + ":" + draft.grantRevision,
      expiresAt: Math.min(item.expiresAt, push.expiresAt, draft.expiresAt),
    };
  };

  const prior = (id: string) =>
    db
      .prepare<[string], { intent: string; digest: string; phase: string }>(
        `SELECT intent,digest,json_extract(state,'$.phase') phase FROM github_bot_publications WHERE request_id=?`,
      )
      .get(id);

  const snapshot = (entry: Retained) => {
    const { scope: _scope, patch, ...evidence } = entry;

    return { ...patch, ...evidence };
  };

  return {
    async list(target, ctx) {
      return patches(target, ctx)
        .filter((item) => permission(item) || prior(item.patch.requestId))
        .map((item) => item.patch.requestId);
    },
    async resolve(id, ctx) {
      const item = current(id, ctx);
      const p = item.patch;
      const grants = permission(item);

      function historical() {
        // Retain a confirmed branch for the original private reader. This cannot authorize a send.
        const row = prior(id);

        if (!row) throw unavailable();
        const archived = draftIntent.parse(JSON.parse(row.intent));

        if (
          archived.patchDigest !== p.patchDigest ||
          archived.head !== p.head ||
          archived.requestId !== id
        )
          throw unavailable();

        return draftBinding.parse({
          ...snapshot(item),
          pushGrant: "withdrawn",
          draftGrant: "withdrawn",
          expiresAt: 1,
          identity: archived.identity,
          baseBranch: archived.baseBranch,
          accountRevision: archived.accountRevision,
          title: archived.title,
          body: archived.body,
        });
      }

      if (!grants) return historical();

      const reader = await connect(item.scope, ctx.experimental_signal);
      const account = reader.accountId.split(":")[1];

      if (
        !account ||
        reader.connectionRevision !== item.connectionRevision ||
        reader.accountId !== item.scope.accountId
      )
        throw unavailable();

      const [pr, identity] = await Promise.all([
        reader.get("pulls/" + p.number).then((value) =>
          z
            .object({
              number: z.literal(p.number),
              state: z.literal("open"),
              head: z.object({
                sha: z.literal(p.head),
                ref: z.string(),
                repo: z.object({
                  id: z.literal(p.repositoryId),
                  full_name: z.literal(p.repo),
                  fork: z.literal(false),
                }),
              }),
            })
            .safeParse(value),
        ),
        p.source.connection === "app"
          ? reader
              .publisher?.()
              .then((actor) => ({ ...actor, mode: "app" as const, accountId: account }))
          : {
              mode: "personal" as const,
              accountId: account,
              actorId: Number(account),
              login: reader.accountLabel,
            },
      ]);

      if (
        !identity ||
        !isDeepStrictEqual(item, current(id, ctx)) ||
        !isDeepStrictEqual(grants, permission(item))
      )
        throw unavailable();

      if (!pr.success) return historical();

      return draftBinding.parse({
        ...snapshot(item),
        ...grants,
        baseBranch: pr.data.head.ref,
        identity,
        accountRevision: fingerprint(identity),
        title: "Fix checks on #" + p.number,
        body: "Tested fix for #" + p.number + " at " + p.head + ".",
      });
    },
    async readRetained(binding, ctx) {
      const item = current(binding.requestId, ctx);

      if (!permission(item) || !isDeepStrictEqual(binding.source, item.patch.source))
        throw unavailable();

      return read(binding.requestId, binding.patchDigest, ctx);
    },
    authorize(binding: DraftBinding, effect, digest, ctx) {
      const item = current(binding.requestId, ctx);
      const grants = permission(item);
      const row = prior(binding.requestId);

      if (
        !grants ||
        !row ||
        row.digest !== digest ||
        row.phase !== (effect === "push" ? "review" : "branch")
      )
        return false;

      return isDeepStrictEqual(
        binding,
        draftBinding.parse({ ...binding, ...snapshot(item), ...grants }),
      );
    },
    async link(id, receipt, ctx) {
      const item = current(id, ctx);
      const row = prior(id);

      if (
        !row ||
        row.phase !== "verified" ||
        row.digest !== receipt.digest ||
        !permission(item) ||
        draftIntent.parse(JSON.parse(row.intent)).publishedHead !== receipt.head
      )
        throw unavailable();
      link(id, receipt, ctx);
    },
  };
}
