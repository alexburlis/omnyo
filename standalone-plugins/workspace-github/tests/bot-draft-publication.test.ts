import { createFakePluginHost, type FakePluginHost } from "@omnyo/plugin-sdk/testing";
import { experimental_createHostEntryHarness } from "@omnyo/plugin-sdk/testing/host";
import { createDraftHandlers } from "../bot-draft-rpc.js";
import hostEntry from "../host.js";
import { discoveryContract, draftSignals } from "../host-contract.js";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { z } from "zod";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";
import { childEnvironment, execute, exportChange, safeGitArgs } from "../git-auto-solve.js";
import { GitHubAppAccess } from "../github-app.js";
import { PersonalGitHubPublisher } from "../personal-publisher.js";
import { BotDrafts, draftMigrations, type DraftAuthority } from "../bot-draft-publication.js";
import type { DraftBinding, DraftView } from "../bot-draft-contract.js";

const repository = "sample/repo";

const repo = { id: 17, full_name: repository, fork: false };

const target = { repo: repository, number: 42, requestId: "protected" };

const stop = new AbortController();

const context = {
  experimental_caller: { kind: "client" as const },
  experimental_callerUser: { userId: "owner", role: "owner" as const },
  callerSurface: "app" as const,
  experimental_signal: stop.signal,
  experimental_humanActionContext: {
    ownerInteractive: true as const,
    ownerKey: "workspace",
    ownerAdminInteractive: false,
    sessionId: "session",
    expiresAt: Date.now() + 600000,
  },
};

const cleanup: Array<() => Promise<void>> = [];

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();

  for (const close of cleanup.splice(0)) await close();
});

