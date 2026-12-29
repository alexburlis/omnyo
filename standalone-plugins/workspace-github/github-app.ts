import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isDeepStrictEqual } from "node:util";
import { join } from "node:path";
import { z } from "zod";
import type { PluginApi } from "@omnyo/plugin-sdk";
import type { WakeReader } from "./mentions.js";
import { checkRateLimit } from "./mention-source.js";
import {
  draftJob,
  draftReply,
  type DraftJob,
  type DraftReply,
  type DraftSeed,
  type TestedPatch,
} from "./bot-draft-contract.js";
import { inspectDraft } from "./bot-draft-readback.js";
import { appReadFailure } from "./gh-failure.js";
import { discoveryContract } from "./host-contract.js";
import { branchListArgs, gitRetentionArgs } from "./git-retention.js";
import { WatchHold } from "./bot-checks.js";
import {
  publicationPayload,
  assertSafeDiffContent,
  childEnvironment,
  execute,
  hasPositiveCheckRollup,
  hasRunMarker,
  runMarker,
  safeGitArgs,
} from "./git-auto-solve.js";

function reviewedChangeTree(input: AppPublishInput, change: TestedPatch, review?: DraftSeed) {
  if ("retained" in change) {
    if (!review || input.head !== input.baseSha || review.baseSha !== input.baseSha)
      throw new Error("Retained publication requires the exact reviewed base.");

    return change.retained.tree;
  }

  const commitId = createHash("sha1")
    .update(`commit ${Buffer.byteLength(change.commitObject)}\0`)
    .update(change.commitObject)
    .digest("hex");

  const reviewedTree = /^tree ([a-f0-9]{40})\n/u.exec(change.commitObject)?.[1];

  if (commitId !== input.head || !reviewedTree)
    throw new Error("Exported commit does not match the reviewed head");

  const committedAt = /^committer [^\n]+ (-?\d+) ([+-]\d{4})$/mu.exec(change.commitObject);

  const offset = change.timestamp.endsWith("Z")
    ? "+0000"
    : change.timestamp.slice(-6).replace(":", "");

  if (
    !committedAt ||
    Date.parse(change.timestamp) !== Number(committedAt[1]) * 1000 ||
    offset !== committedAt[2]
  )
    throw new Error("Exported timestamp does not match the reviewed commit");

  return reviewedTree;
}

export type GitHubAppOperation =
  | "git-retention-read"
  | "pr-read"
  | "deployments-read"
  | "discovery"
  | "publish"
  | "bot-branch"
  | "bot-draft"
  | "merge"
  | "clone";

export interface GitHubAppTokenProvider {
  events?: WakeReader;
  status(): Promise<{
    connected: boolean;
    repositories: string[];
    appSlug: string | null;
    personalFallbackAllowed: boolean;
  }>;
  issue(input: { repository: string; operation: GitHubAppOperation; runId: string }): Promise<{
    token: string;
    expiresAt: string;
    appId: string;
    appSlug: string;
    installationId?: number;
    repositoryId?: number;
  }>;
}

const repositorySchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]+$/u);

const runIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,256}$/u);

const shaSchema = z.string().regex(/^[a-f0-9]{40}$/u);

const tokenSchema = z.object({
  token: z.string().min(1),
  expiresAt: z.string(),
  appId: z.string().regex(/^\d+$/u),
  appSlug: z.string().regex(/^[A-Za-z0-9-]+$/u),
  installationId: z.int().positive().optional(),
  repositoryId: z.int().positive().optional(),
});

const pullSchema = z.object({
  number: z.number().int(),
  html_url: z.url(),
  body: z.string().nullable(),
  state: z.enum(["open", "closed"]),
  merged: z.boolean().optional(),
  merge_commit_sha: shaSchema.nullable().optional(),
  draft: z.boolean(),
  head: z.object({ sha: shaSchema, ref: z.string() }),
  base: z.object({ ref: z.string() }),
});

export type AppPublishInput = {
  repository: string;
  baseSha: string;
  head: string;
  branch: string;
  baseBranch: string;
  runId: string;
  title: string;
  body: string;
  draft: boolean;
  allowWorkflowEdits: boolean;
  signal?: AbortSignal;
};

// This object is injected in process. Neither its tokens nor methods cross host RPC.
type GitHubPayload = z.infer<ReturnType<typeof z.json>>;

