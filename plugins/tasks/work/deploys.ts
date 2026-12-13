import type { PluginApi } from "@omnyo/plugin-sdk";
import { z } from "zod";
import { publishTasksSignal } from "../access/audience";
import { publishCommentsChanged, type TasksApiStore } from "../api";
import type { WorkDeploySourceRecord, WorkPullRequestRecord } from "../db";
import {
  buildRepositoryQuery,
  deploymentFields,
  deploymentSourceFields,
  environmentFields,
  ghFailureMessage,
  type GhFailure,
  type GhRunner,
} from "./github";

const WEEK_MS = 7 * 24 * 60 * 60 * 1_000;

const repoSchema = z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/);

const environmentSchema = z.string().trim().min(1).max(255);

const statusSchema = z.object({
  state: z.string(),
  createdAt: z.string(),
  environmentUrl: z.string().nullable(),
});

const deploymentSchema = z.object({
  databaseId: z.int().positive(),
  environment: z.string(),
  commitOid: z.string(),
  createdAt: z.string(),
  statuses: z.object({ nodes: z.array(statusSchema) }),
});

export type DeploymentSnapshot = { repositoryId: number } & Omit<
  z.infer<typeof deploymentSchema>,
  "statuses"
> & {
    statuses: Array<z.infer<typeof statusSchema>>;
  };

const envelopeSchema = z.object({
  data: z.object({ repository: z.unknown() }).nullable().optional(),
  errors: z
    .array(
      z.object({ type: z.string().optional(), message: z.string().optional() }),
    )
    .optional(),
});

const environmentsSchema = z.object({
  environments: z.object({ nodes: z.array(z.object({ name: z.string() })) }),
});

const deploymentsSchema = z.object({
  databaseId: z.int().positive(),
  deployments: z.object({ nodes: z.array(deploymentSchema) }),
});

export function deployFailureMessage(kind: GhFailure["kind"]): string {
  return kind === "http" ? "Deploy status unavailable" : ghFailureMessage(kind);
}

function failed(message = "Deploy status unavailable"): GhFailure {
  return { ok: false, kind: "http", message };
}

function parseRepository(stdout: string): { repository: unknown } | GhFailure {
  try {
    const envelope = envelopeSchema.parse(JSON.parse(stdout));

    if (envelope.errors?.length || !envelope.data?.repository) {
      return failed(envelope.errors?.[0]?.message?.slice(0, 200));
    }

    return { repository: envelope.data.repository };
  } catch {
    return failed();
  }
}

async function queryRepository(
  runner: GhRunner,
  repo: string,
  fields: string,
  environment?: string,
  signal?: AbortSignal,
) {
  const [owner, name] = repoSchema.parse(repo).split("/");

  const query = buildRepositoryQuery(fields, environment !== undefined);

  const args = [
    "api",
    "graphql",
    "-f",
    `query=${query}`,
    "-f",
    `owner=${owner}`,
    "-f",
    `name=${name}`,
  ];

  if (environment !== undefined)
    args.push("-f", `env=${environmentSchema.parse(environment)}`);
  const result = await runner.run(args, { signal });

  return result.ok ? parseRepository(result.stdout) : result;
}

function parseDeployments(
  repository: unknown,
): DeploymentSnapshot[] | GhFailure {
  const parsed = deploymentsSchema.safeParse(repository);

  if (!parsed.success) return failed();

  return parsed.data.deployments.nodes.map((deployment) => ({
    ...deployment,
    repositoryId: parsed.data.databaseId,
    statuses: deployment.statuses.nodes,
  }));
}

export async function fetchDeployments(
  runner: GhRunner,
  repo: string,
  environment: string,
  signal?: AbortSignal,
): Promise<DeploymentSnapshot[] | GhFailure> {
  const result = await queryRepository(
    runner,
    repo,
    deploymentFields,
    environment,
    signal,
  );

  if (!("repository" in result)) return result;
  const parsed = parseDeployments(result.repository);

  return Array.isArray(parsed) &&
    parsed.some((d) => d.environment !== environment)
    ? failed()
    : parsed;
}

export async function fetchEnvironments(
  runner: GhRunner,
  repo: string,
  signal?: AbortSignal,
): Promise<string[] | GhFailure> {
  const result = await queryRepository(
    runner,
    repo,
    environmentFields,
    undefined,
    signal,
  );

  if (!("repository" in result)) return result;
  const parsed = environmentsSchema.safeParse(result.repository);

  return parsed.success
    ? parsed.data.environments.nodes.map((environment) => environment.name)
    : failed();
}

