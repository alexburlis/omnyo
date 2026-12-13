import { createHash } from "node:crypto";
import { z } from "zod";

export class WatchHold extends Error {
  constructor(
    message = "GitHub returned incomplete or conflicting checks. Refresh the pull request.",
    readonly retryAt?: number,
  ) {
    super(message);
  }
}

function requireEvidence(ok: boolean) {
  if (!ok) throw new WatchHold();
}

const id = z.int().positive();

const name = z.string().min(1);

const time = z.iso.datetime({ offset: true }).transform(Date.parse);

const repository = z.object({
  id,
  full_name: name,
  private: z.boolean().optional(),
  visibility: z.string().optional(),
});

const sha = z.string().regex(/^[0-9a-f]{40}$/);

const pullSchema = z.object({
  number: id,
  node_id: name,
  state: z.enum(["open", "closed"]),
  merged: z.boolean(),
  draft: z.boolean(),
  updated_at: time,
  head: z.object({ sha, ref: name, repo: repository.nullable() }),
  base: z.object({ repo: repository }),
});

const result = z.object({
  completed_at: time.nullish(),
  id,
  head_sha: sha,
  status: name,
  conclusion: name.nullable(),
});

const workflow = result.extend({
  workflow_id: id,
  run_number: id,
  run_attempt: id,
  head_branch: name,
  head_repository: repository,
  check_suite_id: id,
});

const job = result.extend({ name, run_id: id, run_attempt: id });

const check = result.extend({
  name,
  app: z.object({ id, slug: name }),
  check_suite: z.object({ id }),
  started_at: time.nullable(),
});

const status = z.object({ id, context: name, state: name, created_at: time });

export type Target = { repo: string; number: number; repositoryId: number };

export type GitHubGet = (path: string) => Promise<z.infer<ReturnType<typeof z.json>>>;

export type Check = {
  completedAt?: number;
  name: string;
  attempt: number;
  provider: "actions" | "check" | "status";
  stream: string;
  id: number;
  order: number;
  runId: number;
  conclusion: string;
  pending: boolean;
  url: string;
};

export type Snapshot = {
  publicRepository?: boolean;
  node: string;
  head: string;
  branch: string;
  updatedAt: number;
  state: "open" | "draft" | "closed" | "merged";
  checks: Check[];
};

export function revision(head: string, check: Check) {
  return createHash("sha256")
    .update(JSON.stringify([head, { ...check, completedAt: undefined }]))
    .digest("hex");
}

export function failed(
  check: Check,
): check is Check & { pending: false; conclusion: "failure" | "timed_out" } {
  return !check.pending && ["failure", "timed_out"].includes(check.conclusion);
}

function outcome(item: z.infer<typeof result>) {
  const pending = item.status !== "completed";
  requireEvidence(pending === (item.conclusion === null));

  return { pending, conclusion: item.conclusion ?? item.status };
}

function complete<T extends { id: number }>(count: number, items: T[]) {
  requireEvidence(
    count === items.length && count <= 100 && new Set(items.map((item) => item.id)).size === count,
  );

  return items;
}

async function actions(get: GitHubGet, target: Target, pull: Snapshot) {
  const page = z
    .object({ total_count: z.int(), workflow_runs: z.array(workflow) })
    .parse(await get(`actions/runs?head_sha=${pull.head}&per_page=100`));

  const latest = new Map<number, z.infer<typeof workflow>>();
  const suites = new Set<number>();
  const orders = new Set<string>();

  for (const run of complete(page.total_count, page.workflow_runs)) {
    requireEvidence(
      run.head_sha === pull.head &&
        run.head_repository.id === target.repositoryId &&
        run.head_repository.full_name.toLowerCase() === target.repo.toLowerCase() &&
        run.head_branch === pull.branch,
    );
    suites.add(run.check_suite_id);
    const previous = latest.get(run.workflow_id);
    const order = `${run.workflow_id}:${run.run_number}`;
    requireEvidence(!orders.has(order));
    orders.add(order);

    if (!previous || run.run_number > previous.run_number) latest.set(run.workflow_id, run);
  }

  const checks: Check[] = [];

  for (const run of latest.values()) {
    const jobs = z
      .object({ total_count: z.int(), jobs: z.array(job) })
      .parse(await get(`actions/runs/${run.id}/jobs?filter=all&per_page=100`));

    const byName = new Map<string, z.infer<typeof job>[]>();

    for (const entry of complete(jobs.total_count, jobs.jobs)) {
      requireEvidence(
        entry.head_sha === pull.head &&
          entry.run_id === run.id &&
          entry.run_attempt <= run.run_attempt,
      );
      const group = byName.get(entry.name) ?? [];
      group.push(entry);
      byName.set(entry.name, group);
    }

    // A rerun can be queued before GitHub has assigned its jobs.
    if (!jobs.jobs.some((entry) => entry.run_attempt === run.run_attempt)) {
      throw new WatchHold(
        `Workflow ${run.workflow_id} · Run ${run.id} · Attempt ${run.run_attempt} is ${run.status}. Refresh when GitHub reports the jobs.`,
      );
    }

    for (const [label, group] of byName) {
      const attempt = Math.max(...group.map((item) => item.run_attempt));
      const current = group.filter((item) => item.run_attempt === attempt);
      // A partial rerun cannot identify which of two identically named jobs it replaced.
      requireEvidence(
        group.every((item) => item.run_attempt === attempt) ||
          new Set(group.map((item) => item.run_attempt)).size === group.length,
      );

      for (const entry of current) {
        checks.push({
          provider: "actions",
          name: label,
          stream: JSON.stringify(["actions", run.workflow_id, label]),
          id: entry.id,
          attempt,
          order: run.run_number,
          runId: run.id,
          ...outcome(entry),
          ...(entry.completed_at != null && { completedAt: entry.completed_at }),
          url: `https://github.com/${target.repo}/actions/runs/${run.id}/job/${entry.id}`,
        });
      }
    }
  }

  return { checks, suites };
}