export abstract class GitHubPublisher {
  protected readonly mode: "personal" | "app" = "app";
  constructor(protected readonly runCommand: typeof execute = execute) {}
  private verifyIdentity(intent: DraftSeed, credential: z.infer<typeof tokenSchema>) {
    if (
      this.mode !== intent.identity.mode ||
      credential.appId !== intent.identity.accountId ||
      (intent.identity.mode === "app" &&
        (credential.installationId !== intent.identity.installationId ||
          credential.repositoryId !== intent.repositoryId)) ||
      this.author(credential).name !== intent.identity.login ||
      (this.mode === "personal" && String(intent.identity.actorId) !== credential.appId)
    )
      throw new Error("The publisher identity changed.");
  }
  abstract status(): ReturnType<GitHubAppTokenProvider["status"]>;
  protected abstract issue(
    repository: string,
    operation: GitHubAppOperation,
    runId: string,
  ): Promise<z.infer<typeof tokenSchema>>;
  protected author(credential: z.infer<typeof tokenSchema>) {
    const name = `${credential.appSlug}[bot]`;

    return { name, email: `${name}@users.noreply.github.com` };
  }
  async request(
    repository: string,
    operation: GitHubAppOperation,
    runId: string,
    endpoint: string,
    method = "GET",
    body?: GitHubPayload,
    signal?: AbortSignal,
  ): Promise<GitHubPayload> {
    if (operation === "bot-draft" || operation === "bot-branch")
      throw new Error("Use the reviewed publication route.");

    return this.requestScoped(repository, operation, runId, endpoint, method, body, signal);
  }