const ancestry = new WeakMap<GhRunner, Map<string, boolean>>();

function comparisons(runner: GhRunner) {
  let cache = ancestry.get(runner);

  if (!cache) {
    cache = new Map<string, boolean>();
    ancestry.set(runner, cache);
  }

  return cache;
}

function comparisonKey(
  repo: string,
  mergeSha: string,
  deploySha: string,
  repositoryId?: number,
) {
  return `${repositoryId ?? ""}\0${repo.toLowerCase()}\0${mergeSha}\0${deploySha}`;
}

export async function commitContains(
  runner: GhRunner,
  repo: string,
  mergeSha: string,
  deploySha: string,
  signal?: AbortSignal,
  repositoryId?: number,
): Promise<boolean | GhFailure> {
  repoSchema.parse(repo);

  if (!/^[a-fA-F0-9]+$/.test(mergeSha) || !/^[a-fA-F0-9]+$/.test(deploySha))
    throw new Error("Invalid commit SHA");
  const key = comparisonKey(repo, mergeSha, deploySha, repositoryId);
  const cache = comparisons(runner);
  const cached = cache.get(key);

  if (cached !== undefined) return cached;

  const result = await runner.run(
    [
      "api",
      `repos/${repo}/compare/${mergeSha}...${deploySha}`,
      "--jq",
      ".status",
    ],
    { signal },
  );

  if (!result.ok) return result;
  const status = result.stdout.trim();

  if (!["ahead", "identical", "behind", "diverged"].includes(status))
    return failed();

  const contains =
    status === "ahead" ||
    (status === "identical" &&
      mergeSha.toLowerCase() === deploySha.toLowerCase());

  cache.set(key, contains);

  return contains;
}

export type DeploymentSourceCheck =
  | {
      ok: true;
      repositoryId: number;
      environments: string[];
      latest: { state: string; createdAt: string } | null;
    }
  | {
      ok: false;
      reason: "gh_unavailable" | "not_found" | "no_environment" | "error";
      message: string;
    };

export async function checkDeploymentSource(
  runner: GhRunner,
  repo: string,
  environment: string,
  signal?: AbortSignal,
): Promise<DeploymentSourceCheck> {
  const result = await queryRepository(
    runner,
    repo,
    deploymentSourceFields,
    environment,
    signal,
  );

  if (!("repository" in result)) {
    return {
      ok: false,
      reason:
        result.kind === "missing" || result.kind === "signed_out"
          ? "gh_unavailable"
          : /404|could not resolve to|not found/i.test(result.message)
            ? "not_found"
            : "error",
      message: result.message,
    };
  }

  const schema = environmentsSchema.extend({
    databaseId: z.int().positive(),
    deployments: z.object({
      nodes: z.array(
        z.object({
          createdAt: z.string(),
          statuses: z.object({
            nodes: z.array(z.object({ state: z.string() })),
          }),
        }),
      ),
    }),
  });

  const parsed = schema.safeParse(result.repository);

  if (!parsed.success)
    return { ok: false, reason: "error", message: "Deploy status unavailable" };
  const environments = parsed.data.environments.nodes.map((row) => row.name);

  if (!environments.includes(environment.trim()))
    return {
      ok: false,
      reason: "no_environment",
      message: "That GitHub environment was not found.",
    };
  const latest = parsed.data.deployments.nodes[0];
  const status = latest?.statuses.nodes[0];

  return {
    ok: true,
    repositoryId: parsed.data.databaseId,
    environments,
    latest:
      latest && status
        ? { state: status.state, createdAt: latest.createdAt }
        : null,
  };
}

function currentSource(
  store: TasksApiStore,
  source: WorkDeploySourceRecord,
): boolean {
  const current = store.work.getDeploySource(source.projectId);

  return (
    current !== null &&
    current.repo.toLowerCase() === source.repo.toLowerCase() &&
    current.environment === source.environment &&
    current.setAt === source.setAt &&
    current.sourceId === source.sourceId &&
    current.revision === source.revision &&
    current.repositoryId === source.repositoryId
  );
}

function currentPr(
  store: TasksApiStore,
  source: WorkDeploySourceRecord,
  pr: WorkPullRequestRecord,
): boolean {
  const current = store.work.getPullRequest(pr.repo, pr.number);

  return (
    currentSource(store, source) &&
    current?.state === "merged" &&
    current.id === pr.id &&
    current.repositoryId === source.repositoryId &&
    current.repositoryId === pr.repositoryId &&
    current.prNodeId === pr.prNodeId &&
    current.fetchError === null &&
    current.mergeCommitSha === pr.mergeCommitSha &&
    current.mergedAt === pr.mergedAt &&
    store.work
      .linkedTaskIds(pr.id)
      .some(
        (taskId) => store.tasks.getTask(taskId)?.projectId === source.projectId,
      )
  );
}