export function verifiedPullSource({
  base,
  head,
}: Pick<z.infer<typeof pullSchema>, "base" | "head">) {
  return (
    head.repo?.id === base.repo.id &&
    head.repo.full_name === base.repo.full_name &&
    !/^(?:refs\/(?:pull|merge-queue)\/|gh-readonly-queue\/|pull\/\d+\/merge$)/.test(head.ref)
  );
}

export async function readChecks(target: Target, get: GitHubGet): Promise<Snapshot> {
  async function readPull(): Promise<Snapshot> {
    const pr = pullSchema.parse(await get(`pulls/${target.number}`));
    const base = pr.base.repo;
    requireEvidence(
      target.number === pr.number &&
        base.id === target.repositoryId &&
        base.full_name.toLowerCase() === target.repo.toLowerCase(),
    );

    if (!verifiedPullSource(pr)) {
      throw new WatchHold(
        "The source repository or head is unverified. Review this pull request on GitHub.",
      );
    }

    return {
      publicRepository: [base, pr.head.repo].every(
        (repo) => repo?.private === false && repo.visibility === "public",
      ),
      node: pr.node_id,
      head: pr.head.sha,
      branch: pr.head.ref,
      updatedAt: pr.updated_at,
      state: pr.merged ? "merged" : pr.state === "closed" ? "closed" : pr.draft ? "draft" : "open",
      checks: [],
    };
  }

  const pull = await readPull();

  if (pull.state === "closed" || pull.state === "merged") return pull;
  const path = `commits/${pull.head}`;

  const [{ checks, suites }, rawChecks, rawStatuses] = await Promise.all([
    actions(get, target, pull),
    get(`${path}/check-runs?filter=latest&per_page=100`),
    get(`${path}/statuses?per_page=100`),
  ]);

  const page = z.object({ total_count: z.int(), check_runs: z.array(check) }).parse(rawChecks);
  const evidence = `https://github.com/${target.repo}/commit/${pull.head}/checks`;

  for (const item of complete(page.total_count, page.check_runs)) {
    requireEvidence(item.head_sha === pull.head);

    if (item.app.slug === "github-actions") {
      requireEvidence(suites.has(item.check_suite.id));
      continue;
    }

    checks.push({
      provider: "check",
      name: item.name,
      stream: JSON.stringify(["check", item.app.id, item.name, item.check_suite.id]),
      id: item.id,
      attempt: item.id,
      order: item.started_at ?? 0,
      runId: item.check_suite.id,
      ...outcome(item),
      ...(item.completed_at != null && { completedAt: item.completed_at }),
      url: `https://github.com/${target.repo}/runs/${item.id}`,
    });
  }

  const statuses = z.array(status).parse(rawStatuses);
  requireEvidence(statuses.length < 100);
  const contexts = new Map<string, number>();

  for (const item of complete(statuses.length, statuses)) {
    const prior = contexts.get(item.context);

    if (prior !== undefined) {
      requireEvidence(item.created_at < prior);
      continue;
    }

    contexts.set(item.context, item.created_at);
    checks.push({
      provider: "status",
      name: item.context,
      stream: JSON.stringify(["status", item.context]),
      id: item.id,
      attempt: item.id,
      order: item.created_at,
      completedAt: item.created_at,
      runId: item.id,
      pending: item.state === "pending",
      conclusion: item.state,
      url: evidence,
    });
  }

  requireEvidence(JSON.stringify(pull) === JSON.stringify(await readPull()));

  return { ...pull, checks };
}

// Never replace a newer observation with a delayed page, even after restart.
export function reconcile(previous: Snapshot | null, next: Snapshot): Snapshot {
  if (!previous) return next;
  requireEvidence(previous.node === next.node && previous.updatedAt <= next.updatedAt);

  if (next.state === "closed" || next.state === "merged" || previous.head !== next.head)
    return next;
  const checks = [...next.checks];

  for (const old of previous.checks) {
    const peers = next.checks.filter((item) => item.stream === old.stream);

    if (
      !peers.length &&
      old.provider === "actions" &&
      next.checks.some(
        (item) =>
          item.provider === "actions" && item.runId === old.runId && item.attempt > old.attempt,
      )
    ) {
      checks.push(old);
      continue;
    }

    const current = peers.find((item) => item.id === old.id);

    if (current) {
      requireEvidence(
        current.runId === old.runId &&
          current.attempt === old.attempt &&
          (current.order === old.order ||
            (old.provider === "check" && old.pending && !old.order)) &&
          (old.pending || (!current.pending && current.conclusion === old.conclusion)),
      );
      continue;
    }

    requireEvidence(
      peers.length === 1 &&
        previous.checks.filter((item) => item.stream === old.stream).length === 1,
    );
    const newer = peers[0]!;

    if (old.provider === "actions" && old.runId === newer.runId) {
      requireEvidence(newer.order === old.order && newer.attempt > old.attempt);
    } else {
      requireEvidence(newer.order > old.order);
    }
  }

  return { ...next, checks };
}
