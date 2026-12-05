import type { PluginApi } from "@omnyo/plugin-sdk";
import { z } from "zod";
import { publishTasksSignal } from "../access/audience";
import { publishCommentsChanged, type TasksApiStore } from "../api";
import type {
  WorkDeploySourceRecord,
  WorkPullRequestRecord,
  WorkPrDeployRecord,
} from "../db";
import { ghFailureMessage, type GhFailure, type GhRunner } from "./github";

const WEEK_MS = 7 * 24 * 60 * 60 * 1_000;

const repoSchema = z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/);

const environmentSchema = z.string().trim().min(1).max(255);

const statusSchema = z.object({
  state: z.string(),
  createdAt: z.string(),
  environmentUrl: z.string().nullable(),
});

const deploymentSchema = z.object({
  databaseId: z.number().int(),
  commitOid: z.string(),
  createdAt: z.string(),
  statuses: z.object({ nodes: z.array(statusSchema) }),
});

export type DeploymentSnapshot = Omit<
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

  const query = `query($owner: String!, $name: String!${environment === undefined ? "" : ", $env: String!"}) {
    repository(owner: $owner, name: $name) { ${fields} }
  }`;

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

const deploymentFields = `deployments(environments: [$env], last: 30, orderBy: { field: CREATED_AT, direction: ASC }) {
  nodes { databaseId commitOid createdAt statuses(first: 10) { nodes { state createdAt environmentUrl } } }
}`;

const environmentFields = "environments(first: 50) { nodes { name } }";

function parseDeployments(
  repository: unknown,
): DeploymentSnapshot[] | GhFailure {
  const parsed = deploymentsSchema.safeParse(repository);

  if (!parsed.success) return failed();

  return parsed.data.deployments.nodes.map((deployment) => ({
    ...deployment,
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

  return "repository" in result ? parseDeployments(result.repository) : result;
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

function comparisonKey(repo: string, mergeSha: string, deploySha: string) {
  return `${repo.toLowerCase()}\0${mergeSha}\0${deploySha}`;
}

export async function commitContains(
  runner: GhRunner,
  repo: string,
  mergeSha: string,
  deploySha: string,
  signal?: AbortSignal,
): Promise<boolean | GhFailure> {
  repoSchema.parse(repo);

  if (!/^[a-fA-F0-9]+$/.test(mergeSha) || !/^[a-fA-F0-9]+$/.test(deploySha))
    throw new Error("Invalid commit SHA");
  const key = comparisonKey(repo, mergeSha, deploySha);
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
  const contains = status === "ahead" || status === "identical";
  cache.set(key, contains);

  return contains;
}

export type DeploymentSourceCheck =
  | {
      ok: true;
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
    `${environmentFields}
    deployments(environments: [$env], last: 1) {
      nodes { createdAt statuses(first: 10) { nodes { state } } }
    }`,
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
    current.setAt === source.setAt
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

export async function checkDeploys(
  api: PluginApi,
  store: TasksApiStore,
  runner: GhRunner,
  options: { now: () => Date; signal?: AbortSignal },
): Promise<{ changedTaskIds: string[] }> {
  const at = options.now().toISOString();
  const mergedAfter = new Date(Date.parse(at) - WEEK_MS).toISOString();
  const changed = new Set<string>();
  const commented = new Set<string>();

  for (const source of store.work.listDeploySources()) {
    const prs = store.work
      .listMergedPullRequestsForSource(
        source.projectId,
        source.repo,
        mergedAfter,
      )
      .filter(
        (pr) =>
          !store.work
            .listPrDeploys([pr.id])
            .some(
              (deploy) =>
                deploy.environment === source.environment &&
                deploy.state === "live",
            ),
      );

    if (!prs.length) continue;

    const deployments = await fetchDeployments(
      runner,
      source.repo,
      source.environment,
      options.signal,
    );

    if (!currentSource(store, source)) continue;
    let sourceError: string | null = null;

    if (!Array.isArray(deployments)) {
      sourceError = deployFailureMessage(deployments.kind);
      api.log.warn(deployments.message.slice(0, 200));
    }

    for (const pr of prs) {
      if (
        !currentPr(store, source, pr) ||
        pr.mergeCommitSha === null ||
        pr.mergedAt === null
      )
        continue;

      let match: {
        deployment: DeploymentSnapshot;
        status: DeploymentSnapshot["statuses"][number];
      } | null = null;

      let error = Array.isArray(deployments)
        ? null
        : deployFailureMessage(deployments.kind);

      let used = 0;

      if (Array.isArray(deployments)) {
        for (const deployment of [...deployments].sort((a, b) =>
          a.createdAt.localeCompare(b.createdAt),
        )) {
          if (deployment.createdAt < pr.mergedAt) continue;

          const status = deployment.statuses.find(
            (status) => status.state === "SUCCESS",
          );

          if (!status) continue;

          const key = comparisonKey(
            source.repo,
            pr.mergeCommitSha,
            deployment.commitOid,
          );

          if (!comparisons(runner).has(key)) {
            if (used >= 10) break;
            used++;
          }

          const contains = await commitContains(
            runner,
            source.repo,
            pr.mergeCommitSha,
            deployment.commitOid,
            options.signal,
          );

          if (!currentPr(store, source, pr)) break;

          if (typeof contains !== "boolean") {
            error = deployFailureMessage(contains.kind);
            sourceError = error;
            api.log.warn(contains.message.slice(0, 200));
            break;
          }

          if (contains) {
            match = { deployment, status };
            break;
          }
        }
      }

      store.transaction(() => {
        if (!currentPr(store, source, pr)) return;

        const previous = store.work
          .listPrDeploys([pr.id])
          .find((deploy) => deploy.environment === source.environment);

        if (previous?.state === "live") return;

        const record: WorkPrDeployRecord = {
          prId: pr.id,
          environment: source.environment,
          state: match ? "live" : "pending",
          deploymentId: match?.deployment.databaseId ?? null,
          deploySha: match?.deployment.commitOid ?? null,
          environmentUrl: match?.status.environmentUrl ?? null,
          liveAt: match?.status.createdAt ?? null,
          checkedAt: at,
          error,
        };

        store.work.upsertPrDeploy(record);

        const visibleChange =
          previous?.state !== record.state ||
          previous?.error !== record.error ||
          previous?.checkedAt !== record.checkedAt;

        for (const taskId of store.work.linkedTaskIds(pr.id)) {
          if (store.tasks.getTask(taskId)?.projectId !== source.projectId)
            continue;

          if (visibleChange) changed.add(taskId);

          if (match) {
            store.tasks.createComment({
              taskId,
              kind: "system",
              authorName: "GitHub",
              body: `Released to ${labelFor(source.environment, match.status.environmentUrl)}`,
            });
            commented.add(taskId);
          }
        }
      });
    }

    store.transaction(() => {
      if (currentSource(store, source))
        store.work.recordDeploySourceCheck(source.projectId, {
          checkedAt: at,
          error: sourceError,
        });
    });
  }

  for (const taskId of commented) publishCommentsChanged(api, taskId);
  const changedTaskIds = [...changed];

  if (changedTaskIds.length)
    publishTasksSignal(api, "work:changed", { taskIds: changedTaskIds });

  return { changedTaskIds };
}