  private async requestScoped(
    repository: string,
    operation: GitHubAppOperation,
    runId: string,
    endpoint: string,
    method = "GET",
    body?: GitHubPayload,
    signal?: AbortSignal,
    review?: { intent: DraftSeed; beforePost?: () => Promise<void> },
  ): Promise<GitHubPayload> {
    repositorySchema.parse(repository);
    runIdSchema.parse(runId);
    const pathname = endpoint.split("?", 1)[0] ?? "";
    const prefix = `repos/${repository}`;

    if (
      (pathname !== prefix && !pathname.startsWith(`${prefix}/`)) ||
      /[\s\\#]/u.test(endpoint) ||
      pathname
        .split("/")
        .some((part) => !/^[A-Za-z0-9_.-]+$/u.test(part) || part === "." || part === "..")
    ) {
      throw new Error("GitHub App endpoint is outside the repository");
    }

    const suffix = endpoint.slice(`repos/${repository}`.length);

    if (
      method !== "GET" &&
      !(
        operation === "bot-draft" &&
        review?.beforePost &&
        method === "POST" &&
        suffix === "/pulls"
      ) &&
      !(operation === "publish" && method === "POST" && suffix === "/pulls") &&
      !(operation === "merge" && method === "PUT" && /^\/pulls\/\d+\/merge$/u.test(suffix))
    )
      throw new Error("Unsupported GitHub App operation");
    const credential = await this.issue(repository, operation, runId);

    if (review) this.verifyIdentity(review.intent, credential);

    return this.send(
      credential,
      endpoint,
      method,
      body,
      signal,
      false,
      operation === "bot-draft" ? review?.beforePost : undefined,
    );
  }
  async checkReader(repository: string, signal: AbortSignal) {
    const credential = await this.issue(repository, "discovery", "private-checks");

    return {
      accountId: `app:${credential.appId}`,
      installationId: credential.installationId,
      publisher: async () => {
        const login = this.author(credential).name;

        const actor = z
          .object({ id: z.int().positive(), login: z.literal(login), type: z.literal("Bot") })
          .parse(
            await this.send(
              credential,
              "users/" + encodeURIComponent(login),
              "GET",
              undefined,
              signal,
              true,
            ),
          );

        return {
          actorId: actor.id,
          login,
          installationId: z.int().positive().parse(credential.installationId),
        };
      },
      accountLabel: credential.appSlug,
      get: (path: string) => {
        const endpoint = path ? `repos/${repository}/${path}` : `repos/${repository}`;
        discoveryContract.gh.input.parse({ args: ["api", endpoint], timeoutMs: 30_000 });

        if (path.split("/").some((part) => part === "." || part === ".."))
          throw new Error("Invalid GitHub read path");

        return this.send(credential, endpoint, "GET", undefined, signal, true);
      },
    };
  }
  private async send(
    credential: z.infer<typeof tokenSchema>,
    endpoint: string,
    method: string,
    body?: GitHubPayload,
    signal?: AbortSignal,
    watch = false,
    beforePost?: () => Promise<void>,
  ) {
    const options: RequestInit = {
      method,
      headers: {
        Authorization: `Bearer ${credential.token}`,
        Accept: "application/vnd.github+json",
        "Content-Type": "application/json",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      redirect: "error",
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(30_000)])
        : AbortSignal.timeout(30_000),
    };

    if (body !== undefined) options.body = JSON.stringify(body);

    if (beforePost) await beforePost();
    const response = await fetch(`https://api.github.com/${endpoint}`, options);

    if (
      watch &&
      (response.status === 429 ||
        (response.status === 403 &&
          (response.headers.get("x-ratelimit-remaining") === "0" ||
            response.headers.has("retry-after"))))
    ) {
      const delay = Number(response.headers.get("retry-after")) * 1000;
      const reset = Number(response.headers.get("x-ratelimit-reset")) * 1000;
      throw new WatchHold(
        "GitHub rate limit reached.",
        Math.max(
          Number.isSafeInteger(reset) ? reset : 0,
          Date.now() + (Number.isSafeInteger(delay) && delay > 0 ? delay : 60_000),
        ),
      );
    }

    if (watch && [401, 403, 404].includes(response.status))
      throw new WatchHold("Check the GitHub App connection and repository permissions.");

    if (!response.ok) throw new Error("GitHub App request failed");

    return z.json().parse(await response.json());
  }
  async read(args: string[], runId: string): Promise<string> {
    const endpoint = args[1] ?? "";
    const match = /^repos\/([\w.-]+\/[\w.-]+)(?:[/?]|$)/u.exec(endpoint);

    if (args.length !== 2 || args[0] !== "api" || !match?.[1])
      throw new Error("Company workflows require a repository-scoped read API");

    return JSON.stringify(await this.request(match[1], "discovery", runId, endpoint));
  }
  async readGh(
    args: string[],
    runId: string,
    signal?: AbortSignal,
    expectedAccount?: string,
  ): Promise<string> {
    discoveryContract.gh.input.parse({ args, timeoutMs: 30_000 });

    if ((args[0] !== "api" && args[1] !== "view") || args.includes("--method"))
      throw new Error("Company GitHub writes require an authorized workflow");
    let repository: string | undefined;

    if (args[0] === "api" && args[1] === "graphql") {
      const fields = args.filter((_, index) => args[index - 1] === "-f");
      const owner = fields.find((field) => field.startsWith("owner="))?.slice(6);
      const name = fields.find((field) => field.startsWith("name="))?.slice(5);
      const query = fields.find((field) => field.startsWith("query="))?.slice(6) ?? "";

      if (!owner || !name || !/^query\s/u.test(query) || /\bmutation\b/iu.test(query))
        throw new Error("Company GraphQL reads require a named repository query");
      repository = `${owner}/${name}`;
    } else if (args[0] === "api") {
      repository = /^repos\/([\w.-]+\/[\w.-]+)(?:[/?]|$)/u.exec(args[1] ?? "")?.[1];
    } else {
      repository = args[args.indexOf("-R") + 1];
    }

    if (!repository) throw new Error("Company reads cannot use personal GitHub endpoints");

    // Only the fixed, repository-bound evidence query needs private ref access.
    // A GraphQL operation name alone is not sufficient to choose a permission.
    const isRetentionGraphql = isDeepStrictEqual(args, gitRetentionArgs(repository));
    const isBranchList = isDeepStrictEqual(args, branchListArgs(repository));

    const operation =
      isRetentionGraphql || isBranchList
        ? "git-retention-read"
        : expectedAccount || args[0] === "pr" || /\/pulls(?:[/?]|$)/u.test(args[1] ?? "")
          ? "pr-read"
          : "discovery";

    const credential = await this.issue(repository, operation, runId);

    if (expectedAccount && "app:" + credential.appId !== expectedAccount)
      throw new Error("Review the selected GitHub App.");

    if (isRetentionGraphql) {
      return this.fetchRetentionGraphql(credential, repository, args, signal);
    }

    if (isBranchList) {
      return this.fetchBranchListPages(credential, repository, signal);
    }

    const directory = await mkdtemp(join(tmpdir(), "omnyo-github-read-"));

    try {
      const result = await this.runCommand(
        "gh",
        args,
        directory,
        30_000,
        signal,
        {
          ...childEnvironment(),
          GH_CONFIG_DIR: directory,
          GH_TOKEN: credential.token,
        },
        "separate",
      );

      if (result.exitCode !== 0)
        throw appReadFailure(result.stderr ?? "", args[1] === "graphql" ? result.output : "");

      return result.output;
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }

  private async fetchRetentionGraphql(
    credential: z.infer<typeof tokenSchema>,
    repository: string,
    args: string[],
    signal?: AbortSignal,
  ): Promise<string> {
    const query = args.find((arg) => arg.startsWith("query="))?.slice(6) ?? "";
    const [owner, name] = repository.split("/");

    const response = await fetch("https://api.github.com/graphql", {
      method: "POST",
      redirect: "error",
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(30_000)])
        : AbortSignal.timeout(30_000),
      headers: {
        Authorization: `Bearer ${credential.token}`,
        Accept: "application/vnd.github+json",
        "Content-Type": "application/json",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      body: JSON.stringify({ query, variables: { owner, name } }),
    });

    const text = await response.text();

    if (!response.ok) {
      const rateLimited =
        response.status === 429 ||
        (response.status === 403 &&
          (response.headers.get("x-ratelimit-remaining") === "0" ||
            response.headers.has("retry-after")));

      throw appReadFailure(`HTTP ${rateLimited ? 429 : response.status}`, text);
    }

    return text;
  }