async function fixture(mode: "app" | "personal", count = 1) {
  const root = await mkdtemp(join(tmpdir(), "bot-draft-"));
  const file = join(root, "store.sqlite");
  let db = new Database(file);
  cleanup.push(async () => {
    db.close();
    await rm(root, { force: true, recursive: true });
  });
  const email = randomBytes(10).toString("hex") + "@example.test";

  const git = (...args: string[]) =>
    execFileSync("git", safeGitArgs(args), {
      cwd: root,
      encoding: "utf8",
      stdio: "pipe",
      env: {
        ...childEnvironment(),
        GIT_AUTHOR_NAME: "Example",
        GIT_COMMITTER_NAME: "Example",
        GIT_AUTHOR_EMAIL: email,
        GIT_COMMITTER_EMAIL: email,
      },
    }).trim();

  git("init", "--initial-branch=topic");
  git("remote", "add", "origin", "https://github.com/" + repository + ".git");
  git("commit", "--allow-empty", "-m", "Initial");
  const baseSha = git("rev-parse", "HEAD");
  git("switch", "-c", "retained");

  for (let i = 0; i < count; i++) await writeFile(join(root, "item-" + i), "changed\n");
  git("add", "item-*");
  git("commit", "-m", "Restore the fixture");
  const head = git("rev-parse", "HEAD");

  const source = {
    path: root,
    branch: "retained",
    repository,
    head,
    baseSha,
    allowWorkflowEdits: false,
  };

  const change = await exportChange(source);
  const digest = createHash("sha256").update(change.patch).digest("hex");
  const login = mode === "app" ? "example[bot]" : "example";

  const binding: DraftBinding = {
    ...target,
    repositoryId: repo.id,
    baseBranch: "topic",
    baseSha,
    head,
    projectId: "web",
    workspaceId: "workspace",
    assignmentId: "assigned",
    generation: 1,
    roleRevision: 1,
    ruleRevision: 1,
    principalId: "owner",
    audience: "private",
    claimId: "claim",
    connectionRevision: "connection",
    accountRevision: "account",
    evidenceRevision: "checked",
    patchDigest: digest,
    checks: [{ name: "web tests", result: "passed", head, patchDigest: digest }],
    identity:
      mode === "app"
        ? { mode, accountId: "7", actorId: 8, login, installationId: 501 }
        : { mode, accountId: "7", actorId: 7, login },
    pushGrant: "branch-grant",
    draftGrant: "draft-grant",
    expiresAt: Date.now() + 600000,
    title: "fix: web failed on topic",
    body: "Full description\n\nSecond paragraph.",
    source: { hostId: "worker", path: root, branch: "retained" },
  };

  type ResponseField = z.infer<ReturnType<typeof z.json>>;

  type Recording = {
    base: string;
    branch: string;
    pushed: string;
    pushes: number;
    posts: number;
    pulls: Array<Record<string, ResponseField>>;
    lost: "" | "push" | "draft";
    fork: boolean;
    afterPush: () => void;
    afterPost: () => void;
  };

  const remote: Recording = {
    base: baseSha,
    branch: "",
    pushed: "",
    pushes: 0,
    posts: 0,
    pulls: [],
    lost: "",
    fork: false,
    afterPush: () => {},
    afterPost: () => {},
  };

  const token = randomBytes(24).toString("hex");
  const calls: string[] = [];
  const installation = { id: 501, repositoryId: repo.id };

  const run: typeof execute = async (program, args, cwd, timeout, signal, env) => {
    if (program === "gh")
      return { exitCode: 0, output: args[0] === "auth" ? token : JSON.stringify({ login, id: 7 }) };

    if (args.includes("push")) {
      const [sha, ref] = args.at(-1)!.split(":");
      expect(ref).toMatch(/^refs\/heads\/github\/auto-bot-/);
      expect(args).toContain("--force-with-lease=" + ref + ":");
      remote.pushes++;
      remote.pushed = sha;
      remote.branch = ref.slice("refs/heads/".length);
      remote.afterPush();

      if (remote.lost === "push") throw new Error("Lost response");

      return { exitCode: 0, output: "" };
    }

    if (args.includes("fetch")) {
      const local = args.map((arg) => (arg.startsWith("https://") ? root : arg));
      local.splice(local.indexOf("fetch"), 0, "-c", "protocol.file.allow=always");

      return execute(program, local, cwd, timeout, signal, childEnvironment());
    }

    expect(env?.GIT_CONFIG_VALUE_0).toBeUndefined();

    return execute(program, args, cwd, timeout, signal, env);
  };

  const publisher =
    mode === "personal"
      ? new PersonalGitHubPublisher(run)
      : new GitHubAppAccess(
          {
            status: async () => ({
              connected: true,
              repositories: [repository],
              appSlug: "example",
              personalFallbackAllowed: false,
            }),
            issue: async ({ operation }) => {
              calls.push(operation);

              return {
                token,
                expiresAt: new Date(Date.now() + 300000).toISOString(),
                appId: "7",
                appSlug: "example",
                installationId: installation.id,
                repositoryId: installation.repositoryId,
              };
            },
          },
          run,
        );

  const posts: unknown[] = [];
  vi.stubGlobal("fetch", async (url: string, options: RequestInit) => {
    const endpoint = url.replace("https://api.github.com/repos/" + repository, "");

    if (options.method === "POST") {
      expect(endpoint).toBe("/pulls");
      const body = JSON.parse(String(options.body));
      posts.push(body);
      remote.posts++;
      remote.pulls = [
        {
          ...body,
          head: { ref: body.head, sha: remote.pushed, repo },
          base: { ref: body.base, sha: remote.base, repo },
          user: { login, id: binding.identity.actorId },
          state: "open",
          number: 87,
          html_url: "https://github.com/sample/repo/pull/87",
        },
      ];
      remote.afterPost();

      if (remote.lost === "draft") throw new Error("Lost response");

      return Response.json(remote.pulls[0]);
    }

    expect(options.method).toBe("GET");

    if (endpoint === "") return Response.json({ ...repo, fork: remote.fork });

    if (endpoint === "/pulls/42")
      return Response.json({
        state: "open",
        draft: false,
        head: { repo, ref: "topic", sha: remote.base },
      });

    if (endpoint.startsWith("/pulls?")) return Response.json(remote.pulls);

    if (endpoint === "/git/ref/heads/topic")
      return Response.json({ ref: "refs/heads/topic", object: { sha: remote.base } });

    if (endpoint.startsWith("/git/matching-refs/heads/"))
      return Response.json(
        remote.pushed
          ? [
              {
                ref: "refs/heads/" + remote.branch,
                object: { sha: remote.pushed, type: "commit" },
              },
            ]
          : [],
      );
    throw new Error("Unexpected route");
  });

  for (const migration of draftMigrations) db.exec(migration);
  const ready = { current: true };
  const linked = vi.fn();

  const authority: DraftAuthority = {
    list: async () => [target.requestId],
    resolve: async () => binding,
    authorize: () => true,
    link: linked,
  };

  const reopen = () => {
    db.close();
    db = new Database(file);

    return new BotDrafts(db, authority, {
      ready: () => ready.current,
      exportPatch: async () => change,
      publish: async (job, gate) => publisher.botDraft(job, gate, stop.signal),
    });
  };

  const drafts = reopen();
  const preview = await drafts.run({ ...target, action: "review" }, context);

  const command = (
    action: "approve" | "check" | "decline" | "continue",
    view: DraftView = preview,
  ) => ({
    ...target,
    action,
    digest: view.digest,
  });

  return {
    drafts,
    db,
    publisher,
    preview,
    command,
    remote,
    reopen,
    posts,
    calls,
    installation,
    change,
    authority,
    binding,
    ready,
    linked,
  };
}

