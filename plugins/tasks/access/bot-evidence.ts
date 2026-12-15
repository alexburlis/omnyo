import { createHmac, createHash, randomBytes } from "node:crypto";
import type {
  ExperimentalPluginRpcHandlerContext as Context,
  PluginApi,
} from "@omnyo/plugin-sdk";
import type { TasksApiStore } from "../api";
import {
  botEvidenceContract,
  type EvidenceScope,
  type EvidenceTarget,
  type WorkProof,
  type WorkSlice,
} from "../shared/bot-evidence";
import { scopedReviewAttention } from "../work/attention";
import {
  registerGuardedRpc,
  requireInteractiveOwner,
  resolveRpcActor,
} from "./index";
import { BOT_EVIDENCE_ACCESS } from "./rules";

type Access = {
  scope: EvidenceScope;
  issuerRevision: string;
  expiresAt: number;
  projects: readonly {
    id: string;
    repositories: readonly string[];
    pulls?: readonly { repo: string; number: number }[];
  }[];
};

export type WorkEvidenceIssuer = (
  scope: EvidenceScope,
  proof: WorkProof,
  context: Context,
  purpose?: "recipe" | "briefing",
) => (WorkSlice & { items?: Item[] }) | null;

export interface WorkEvidenceAuthority {
  resolve(target: EvidenceTarget, ctx: Context): Access | null;
}

type Pull = {
  id: string;
  repo: string;
  number: number;
  state: string | null;
  fetched: string | null;
  changed: string | null;
  error: string | null;
  head: string | null;
  reviewed: number | null;
  complete: number | null;
  merged: string | null;
  sha: string | null;
  environment: string | null;
  configured: string | null;
  sourceChecked: string | null;
  sourceError: string | null;
  deployment: string | null;
  checked: string | null;
  deployError: string | null;
};

type Item = {
  taskId: string;
  taskKey: string;
  title: string;
  status: string;
  updated: string;
  merge?: {
    repo: string;
    number: number;
    id: string;
    sha: string;
    at: string;
    deployment?: {
      environment: string;
      proof: "exact" | "descendant";
      sha: string;
      at: string;
      identity: string;
    };
  };
};

type BriefingRow = Item & {
  pull: string | null;
  pullRepo: string | null;
  pullNumber: number | null;
  mergeSha: string | null;
  mergedAt: string | null;
  environment: string | null;
  ancestry: "exact" | "descendant" | null;
  deploySha: string | null;
  liveAt: string | null;
  identity: string | null;
};

function recipeItems(store: TasksApiStore, access: Access, briefing: boolean) {
  const items = store.database.prepare<
    [number, string, string, string],
    BriefingRow
  >(
    `WITH linked AS (
      SELECT l.task_id, pr.id AS pull, pr.repo AS pullRepo, pr.number AS pullNumber, pr.merge_commit_sha AS mergeSha, pr.merged_at AS mergedAt,
        d.environment,d.ancestry,d.deploy_sha AS deploySha,d.live_at AS liveAt,
        json_array(d.source_id,d.revision,d.deployment_id) AS identity
      FROM shared_work_prs l
      JOIN tasks t ON t.id=l.task_id
      JOIN work_pull_requests pr ON pr.id=l.pr_id
      JOIN work_repositories r ON r.repo=pr.repo
      LEFT JOIN work_current_deploys d ON d.pr_id=pr.id AND d.project_id=t.project_id
        AND d.state='live' AND d.error IS NULL
      WHERE ? AND l.thread_id IS NULL AND pr.fetch_error IS NULL AND pr.state='merged'
        AND pr.repository_id IS NOT NULL AND pr.pr_node_id IS NOT NULL
        AND EXISTS (SELECT 1 FROM json_each(?) pin
          WHERE pr.repo=json_extract(pin.value,'$.repo')
            AND pr.number=json_extract(pin.value,'$.number'))
    )
    SELECT t.id AS taskId, p.prefix || '-' || t.number AS taskKey,
      t.title, t.status, max(t.updated_at,coalesce(l.mergedAt,''),coalesce(l.liveAt,'')) AS updated,
      l.pull,l.pullRepo,l.pullNumber,l.mergeSha,l.mergedAt,l.environment,l.ancestry,l.deploySha,l.liveAt,l.identity
      FROM tasks t JOIN projects p ON t.project_id=p.id
      LEFT JOIN linked l ON l.task_id=t.id
      WHERE p.id=? AND p.linked_app_project_id=? AND t.status<>'canceled'
      ORDER BY updated DESC,t.id,l.pull LIMIT 501`,
  );

  const now = Date.now();
  const sha = /^[a-f0-9]{40}$/u;

  const rows = access.projects.flatMap(({ id, pulls }) =>
    items.all(
      Number(briefing),
      JSON.stringify(pulls ?? []),
      id,
      access.scope.projectId,
    ),
  );

  return rows
    .sort(
      (a, b) =>
        b.updated.localeCompare(a.updated) || a.taskId.localeCompare(b.taskId),
    )
    .slice(0, 501)
    .map((row): Item => {
      const {
        taskId,
        taskKey,
        title,
        status,
        updated,
        pull,
        mergeSha,
        mergedAt,
        liveAt,
        environment,
        ancestry,
        deploySha,
        identity,
      } = row;

      const item: Item = { taskId, taskKey, title, status, updated };

      if (
        pull &&
        row.pullRepo &&
        row.pullNumber &&
        mergeSha &&
        sha.test(mergeSha) &&
        mergedAt &&
        Date.parse(mergedAt) <= now
      ) {
        item.merge = {
          id: pull,
          sha: mergeSha,
          at: mergedAt,
          repo: row.pullRepo,
          number: row.pullNumber,
        };

        if (
          environment &&
          liveAt &&
          ancestry &&
          deploySha &&
          sha.test(deploySha) &&
          identity &&
          Date.parse(mergedAt) < Date.parse(liveAt) &&
          Date.parse(liveAt) <= now
        )
          item.merge.deployment = {
            identity,
            environment,
            proof: ancestry,
            sha: deploySha,
            at: liveAt,
          };
      }

      return item;
    });
}

