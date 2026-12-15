import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
  mkdir,
} from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, expect, it, vi } from "vitest";
import { createInvestigationReceipts } from "../../../apps/server/src/services/threads/pr-investigation-receipts.js";
import {
  hash,
  investigation,
  type LiveEvidence,
} from "../../../apps/server/src/services/threads/pr-investigation-contract.js";
import { createFakePluginHost } from "../../../standalone-plugins/workspace-github/testing/plugin-host.js";
import { GitHubAppAccess } from "../../../standalone-plugins/workspace-github/github-app.js";
import {
  captureInvestigationPatch,
  readInvestigationPatch,
  childEnvironment,
  execute,
  safeGitArgs,
} from "../../../standalone-plugins/workspace-github/git-auto-solve.js";
import {
  draftMigrations,
  type DraftAuthority,
} from "../../../standalone-plugins/workspace-github/bot-draft-publication.js";
import { createDraftHandlers } from "../../../standalone-plugins/workspace-github/bot-draft-rpc.js";
import {
  discoveryContract,
  draftSignals,
} from "../../../standalone-plugins/workspace-github/host-contract.js";
import { mentionMigrations } from "../../../standalone-plugins/workspace-github/mentions.js";

const cleanup: (() => Promise<void>)[] = [];

afterEach(async () => {
  vi.unstubAllGlobals();

  for (const close of cleanup.splice(0)) await close();
});