it("keeps the registered draft view JSON-safe", async () => {
  const { preview, drafts, command } = await fixture("app");
  expect(preview).toStrictEqual(JSON.parse(JSON.stringify(preview)));
  const result = await drafts.run(command("decline"), context);
  expect(result).toStrictEqual(JSON.parse(JSON.stringify(result)));
});

it("rechecks the owner and workspace on list and review after a lookup", async () => {
  const { drafts, authority, remote, command } = await fixture("app");

  const other = {
    ...context,
    experimental_humanActionContext: {
      ...context.experimental_humanActionContext,
      ownerKey: "other",
    },
  };

  await expect(drafts.run(command("approve"), other)).rejects.toThrow();

  const member = {
    ...context,
    experimental_callerUser: { ...context.experimental_callerUser, role: "member" as const },
  };

  await expect(drafts.run(command("approve"), member)).rejects.toThrow();
  await expect(drafts.list(target, other)).rejects.toThrow();

  const revoked = {
    ...context,
    experimental_humanActionContext: { ...context.experimental_humanActionContext },
  };

  authority.list = async () => {
    revoked.experimental_humanActionContext.ownerKey = "other";

    return ["protected"];
  };

  await expect(drafts.list(target, revoked)).rejects.toThrow();
  expect([remote.pushes, remote.posts]).toEqual([0, 0]);
});

it("rejects a changed installation at each effect", async () => {
  const { drafts, command, installation, remote } = await fixture("app");
  installation.id++;
  await drafts.run(command("approve"), context);
  expect([remote.pushes, remote.posts]).toEqual([0, 0]);
  installation.id--;
  const current = await drafts.run({ ...target, action: "review" }, context);
  remote.afterPush = () => {
    installation.repositoryId++;
  };

  await drafts.run(command("approve", current), context);
  expect([remote.pushes, remote.posts]).toEqual([1, 0]);
});

it("holds an already verified draft link after the account changes", async () => {
  const { drafts, remote, binding, command, linked, reopen } = await fixture("app");
  remote.afterPost = () => {
    binding.accountRevision = "other";
  };

  const held = await drafts.run(command("approve"), context);
  expect(held.state.phase).toBe("verified");
  expect(linked).not.toHaveBeenCalled();
  const again = reopen();
  expect((await again.run(command("check"), context)).state.phase).toBe("verified");
  expect(linked).not.toHaveBeenCalled();
  binding.accountRevision = "account";
  expect((await again.run(command("check"), context)).state.phase).toBe("delivered");
  expect(linked).toHaveBeenCalledOnce();
  expect([remote.pushes, remote.posts]).toEqual([1, 1]);
});