const freshness = 4 * 60_000;

function staleFacts(
  store: TasksApiStore,
  id: string,
  projectId: string,
  now: number,
) {
  const db = store.database;
  const facts: WorkSlice["facts"] = [];

  const items = db.prepare<
    [string, string],
    Item
  >(`SELECT t.id AS taskId, p.prefix || '-' || t.number AS taskKey,
    t.title, t.status, t.updated_at AS updated FROM tasks t JOIN projects p ON t.project_id=p.id
    WHERE p.id=? AND p.linked_app_project_id=? AND t.status NOT IN ('canceled','done') ORDER BY t.id`);

  for (const { updated, ...task } of items.all(id, projectId)) {
    const changedAt = Date.parse(updated);

    if (changedAt <= now - 7 * 86400000)
      facts.push({ ...task, kind: "stale", changedAt, observedAt: now });
  }

  return facts;
}

function project(
  store: TasksApiStore,
  access: Pick<Access, "projects"> & {
    scope: Pick<EvidenceScope, "projectId">;
  },
  actor: { userId: string; githubLogin: string | null },
  now: number,
) {
  const db = store.database;
  const facts: WorkSlice["facts"] = [];
  const problems = new Set<WorkSlice["problems"][number]>();
  const seen = new Set<string>();

  const isFresh = (time: string | null) =>
    time !== null &&
    Date.parse(time) <= now &&
    Date.parse(time) > now - freshness;

  const approved = access.projects.filter(
    ({ id }) =>
      store.tasks.getProject(id)?.linkedAppProjectId === access.scope.projectId,
  );

  if (!approved.length || approved.length !== access.projects.length)
    problems.add("links");

  const requests = scopedReviewAttention(
    db,
    actor,
    access.scope.projectId,
    approved,
  );

  const pulls = db.prepare<
    [string, string],
    Pull
  >(`SELECT DISTINCT pr.id, lower(pr.repo) AS repo, pr.number,
    pr.state, pr.fetched_at AS fetched, pr.gh_updated_at AS changed, pr.fetch_error AS error,
    pr.merge_commit_sha AS sha, pr.merged_at AS merged, proof.head, proof.reviewed, proof.complete,
    s.environment, s.set_at AS configured, s.last_checked_at AS sourceChecked, s.last_error AS sourceError,
    d.state AS deployment, d.checked_at AS checked, d.error AS deployError
    FROM projects p JOIN tasks t ON t.project_id=p.id
    JOIN shared_work_prs l ON l.task_id=t.id
    JOIN work_pull_requests pr ON pr.id=l.pr_id JOIN work_repositories r ON r.repo=pr.repo
    LEFT JOIN work_pr_review_proof proof ON proof.pr_id=pr.id AND proof.observed=pr.fetched_at
    LEFT JOIN work_deploy_sources s ON s.project_id=p.id AND s.repo=pr.repo
    LEFT JOIN work_current_deploys d ON d.project_id=p.id AND d.pr_id=pr.id AND d.environment=s.environment
    WHERE p.id=? AND p.linked_app_project_id=? AND t.status<>'canceled' ORDER BY pr.id`);

  for (const { id, repositories, pulls: permitted } of approved) {
    facts.push(...staleFacts(store, id, access.scope.projectId, now));

    for (const p of pulls.all(id, access.scope.projectId)) {
      if (!repositories.some((repo) => repo.toLowerCase() === p.repo)) continue;

      if (
        permitted &&
        !permitted.some(
          (r) => r.repo.toLowerCase() === p.repo && r.number === p.number,
        )
      )
        continue;
      const { repo, number, head } = p;
      const title = repo + "#" + String(number);

      if (p.state === "merged") {
        if (!p.environment || p.deployment === "live") continue;

        if (
          !p.sha ||
          !p.merged ||
          !p.configured ||
          !p.checked ||
          p.error ||
          p.deployError ||
          p.sourceError ||
          p.deployment !== "pending" ||
          p.sourceChecked !== p.checked ||
          !isFresh(p.checked) ||
          !(
            Date.parse(p.checked) >=
            Math.max(Date.parse(p.merged), Date.parse(p.configured))
          )
        ) {
          problems.add("deployments");
          continue;
        }

        facts.push({
          kind: "deployment",
          repo,
          number,
          title,
          head: p.sha,
          environment: p.environment,
          changedAt: Date.parse(p.merged),
          observedAt: Date.parse(p.checked),
        });
        continue;
      }

      if (p.state === "closed" || seen.has(p.id)) continue;
      seen.add(p.id);

      if (
        p.error ||
        !p.fetched ||
        !isFresh(p.fetched) ||
        !p.changed ||
        !Number.isFinite(Date.parse(p.changed)) ||
        !p.complete ||
        !head ||
        p.reviewed === null
      ) {
        problems.add("reviews");
        continue;
      }

      const request = requests.find(
        (r) => r.repo === repo && r.number === number,
      );

      const common = { repo, number, head, observedAt: Date.parse(p.fetched) };

      if (request && !request.dismissed) {
        facts.push({
          ...common,
          kind: "request",
          title: request.title,
          reviewer: request.reviewerLogin,
          changedAt: Date.parse(request.requestedAt),
        });
      }

      if (!p.reviewed && p.state === "open")
        facts.push({
          ...common,
          kind: "unreviewed",
          title,
          changedAt: Date.parse(p.changed),
        });
    }
  }

  const destinations = approved.map(({ id }) => ({
    id,
    name: store.tasks.getProject(id)!.name,
  }));

  return { facts, problems: [...problems], destinations };
}