async function fixture() {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "investigation-draft-")),
  );

  cleanup.push(() => rm(root, { recursive: true, force: true }));

  const path = join(root, "checkout"),
    privateDirectory = join(root, "private");

  await Promise.all([mkdir(path), mkdir(privateDirectory, { mode: 0o700 })]);

  const git = (...args: string[]) =>
    execFileSync("git", safeGitArgs(args), {
      cwd: path,
      encoding: "utf8",
      stdio: "pipe",
      env: {
        ...childEnvironment(),
        GIT_AUTHOR_NAME: "Fixture",
        GIT_AUTHOR_EMAIL: "fixture@example.test",
        GIT_COMMITTER_NAME: "Fixture",
        GIT_COMMITTER_EMAIL: "fixture@example.test",
      },
    }).trim();

  git("init", "--initial-branch=topic");
  git("commit", "--allow-empty", "-m", "Initial");
  const head = git("rev-parse", "HEAD");
  const files = ["test.js"];
  await writeFile(join(path, files[0]!), "if (2 + 2 !== 4) throw Error();\n");
  const test = [process.execPath, files[0]!];

  const artifact = await captureInvestigationPatch({
    path,
    privateDirectory,
    head,
    files,
  });

  execFileSync(process.execPath, [files[0]!], {
    cwd: path,
    env: childEnvironment(),
  });
  expect(
    await captureInvestigationPatch({ path, privateDirectory, head, files }),
  ).toEqual(artifact);
  const retained = join(privateDirectory, artifact.diffDigest + ".patch");
  const original = await readFile(retained, "utf8");
  const core = createFakePluginHost({ pluginId: "automations" });
  const plugin = createFakePluginHost({ pluginId: "workspace-github" });
  cleanup.push(async () => {
    await Promise.all([core.harness.dispose(), plugin.harness.dispose()]);
  });
  const db = plugin.api.storage.database();
  plugin.api.storage.migrate(db, [...mentionMigrations, ...draftMigrations]);
  const store = core.api.storage.database();
  const folder = new URL("../../../packages/db/drizzle/", import.meta.url);

  const sql = (await readdir(folder)).filter((f) =>
    /^\d+_bot_investigation_receipts\.sql$/.test(f),
  );

  expect(sql).toHaveLength(1);
  store.exec(await readFile(new URL(sql[0]!, folder), "utf8"));
  const receipts = createInvestigationReceipts(store);
  const checkout = { path, identity: "isolated", placementId: "place", head };
  const target = { repo: "sample/repo", number: 42, requestId: "private" };
  const revision = hash("failed");

  const intent = investigation.parse({
    watchId: "watch",
    epoch: 1,
    repo: target.repo,
    prNumber: target.number,
    repositoryId: 17,
    head,
    ownerId: "owner",
    workspaceId: "workspace",
    projectId: "web",
    reference: {
      kind: "private",
      requestId: target.requestId,
      assignmentId: "assigned",
      generation: 1,
    },
    connection: "app",
    assignmentId: "assigned",
    generation: 1,
    audience: "private",
    grantId: "edit",
    grantRevision: 1,
    assignmentRevision: 1,
    authorityRevision: "current",
    decisionId: "decision",
    destination: { kind: "detail", id: "detail" },
    checks: [
      {
        stream: "tests",
        provider: "check",
        id: 2,
        runId: 1,
        name: "web",
        attempt: 1,
        revision,
        conclusion: "failure",
        pending: false,
        url: "https://github.com/sample/repo/actions/runs/1",
      },
    ],
    slices: [
      {
        id: "slice",
        revision: hash("slice"),
        kind: "log",
        checkRevision: revision,
      },
    ],
    hostId: "worker",
    hostIdentity: "host-key",
    provider: "codex",
    model: "fixture",
    limits: { starts: 1, wallMs: 1000, reads: 1 },
    confinement: {
      kind: "approved-edit",
      checkout,
      files,
      tests: [test],
      retain: "artifact",
    },
  });

  const live: LiveEvidence = {
    ...intent,
    active: true,
    workGeneration: null,
    placement: checkout,
    canRead: true,
    destination: true,
    confined: true,
    withinLimits: true,
  };

  const submission = {
    operationId: "operation",
    token: "reserved",
    intent,
    intentDigest: hash(intent),
  };

  for (let i = 0; i < 2; i++)
    store.transaction(() => receipts.accept(submission, "worker"))();
  expect(receipts.issueWorker(submission, "worker")).toBe(true);
  expect(receipts.issueWorker(submission, "worker")).toBe(false);
  expect(() => receipts.retained(submission, live)).toThrow();
  receipts.registerEffect(submission, "worker", "test");
  receipts.settleEffect(submission, "worker", "test", "completed");

  for (let i = 0; i < 2; i++)
    receipts.finish(submission, "worker", "receipt", {
      outcome: "completed",
      result: {
        ...artifact,
        retained: "artifact",
        tests: [{ argv: test, outcome: "passed", tree: artifact.tree }],
      },
    });
  expect(
    store
      .prepare("SELECT COUNT(*) AS n FROM bot_investigation_completions")
      .get(),
  ).toEqual({ n: 1 });
  const expiresAt = Date.now() + 600000;

  const ctx = {
    experimental_caller: { kind: "client" as const },
    callerSurface: "app" as const,
    experimental_signal: new AbortController().signal,
    experimental_callerUser: { userId: "owner", role: "owner" as const },
    experimental_humanActionContext: {
      sessionId: "session",
      ownerKey: "workspace",
      ownerAdminInteractive: false,
      ownerInteractive: true as const,
      expiresAt,
    },
  };

  const permissions: string[] = [];
  const linked = vi.fn();

  const authority: DraftAuthority = {
    list: async () => [target.requestId],
    resolve: async () => {
      const proof = receipts.retained(submission, live);

      return {
        ...proof,
        source: { ...proof.source, timestamp: "2026-03-01T10:00:00Z" },
        baseBranch: "topic",
        title: "fix: restore tests",
        body: "Tested fix.",
        roleRevision: 1,
        ruleRevision: 1,
        claimId: "claim",
        connectionRevision: "current",
        accountRevision: "app-1",
        evidenceRevision: "current",
        pushGrant: "push",
        draftGrant: "draft",
        expiresAt,
        identity: {
          mode: "app",
          installationId: 501,
          accountId: "7",
          actorId: 8,
          login: "example[bot]",
        },
      };
    },
    authorize: (_binding, effect) => {
      permissions.push(effect);

      return true;
    },
    link: linked,
    readRetained: async (binding) => {
      expect(binding.source).toMatchObject({
        kind: "retained",
        hostIdentity: "host-key",
        reference: "artifact",
        receiptId: "receipt",
      });

      return readInvestigationPatch(privateDirectory, binding.patchDigest);
    },
  };

  const api = Object.assign(plugin.api, {
    experimental_connectorReady: () => true,
  });

  let pushed = "",
    branch = "";

  const writes: string[] = [];

  const run: typeof execute = async (
    program,
    args,
    cwd,
    timeout,
    signal,
    env,
  ) => {
    if (program !== "git") throw new Error("Unexpected provider");

    if (args.includes("push")) {
      const [commit, ref] = args.at(-1)!.split(":");
      pushed = commit!;
      branch = ref!.slice("refs/heads/".length);
      writes.push("push");

      return { output: "", exitCode: 0 };
    }

    const local = args.map((a) =>
      a === "https://github.com/sample/repo.git" ? path : a,
    );

    if (local.some((a) => a.startsWith("https://")))
      throw new Error("Unexpected transport");

    if (local.includes("fetch"))
      local.splice(
        local.indexOf("fetch"),
        0,
        "-c",
        "protocol.file.allow=always",
      );

    return execute(
      program,
      local,
      cwd,
      timeout,
      signal,
      local.includes("commit") ? env : childEnvironment(),
    );
  };

  const app = new GitHubAppAccess(
    {
      status: async () => ({
        connected: true,
        repositories: [target.repo],
        appSlug: "example",
        personalFallbackAllowed: false,
      }),
      issue: async () => ({
        token: randomBytes(12).toString("hex"),
        expiresAt: new Date(expiresAt).toISOString(),
        appId: "7",
        appSlug: "example",
        installationId: 501,
        repositoryId: 17,
      }),
    },
    run,
  );

  const repo = { id: 17, full_name: target.repo, fork: false };
  const pulls: unknown[] = [];
  vi.stubGlobal("fetch", async (url: string, options: RequestInit) => {
    const route = url.replace(
      "https://api.github.com/repos/" + target.repo,
      "",
    );

    if (options.method === "POST" && route === "/pulls") {
      writes.push("draft");
      const payload = JSON.parse(String(options.body));
      pulls.push({
        ...payload,
        state: "open",
        number: 87,
        head: { repo, ref: branch, sha: pushed },
        base: { repo, ref: "topic", sha: head },
        user: { login: "example[bot]", id: 8 },
        html_url: "https://github.com/sample/repo/pull/87",
      });

      return Response.json(pulls[0]);
    }

    if (options.method !== "GET") throw new Error("Unexpected method");

    if (route === "") return Response.json(repo);

    if (route === "/pulls/42")
      return Response.json({
        state: "open",
        draft: false,
        head: { repo, ref: "topic", sha: head },
      });

    if (route.startsWith("/pulls?")) return Response.json(pulls);

    if (route.startsWith("/git/matching-refs/heads/"))
      return Response.json(
        pushed
          ? [
              {
                ref: "refs/heads/" + branch,
                object: { type: "commit", sha: pushed },
              },
            ]
          : [],
      );

    if (route === "/git/ref/heads/topic")
      return Response.json({ ref: "refs/heads/topic", object: { sha: head } });
    throw new Error("Unexpected endpoint");
  });

  const { rpc } = createDraftHandlers({
    api,
    authority,
    db,
    discovery: api.hosts.experimental_client({
      contract: discoveryContract,
      experimental_signals: draftSignals,
    }),
    githubApp: app,
    selectedConnection: async () => "app",
    isExcludedRepo: () => false,
  });

  const preview = await rpc.botDraft({ ...target, action: "review" }, ctx);

  const approve = () =>
    rpc.botDraft({ ...target, action: "approve", digest: preview.digest }, ctx);

  return {
    preview,
    approve,
    permissions,
    head,
    git,
    artifact,
    original,
    retained,
    live,
    writes,
    linked,
    pushed: () => pushed,
  };
}

