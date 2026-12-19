import { randomUUID } from "node:crypto";
import { readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { releaseCommitSubject } from "./public-mac-release.mjs";
import { bumpVersion } from "./bump-version.mjs";
import { compareSemver, resolveVersionArgument } from "./lib/semver.mjs";
import {
  digest,
  gitAt,
  origin,
  privateDirectory,
  readJson,
  repo,
  reviewedPlan,
  root,
  run,
  sha,
  writeJson,
} from "./lib/release-review.mjs";

const git = gitAt(root);

const gh = (...args) => run(root, "gh", args);

const api = async (path) =>
  JSON.parse(await gh("api", "repos/" + repo + (path ? "/" + path : "")));

const pages = async (path) =>
  JSON.parse(
    await gh("api", "--paginate", "--slurp", "repos/" + repo + "/" + path),
  ).flat();

const view = async (number) =>
  JSON.parse(
    await gh(
      "pr",
      "view",
      String(number),
      "--repo",
      repo,
      "--json",
      "number,state,isDraft,isCrossRepository,baseRefName,headRefName,headRefOid,mergeCommit",
    ),
  );

const prNumber = (n) => Number.isSafeInteger(n) && n > 0;

async function policy() {
  const [url, push, user, repository, rules, branch, workflows, scanning] =
    await Promise.all([
      git("remote", "get-url", "origin"),
      git("remote", "get-url", "--push", "--all", "origin"),
      gh("api", "user", "--jq", ".login"),
      api(""),
      pages("rules/branches/main"),
      api("branches/main"),
      api("actions/workflows?per_page=100"),
      api("code-scanning/default-setup"),
    ]);

  if (
    url !== origin ||
    push !== origin ||
    user !== repo.split("/")[0] ||
    repository.full_name !== repo ||
    repository.permissions?.push !== true ||
    !repository.allow_squash_merge ||
    !sha.test(branch.commit?.sha) ||
    rules.some((r) => !["deletion", "non_fast_forward"].includes(r.type)) ||
    branch.protection?.enabled !== false ||
    !Array.isArray(branch.protection?.required_status_checks?.contexts) ||
    branch.protection.required_status_checks.contexts.length ||
    workflows.total_count !== workflows.workflows.length ||
    !workflows.workflows.some(
      (w) => w.path === ".github/workflows/codeql.yml" && w.state === "active",
    ) ||
    scanning.state !== "not-configured"
  )
    throw new Error(
      "Unverified repository, account, rules or workflow configuration",
    );

  return {
    base: branch.commit.sha,
    policy: digest({
      user,
      rules,
      protection: branch.protection,
      workflows: workflows.workflows
        .map(({ id, path, state }) => ({ id, path, state }))
        .sort((a, b) => a.id - b.id),
      scanning: scanning.state,
    }),
  };
}

async function list() {
  return (await pages("pulls?state=open&per_page=100"))
    .map((p) => ({
      number: p.number,
      author: p.user?.login,
      head: p.head.sha,
      ref: p.head.ref,
      target: p.base.ref,
      blocked:
        p.draft !== false
          ? "draft"
          : p.head.repo?.full_name !== repo
            ? "fork or missing source"
            : !p.user?.login || !sha.test(p.head.sha)
              ? "missing identity"
              : null,
    }))
    .sort((a, b) => a.number - b.number);
}

async function checks(head, allowPending) {
  const prefix = "commits/" + head;

  const [statuses, runs] = await Promise.all([
    api(prefix + "/status"),
    pages(prefix + "/check-runs?filter=latest&per_page=100"),
  ]);

  if (
    statuses.sha !== head ||
    !Number.isInteger(statuses.total_count) ||
    (statuses.total_count !== 0 &&
      statuses.state !== "success" &&
      !(allowPending && statuses.state === "pending")) ||
    !runs.length ||
    runs.some(
      (page) =>
        !Array.isArray(page.check_runs) ||
        page.check_runs.some(
          (c) =>
            c.head_sha !== head ||
            (c.status === "completed"
              ? !["success", "neutral", "skipped"].includes(c.conclusion)
              : !allowPending),
        ),
    )
  )
    throw new Error("Failed or incomplete checks at " + head);
}

async function worktree(head, work) {
  const cwd = join(
    homedir(),
    "worktrees",
    "omnyo",
    "batch-" + randomUUID() + "--release",
  );

  await git("worktree", "add", "--detach", cwd, head);

  try {
    return await work(cwd);
  } finally {
    if (await gitAt(cwd)("status", "--porcelain"))
      console.error("Preserving changed worktree " + cwd);
    else await git("worktree", "remove", cwd);
  }
}

async function checkMerge(number, head) {
  await worktree(head, async (cwd) => {
    await run(
      cwd,
      "node",
      [
        "scripts/build-queue.mjs",
        "--label",
        "batch-merge",
        "--",
        "pnpm",
        "install",
        "--frozen-lockfile",
      ],
      1800000,
    );
    await run(
      cwd,
      "node",
      [
        "scripts/build-queue.mjs",
        "--label",
        "batch-merge",
        "--",
        "pnpm",
        "check:merge",
        String(number),
      ],
      1800000,
    );
  });
}

export async function synchronize(commit, dispatch = git) {
  const shared = dirname(
    await dispatch("rev-parse", "--path-format=absolute", "--git-common-dir"),
  );

  const invoke = gitAt(shared);

  if (
    (await invoke("branch", "--show-current")) !== "main" ||
    (await invoke("status", "--porcelain"))
  )
    return "Shared checkout changed or dirty, left untouched";
  await invoke("pull", "--ff-only", "origin", "main");

  if ((await invoke("rev-parse", "HEAD")) !== commit)
    throw new Error("Main moved during synchronization");

  return "synchronized";
}

const production = {
  git,
  policy,
  list,
  checks,
  view,
  worktree,
  plan: reviewedPlan,
  checkMerge,
  synchronize,
  fetch: async (sources) =>
    git(
      "fetch",
      "origin",
      "main",
      ...sources.map((p) => "refs/pull/" + p.number + "/head"),
    ),
  lookup: (branch) =>
    pages(
      "pulls?state=all&head=" +
        encodeURIComponent(repo.split("/")[0] + ":" + branch),
    ),
  push: async (branch, head) => {
    const remote = await git("ls-remote", "origin", "refs/heads/" + branch);

    if (remote && remote !== head + "\trefs/heads/" + branch)
      throw new Error("Integration branch moved");

    if (!remote) await git("push", "origin", head + ":refs/heads/" + branch);
  },
  create: (branch, subject, body) =>
    gh(
      "pr",
      "create",
      "--repo",
      repo,
      "--base",
      "main",
      "--head",
      branch,
      "--title",
      subject,
      "--body",
      body,
    ),
  merge: (number, head, subject) =>
    gh(
      "pr",
      "merge",
      String(number),
      "--repo",
      repo,
      "--squash",
      "--match-head-commit",
      head,
      "--subject",
      subject,
    ),
};

const ancestor = async (invoke, a, b) => {
  try {
    await invoke("merge-base", "--is-ancestor", a, b);

    return true;
  } catch (error) {
    if (error.code === 1) return false;
    throw error;
  }
};

export async function integrate(invoke, base, sources, dependencies = {}) {
  const pending = new Map(sources.map((p) => [p.number, p]));

  for (const [key, deps] of Object.entries(dependencies))
    if (
      !pending.has(Number(key)) ||
      !Array.isArray(deps) ||
      deps.some((n) => !pending.has(n))
    )
      throw new Error("Unreviewed dependency");

  for (const source of sources) {
    const parent = sources.find((p) => p.ref === source.target);

    if (
      source.target !== "main" &&
      (!parent || !(await ancestor(invoke, parent.head, source.head)))
    )
      throw new Error("Unreviewed base of #" + source.number);
    source.dependencies = [
      ...new Set([
        ...(dependencies[source.number] ?? []),
        ...(parent ? [parent.number] : []),
      ]),
    ];

    for (const other of sources) {
      if (
        other.number !== source.number &&
        (await ancestor(invoke, other.head, source.head)) &&
        !source.dependencies.includes(other.number)
      )
        source.dependencies.push(other.number);
    }
  }

  let head = base;
  const steps = [];
  const original = new Map();

  while (pending.size) {
    const next = [...pending.values()]
      .filter((p) => p.dependencies.every((n) => !pending.has(n)))
      .sort((a, b) => a.number - b.number)[0];

    if (!next) throw new Error("Dependency cycle or duplicate head");
    const before = await invoke("rev-parse", head + "^{tree}");
    let tree;

    try {
      tree = await invoke("merge-tree", "--write-tree", head, next.head);
    } catch (e) {
      if (e.code === 1)
        throw new Error(
          "Conflict integrating #" +
            next.number +
            " against " +
            head +
            " — reconcile on a reviewed source branch",
        );
      throw e;
    }

    if (!sha.test(tree) || before === tree)
      throw new Error("No distinct content from #" + next.number);
    head = await invoke(
      "commit-tree",
      tree,
      "-p",
      head,
      "-p",
      next.head,
      "-m",
      "Integrate #" + next.number,
    );

    const raw = await invoke(
      "diff",
      "--raw",
      "--no-renames",
      "--no-ext-diff",
      "--abbrev=40",
      "-z",
      before,
      tree,
      "--",
    );

    const fields = raw.split("\0");
    const overlaps = [];

    for (let i = 0; i < fields.length - 1; i += 2) {
      const [oldMode, newMode, oldBlob, newBlob] = fields[i]
        .slice(1)
        .split(" ");

      const path = fields[i + 1];

      if (!path || !sha.test(oldBlob) || !sha.test(newBlob))
        throw new Error("Missing Git content evidence");

      if (!original.has(path)) original.set(path, oldMode + oldBlob);
      else overlaps.push(path);

      if (original.get(path) === newMode + newBlob)
        throw new Error("Batch cancelled earlier content in " + path);
    }

    steps.push({ ...next, before, tree, commit: head, overlaps });
    pending.delete(next.number);
  }

  return { head, steps };
}

async function verifySquash(invoke, m, commit) {
  if (
    !sha.test(commit) ||
    (await invoke("show", "-s", "--format=%P%n%T%n%s", commit)) !==
      [m.base, m.tree, m.subject].join("\n")
  )
    throw new Error("Squash parent, tree or subject mismatch");
}

async function coverage(out, base, invoke) {
  const covered = new Map();

  for (const file of await readdir(out)) {
    if (!/^covered-[a-f0-9]{64}\.json$/u.test(file)) continue;
    const record = await readJson(join(out, file));

    if (
      file !== "covered-" + digest(record) + ".json" ||
      record.repo !== repo ||
      !(await ancestor(invoke, record.commit, base))
    )
      throw new Error("Unverified batch history");
    await verifySquash(invoke, record, record.commit);

    for (const { number, head } of record.steps) {
      if (
        !(await ancestor(invoke, head, record.head)) ||
        (await invoke("rev-parse", record.head + "^{tree}")) !== record.tree
      )
        throw new Error("Unverified source coverage");
      covered.set(number, { head, tree: record.tree, commit: record.commit });
    }
  }

  return covered;
}

async function save(out, phase, data) {
  const manifest = { ...data, phase };
  const expect = digest(manifest);
  const path = join(out, phase + "-" + expect + ".json");
  await writeJson(path, manifest, true);

  return { ...manifest, manifest: path, expect };
}

async function preview(options, e) {
  const { out, prs, tests, version } = options;
  await privateDirectory(out, true);

  if (!tests?.trim() || !prs || !/^(?:all|[1-9]\d*(?:,[1-9]\d*)*)$/u.test(prs))
    throw new Error(
      "Provide --prs all or comma-separated numbers and --tests public summary",
    );

  const [{ base, policy: rules }, inventory] = await Promise.all([
    e.policy(),
    e.list(),
  ]);

  const selected =
    prs === "all" ? inventory.map((p) => p.number) : prs.split(",").map(Number);

  if (
    new Set(selected).size !== selected.length ||
    selected.some((n) => !inventory.some((p) => p.number === n))
  )
    throw new Error("Missing or repeated source");
  await e.fetch(inventory.filter((p) => sha.test(p.head)));
  const history = await coverage(out, base, e.git);

  const report = await Promise.all(
    inventory.map(async (p) => {
      const prior = history.get(p.number);

      if (prior?.head === p.head) return { ...p, state: "covered", prior };

      let reason = !selected.includes(p.number)
        ? "outside selection"
        : p.blocked;

      if (!reason && prior)
        reason =
          "advanced covered source, manually review delta from " + prior.head;

      if (!reason && (await ancestor(e.git, p.head, base)))
        return {
          ...p,
          state: "covered",
          prior: { commit: base, head: p.head },
        };

      if (!reason) {
        try {
          await e.checks(p.head, true);
        } catch {
          reason = "failed or unavailable source checks";
        }
      }

      return reason
        ? { ...p, state: "blocked", reason }
        : { ...p, state: "included" };
    }),
  );

  const sources = report.filter((p) => p.state === "included");

  if (
    !sources.length ||
    report.some((p) => selected.includes(p.number) && p.state === "blocked")
  )
    return save(out, "blocked", { repo, base, report });

  const { head: combined, steps } = await integrate(
    e.git,
    base,
    sources,
    JSON.parse(options.dependencies ?? "{}"),
  );

  for (const p of inventory.filter(
    (p) => !selected.includes(p.number) && sha.test(p.head),
  )) {
    if (
      (await ancestor(e.git, p.head, combined)) &&
      !(await ancestor(e.git, p.head, base))
    )
      throw new Error("Unselected transitive PR #" + p.number);
  }

  const release = await e.worktree(combined, async (cwd) => {
    const invoke = gitAt(cwd);
    const beforePlan = await e.plan(cwd, combined, options.platforms);

    const native = (c) =>
      [
        "public-mac",
        "public-windows",
        "public-linux",
        "internal-testflight-ios",
        "public-android",
      ].includes(c.id) && c.status === "required";

    const selectedNative = (plan) =>
      plan.channels
        .filter(native)
        .map((c) => c.id)
        .sort();

    const needsNative = beforePlan.channels.some(native);

    let head = combined;

    if (needsNative) {
      const target =
        version ??
        resolveVersionArgument({
          argument: "--patch",
          currentVersion: beforePlan.version,
        });

      if (
        !/^\d+\.\d+\.\d+$/u.test(target) ||
        beforePlan.channels.some(
          (c) =>
            native(c) &&
            c.liveVersion &&
            compareSemver(target, c.liveVersion) <= 0,
        )
      )
        throw new Error("Expected public native version");
      await bumpVersion({ repoRoot: cwd, args: [target], log: () => {} });
      await invoke(
        "add",
        "--",
        "apps/desktop/package.json",
        "packages/omnyo-app/package.json",
      );
      head = await invoke(
        "commit-tree",
        await invoke("write-tree"),
        "-p",
        combined,
        "-m",
        releaseCommitSubject(target),
      );
      await invoke("switch", "--detach", head);
    } else if (version) throw new Error("Only native batches bump versions");
    const plan = await e.plan(cwd, head, options.platforms);

    if (digest(selectedNative(beforePlan)) !== digest(selectedNative(plan)))
      throw new Error("Version edit changed native release decisions");
    const tree = await invoke("rev-parse", head + "^{tree}");

    const subject = needsNative
      ? releaseCommitSubject(plan.version)
      : "Integrate reviewed Omnyo changes";

    return { beforePlan, plan, head, tree, subject };
  });

  const aggregateDiff = digest(
    await e.git(
      "diff",
      "--binary",
      "--no-ext-diff",
      "--no-textconv",
      base,
      release.head,
      "--",
    ),
  );

  const branch = "release/batch-" + release.head;
  await e.git("update-ref", "refs/omnyo/" + branch, release.head);

  return save(out, "preview", {
    repo,
    base,
    rules,
    inventory,
    aggregateDiff,
    platforms: options.platforms,
    report,
    steps,
    tests,
    branch,
    ...release,
  });
}

function requirePr(m, p) {
  if (
    !prNumber(p.number) ||
    p.state !== "OPEN" ||
    p.isDraft !== false ||
    p.isCrossRepository !== false ||
    p.headRefOid !== m.head ||
    p.headRefName !== m.branch ||
    p.baseRefName !== "main"
  )
    throw new Error("Integration PR changed or closed");
}

async function verifyFrozen(e, m, number, final = false) {
  const [policyNow, current] = await Promise.all([
    e.policy(),
    e.list(),
    ...m.steps.map((s) => e.checks(s.head, !final)),
    ...(number ? [e.checks(m.head, !final)] : []),
  ]);

  const sources = current.filter((p) => p.number !== number);

  if (
    policyNow.base !== m.base ||
    policyNow.policy !== m.rules ||
    digest(sources) !== digest(m.inventory)
  )
    throw new Error("Base, rules, membership or head changed");

  if (number) requirePr(m, await e.view(number));
}

export async function batch(mode, options, e = production) {
  if (mode === "preview") return preview(options, e);

  if (!["open", "merge"].includes(mode) || !options["approve-" + mode])
    throw new Error("Explicit operation approval required");
  const out = dirname(options.manifest);
  await privateDirectory(out);
  const m = await readJson(options.manifest);

  if (
    m.repo !== repo ||
    m.phase !== (mode === "open" ? "preview" : "open") ||
    digest(m) !== options.expect ||
    !sha.test(m.head) ||
    m.branch !== "release/batch-" + m.head ||
    (await e.git("rev-parse", m.head + "^{tree}")) !== m.tree
  )
    throw new Error("Review the exact batch manifest digest");

  const verifyPlan = async () =>
    e.worktree(m.head, async (cwd) => {
      if (digest(await e.plan(cwd, m.head, m.platforms)) !== digest(m.plan))
        throw new Error("Live plan changed since batch review");
    });

  if (mode === "open") {
    await e.policy();
    let matches = await e.lookup(m.branch);

    if (!matches.length) {
      await verifyPlan();
      await verifyFrozen(e, m);
      await e.push(m.branch, m.head);

      const body =
        m.steps
          .map((p) => "#" + p.number + " by @" + p.author + " at " + p.head)
          .join("\n") +
        "\n\nNo unresolved conflicts.\n\nVerification\n" +
        m.tests;

      await e.create(m.branch, m.subject, body);
      matches = await e.lookup(m.branch);
    }

    if (matches.length !== 1)
      throw new Error("Ambiguous integration PR, inspect before retrying");
    const number = matches[0].number;
    await verifyFrozen(e, m, number);

    return save(out, "open", { ...m, number });
  }

  if (!options["accept-base-race"])
    throw new Error(
      "GitHub cannot atomically bind the base. Explicit batch-specific --accept-base-race required",
    );
  await e.policy();
  let pull = await e.view(m.number);

  if (pull.state !== "MERGED") {
    requirePr(m, pull);
    await verifyFrozen(e, m, m.number, true);
    await e.checkMerge(m.number, m.head);
    await verifyPlan();
    await verifyFrozen(e, m, m.number, true);
    await e.merge(m.number, m.head, m.subject);
    pull = await e.view(m.number);
  }

  if (
    pull.state !== "MERGED" ||
    pull.headRefOid !== m.head ||
    pull.baseRefName !== "main" ||
    pull.isCrossRepository !== false
  )
    throw new Error("Cannot verify merge");
  const commit = pull.mergeCommit?.oid;
  await e.fetch([]);
  await verifySquash(e.git, m, commit);

  if ((await e.policy()).base !== commit)
    throw new Error("Remote main no longer at verified squash");
  const record = await save(out, "covered", { ...m, commit });
  const [shared, open] = await Promise.all([e.synchronize(commit), e.list()]);

  const advanced = open.filter((p) =>
    m.steps.some((s) => s.number === p.number && s.head !== p.head),
  );

  if (options.inputs && options["approve-prepare"]) {
    const { candidate } = await import("./release-candidate.mjs");

    const result = await candidate(
      "refresh",
      { ...options, out, commit },
      undefined,
      record,
    );

    return { ...record, shared, advanced, candidate: result };
  }

  return { ...record, shared, advanced };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const string = { type: "string" },
      flag = { type: "boolean" };

    const { values } = parseArgs({
      args: process.argv.slice(3),
      options: {
        out: string,
        prs: string,
        platforms: string,
        dependencies: string,
        tests: string,
        version: string,
        manifest: string,
        expect: string,
        inputs: string,
        "approve-open": flag,
        "approve-merge": flag,
        "accept-base-race": flag,
        "approve-prepare": flag,
      },
    });

    const result = await batch(process.argv[2], values);
    console.log(JSON.stringify(result, null, 2));

    if (
      result.phase === "blocked" ||
      (result.candidate && !result.candidate.reusable)
    )
      process.exitCode = 1;
  } catch (error) {
    console.error(
      error.cmd
        ? "Batch operation failed. Reconcile remote state before retrying."
        : error.message,
    );
    process.exitCode = 1;
  }
}