function deny(): never {
  throw new Error(
    "Open the current project in a verified owner session and refresh Work.",
  );
}

export function createWorkEvidence(
  api: PluginApi,
  store: TasksApiStore,
  authority?: WorkEvidenceAuthority,
) {
  const key = randomBytes(32);

  function binding(target: EvidenceTarget, ctx: Context) {
    const actor = resolveRpcActor(api, ctx);

    const human = requireInteractiveOwner(actor, ctx);

    if (!human.ownerKey || !human.sessionId) deny();

    const access = authority?.resolve(
      {
        projectId: target.projectId,
        profileId: target.profileId,
        assignmentId: target.assignmentId,
        generation: target.generation,
      },
      ctx,
    );

    if (
      !access ||
      !(access.expiresAt > Date.now()) ||
      !access.issuerRevision ||
      access.scope.ownerId !== actor.userId ||
      access.scope.workspaceId !== human.ownerKey ||
      access.scope.projectId !== target.projectId ||
      access.scope.profileId !== target.profileId ||
      access.scope.assignmentId !== target.assignmentId ||
      access.scope.generation !== target.generation
    )
      deny();

    return {
      actor,
      access,
      session: human.sessionId,
      expiresAt: human.expiresAt,
    };
  }

  function issue(target: EvidenceTarget, ctx: Context, proof?: WorkProof) {
    const {
      actor,
      access,
      session,
      expiresAt: sessionExpiry,
    } = binding(target, ctx);

    const now = Date.now();
    const limit = Math.min(sessionExpiry, access.expiresAt, now + freshness);
    const data = store.transaction(() => project(store, access, actor, now));
    let deadline = limit;

    for (const fact of data.facts)
      deadline = Math.min(deadline, fact.observedAt + freshness);
    const expiresAt = proof?.expiresAt ?? deadline;

    if (!(expiresAt > now && expiresAt <= deadline)) deny();

    const material = data.facts.map((fact) => ({
      ...fact,
      observedAt: undefined,
    }));

    const reference = createHmac("sha256", key)
      .update(
        JSON.stringify([
          session,
          actor.githubLogin,
          access.scope,
          access.issuerRevision,
          access.projects,
          expiresAt,
          data.destinations,
          api.experimental_team
            ?.listMembers()
            .map((m) => [m.userId, m.membershipGeneration]),
          material,
          data.problems,
        ]),
      )
      .digest("hex");

    if (proof && reference !== proof.reference) deny();

    return { ...data, reference, expiresAt };
  }

  const verify: WorkEvidenceIssuer = (scope, proof, ctx, purpose) => {
    const { access } = binding(scope, ctx);
    const current = access.scope;

    for (const field of Object.keys(current) as (keyof EvidenceScope)[])
      if (current[field] !== scope[field]) deny();

    const slice = issue(scope, ctx, proof);

    if (!purpose || slice.problems.includes("links")) return slice;

    return {
      ...slice,
      items: recipeItems(store, access, purpose === "briefing"),
    };
  };

  return {
    verify,
    async read(target: EvidenceTarget, ctx: Context) {
      const snapshot = () => {
        const live = binding(target, ctx);

        return JSON.stringify([
          live,
          live.access.projects.map(
            ({ id }) => store.tasks.getProject(id)?.linkedAppProjectId,
          ),
        ]);
      };

      const initial = snapshot();
      const projects = await api.sdk.projects.list({ includePersonal: true });

      if (
        !projects.some((p) => p.id === target.projectId) ||
        initial !== snapshot()
      )
        deny();

      return issue(target, ctx);
    },
  };
}