it("publishes only the exact tested Git tree and links one protected receipt", async () => {
  const f = await fixture();
  expect(f.preview.patch).toBe(f.original);
  expect(JSON.stringify(f.preview.intent.checks)).not.toContain(
    process.execPath,
  );
  expect(f.preview.intent).toMatchObject({
    baseSha: f.head,
    tree: f.artifact.tree,
    files: f.artifact.files,
    patchDigest: f.artifact.diffDigest,
  });
  expect(f.writes).toEqual([]);
  expect(f.permissions).toEqual([]);
  expect((await f.approve()).state.phase).toBe("delivered");
  expect((await f.approve()).state.phase).toBe("delivered");
  expect(f.pushed()).toBe(f.preview.intent.publishedHead);
  expect(f.writes).toEqual(["push", "draft"]);
  expect(f.permissions).toEqual(["push", "draft"]);
  expect(f.linked).toHaveBeenCalledOnce();
  expect(f.git("rev-parse", "HEAD")).toBe(f.head);
  expect(f.git("diff", "--cached", "--name-only")).toBe("");
});

it("denies mismatched live owner, workspace, grant or retained bytes after review", async () => {
  const f = await fixture();

  for (const changed of [
    { workspaceId: "other" },
    { ownerId: "other" },
    { grantRevision: 2 },
    { hostIdentity: "other" },
    { canRead: false },
  ]) {
    const original = { ...f.live };
    Object.assign(f.live, changed);
    await expect(f.approve()).rejects.toThrow();
    Object.assign(f.live, original);
  }

  await writeFile(f.retained, f.original + " ");
  expect((await f.approve()).state.phase).toBe("stale");
  expect(f.permissions).toEqual([]);
  expect(f.writes).toEqual([]);
  expect(f.linked).not.toHaveBeenCalled();
});