  private async fetchBranchListPages(
    credential: z.infer<typeof tokenSchema>,
    repository: string,
    signal?: AbortSignal,
  ): Promise<string> {
    const maxPages = 100;
    const expectedPath = `/repos/${repository.toLowerCase()}/branches`;
    const pages: unknown[] = [];
    let nextUrl: string | null = `https://api.github.com/repos/${repository}/branches?per_page=100`;

    while (nextUrl !== null) {
      if (pages.length >= maxPages) {
        throw new Error("Incomplete GitHub branch list.");
      }

      const response = await fetch(nextUrl, {
        method: "GET",
        redirect: "error",
        signal: signal
          ? AbortSignal.any([signal, AbortSignal.timeout(30_000)])
          : AbortSignal.timeout(30_000),
        headers: {
          Authorization: `Bearer ${credential.token}`,
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
        },
      });

      if (!response.ok) {
        const rateLimited =
          response.status === 429 ||
          (response.status === 403 &&
            (response.headers.get("x-ratelimit-remaining") === "0" ||
              response.headers.has("retry-after")));

        throw appReadFailure(`HTTP ${rateLimited ? 429 : response.status}`, "");
      }

      pages.push(await response.json());
      const link = response.headers.get("link") ?? "";
      const nextMatch = /<([^>]+)>;\s*rel="next"/u.exec(link);

      if (!nextMatch) {
        nextUrl = null;
        continue;
      }

      const parsedNext = new URL(nextMatch[1]!);

      if (
        parsedNext.protocol !== "https:" ||
        parsedNext.hostname !== "api.github.com" ||
        (parsedNext.pathname.toLowerCase() !== expectedPath &&
          !/^\/repositories\/\d+\/branches$/u.test(parsedNext.pathname))
      ) {
        throw new Error("Incomplete GitHub branch list.");
      }

      nextUrl = parsedNext.href;
    }

    return JSON.stringify(pages);
  }