function labelFor(environment: string, url: string | null) {
  if (url) {
    try {
      return new URL(url).host || environment;
    } catch {
      return environment;
    }
  }

  return environment;
}

const mergeSchema = z.object({
  repo: repoSchema,
  repositoryId: z.int().positive(),
  number: z.int().positive(),
  prNodeId: z.string().min(1),
  mergeCommitSha: z.string().regex(/^[a-f0-9]{40}$/),
  mergedAt: z.iso.datetime({ offset: true }),
});

type Merge = z.infer<typeof mergeSchema>;

const watchSchema = mergeSchema.extend({
  watchId: z.string().min(1),
  workspaceId: z.string().min(1),
  principalId: z.string().min(1),
  assignmentId: z.string().min(1),
  assignmentRevision: z.int().positive(),
  epoch: z.int().positive(),
  generation: z.int().positive(),
  audience: z.literal("private"),
  issuerRevision: z.int().positive(),
  grantId: z.string().min(1),
  projectId: z.string().min(1),
  sourceId: z.string().min(1),
  revision: z.int().positive(),
  environment: environmentSchema,
});

export type VerifiedDeploymentWatch = z.infer<typeof watchSchema>;

export type ResolveDeploymentWatch = (
  watchId: string,
) => VerifiedDeploymentWatch | null;

type Subject =
  | { kind: "linked"; pr: WorkPullRequestRecord }
  | { kind: "private"; watch: VerifiedDeploymentWatch };

type Evaluation =
  | { kind: "unknown"; error: string | null }
  | {
      kind: "verified";
      deployment: DeploymentSnapshot;
      status: DeploymentSnapshot["statuses"][number];
      ancestry: "exact" | "descendant";
    };

async function evaluateDeployment(
  runner: GhRunner,
  source: WorkDeploySourceRecord,
  merge: Merge,
  deployments: DeploymentSnapshot[] | GhFailure,
  current: () => boolean,
  at: string,
  signal?: AbortSignal,
): Promise<Evaluation> {
  if (!Array.isArray(deployments))
    return { kind: "unknown", error: deployFailureMessage(deployments.kind) };
  const merged = Date.parse(merge.mergedAt);
  let used = 0;
  let error: string | null = null;

  for (const deployment of [...deployments].sort(
    (a, b) =>
      Number(b.commitOid === merge.mergeCommitSha) -
        Number(a.commitOid === merge.mergeCommitSha) ||
      Date.parse(a.createdAt) - Date.parse(b.createdAt),
  )) {
    if (
      deployment.repositoryId !== merge.repositoryId ||
      deployment.environment !== source.environment ||
      !/^[a-f0-9]{40}$/.test(deployment.commitOid) ||
      !(Date.parse(deployment.createdAt) >= merged)
    )
      continue;

    const status = deployment.statuses.find(
      (row) =>
        row.state === "SUCCESS" &&
        Date.parse(row.createdAt) > merged &&
        Date.parse(row.createdAt) >= Date.parse(deployment.createdAt) &&
        Date.parse(row.createdAt) <= Date.parse(at),
    );

    if (!status) continue;

    if (deployment.commitOid === merge.mergeCommitSha)
      return { kind: "verified", deployment, status, ancestry: "exact" };

    const key = comparisonKey(
      source.repo,
      merge.mergeCommitSha,
      deployment.commitOid,
      merge.repositoryId,
    );

    if (!comparisons(runner).has(key) && ++used > 10) break;

    if (!current() || signal?.aborted) break;

    const contains = await commitContains(
      runner,
      source.repo,
      merge.mergeCommitSha,
      deployment.commitOid,
      signal,
      merge.repositoryId,
    );

    if (typeof contains !== "boolean") {
      error = deployFailureMessage(contains.kind);
      break;
    }

    if (contains)
      return { kind: "verified", deployment, status, ancestry: "descendant" };
  }

  return { kind: "unknown", error };
}

function watchScope(watch: VerifiedDeploymentWatch) {
  return JSON.stringify([
    watch.workspaceId,
    watch.principalId,
    watch.assignmentId,
    watch.generation,
    watch.audience,
    watch.issuerRevision,
    watch.watchId,
    watch.grantId,
    watch.assignmentRevision,
    watch.epoch,
  ]);
}

