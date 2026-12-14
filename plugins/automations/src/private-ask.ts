import { randomUUID } from "node:crypto";
import type { BotSubmissionApi, PluginApi } from "@omnyo/plugin-sdk";
import { createAccessStore, scopeFor } from "./bot-access-store.js";
import type { createBotAccess } from "./bot-access.js";
import { applyProfile, listProfiles } from "./bot-profile-store.js";
import { assignmentRef } from "./bot-profile-values.js";
import { prepareBotRequest } from "./bot-request.js";
import type { HomePorts } from "./bot-home.js";
import type { HomeTarget } from "./bot-home-contract.js";
import { webhookEvidence } from "./webhook-owners.js";
import { createHomeSource } from "./bot-home-source.js";
import { createHomeDelivery } from "./bot-home-delivery.js";
import type { Db } from "./data.js";

type Intent = Parameters<BotSubmissionApi["lookupReceipt"]>[0];

const unavailable =
  "Open the current assignment and review private Ask access.";

function changed(): never {
  throw new Error(unavailable);
}

export function privateHomePorts(
  db: Db,
  api: PluginApi,
  access: ReturnType<typeof createBotAccess>,
  event?: Extract<
    import("@omnyo/plugin-sdk").InvestigationOwner,
    { kind: "automations" }
  >["event"],
): HomePorts {
  const core = api.experimental_botSubmissions;
  const home = core?.privateAsk?.policy === 3 ? core.privateAsk : undefined;
  const store = createAccessStore(db);
  const source = createHomeSource(api);

  if (home)
    api.experimental_botSources?.register({
      contract: "scoped-read-v1",
      describe: (scope) =>
        scope.operation === "webhook.events.receive"
          ? webhookEvidence(api, db, scope)
          : home.account(scope),
      async test(scope, revision, authorize) {
        const current = await home.account(scope);

        if (
          current.kind !== "connected" ||
          current.connectionRevision !== revision
        )
          changed();
        authorize();
      },
      async read() {
        throw new Error("Open private Ask to review a question.");
      },
      async reconcile(call) {
        const receipt = store.lookup(call.scope.principalId, call.operationKey);

        return receipt?.state === "completed"
          ? { receiptId: receipt.receipt }
          : "unknown";
      },
      async cancel() {
        throw new Error("Use the original run to request a stop.");
      },
    });

  function binding(
    ownerId: string,
    target: HomeTarget,
    workspaceId: string,
    background = false,
  ) {
    const { projectId, assignmentId, generation } = target;
    const projects = new Set([projectId]);
    const profiles = listProfiles(db, workspaceId, projects, projectId);

    const profile = profiles.find((p) =>
      p.assignments.some(
        (a) => a.assignmentId === assignmentId && a.generation === generation,
      ),
    );

    const a = profile?.assignments.find((a) => a.assignmentId === assignmentId);

    if (!profile || !a?.local) return changed();
    const role = a.pinnedRole ?? profile;
    const local = a.local;

    const grants = store.usage(ownerId, "automations").filter((g) => {
      const s = g.request.scope;

      return (
        s.operation === "private.ask" &&
        s.purpose === "private-ask" &&
        g.request.projectId === projectId &&
        s.assignmentId === assignmentId &&
        s.generation === generation &&
        s.assignmentRevision === a.revision &&
        s.profileId === profile.profileId &&
        s.workspaceId === workspaceId &&
        s.audience === "private" &&
        s.unattended === background &&
        (!background || (g.duration === "project" && g.expiresAt !== null)) &&
        !s.rule &&
        (!local.hostId || s.hostId === local.hostId) &&
        g.state === "active" &&
        (!g.expiresAt || g.expiresAt > Date.now())
      );
    });

    const grant = grants.length === 1 ? grants[0] : undefined;
    const hostId = grant?.request.scope.hostId ?? local.hostId;

    return { projects, profile, a, role, local, hostId, grant, grants };
  }

  api.experimental_investigations?.registerOwner(db, {
    kind: "automations",
    ...(event && { event }),
    access(s, edit, logs, connectionRevision, background = false) {
      const { principalId, workspaceId, assignmentId, projectId, generation } =
        s;

      const { profile, a, role, local, hostId, grant } = binding(
        principalId,
        { assignmentId, projectId, generation },
        workspaceId,
        background,
      );

      if (
        !grant ||
        hostId !== s.hostId ||
        a.revision !== s.assignmentRevision ||
        profile.profileId !== s.profileId ||
        profile.state !== "active" ||
        a.state !== "active" ||
        local.providerId !== "codex" ||
        !local.model ||
        !local.reasoning
      )
        return null;
      const grants = [grant];

      const operations = [
        ...(logs ? ["github.logs.read"] : []),
        ...(edit ? ["github.diff.read"] : []),
      ];

      for (const operation of operations) {
        const matches = store
          .usage(principalId, "workspace-github")
          .filter((g) => {
            const x = g.request.scope;

            return (
              g.state === "active" &&
              x.operation === operation &&
              x.profileId === s.profileId &&
              x.audience === s.audience &&
              x.assignmentRevision === s.assignmentRevision &&
              g.connectionRevision === connectionRevision &&
              (!g.expiresAt || g.expiresAt > Date.now()) &&
              x.resourceId === s.resourceId &&
              x.accountId === s.accountId &&
              x.organizationId === s.organizationId &&
              x.assignmentId === assignmentId &&
              x.generation === generation &&
              x.workspaceId === workspaceId &&
              x.hostId === hostId &&
              x.purpose === "private-ask" &&
              x.unattended === background &&
              (!background ||
                (g.duration === "project" && g.expiresAt !== null)) &&
              !x.rule &&
              g.request.projectId === projectId
            );
          });

        if (matches.length !== 1) return null;
        grants.push(matches[0]!);
      }

      const homeRow = db
        .prepare<[string], { thread_id: string }>(
          "SELECT thread_id FROM bot_homes WHERE scope=? AND closed=0 AND thread_id IS NOT NULL",
        )
        .get(
          JSON.stringify([
            workspaceId,
            principalId,
            projectId,
            assignmentId,
            generation,
            s.audience,
          ]),
        );

      return {
        ...(background && { grantSession: grant.sessionId }),
        role: [role.role, role.playbook, local.instructions]
          .filter(Boolean)
          .join("\n\n"),
        name: role.name,
        profileId: profile.profileId,
        roleRevision: a.roleRevision,
        model: local.model,
        reasoning: local.reasoning,
        home: homeRow?.thread_id ?? null,
        grants: grants.map((g) => {
          const scope = scopeFor(principalId, g.request);
          access.verifyForExecution(
            g.id,
            g.revision,
            scope,
            "inspect",
            a.roleRevision,
            {
              providerId: "codex",
              model: local.model!,
              reasoningLevel: local.reasoning!,
            },
          );
          const { operation, resourceId, accountId, organizationId } = scope;

          return {
            issuer: g.issuer,
            artifact: g.artifact,
            grantId: g.id,
            revision: g.revision,
            connectionRevision: g.connectionRevision,
            operation,
            resourceId,
            accountId,
            organizationId,
          };
        }),
      };
    },
    consume(grants) {
      for (const g of grants)
        db.prepare(
          "UPDATE bot_grants SET state='consumed' WHERE id=? AND revision=? AND duration='once' AND state='active'",
        ).run(g.grantId, g.revision);
    },
    readable(grants, s) {
      return grants.every((g) => {
        const current = store.get(g.grantId);
        const x = scopeFor(current.principal, current.request);

        return (
          current.principal === s.principalId &&
          x.workspaceId === s.workspaceId &&
          x.assignmentId === s.assignmentId &&
          x.generation === s.generation &&
          current.revision === g.revision &&
          current.state !== "revoked" &&
          (!current.expiresAt || current.expiresAt > Date.now()) &&
          api.experimental_botSources?.activeGrantSession(
            s.principalId,
            current.sessionId,
          ) === true
        );
      });
    },
  });

  const resolve: HomePorts["resolve"] = (ownerId, target, workspaceId) => {
    const { profile, a, role, local, hostId, grant, grants } = binding(
      ownerId,
      target,
      workspaceId,
    );

    const project = home ? home.project(target.projectId) : target.projectId;

    if (!project) return null;
    let hold: string | null = null;

    if (!home) hold = "Update Omnyo and Automations to enable private Ask.";
    else if (profile.state === "draft")
      hold = "Enable the bot in its profile before asking.";
    else if (!grant)
      hold =
        grants.length > 1
          ? "Keep one active private Ask grant for this assignment."
          : "Review private Ask access for this project.";
    else if (
      !hostId ||
      local.providerId !== "codex" ||
      !local.model ||
      !local.reasoning
    )
      hold =
        "Choose Codex, a model and reasoning level in the project assignment.";
    else if (!home.available(hostId))
      hold =
        "Reconnect the selected Mac and check Codex, Personal Workspace and Account Pooler.";
    else {
      try {
        access.verifyForExecution(
          grant.id,
          grant.revision,
          scopeFor(ownerId, grant.request),
          "inspect",
          a.roleRevision,
          {
            providerId: "codex",
            model: local.model,
            reasoningLevel: local.reasoning,
          },
        );
      } catch {
        hold = unavailable;
      }
    }

    const paused = a.state === "paused" || profile.state === "paused";

    return {
      profileId: profile.profileId,
      assignmentRevision: a.revision,
      ownerId,
      workspaceId,
      audience: "private",
      target,
      project,
      name: role.name,
      role: [role.role, role.playbook, local.instructions]
        .filter(Boolean)
        .join("\n\n"),
      roleRevision: String(a.roleRevision),
      route:
        [
          hostId,
          local.providerId,
          local.model,
          local.reasoning,
          grant?.accountLabel,
        ]
          .filter(Boolean)
          .join(" · ") || "No route selected",
      usage:
        "Interactive only · One turn per Ask · Included allowance checked before sending · No tools or network access for the worker",
      hold,
      paused,
      dependencies: [
        {
          kind: "role",
          id: target.assignmentId,
          revision: String(a.roleRevision),
        },
        ...(grant
          ? [
              {
                kind: "grant" as const,
                id: grant.id,
                revision: String(grant.revision),
              },
            ]
          : []),
        ...role.skills.map((id) => ({
          kind: "skill" as const,
          id,
          revision: String(a.roleRevision),
        })),
      ],
    };
  };

  const authorized: HomePorts["authorized"] = (a, dependencies) => {
    if (!home || !home.project(a.target.projectId)) return false;

    return dependencies.every((d) => {
      switch (d.kind) {
        case "source":
          return home.source(a.target.projectId, d.id, d.revision);
        case "excerpt":
          return dependencies.some(
            (s) => s.kind === "source" && s.revision === d.revision,
          );
        case "grant": {
          const g = store.get(d.id);

          const issuer = api.experimental_botSources?.inspect(
            g.issuer,
            g.version,
          );

          return (
            issuer?.kind === "active" &&
            issuer.artifact === g.artifact &&
            g.request.scope.profileId === a.profileId &&
            g.request.projectId === a.target.projectId &&
            g.request.scope.assignmentRevision === a.assignmentRevision &&
            g.request.scope.audience === a.audience &&
            g.state !== "revoked" &&
            String(g.revision) === d.revision &&
            g.principal === a.ownerId &&
            g.request.scope.assignmentId === a.target.assignmentId &&
            g.request.scope.generation === a.target.generation &&
            g.request.scope.workspaceId === a.workspaceId &&
            (!g.expiresAt || g.expiresAt > Date.now()) &&
            api.experimental_botSources?.activeGrantSession(
              a.ownerId,
              g.sessionId,
            ) === true
          );
        }

        case "role":
        case "skill":
          return a.dependencies.some(
            (x) =>
              x.kind === d.kind && x.id === d.id && x.revision === d.revision,
          );
        default:
          return false;
      }
    });
  };

  const pending =
    "Cleanup pending. Reconnect the original host and inspect again.";

  type Cleanup = Parameters<
    NonNullable<BotSubmissionApi["privateAsk"]>["release"]
  >[0];

  async function cleanup(intent: Cleanup) {
    if (!home) return changed();
    let placement: string;

    try {
      placement =
        (await home.release(intent)) === "removed"
          ? "Temporary private directory removed. No files saved."
          : "No workspace allocated.";
    } catch {
      placement = pending;
    }

    db.transaction(() => {
      db.prepare(
        "UPDATE bot_requests SET placement=?, cleanup_target=CASE WHEN ?=1 THEN cleanup_target ELSE NULL END WHERE id=? AND digest=? AND cleanup_target IS NOT NULL",
      ).run(
        placement,
        Number(placement === pending),
        intent.operationKey,
        intent.contextDigest,
      );
      db.prepare(
        "UPDATE bot_private_attempts SET placement=? WHERE submission_id=?",
      ).run(placement, intent.operationKey);
    }).immediate();
  }

  async function finish(
    intent: Intent,
    receipt: Awaited<ReturnType<BotSubmissionApi["submit"]>>,
  ) {
    if (receipt.state.phase === "terminal") {
      if (receipt.state.outcome !== "unstarted")
        db.prepare(
          "UPDATE bot_grants SET state='consumed' WHERE id=? AND revision=? AND duration='once' AND state='active'",
        ).run(intent.grants[0]!.grantId, intent.grants[0]!.revision);
      await cleanup(intent);
    }

    return receipt;
  }

  const delivery = createHomeDelivery<Intent>(db, {
    abandon: cleanup,
    async prepare(input, operationDigest) {
      if (!home) return changed();

      const { context, ownerId, threadId, submissionId, homeId, digest } =
        input;

      const { workspaceId, audience, draft } = context;
      const { target } = draft;

      const { profile, a, local, hostId, grant } = binding(
        ownerId,
        target,
        workspaceId,
      );

      if (
        !grant ||
        !hostId ||
        !local.model ||
        !local.reasoning ||
        !context.dependencies.some(
          (d) => d.kind === "grant" && d.id === grant.id,
        )
      )
        return changed();

      const { operation, resourceId, accountId, organizationId } =
        grant.request.scope;

      const current = () => {
        const live = resolve(ownerId, target, workspaceId);

        return (
          !!live &&
          !live.hold &&
          !live.paused &&
          live.role === context.role &&
          live.roleRevision === draft.roleRevision &&
          live.dependencies.some(
            (d) => d.kind === "grant" && d.id === grant.id,
          ) &&
          authorized(live, context.dependencies)
        );
      };

      let cleanupTarget: Cleanup | undefined;

      try {
        const intent = await home.prepare(
          {
            operationKey: submissionId,
            attemptId: submissionId,
            ...target,
            workspaceId,
            audience,
            botId: profile.profileId,
            assignmentRevision: a.revision,
            roleRevision: a.roleRevision,
            policyRevision: 3,
            executionRevision: a.revision,
            destination: homeId,
            contextDigest: digest,
            operationDigest,
            purpose: "private-ask",
            kind: "turn",
            mode: "interactive",
            rule: null,
            parentId: null,
            rootId: null,
            grants: [
              {
                issuer: grant.issuer,
                artifact: grant.artifact,
                grantId: grant.id,
                revision: grant.revision,
                connectionRevision: grant.connectionRevision,
                operation,
                resourceId,
                accountId,
                organizationId,
              },
            ],
          },
          {
            threadId,
            hostId,
            model: local.model,
            reasoningLevel: local.reasoning,
            recordHost(hostIdentity) {
              if (!current()) return changed();
              cleanupTarget = {
                operationKey: submissionId,
                workspaceId,
                ...target,
                audience,
                contextDigest: digest,
                route: { hostId, hostIdentity },
              };

              if (
                !db
                  .prepare(
                    "UPDATE bot_requests SET cleanup_target=? WHERE id=? AND digest=? AND phase='submitting' AND cleanup_target IS NULL",
                  )
                  .run(JSON.stringify(cleanupTarget), submissionId, digest)
                  .changes
              )
                changed();
            },
          },
          current,
          (receipt, result, placement) => {
            if (
              !current() ||
              receipt.state.phase !== "running" ||
              !receipt.state.answeredAt
            )
              return changed();
            db.prepare(
              "INSERT INTO bot_private_attempts(submission_id,request_id,receipt_digest,outcome,placement) VALUES(?,?,?,?,?)",
            ).run(
              submissionId,
              receipt.requestId,
              receipt.digest,
              result,
              placement,
            );
          },
        );

        return intent;
      } catch (error) {
        if (cleanupTarget) await cleanup(cleanupTarget);
        throw error;
      }
    },
    core: {
      async submit(input) {
        if (!core || !home) return changed();
        const { intent } = input;
        const request = prepareBotRequest(api, input, intent.operationKey);

        if (request.intent.operationDigest !== intent.operationDigest)
          return changed();
        let receipt;

        try {
          receipt = await request.send();
        } catch {
          const known = await request.inspect();

          if (!known) {
            await cleanup(intent);

            return { unsubmitted: true };
          }

          receipt = known;
        }

        return finish(intent, receipt);
      },
      async lookupReceipt(intent) {
        if (!core) return changed();
        const receipt = await core.lookupReceipt(intent);

        return receipt ? finish(intent, receipt) : null;
      },
    },
    readResult(key, requestId) {
      const result = db
        .prepare<
          [string, string],
          { outcome: string; placement: string; objective: string }
        >(`SELECT p.outcome,p.placement,json_extract(r.snapshot,'$.draft.question') objective FROM bot_private_attempts p
       JOIN bot_requests r ON r.id=p.submission_id AND r.core_id=p.request_id AND r.core_digest=p.receipt_digest
       WHERE p.submission_id=? AND p.request_id=?`)
        .get(key.submissionId, requestId);

      if (!result) return null;

      return {
        placement: result.placement,
        dependencies: [],
        checkpoint: {
          objective: result.objective.slice(0, 2048),
          revision: key.digest,
          result: result.outcome.slice(0, 4096),
          openQuestion: null,
          nextCheck: "Review the private answer before using it elsewhere.",
          artifacts: [],
        },
        answer: {
          outcome: result.outcome,
          uncertainty:
            "Based only on the supplied text. No external checks ran.",
          decision: null,
          evidence: [],
          files: "No project files used.",
        },
      };
    },
  });

  return {
    ...source,
    ...delivery,
    authorized,
    resolve,
    investigationCallbacks(thread) {
      return api.experimental_investigations?.callbacks(thread) ?? [];
    },
    async reconcile(ownerId, homeId) {
      if (!core || !home) return;

      const attempts = db
        .prepare<
          [string, string],
          { core_intent: string | null; cleanup_target: string }
        >(`SELECT core_intent,cleanup_target FROM bot_requests
      WHERE owner=? AND home_id=? AND cleanup_target IS NOT NULL AND phase IN ('failed','completed','stopped')`)
        .all(ownerId, homeId);

      for (const row of attempts) {
        const intent: Cleanup = JSON.parse(
          row.core_intent ?? row.cleanup_target,
        );

        await cleanup(intent);
      }
    },
    targets(_owner, project, workspace) {
      if (!home?.project(project)) return [];

      return listProfiles(db, workspace, new Set([project]), project).flatMap(
        (p) =>
          p.assignments.map(({ assignmentId, projectId, generation }) => ({
            assignmentId,
            projectId,
            generation,
          })),
      );
    },
    pause(a) {
      const {
        profile,
        a: assignment,
        projects,
      } = binding(a.ownerId, a.target, a.workspaceId);

      if (
        !applyProfile(
          db,
          a.workspaceId,
          randomUUID(),
          {
            action: "pauseAssignment",
            profileId: profile.profileId,
            revision: profile.revision,
            assignment: assignmentRef(assignment),
          },
          projects,
        ).ok
      )
        changed();
    },
    obligations: (_a, id) =>
      home?.obligations(id) ?? [
        "Open this conversation with the current version of Omnyo.",
      ],
  };
}