describe.each(["app", "personal"] as const)("%s tested patch", (mode) => {
  it("binds the transformed 26-file draft, then issues each effect once", async () => {
    const { preview, command, drafts, remote, posts, calls, linked } = await fixture(mode, 26);
    expect([remote.pushes, remote.posts]).toEqual([0, 0]);
    const { intent } = preview;
    expect(intent.title).toBe("fix: Restore the fixture");
    expect(intent.body).toContain("Large Diff Notice:");
    expect(intent.body).toContain("Full description\n\nSecond paragraph.");
    expect(intent.body).toContain("<!-- omnyo-github-auto-run:" + intent.runId + " -->");
    expect(intent.files).toHaveLength(26);

    const results = await Promise.all([
      drafts.run(command("approve"), context),
      drafts.run(command("approve"), context),
    ]);

    expect(results.some((r) => r.state.phase === "delivered")).toBe(true);
    expect([remote.pushes, remote.posts]).toEqual([1, 1]);
    expect(posts).toEqual([
      { title: intent.title, body: intent.body, head: intent.branch, base: "topic", draft: true },
    ]);
    expect(remote.pushed).toBe(intent.publishedHead);
    expect(linked).toHaveBeenCalledOnce();

    if (mode === "app") {
      expect(calls).toContain("bot-branch");
      expect(calls).toContain("bot-draft");
      expect(calls).not.toContain("publish");
    }
  });

  it("holds both lost responses over restart, checking only the outstanding receipt", async () => {
    const { drafts, command, remote, reopen, binding } = await fixture(mode);
    remote.lost = "push";
    expect((await drafts.run(command("approve"), context)).state.phase).toBe("pushing");
    const again = reopen();
    expect((await again.run(command("approve"), context)).state.phase).toBe("pushing");
    expect([remote.pushes, remote.posts]).toEqual([1, 0]);
    const expiresAt = binding.expiresAt;
    binding.expiresAt = 1;
    expect((await again.run(command("check"), context)).state.phase).toBe("pushing");
    binding.expiresAt = expiresAt;
    expect((await again.run(command("check"), context)).state.phase).toBe("branch");
    remote.lost = "draft";
    const pending = await again.run(command("continue"), context);
    expect(pending.state.phase).toBe("drafting");
    const last = reopen();
    const [pull] = remote.pulls;
    remote.pulls = [{ ref: remote.branch, object: { sha: remote.pushed } }];
    binding.body += " edited";
    await last.run(command("approve"), context);
    expect((await last.run(command("check"), context)).state.phase).toBe("drafting");
    binding.body = binding.body.slice(0, -7);
    remote.pulls = [pull];
    expect((await last.run(command("check"), context)).state.phase).toBe("delivered");
    expect([remote.pushes, remote.posts]).toEqual([1, 1]);
  });
});

it("declines once and rejects non-human or mismatched approval without a write", async () => {
  const { drafts, remote, command, change, reopen } = await fixture("personal");
  const approve = command("approve");
  await expect(drafts.run(approve, { ...context, callerSurface: "agent" })).rejects.toThrow(
    "owner session",
  );
  await expect(drafts.run({ ...approve, digest: "0".repeat(64) }, context)).rejects.toThrow(
    "current publication",
  );
  expect((await drafts.run(command("decline"), context)).state.phase).toBe("private");
  expect((await reopen().run(approve, context)).state.phase).toBe("private");
  expect(change.patch).toContain("+changed");
  expect([remote.pushes, remote.posts]).toEqual([0, 0]);
});