  async publish(input: AppPublishInput, change: TestedPatch) {
    return this.withPublication(
      input,
      change,
      undefined,
      async ({ git, head, files, repository, authenticated }) => {
        const pulls = z
          .array(pullSchema)
          .parse(
            await this.request(
              input.repository,
              "pr-read",
              input.runId,
              `repos/${input.repository}/pulls?state=all&head=${encodeURIComponent(input.repository.split("/")[0] + ":" + input.branch)}`,
            ),
          );

        if (
          pulls.some((pull) => !hasRunMarker(pull.body ?? "", input.runId) || pull.state !== "open")
        )
          throw new Error("Publication branch is owned by another or closed pull request");
        // The transport token is freshly scoped for publication, never persisted in .git/config.
        const publishCredential = await this.issue(input.repository, "publish", input.runId);

        const publishEnv = {
          ...authenticated,
          GIT_CONFIG_VALUE_0: `Authorization: Basic ${Buffer.from(`x-access-token:${publishCredential.token}`).toString("base64")}`,
        };

        if (pulls.length && pulls[0]?.head.sha !== head)
          throw new Error("Published branch differs from this verified patch");

        const remoteRef =
          (
            await git(
              repository,
              [
                "ls-remote",
                "--heads",
                `https://github.com/${input.repository}.git`,
                `refs/heads/${input.branch}`,
              ],
              publishEnv,
            )
          ).split(/\s/u)[0] ?? "";

        if (remoteRef && remoteRef !== head)
          throw new Error("Publication branch changed or belongs to another run");
        await git(
          repository,
          [
            "push",
            `--force-with-lease=refs/heads/${input.branch}:${remoteRef}`,
            "--",
            `https://github.com/${input.repository}.git`,
            `${head}:refs/heads/${input.branch}`,
          ],
          publishEnv,
        );
        const payload = publicationPayload(input, files, change.subject);

        if (!pulls.length)
          await this.request(
            input.repository,
            "publish",
            input.runId,
            `repos/${input.repository}/pulls`,
            "POST",
            payload,
            input.signal,
          );

        const current = z
          .array(pullSchema)
          .parse(
            await this.request(
              input.repository,
              "pr-read",
              input.runId,
              `repos/${input.repository}/pulls?state=open&head=${encodeURIComponent(input.repository.split("/")[0] + ":" + input.branch)}`,
            ),
          )
          .find((pull) => hasRunMarker(pull.body ?? "", input.runId));

        if (
          !current ||
          current.head.sha !== head ||
          current.base.ref !== input.baseBranch ||
          current.draft !== payload.draft
        )
          throw new Error("Publication readback differs from the verified patch");

        return {
          url: current.html_url,
          number: current.number,
          head,
          branch: input.branch,
          baseBranch: input.baseBranch,
          draft: current.draft,
        };
      },
    );
  }