function persist(
  store: TasksApiStore,
  source: WorkDeploySourceRecord,
  subject: Subject,
  merge: Merge,
  result: Evaluation,
  at: string,
) {
  const match = result.kind === "verified" ? result : null;

  return (
    store.database
      .prepare<(string | number | null)[]>(`INSERT INTO work_bot_deploy_proofs
    (project_id,source_id,revision,repo,repository_id,number,pr_node_id,pr_id,watch_scope,merge_sha,merged_at,
      environment,deployment_id,deploy_sha,environment_url,live_at,ancestry,checked_at,error)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT DO UPDATE SET checked_at=excluded.checked_at,error=excluded.error
      WHERE excluded.deployment_id IS NULL AND excluded.checked_at>=checked_at`)
      .run(
        source.projectId,
        source.sourceId,
        source.revision,
        merge.repo,
        merge.repositoryId,
        merge.number,
        merge.prNodeId,
        subject.kind === "linked" ? subject.pr.id : null,
        subject.kind === "private" ? watchScope(subject.watch) : null,
        merge.mergeCommitSha,
        merge.mergedAt,
        source.environment,
        match?.deployment.databaseId ?? null,
        match?.deployment.commitOid ?? null,
        match?.status.environmentUrl ?? null,
        match?.status.createdAt ?? null,
        match?.ancestry ?? null,
        at,
        result.kind === "unknown" ? result.error : null,
      ).changes > 0
  );
}

function resolvePrivate(
  store: TasksApiStore,
  resolve: ResolveDeploymentWatch,
  watchId: string,
) {
  const parsed = watchSchema.safeParse(resolve(watchId));

  if (!parsed.success || parsed.data.watchId !== watchId) return null;
  const watch = parsed.data;
  const source = store.work.getDeploySource(watch.projectId);

  if (
    !source ||
    source.sourceId !== watch.sourceId ||
    source.revision !== watch.revision ||
    source.repositoryId !== watch.repositoryId ||
    source.repo.toLowerCase() !== watch.repo.toLowerCase() ||
    source.environment !== watch.environment
  )
    return null;

  return { watch, source };
}

export interface DeploymentProof {
  environment: string;
  deploymentId: number;
  deployedAt: string;
  deploySha: string;
  ancestry: "exact" | "descendant";
  mergeSha: string;
  mergedAt: string;
}

export function privateDeployment(
  store: TasksApiStore,
  resolve: ResolveDeploymentWatch,
  watchId: string,
) {
  const current = resolvePrivate(store, resolve, watchId);

  if (!current) return { kind: "unavailable" } as const;
  const { watch } = current;

  const proof = store.database
    .prepare<(string | number)[], DeploymentProof>(`
    SELECT environment, deployment_id AS deploymentId, live_at AS deployedAt, deploy_sha AS deploySha,
      ancestry, merge_sha AS mergeSha, merged_at AS mergedAt
    FROM work_bot_deploy_proofs WHERE pr_id IS NULL AND watch_scope=? AND project_id=? AND source_id=?
      AND revision=? AND repo=? AND repository_id=? AND number=? AND pr_node_id=? AND merge_sha=?
      AND merged_at=? AND environment=? AND deployment_id IS NOT NULL ORDER BY live_at LIMIT 1`)
    .get(
      watchScope(watch),
      watch.projectId,
      watch.sourceId,
      watch.revision,
      watch.repo,
      watch.repositoryId,
      watch.number,
      watch.prNodeId,
      watch.mergeCommitSha,
      watch.mergedAt,
      watch.environment,
    );

  return proof
    ? ({ kind: "verified", proof } as const)
    : ({ kind: "unknown" } as const);
}

export function priorPrivateDeployments(
  store: TasksApiStore,
  watch: VerifiedDeploymentWatch,
) {
  return store.database
    .prepare<(string | number)[], DeploymentProof>(`
    SELECT environment, deployment_id AS deploymentId, live_at AS deployedAt, deploy_sha AS deploySha,
      ancestry, merge_sha AS mergeSha, merged_at AS mergedAt
    FROM work_bot_deploy_proofs WHERE pr_id IS NULL AND watch_scope=? AND project_id=?
      AND repo=? AND repository_id=? AND number=? AND pr_node_id=? AND merge_sha=? AND merged_at=?
      AND (source_id<>? OR revision<>?) AND deployment_id IS NOT NULL
    ORDER BY live_at DESC LIMIT 10`)
    .all(
      watchScope(watch),
      watch.projectId,
      watch.repo,
      watch.repositoryId,
      watch.number,
      watch.prNodeId,
      watch.mergeCommitSha,
      watch.mergedAt,
      watch.sourceId,
      watch.revision,
    );
}