it.each([
  "base",
  "grant",
  "byte",
  "editing",
  "expired",
  "test head",
  "collision",
  "fork",
  "identity",
  "stabilizing",
] as const)("rejects a changed %s before the push", async (reason) => {
  const { drafts, remote, binding, command, change, authority, preview, ready } =
    await fixture("app");

  switch (reason) {
    case "base":
      remote.base = binding.head;
      break;
    case "grant":
      authority.authorize = () => false;
      break;
    case "byte":
      change.patch += " ";
      break;
    case "editing":
      binding.body += ".";
      break;
    case "expired":
      binding.expiresAt = 1;
      break;
    case "test head":
      binding.checks[0].head = binding.baseSha;
      break;
    case "collision":
      remote.branch = preview.intent.branch;
      remote.pushed = binding.head;
      break;
    case "fork":
      remote.fork = true;
      break;
    case "identity":
      binding.accountRevision = "other";
      break;
    case "stabilizing":
      ready.current = false;
      break;
  }

  const result = await drafts.run(command("approve"), context);
  expect(result.state.phase).toBe("stale");
  expect([remote.pushes, remote.posts]).toEqual([0, 0]);
});

it.each(["skipped", "failed"] as const)("does not publish with %s checks", async (result) => {
  const { drafts, remote, binding, command } = await fixture("app");
  Object.assign(binding.checks[0], { result });
  await expect(drafts.run(command("approve"), context)).rejects.toThrow();
  expect([remote.pushes, remote.posts]).toEqual([0, 0]);
});

it.each(["base", "grant", "artifact", "stabilizing"] as const)(
  "keeps the branch through a changed %s between effects",
  async (reason) => {
    const { drafts, remote, binding, command, change, authority, reopen, ready } =
      await fixture("app");

    remote.afterPush = () => {
      switch (reason) {
        case "base":
          remote.base = binding.head;
          break;
        case "grant":
          authority.authorize = (_, effect) => effect !== "draft";
          break;
        case "artifact":
          change.patch += " ";
          break;
        case "stabilizing":
          ready.current = false;
          break;
      }
    };

    const branch = await drafts.run(command("approve"), context);
    expect(branch.state.phase).toBe("branch");
    expect(branch.intent.branch).toBe(remote.branch);
    const reopened = reopen();
    await reopened.run(command("approve"), context);
    expect((await reopened.run(command("continue"), context)).state.phase).toBe("branch");
    expect([remote.pushes, remote.posts]).toEqual([1, 0]);
  },
);

it.each(["title", "body", "user", "base", "draft", "head"] as const)(
  "holds mismatched %s readback over restart",
  async (field) => {
    const { drafts, remote, command, reopen, linked } = await fixture("app");
    remote.afterPost = () => {
      const pr = remote.pulls[0];
      pr[field] =
        field === "draft"
          ? false
          : field === "user"
            ? { id: 1, login: "other" }
            : field === "base" || field === "head"
              ? { ...Object(pr[field]), sha: "f".repeat(40) }
              : String(pr[field]) + "!";
    };

    const result = await drafts.run(command("approve"), context);
    expect(result.problem).toBe("conflict");
    expect(result.state.phase).toBe("drafting");
    const again = reopen();
    await again.run(command("approve"), context);
    expect((await again.run(command("check"), context)).state.phase).toBe("drafting");
    expect(linked).not.toHaveBeenCalled();
    expect([remote.pushes, remote.posts]).toEqual([1, 1]);
  },
);

it("preserves the branch during plugin replacement and reconciles only after stabilization", async () => {
  const { drafts, command, remote, ready, reopen } = await fixture("personal");
  remote.afterPush = () => {
    ready.current = false;
  };

  const held = await drafts.run(command("approve"), context);
  expect(held.state.phase).toBe("branch");
  const live = reopen();
  ready.current = true;
  const approved = await live.run(command("continue"), context);
  expect(approved.state.phase).toBe("delivered");
  expect([remote.pushes, remote.posts]).toEqual([1, 1]);
});