  private async withPublication<Result>(
    input: AppPublishInput,
    change: TestedPatch,
    review: DraftSeed | undefined,
    prepared: (args: {
      git: (cwd: string, args: string[], env?: NodeJS.ProcessEnv) => Promise<string>;
      head: string;
      files: string[];
      repository: string;
      authenticated: NodeJS.ProcessEnv;
      tree: string;
    }) => Promise<Result>,
  ): Promise<Result> {
    shaSchema.parse(input.head);
    shaSchema.parse(input.baseSha);
    z.iso.datetime({ offset: true }).parse(change.timestamp);

    const reviewedTree = reviewedChangeTree(input, change, review);

    if (
      !/^github\/auto-[A-Za-z0-9_-]+$/u.test(input.branch) ||
      !/^[A-Za-z0-9_./-]+$/u.test(input.baseBranch) ||
      input.baseBranch.includes("..") ||
      input.branch === input.baseBranch ||
      !hasRunMarker(input.body, input.runId)
    )
      throw new Error("Publication identity is invalid");

    if (Buffer.byteLength(change.patch) > 4 * 1024 * 1024)
      throw new Error("Publication patch exceeded size limit");
    assertSafeDiffContent(change.patch);
    assertSafeDiffContent(input.body);

    const branch = z
      .object({ object: z.object({ sha: shaSchema }) })
      .parse(
        await this.requestScoped(
          input.repository,
          "clone",
          input.runId,
          `repos/${input.repository}/git/ref/heads/${input.baseBranch}`,
          "GET",
          undefined,
          input.signal,
          review ? { intent: review } : undefined,
        ),
      );

    if (review) {
      if (branch.object.sha !== input.baseSha) throw new Error("The approved base changed.");
    } else {
      const ancestry = z
        .object({ status: z.string(), merge_base_commit: z.object({ sha: shaSchema }) })
        .parse(
          await this.request(
            input.repository,
            "clone",
            input.runId,
            `repos/${input.repository}/compare/${input.baseSha}...${branch.object.sha}`,
          ),
        );

      if (
        !["ahead", "identical"].includes(ancestry.status) ||
        ancestry.merge_base_commit.sha !== input.baseSha
      )
        throw new Error("Reviewed base is not in the target branch history");
    }

    const credential = await this.issue(input.repository, "clone", input.runId);

    if (review) this.verifyIdentity(review, credential);
    const directory = await mkdtemp(join(tmpdir(), "omnyo-publisher-"));
    const repository = join(directory, "repository");
    const env = childEnvironment();

    const authenticated = {
      ...env,
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "http.https://github.com/.extraHeader",
      GIT_CONFIG_VALUE_0: `Authorization: Basic ${Buffer.from(`x-access-token:${credential.token}`).toString("base64")}`,
    };

    const git = async (cwd: string, args: string[], environment = env) => {
      const result = await this.runCommand(
        "git",
        safeGitArgs(args),
        cwd,
        60_000,
        input.signal,
        environment,
      );

      if (result.exitCode !== 0) throw new Error("Trusted publication Git operation failed");

      return args.includes("-z") ? result.output : result.output.trim();
    };

    try {
      // No credentials are present during checkout, patch application or commit.
      await git(directory, ["init", repository]);
      await git(
        repository,
        [
          "fetch",
          "--no-tags",
          "--depth=1",
          "--",
          `https://github.com/${input.repository}.git`,
          input.baseSha,
        ],
        authenticated,
      );
      await git(repository, ["checkout", "--detach", input.baseSha]);
      const patchPath = join(directory, "change.patch");
      await writeFile(patchPath, "retained" in change ? change.patch : change.patch + "\n", {
        mode: 0o600,
      });
      await git(repository, ["apply", "--index", "--", patchPath]);

      const files = (
        await git(repository, [
          "diff",
          "--cached",
          "--name-only",
          ...(review ? ["--no-renames", "-z"] : []),
        ])
      )
        .split(review ? "\0" : "\n")
        .filter(Boolean);

      const { assertSafeChangedFiles, assertWorkflowPolicy } = await import("./git-auto-solve.js");
      assertSafeChangedFiles(files);
      assertWorkflowPolicy(files, input.allowWorkflowEdits);

      if (
        ("retained" in change && JSON.stringify(change.retained.files) !== JSON.stringify(files)) ||
        (await git(repository, ["write-tree"])) !== reviewedTree
      )
        throw new Error("Published patch differs from the reviewed tree");
      const author = this.author(credential);

      const commitEnv = {
        ...env,
        GIT_AUTHOR_DATE: change.timestamp,
        GIT_COMMITTER_DATE: change.timestamp,
        GIT_AUTHOR_NAME: author.name,
        GIT_COMMITTER_NAME: author.name,
        GIT_AUTHOR_EMAIL: author.email,
        GIT_COMMITTER_EMAIL: author.email,
      };

      await git(
        repository,
        ["commit", ...(review ? [] : ["--no-verify"]), "-m", change.subject || input.title],
        commitEnv,
      );
      const head = shaSchema.parse(await git(repository, ["rev-parse", "HEAD"]));

      return await prepared({ git, head, files, repository, authenticated, tree: reviewedTree });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
  async botDraft(
    raw: DraftJob,
    gate: () => Promise<void>,
    signal: AbortSignal,
  ): Promise<DraftReply> {
    const job = draftJob.parse(raw);
    const intent = job.kind === "preview" ? job.seed : job.intent;
    const { repo, runId, branch, baseBranch, baseSha } = intent;

    if (
      this.mode !== intent.identity.mode ||
      branch !== "github/auto-" + runId ||
      branch === baseBranch
    )
      throw new Error("Invalid publication destination.");

    const inspect = (check: DraftJob = job) =>
      inspectDraft(check, (path, operation) =>
        this.requestScoped(
          repo,
          operation,
          runId,
          "repos/" + repo + path,
          "GET",
          undefined,
          signal,
          { intent },
        ),
      );

    if (job.kind === "read") return inspect();

    if (job.kind === "draft") {
      const { title, body } = intent;
      await this.requestScoped(
        repo,
        "bot-draft",
        runId,
        "repos/" + repo + "/pulls",
        "POST",
        { head: branch, base: baseBranch, title, body, draft: true },
        signal,
        {
          intent,
          beforePost: async () => {
            if ((await inspect()).kind !== "push")
              throw new Error("The verified branch or draft changed.");
            await gate();
          },
        },
      );

      return inspect({ kind: "read", intent: job.intent, effect: "draft" });
    }

    const { change } = job;

    if (
      job.kind === "preview" &&
      (intent.body.includes("omnyo-github-auto-") || intent.body.includes("Large Diff Notice:"))
    )
      throw new Error("Publication markers must come from the publisher.");

    if (
      !change.subject.trim() ||
      createHash("sha256").update(change.patch).digest("hex") !== intent.patchDigest ||
      createHash("sha256").update(JSON.stringify(change)).digest("hex") !== intent.changeDigest
    )
      throw new Error("The tested change differs.");

    const body =
      job.kind === "preview"
        ? [intent.body, runMarker(runId)].filter(Boolean).join("\n\n")
        : intent.body;

    const input = {
      repository: repo,
      branch,
      baseBranch,
      baseSha,
      head: intent.head,
      runId,
      title: intent.title,
      body,
      draft: true,
      allowWorkflowEdits: false,
      signal,
    };

    return this.withPublication<DraftReply>(
      input,
      change,
      intent,
      async ({ git, head, files, repository, authenticated, tree }) => {
        if (job.kind === "preview") {
          if ((await inspect()).kind !== "missing") return { kind: "conflict" };
          const payload = publicationPayload(input, files, change.subject);
          assertSafeDiffContent(payload.title);

          return draftReply.parse({
            kind: "preview",
            intent: {
              ...intent,
              files,
              publishedHead: head,
              tree,
              title: payload.title,
              body: payload.body,
            },
          });
        }

        if (
          head !== job.intent.publishedHead ||
          tree !== job.intent.tree ||
          JSON.stringify(files) !== JSON.stringify(job.intent.files)
        )
          return { kind: "conflict" };
        const credential = await this.issue(repo, "bot-branch", runId);
        this.verifyIdentity(intent, credential);

        if ((await inspect()).kind !== "missing") return { kind: "conflict" };
        signal.throwIfAborted();
        await gate();
        await git(
          repository,
          [
            "push",
            "--force-with-lease=refs/heads/" + branch + ":",
            "--",
            "https://github.com/" + repo + ".git",
            head + ":refs/heads/" + branch,
          ],
          {
            ...authenticated,
            GIT_CONFIG_VALUE_0:
              "Authorization: Basic " +
              Buffer.from("x-access-token:" + credential.token).toString("base64"),
          },
        );

        return inspect({ kind: "read", intent: job.intent, effect: "push" });
      },
    );
  }

  async merge(input: {
    repository: string;
    runId: string;
    prNumber: number;
    head: string;
    branch: string;
    baseBranch: string;
    mergeMethod: "squash" | "merge" | "rebase";
  }) {
    shaSchema.parse(input.head);
    const path = `repos/${input.repository}/pulls/${input.prNumber}`;

    const read = async () =>
      pullSchema.parse(await this.request(input.repository, "pr-read", input.runId, path));

    const pull = await read();

    const result = (
      status: "merged" | "pending" | "blocked" | "checks-failed",
      reason: string | null,
      mergeCommit: string | null = null,
    ) => ({ status, reason, mergeCommit, head: input.head, prUrl: pull.html_url });

    if (
      pull.head.sha !== input.head ||
      pull.head.ref !== input.branch ||
      pull.base.ref !== input.baseBranch ||
      !hasRunMarker(pull.body ?? "", input.runId)
    )
      throw new Error("Merge identity differs from the approved pull request");

    if (pull.merged && pull.merge_commit_sha) return result("merged", null, pull.merge_commit_sha);

    if (pull.draft || pull.state !== "open")
      return result("blocked", "Pull request must be open and ready for review");

    const [checks, statuses, reviews] = await Promise.all([
      this.request(
        input.repository,
        "pr-read",
        input.runId,
        `repos/${input.repository}/commits/${input.head}/check-runs?per_page=100`,
      ),
      this.request(
        input.repository,
        "pr-read",
        input.runId,
        `repos/${input.repository}/commits/${input.head}/status?per_page=100`,
      ),
      this.request(input.repository, "pr-read", input.runId, `${path}/reviews?per_page=100`),
    ]);

    const runs = z
      .object({
        total_count: z.number(),
        check_runs: z.array(z.object({ status: z.string(), conclusion: z.string().nullable() })),
      })
      .parse(checks);

    const states = z
      .object({ total_count: z.number(), statuses: z.array(z.object({ state: z.string() })) })
      .parse(statuses);

    if (
      runs.check_runs.some((check) =>
        ["failure", "timed_out", "cancelled", "action_required", "startup_failure"].includes(
          check.conclusion?.toLowerCase() ?? "",
        ),
      ) ||
      states.statuses.some((check) => ["failure", "error"].includes(check.state.toLowerCase()))
    ) {
      return result("checks-failed", "Pull request checks failed");
    }

    if (
      runs.total_count > runs.check_runs.length ||
      states.total_count > states.statuses.length ||
      !hasPositiveCheckRollup([...runs.check_runs, ...states.statuses])
    )
      return result("pending", "Waiting for a complete positive check rollup");

    const reviewList = z
      .array(
        z.object({
          state: z.string(),
          commit_id: shaSchema,
          user: z
            .object({ login: z.string().regex(/^[A-Za-z0-9-]+$/u), type: z.string() })
            .nullable(),
          author_association: z.string().default("NONE"),
        }),
      )
      .parse(reviews);

    if (reviewList.length >= 100)
      return result("blocked", "Review history needs a complete inspection");
    const latest = new Map<string, (typeof reviewList)[number]>();

    for (const review of reviewList)
      if (review.user && ["APPROVED", "CHANGES_REQUESTED", "DISMISSED"].includes(review.state))
        latest.set(review.user.login, review);

    if ([...latest.values()].some((review) => review.state === "CHANGES_REQUESTED")) {
      return result("blocked", "Changes requested by a reviewer");
    }

    const approved = [...latest.values()].filter(
      (review) =>
        review.state === "APPROVED" &&
        review.commit_id === input.head &&
        review.user?.type === "User" &&
        ["OWNER", "MEMBER", "COLLABORATOR"].includes(review.author_association),
    );

    let authorizedApproval = false;

    for (const approval of approved) {
      if (!approval.user) continue;

      const collaborator = z
        .object({ permission: z.string() })
        .parse(
          await this.request(
            input.repository,
            "pr-read",
            input.runId,
            `repos/${input.repository}/collaborators/${approval.user.login}/permission`,
          ),
        );

      if (["admin", "maintain", "write"].includes(collaborator.permission)) {
        authorizedApproval = true;
        break;
      }
    }

    if (!authorizedApproval)
      return result("blocked", "A repository writer must approve the exact head commit");
    await this.request(input.repository, "merge", input.runId, `${path}/merge`, "PUT", {
      sha: input.head,
      merge_method: input.mergeMethod,
    });
    const merged = await read();

    return merged.merged && merged.merge_commit_sha
      ? result("merged", null, merged.merge_commit_sha)
      : result("pending", "GitHub has not confirmed the merge");
  }
}

export class RepositoryNotAuthorized extends Error {
  constructor() {
    super("GitHub App repository is not authorized");
  }
}

export class GitHubAppAccess extends GitHubPublisher {
  constructor(
    private readonly provider: GitHubAppTokenProvider,
    runCommand: typeof execute = execute,
  ) {
    super(runCommand);
  }
  status() {
    return this.provider.status();
  }
  async readMentionQuery(
    repository: string,
    appId: string,
    query: string,
    signal: AbortSignal,
    scope: { installationId: number; repositoryId: number },
  ) {
    if (!query.startsWith("query GitHubMentions {") || /\bmutation\b/iu.test(query))
      throw new Error("Expected GitHub mention query");
    const grant = await this.issue(repository, "discovery", "github-mentions");

    if (
      grant.appId !== appId ||
      grant.installationId !== scope.installationId ||
      grant.repositoryId !== scope.repositoryId
    )
      throw new Error("GitHub App changed");

    const response = await fetch("https://api.github.com/graphql", {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
      headers: { Authorization: `Bearer ${grant.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ query }),
    });

    checkRateLimit(response.status, response.headers);

    if (!response.ok) throw new Error("GitHub mention read failed");

    return z.json().parse(await response.json());
  }
  protected async issue(repository: string, operation: GitHubAppOperation, runId: string) {
    repositorySchema.parse(repository);
    runIdSchema.parse(runId);
    const status = await this.status();

    if (
      !status.connected ||
      !status.repositories.some((repo) => repo.toLowerCase() === repository.toLowerCase())
    )
      throw new RepositoryNotAuthorized();

    const credential = tokenSchema.parse(
      await this.provider.issue({ repository, operation, runId }),
    );

    const ttl = Date.parse(credential.expiresAt) - Date.now();

    if (!(ttl > 0 && ttl <= 65 * 60_000) || credential.appSlug !== status.appSlug)
      throw new Error("GitHub App credential is invalid or expired");

    return credential;
  }
}

type GitHubAppServer = Pick<
  PluginApi["server"],
  "experimental_appUrl" | "experimental_dataDir" | "loopbackBaseUrl"
> & {
  readonly experimental_githubApp?: GitHubAppTokenProvider;
};

export function githubAppProvider(server: GitHubAppServer): GitHubAppTokenProvider {
  return (
    server.experimental_githubApp ?? {
      status: async () => ({
        connected: false,
        repositories: [],
        appSlug: null,
        personalFallbackAllowed: false,
      }),
      issue: async () => {
        throw new Error("The trusted GitHub App provider is unavailable");
      },
    }
  );
}