export function registerWorkEvidence(api: PluginApi, store: TasksApiStore) {
  api.experimental_botSources?.registerLunaSource?.(
    ({ projectId, kind }, ctx) => {
      if (kind !== "work" && kind !== "github") return null;
      const actor = resolveRpcActor(api, ctx);
      const human = ctx.experimental_humanActionContext;

      if (
        actor.via !== "app" ||
        actor.role !== "owner" ||
        !human?.ownerInteractive ||
        !("ownerKey" in human) ||
        !human.ownerKey ||
        ctx.experimental_signal.aborted ||
        human.expiresAt <= Date.now()
      )
        return null;

      const repositories = store.database
        .prepare<[string], { repo: string }>(
          "SELECT repo FROM work_repositories WHERE approved_by_user_id=? ORDER BY repo",
        )
        .all(actor.userId)
        .map((r) => r.repo);

      const projects = store.tasks
        .listProjects()
        .filter((p) => p.linkedAppProjectId === projectId)
        .map(({ id }) => ({ id, repositories }));

      if (!projects.length) return null;

      return {
        identity: JSON.stringify(projects),
        project: () =>
          store.transaction(() =>
            project(
              store,
              { scope: { projectId }, projects },
              actor,
              Date.now(),
            ),
          ),
      };
    },
  );
  const directory = api.experimental_botSources?.evidence;

  const issuer = createWorkEvidence(api, store, {
    resolve(target, ctx) {
      const live = directory?.suggestions()?.resolve(target, ctx);

      if (!live) return null;
      const { scope, issuerRevision, expiresAt, pulls } = live;

      const projects = store.tasks
        .listProjects()
        .filter((p) => p.linkedAppProjectId === target.projectId)
        .map(({ id }) => ({
          id,
          repositories: pulls.map((p) => p.repo),
          pulls,
        }));

      return { scope, issuerRevision, expiresAt, projects };
    },
  });

  function revision(scope: EvidenceScope) {
    if (
      scope.audienceId !== "private" ||
      scope.audienceEpoch !==
        (api.experimental_team
          ?.listMembers()
          .find((m) => m.userId === scope.ownerId)?.membershipGeneration ?? 0)
    )
      return null;

    const rows = store.database
      .prepare(
        "SELECT id,discovery_epoch FROM projects WHERE linked_app_project_id=? ORDER BY id",
      )
      .all(scope.projectId);

    return rows.length
      ? createHash("sha256")
          .update(JSON.stringify([scope, rows]))
          .digest("hex")
      : null;
  }

  directory?.register({
    background: {
      inspect: revision,
      read(scope, connection) {
        if (connection !== revision(scope)) return null;
        const now = Date.now();

        const projects = store.database
          .prepare<[string], { id: string }>(
            "SELECT id FROM projects WHERE linked_app_project_id=? ORDER BY id",
          )
          .all(scope.projectId);

        const facts = projects.flatMap(({ id }) =>
          staleFacts(store, id, scope.projectId, now),
        );

        if (connection !== revision(scope) || facts.length > 100) return null;

        return {
          facts,
          destinations: [],
          problems: [],
          reference: connection,
          expiresAt: now + freshness,
        };
      },
    },
    verify: issuer.verify,
    accepted(key) {
      return !!store.database
        .prepare("SELECT 1 FROM work_suggestion_acceptances WHERE key=?")
        .get(key);
    },
  });
  registerGuardedRpc(api, botEvidenceContract, BOT_EVIDENCE_ACCESS, {
    botEvidenceSlice: (input, _actor, ctx) => issuer.read(input, ctx ?? deny()),
  });

  return issuer;
}