it("fences both personal primary-host handoffs through the registered host contract", async () => {
  const { authority, db, remote, command, publisher } = await fixture("personal");
  const recording = publisher.botDraft.bind(publisher);
  vi.spyOn(PersonalGitHubPublisher.prototype, "botDraft").mockImplementation(recording);
  const primary = "host-primary";
  const hosts: string[] = [];
  let host: FakePluginHost;

  const native = experimental_createHostEntryHarness({
    ...hostEntry,
    handlers: {
      ...hostEntry.handlers,
      personalBotDraft: (input, ctx) =>
        hostEntry.handlers.personalBotDraft(input, {
          ...ctx,
          experimental_emitSignal: async (signal, payload) => {
            await host.harness.behavior.experimental_emitHostSignal("unrelated", signal, payload);
            await host.harness.behavior.experimental_emitHostSignal(primary, signal, payload);
          },
        }),
    },
  });

  host = createFakePluginHost({
    sdk: { system: { config: async () => ({ primaryHostId: primary }) } },
    experimental_callHostRpc: (call) => {
      hosts.push(call.hostId);

      switch (call.method) {
        case "personalBotDraft":
          return native.experimental_call(
            "personalBotDraft",
            discoveryContract.personalBotDraft.input.parse(call.input),
          );
        case "confirmBotHandoff":
          return native.experimental_call(
            "confirmBotHandoff",
            discoveryContract.confirmBotHandoff.input.parse(call.input),
          );
        case "autoSolveExportPatch":
          return native.experimental_call(
            "autoSolveExportPatch",
            discoveryContract.autoSolveExportPatch.input.parse(call.input),
          );
        default:
          throw new Error("Unexpected host call");
      }
    },
  });
  cleanup.push(async () => {
    await native.experimental_dispose();
    await host.harness.lifecycle.dispose();
  });
  const api = Object.assign(host.api, { experimental_connectorReady: () => true });

  const deps = {
    api,
    db,
    discovery: api.hosts.experimental_client({
      contract: discoveryContract,
      experimental_signals: draftSignals,
    }),
    githubApp: new GitHubAppAccess({
      status: async () => {
        throw new Error("No App fallback");
      },
      issue: async () => {
        throw new Error("No App fallback");
      },
    }),
    isExcludedRepo: () => false,
    selectedConnection: async () => "personal" as const,
  };

  const unavailable = createDraftHandlers(deps);
  expect(unavailable.enabled).toBe(false);
  await expect(unavailable.rpc.botDraft(command("approve"), context)).rejects.toThrow(
    "unavailable",
  );
  const { rpc } = createDraftHandlers({ ...deps, authority });
  expect(await rpc.draftRequests(target, context)).toEqual(["protected"]);
  const result = await rpc.botDraft(command("approve"), context);
  expect(result.state.phase).toBe("delivered");
  expect(hosts).toEqual(["worker", primary, primary, "worker", primary, primary]);
  expect([remote.pushes, remote.posts]).toEqual([1, 1]);
});

it("retries a lost private link without repeating either GitHub effect", async () => {
  const { drafts, remote, linked, reopen, command } = await fixture("app");
  linked.mockRejectedValueOnce(new Error("Missing acknowledgement"));
  const verified = await drafts.run(command("approve"), context);
  expect(verified.state).toMatchObject({ phase: "verified", number: 87 });
  const result = await reopen().run(command("check"), context);
  expect(result.state.phase).toBe("delivered");
  expect(linked).toHaveBeenCalledTimes(2);
  expect(linked.mock.calls[0][1]).toEqual(linked.mock.calls[1][1]);
  expect([remote.pushes, remote.posts]).toEqual([1, 1]);
});

it("allows a changed review only before handoff and blocks stale approvals", async () => {
  const { drafts, remote, preview, binding, command } = await fixture("app");
  binding.body += "\nNew paragraph";
  const updated = await drafts.run({ ...target, action: "review" }, context);
  expect(updated.digest).not.toEqual(preview.digest);
  await expect(drafts.run(command("approve"), context)).rejects.toThrow("current publication");
  expect([remote.pushes, remote.posts]).toEqual([0, 0]);
  expect((await drafts.run(command("approve", updated), context)).state.phase).toBe("delivered");
  expect([remote.pushes, remote.posts]).toEqual([1, 1]);
});