export async function checkPrivateDeployment(
  store: TasksApiStore,
  runner: GhRunner,
  resolve: ResolveDeploymentWatch,
  watchId: string,
  options: { now: () => Date; signal?: AbortSignal },
) {
  const selected = resolvePrivate(store, resolve, watchId);

  if (!selected || options.signal?.aborted)
    return { kind: "unavailable" } as const;
  const { watch, source } = selected;

  const current = () =>
    !options.signal?.aborted &&
    JSON.stringify(resolvePrivate(store, resolve, watchId)?.watch) ===
      JSON.stringify(watch);

  const at = options.now().toISOString();

  const deployments = await fetchDeployments(
    runner,
    watch.repo,
    watch.environment,
    options.signal,
  );

  const result = await evaluateDeployment(
    runner,
    source,
    watch,
    deployments,
    current,
    at,
    options.signal,
  );

  if (options.signal?.aborted) return { kind: "unavailable" } as const;

  return store.transaction(() => {
    if (!current()) return { kind: "unavailable" } as const;
    persist(store, source, { kind: "private", watch }, watch, result, at);

    return privateDeployment(store, resolve, watchId);
  });
}

export async function checkDeploys(
  api: PluginApi,
  store: TasksApiStore,
  runner: GhRunner,
  options: {
    now: () => Date;
    signal?: AbortSignal;
    watchedPrIds?: readonly string[];
    onlyTaskId?: string;
  },
): Promise<{ changedTaskIds: string[] }> {
  const at = options.now().toISOString();
  const mergedAfter = new Date(Date.parse(at) - WEEK_MS).toISOString();
  const changed = new Set<string>();
  const commented = new Set<string>();

  for (const source of store.work.listDeploySources()) {
    if (
      options.onlyTaskId &&
      store.tasks.getTask(options.onlyTaskId)?.projectId !== source.projectId
    )
      continue;

    if (!source.repositoryId) {
      store.work.recordDeploySourceCheck(source.projectId, {
        checkedAt: at,
        error: "Verify and save the deployment source again.",
      });
      continue;
    }

    const prs = store.work
      .listMergedPullRequestsForSource(
        source.projectId,
        source.repo,
        mergedAfter,
        options.watchedPrIds,
      )
      .filter(
        (pr) =>
          (!options.onlyTaskId ||
            store.work.linkedTaskIds(pr.id).includes(options.onlyTaskId)) &&
          currentPr(store, source, pr) &&
          !store.work
            .listCurrentDeploys(source.projectId, [pr.id])
            .some((d) => d.state === "live"),
      );

    if (!prs.length) continue;

    const deployments = await fetchDeployments(
      runner,
      source.repo,
      source.environment,
      options.signal,
    );

    let sourceError: string | null = null;

    for (const pr of prs) {
      const current = () =>
        !options.signal?.aborted && currentPr(store, source, pr);

      const merge = mergeSchema.safeParse(pr);

      if (!current() || !merge.success) continue;

      const result = await evaluateDeployment(
        runner,
        source,
        merge.data,
        deployments,
        current,
        at,
        options.signal,
      );

      if (result.kind === "unknown" && result.error) sourceError = result.error;
      store.transaction(() => {
        if (!current()) return;

        const previous = store.work.listCurrentDeploys(source.projectId, [
          pr.id,
        ])[0];

        if (
          previous?.state === "live" ||
          !persist(
            store,
            source,
            { kind: "linked", pr },
            merge.data,
            result,
            at,
          )
        )
          return;

        if (
          result.kind === "unknown" &&
          previous?.error === result.error &&
          previous.checkedAt === at
        )
          return;

        for (const taskId of store.work.linkedTaskIds(pr.id)) {
          if (store.tasks.getTask(taskId)?.projectId !== source.projectId)
            continue;
          changed.add(taskId);

          if (result.kind === "verified") {
            store.tasks.createComment({
              taskId,
              kind: "system",
              authorName: "GitHub",
              body: `Released to ${labelFor(source.environment, result.status.environmentUrl)}`,
            });
            commented.add(taskId);
          }
        }
      });
    }

    if (currentSource(store, source) && !options.signal?.aborted) {
      if (sourceError) api.log.warn(sourceError);
      store.work.recordDeploySourceCheck(source.projectId, {
        checkedAt: at,
        error: sourceError,
      });
    }
  }

  for (const taskId of commented) publishCommentsChanged(api, taskId);
  const changedTaskIds = [...changed];

  if (changedTaskIds.length)
    publishTasksSignal(api, "work:changed", { taskIds: changedTaskIds });

  return { changedTaskIds };
}
