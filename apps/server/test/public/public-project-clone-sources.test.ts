import {
  checkoutWorker,
  scriptedCheckout,
} from "../helpers/checkout-worker.js";
import {
  getProjectSourceByHost,
  projectSourceOwnsPath,
  listEvents,
  threads,
} from "@omnyo/db";
import { groupHostDaemonEvents } from "@omnyo/host-daemon-contract";
import { threadScope, turnScope } from "@omnyo/domain";
import { internalAuthHeaders } from "../helpers/commands.js";
import { replaceMachineEnvironment } from "../../src/services/machines/environment-settings.js";
import * as hostEnvironment from "../../src/services/hosts/host-environment.js";
import * as gitCredentials from "../../src/services/machines/git-credentials.js";
import { continueThread } from "../../src/services/threads/thread-continue.js";
import { createThreadFromRequest } from "../../src/services/threads/thread-create.js";
import { readThreadProvisionContext } from "../../src/services/threads/thread-startup-store.js";
import { textInput } from "../helpers/prompt-input.js";
import {
  getThread,
  setProjectGitRemoteUrlIfMissing,
  updateHost,
} from "@omnyo/db";
import {
  countProjectSources,
  getAppSettings,
  getProject,
  setAppSettings,
  setExperiments,
} from "@omnyo/db";
import { defaultExperiments } from "@omnyo/domain";
import { describe, expect, it, vi } from "vitest";
import {
  listQueuedCommands,
  reportQueuedCommandError,
  reportQueuedCommandSuccess,
  waitForQueuedCommand,
} from "../helpers/commands.js";
import { readJson } from "../helpers/json.js";
import {
  seedHostSession,
  seedPrimaryHost,
  seedProjectWithSource,
} from "../helpers/seed.js";
import { withTestHarness } from "../helpers/test-app.js";

function cloneSourceRequest(args: {
  hostId: string;
  projectId: string;
  remoteUrl?: string;
  targetPath?: string;
}) {
  return new Request(
    `http://localhost/api/v1/projects/${args.projectId}/sources`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        type: "clone",
        hostId: args.hostId,
        ...(args.remoteUrl !== undefined ? { remoteUrl: args.remoteUrl } : {}),
        ...(args.targetPath !== undefined
          ? { targetPath: args.targetPath }
          : {}),
      }),
    },
  );
}

describe("project clone sources", () => {
  it.each(["ready", "failed"] as const)(
    "saves the first turn and joins background setup until %s",
    async (outcome) => {
      await withTestHarness(async (harness) => {
        const first = seedHostSession(harness.deps, { id: "host-origin" });

        const { host, session } = seedHostSession(harness.deps, {
          id: "host-target",
        });

        seedPrimaryHost(harness.deps, first.host.id);

        const { project } = seedProjectWithSource(harness.deps, {
          hostId: first.host.id,
        });

        const remoteUrl = "https://example.test/team/project.git";
        const path = "/custom/path";
        const worker = scriptedCheckout(harness, host.id, session.id, path);
        setProjectGitRemoteUrlIfMissing(
          harness.db,
          harness.hub,
          project.id,
          remoteUrl,
        );

        const pending = harness.app.fetch(
          cloneSourceRequest({
            projectId: project.id,
            hostId: host.id,
            targetPath: path,
          }),
        );

        const clone = await waitForQueuedCommand(
          harness,
          ({ command }) => command.type === "project.clone",
        );

        const machine = {
          type: "existing" as const,
          hostId: host.id,
          clonePath: path,
        };

        const input = textInput("Keep my first turn");

        const thread = await createThreadFromRequest(harness.deps, {
          projectId: project.id,
          environment: {
            type: "provider",
            environmentProviderId: "project-checkout",
            machine,
            inputs: {},
          },
          input,
          providerId: "codex",
          model: "requested-model",
          origin: "app",
          startedOnBehalfOf: null,
        });

        const stored = () =>
          readThreadProvisionContext(harness.db, thread.id)?.request;

        await vi.waitFor(() =>
          expect(stored()).toMatchObject({
            input,
            environmentIntent: { machine },
          }),
        );
        expect(listQueuedCommands(harness, "project.clone")).toHaveLength(1);
        expect(listQueuedCommands(harness, "thread.start")).toHaveLength(0);
        expect(listQueuedCommands(harness, "environment.attach")).toHaveLength(
          0,
        );

        if (outcome === "failed") {
          await reportQueuedCommandError(harness, clone, {
            errorCode: "git_command_failed",
            errorMessage: "Clone failed",
          });
          expect((await pending).status).toBe(502);
          await vi.waitFor(() =>
            expect(getThread(harness.db, thread.id)).toMatchObject({
              status: "error",
              deletedAt: null,
            }),
          );
          expect(stored()).toMatchObject({
            input,
            environmentIntent: { machine },
          });
          expect(listQueuedCommands(harness, "thread.start")).toHaveLength(0);
          await continueThread(harness.deps, thread.id, { now: true });
          expect(listQueuedCommands(harness, "project.clone")).toHaveLength(0);
          expect(listQueuedCommands(harness, "thread.start")).toHaveLength(0);
          expect(stored()?.input).toMatchObject([
            { text: "Keep my first turn" },
          ]);

          return;
        }

        worker.complete();
        await reportQueuedCommandSuccess(harness, clone, {
          path,
          gitRemoteUrl: remoteUrl,
        });

        if (outcome === "ready") expect((await pending).status).toBe(201);

        const attach = await waitForQueuedCommand(
          harness,
          ({ command }) => command.type === "environment.attach",
        );

        expect(attach.row.hostId).toBe(host.id);
        await reportQueuedCommandSuccess(harness, attach, {
          path,
          branchName: "main",
          defaultBranch: "main",
          isGitRepo: true,
          isWorktree: false,
        });

        const start = await waitForQueuedCommand(
          harness,
          ({ command }) => command.type === "thread.start",
        );

        expect(start.row.hostId).toBe(host.id);
        expect(listQueuedCommands(harness, "thread.start")).toHaveLength(1);
      });
    },
  );

  it("contributes machine credentials to setup clones without persisting them", async () => {
    await withTestHarness(async (harness) => {
      const issueReadToken = vi.fn(async () => "clone-secret");
      gitCredentials.registerMachineGitProvider(harness.db, {
        status: async () => ({
          connected: true,
          repositories: ["octocat/private"],
        }),
        issueReadToken,
      });
      setAppSettings(harness.db, {
        ...getAppSettings(harness.db),
        machineGitCredentialsEnabled: true,
      });
      const first = seedHostSession(harness.deps, { id: "host-source" });
      const machine = seedHostSession(harness.deps, { id: "host-machine" });
      seedPrimaryHost(harness.deps, first.host.id);
      updateHost(harness.db, harness.hub, machine.host.id, {
        machineProviderId: "manual",
      });

      const { project } = seedProjectWithSource(harness.deps, {
        hostId: first.host.id,
      });

      await replaceMachineEnvironment(harness.db, harness.deps.vault, {
        variables: [{ name: "CUSTOM_SETUP", value: "setup-value", note: null }],
      });

      const worker = scriptedCheckout(
        harness,
        machine.host.id,
        machine.session.id,
        "/private",
      );

      const response = harness.app.fetch(
        cloneSourceRequest({
          projectId: project.id,
          hostId: machine.host.id,
          remoteUrl: "git@github.com:octocat/private.git",
        }),
      );

      const queued = await waitForQueuedCommand(
        harness,
        ({ command }) => command.type === "project.clone",
      );

      expect(issueReadToken).toHaveBeenCalledExactlyOnceWith("octocat/private");
      expect(queued.command).toMatchObject({
        contributedEnv: [
          ...gitCredentials.githubGitConfiguration("octocat/private"),
          expect.objectContaining({
            name: "GH_TOKEN",
            value: "clone-secret",
            source: { core: "machine-git" },
          }),
          expect.objectContaining({
            name: "CUSTOM_SETUP",
            value: "setup-value",
          }),
        ],
      });
      worker.complete();
      await reportQueuedCommandSuccess(harness, queued, {
        path: "/private",
        gitRemoteUrl: "git@github.com:octocat/private.git",
      });
      expect((await response).status).toBe(201);
      expect(JSON.stringify(getProject(harness.db, project.id))).not.toContain(
        "clone-secret",
      );
    });
  });

  it("rejects an already-sourced host before dispatching clone", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, {
        id: "host-clone-conflict",
      });

      seedPrimaryHost(harness.deps, host.id);

      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });

      const response = await harness.app.fetch(
        cloneSourceRequest({
          projectId: project.id,
          hostId: host.id,
          remoteUrl: "ssh://git.example.test/team/repo.git",
        }),
      );

      expect(response.status).toBe(409);
      await expect(readJson(response)).resolves.toMatchObject({
        code: "project_source_host_conflict",
      });
      expect(listQueuedCommands(harness, "project.clone")).toEqual([]);
    });
  });

  it("creates resolved sources, anchors origin, and defaults later clones to it", async () => {
    await withTestHarness(async (harness) => {
      const first = seedHostSession(harness.deps, { id: "host-clone-first" });
      const second = seedHostSession(harness.deps, { id: "host-clone-second" });
      seedPrimaryHost(harness.deps, first.host.id);
      setExperiments(harness.db, {
        ...defaultExperiments,
      });

      const { project } = seedProjectWithSource(harness.deps, {
        hostId: first.host.id,
        name: "Clone Me",
      });

      const worker = scriptedCheckout(
        harness,
        second.host.id,
        second.session.id,
        "/remote/checkouts/clone-me",
      );

      const firstResponsePromise = harness.app.fetch(
        cloneSourceRequest({
          projectId: project.id,
          hostId: second.host.id,
          remoteUrl: "ssh://git.example.test/team/repo.git",
        }),
      );

      const firstCommand = await waitForQueuedCommand(
        harness,
        ({ command }) => command.type === "project.clone",
      );

      expect(firstCommand.command).toMatchObject({
        targetPath: "/remote/checkouts/clone-me",
        checkout: { projectId: project.id },
        type: "project.clone",
        operationId: expect.any(String),
        contributedEnv: [],
        projectSlug: "Clone Me",
        remoteUrl: "ssh://git.example.test/team/repo.git",
      });
      worker.complete();
      await reportQueuedCommandSuccess(harness, firstCommand, {
        path: "/remote/checkouts/clone-me",
        gitRemoteUrl: "ssh://git.example.test/team/repo.git",
      });
      const firstResponse = await firstResponsePromise;
      expect(firstResponse.status).toBe(201);
      await expect(readJson(firstResponse)).resolves.toMatchObject({
        type: "local_path",
        hostId: second.host.id,
        path: "/remote/checkouts/clone-me",
      });
      expect(getProject(harness.db, project.id)?.gitRemoteUrl).toBe(
        "ssh://git.example.test/team/repo.git",
      );

      const third = seedHostSession(harness.deps, { id: "host-clone-third" });

      const nextWorker = scriptedCheckout(
        harness,
        third.host.id,
        third.session.id,
        "/third/checkouts/clone-me",
      );

      const secondResponsePromise = harness.app.fetch(
        cloneSourceRequest({ projectId: project.id, hostId: third.host.id }),
      );

      const secondCommand = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "project.clone" &&
          command.remoteUrl.includes("repo.git"),
      );

      expect(secondCommand.command).toMatchObject({
        remoteUrl: "ssh://git.example.test/team/repo.git",
      });
      nextWorker.complete();
      await reportQueuedCommandSuccess(harness, secondCommand, {
        path: "/third/checkouts/clone-me",
        gitRemoteUrl: "ssh://git.example.test/team/repo.git",
      });
      expect((await secondResponsePromise).status).toBe(201);
    });
  });

  it("propagates structured clone failures and creates no source row", async () => {
    await withTestHarness(async (harness) => {
      const primary = seedHostSession(harness.deps, {
        id: "host-clone-primary",
      });

      const target = seedHostSession(harness.deps, { id: "host-clone-target" });
      seedPrimaryHost(harness.deps, primary.host.id);
      setExperiments(harness.db, {
        ...defaultExperiments,
      });

      const { project } = seedProjectWithSource(harness.deps, {
        hostId: primary.host.id,
      });

      scriptedCheckout(harness, target.host.id, target.session.id, "/target");
      const before = countProjectSources(harness.db, { projectId: project.id });

      const missingRemoteResponse = await harness.app.fetch(
        cloneSourceRequest({
          projectId: project.id,
          hostId: target.host.id,
        }),
      );

      expect(missingRemoteResponse.status).toBe(400);
      await expect(readJson(missingRemoteResponse)).resolves.toMatchObject({
        code: "missing_git_remote",
      });

      const responsePromise = harness.app.fetch(
        cloneSourceRequest({
          projectId: project.id,
          hostId: target.host.id,
          remoteUrl: "ssh://git.example.test/team/repo.git",
        }),
      );

      const command = await waitForQueuedCommand(
        harness,
        ({ command }) => command.type === "project.clone",
      );

      await reportQueuedCommandError(harness, command, {
        errorCode: "target_not_empty",
        errorMessage: "Clone target is not empty: /target",
      });
      const response = await responsePromise;
      expect(response.status).toBe(409);
      await expect(readJson(response)).resolves.toMatchObject({
        code: "checkout_requires_choice",
      });
      expect(countProjectSources(harness.db, { projectId: project.id })).toBe(
        before,
      );
    });
  });

  it("discovers the daemon-local default path without cloning", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, {
        id: "host-path-discovery",
      });

      seedPrimaryHost(harness.deps, host.id);

      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        name: "Path Project",
      });

      const responsePromise = harness.app.request(
        `/api/v1/hosts/${host.id}/clone-default-path?projectId=${project.id}`,
      );

      const command = await waitForQueuedCommand(
        harness,
        ({ command }) => command.type === "project.clone_default_path",
      );

      expect(command.command).toEqual({
        type: "project.clone_default_path",
        projectSlug: "Path Project",
      });
      await reportQueuedCommandSuccess(harness, command, {
        path: "/daemon-data/checkouts/path-project",
      });
      const response = await responsePromise;
      expect(response.status).toBe(200);
      await expect(readJson(response)).resolves.toEqual({
        path: "/daemon-data/checkouts/path-project",
      });
    });
  });
});

it("lost clone reply preserves the original chat", async () => {
  await withTestHarness(async (harness) => {
    const first = seedHostSession(harness.deps, { id: "host-first" });

    const { host, session } = seedHostSession(harness.deps, {
      id: "host-recovery",
    });

    seedPrimaryHost(harness.deps, first.host.id);

    const { project } = seedProjectWithSource(harness.deps, {
      hostId: first.host.id,
    });

    const fixture = await checkoutWorker(harness, host.id, session.id);
    const resolved = vi.spyOn(hostEnvironment, "resolveHostEnvironment");

    const resolver = vi.spyOn(gitCredentials, "resolveGitCredentials");
    const credentials = () => resolver.mock.calls.length;

    const environments = () =>
      resolved.mock.calls.filter(
        ([, ctx]) => ctx.run?.cloneRemote === fixture.remoteUrl,
      ).length;

    try {
      const { targetPath, remoteUrl } = fixture;
      setProjectGitRemoteUrlIfMissing(
        harness.db,
        harness.hub,
        project.id,
        remoteUrl,
      );
      const started = performance.now();
      const input = textInput("Keep my first turn");

      const thread = await createThreadFromRequest(harness.deps, {
        projectId: project.id,
        environment: {
          type: "provider",
          environmentProviderId: "project-checkout",
          machine: { type: "existing", hostId: host.id, clonePath: targetPath },
          inputs: {},
        },
        input,
        providerId: "codex",
        model: "requested-model",
        origin: "app",
        startedOnBehalfOf: null,
      });

      const failed = () =>
        vi.waitFor(
          () => {
            fixture.check();
            expect(getThread(harness.db, thread.id)?.status).toBe("error");
          },
          { timeout: 8000, interval: 10 },
        );

      await failed();
      const initialMs = Math.round(performance.now() - started);
      const before = await fixture.snapshot();
      const retry = performance.now();
      const previous = listEvents(harness.db, { threadId: thread.id }).length;
      const inspected = fixture.stats.inspections;

      const continued = await continueThread(harness.deps, thread.id, {
        now: true,
      });

      const eventsSinceRetry = () =>
        listEvents(harness.db, { threadId: thread.id }).slice(previous);

      await vi.waitFor(
        () => {
          fixture.check();
          expect(
            fixture.stats.occupied > 0 || fixture.stats.inspections > inspected,
          ).toBe(true);
          expect(
            continued.outcome === "blocked" ||
              eventsSinceRetry().some((e) => e.type === "system/error"),
          ).toBe(true);
        },
        { timeout: 8000, interval: 10 },
      );
      await failed();

      const acceptedBefore = listEvents(harness.db, {
        threadId: thread.id,
      }).filter((e) => e.type === "turn/input/accepted").length;

      const retryMs = Math.round(performance.now() - retry);
      const saved = readThreadProvisionContext(harness.db, thread.id);
      expect(saved?.request.input).toMatchObject(input);
      const processes = await fixture.processes();

      const registered = getProjectSourceByHost(
        harness.db,
        project.id,
        host.id,
      );

      console.info(
        "checkout-proof",
        JSON.stringify({
          ...fixture.stats,
          processes,
          credentials: credentials(),
          environments: environments(),
          outcome: continued.outcome,
          accepted: acceptedBefore,
          initialMs,
          retryMs,
          registered: !!registered,
          branch: before.branch,
        }),
      );
      expect(acceptedBefore).toBe(0);
      expect(processes).toBe(1);
      expect(registered).toBeNull();
      expect(fixture.stats).toMatchObject({
        commands: 1,
        attachments: 0,
        starts: 0,
      });

      const post = (route: string, body: unknown) =>
        harness.app.request("/api/v1/" + route, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        });

      const inspection = await post(
        "projects/" + project.id + "/sources/inspect-checkout",
        { hostId: host.id, targetPath },
      );

      const decision = await inspection.json();
      expect(decision).toMatchObject({ state: "adopt", branch: "main" });

      const request = {
        choice: "adopt",
        targetPath,
        decisionId: decision.decisionId,
        provisioningId: saved?.state.provisioningId,
      };

      const recover = () =>
        post("threads/" + thread.id + "/recover-checkout", request);

      expect(await (await recover()).json()).toMatchObject({
        outcome: "resumed",
      });
      await fixture.late();

      const attach = await waitForQueuedCommand(
        harness,
        (q) => q.command.type === "environment.attach",
        4000,
      );

      expect(attach.row.hostId).toBe(host.id);
      expect(attach.command).toMatchObject({ path: targetPath });
      await reportQueuedCommandSuccess(harness, attach, {
        path: targetPath,
        branchName: "main",
        defaultBranch: "main",
        isGitRepo: true,
        isWorktree: false,
      });

      const start = await waitForQueuedCommand(
        harness,
        (q) => q.command.type === "thread.start",
        4000,
      );

      expect(start.row.hostId).toBe(host.id);
      expect(start.command).toMatchObject({ threadId: thread.id, input });

      if (start.command.type !== "thread.start")
        throw new Error("Expected thread.start");
      const providerThreadId = "fixture-session";
      await reportQueuedCommandSuccess(harness, start, { providerThreadId });
      const threadId = thread.id;
      const scope = turnScope("fixture-turn");

      const events = await harness.app.request("/internal/session/events", {
        method: "POST",
        headers: internalAuthHeaders(harness, { hostId: host.id }),
        body: JSON.stringify({
          sessionId: session.id,
          eventGroups: groupHostDaemonEvents([
            {
              threadId,
              event: {
                type: "thread/identity",
                threadId,
                providerThreadId,
                scope: threadScope(),
              },
            },
            {
              threadId,
              event: {
                type: "turn/started",
                threadId,
                providerThreadId,
                scope,
              },
            },
            {
              threadId,
              event: {
                type: "turn/input/accepted",
                threadId,
                providerThreadId,
                scope,
                clientRequestId: start.command.requestId,
              },
            },
            {
              threadId,
              event: {
                type: "turn/completed",
                threadId,
                providerThreadId,
                scope,
                status: "completed",
              },
            },
          ]),
        }),
      });

      expect(events.status).toBe(200);
      await recover();
      await continueThread(harness.deps, thread.id, { now: true });
      fixture.check();
      expect(
        getProjectSourceByHost(harness.db, project.id, host.id),
      ).toMatchObject({ path: targetPath, isDefault: false });
      expect(
        projectSourceOwnsPath(harness.db, project.id, host.id, targetPath),
      ).toBe(false);
      expect(
        getProjectSourceByHost(harness.db, project.id, first.host.id)
          ?.isDefault,
      ).toBe(true);
      expect(
        harness.db
          .select()
          .from(threads)
          .all()
          .filter((t) => t.projectId === project.id),
      ).toHaveLength(1);

      const accepted = listEvents(harness.db, { threadId }).filter(
        (e) => e.type === "turn/input/accepted",
      );

      expect(accepted).toHaveLength(1);
      expect(await fixture.processes()).toBe(1);
      expect(environments()).toBe(1);
      expect(credentials()).toBe(0);
      console.info(
        "checkout-resumed",
        JSON.stringify({
          ...fixture.stats,
          processes: await fixture.processes(),
          credentials: credentials(),
          environments: environments(),
          accepted: accepted.length,
          branch: before.branch,
          hash: before.hash,
        }),
      );
      expect(countProjectSources(harness.db, { projectId: project.id })).toBe(
        2,
      );
      expect(await fixture.snapshot()).toEqual(before);
      expect(fixture.stats).toMatchObject({
        commands: 1,
        attachments: 1,
        starts: 1,
      });
    } finally {
      resolver.mockRestore();
      resolved.mockRestore();
      await fixture.dispose();
    }
  });
}, 30000);

it("recovers a managed success receipt exactly once after a lost reply", async () => {
  await withTestHarness(async (harness) => {
    const first = seedHostSession(harness.deps, { id: "host-first" });

    const { host, session } = seedHostSession(harness.deps, {
      id: "host-receipt",
    });

    seedPrimaryHost(harness.deps, first.host.id);

    const { project } = seedProjectWithSource(harness.deps, {
      hostId: first.host.id,
    });

    const fixture = await checkoutWorker(harness, host.id, session.id, true);

    try {
      const { targetPath, remoteUrl } = fixture;
      setProjectGitRemoteUrlIfMissing(
        harness.db,
        harness.hub,
        project.id,
        remoteUrl,
      );

      const request = () =>
        harness.app.fetch(
          cloneSourceRequest({
            projectId: project.id,
            hostId: host.id,
            targetPath,
          }),
        );

      const [firstResult, secondResult] = await Promise.all([
        request(),
        request(),
      ]);

      fixture.check();
      expect([firstResult.status, secondResult.status]).toEqual([201, 201]);
      expect(await readJson(firstResult)).toEqual(await readJson(secondResult));
      await fixture.late();
      expect((await request()).status).toBe(409);
      expect(
        projectSourceOwnsPath(harness.db, project.id, host.id, targetPath),
      ).toBe(true);
      expect(countProjectSources(harness.db, { projectId: project.id })).toBe(
        2,
      );
      expect(await fixture.processes()).toBe(1);
      expect(fixture.stats).toMatchObject({
        commands: 1,
        attachments: 0,
        starts: 0,
      });
    } finally {
      await fixture.dispose();
    }
  });
});

it("rejects stale checkout decisions, requires dirty consent and preserves every local edit", async () => {
  await withTestHarness(async (harness) => {
    const first = seedHostSession(harness.deps, { id: "host-origin-proof" });

    const { host, session } = seedHostSession(harness.deps, {
      id: "host-dirty-proof",
    });

    seedPrimaryHost(harness.deps, first.host.id);

    const { project } = seedProjectWithSource(harness.deps, {
      hostId: first.host.id,
    });

    const fixture = await checkoutWorker(
      harness,
      host.id,
      session.id,
      true,
      false,
    );

    try {
      const { targetPath, remoteUrl } = fixture;
      setProjectGitRemoteUrlIfMissing(
        harness.db,
        harness.hub,
        project.id,
        remoteUrl,
      );
      const { execFileSync } = await import("node:child_process");
      const { writeFile, readFile } = await import("node:fs/promises");
      const { join } = await import("node:path");
      execFileSync("git", ["clone", "-q", remoteUrl, targetPath], {
        timeout: 10000,
      });

      const post = (route: string, body: object) =>
        harness.app.request(
          "/api/v1/projects/" + project.id + "/sources" + route,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ hostId: host.id, ...body }),
          },
        );

      const inspect = async () => {
        const r = await post("/inspect-checkout", { targetPath });
        fixture.check();
        expect(r.status).toBe(200);

        return r.json();
      };

      const adopt = (decisionId: string, allowChanges = false) =>
        post("/adopt-checkout", { decisionId, targetPath, allowChanges });

      const clean = await inspect();
      expect(clean).toMatchObject({
        state: "adopt",
        staged: 0,
        unstaged: 0,
        untracked: 0,
      });
      await writeFile(join(targetPath, "file-0"), "staged");
      execFileSync("git", ["-C", targetPath, "add", "file-0"], {
        timeout: 10000,
      });
      await writeFile(join(targetPath, "file-0"), "unstaged");
      await writeFile(join(targetPath, "note"), "local");
      expect((await adopt(clean.decisionId)).status).toBe(409);
      expect(
        (await post("", { type: "local_path", path: targetPath })).status,
      ).toBe(409);
      const dirty = await inspect();
      expect(dirty).toMatchObject({
        state: "adopt",
        staged: 1,
        unstaged: 1,
        untracked: 1,
      });
      expect((await adopt(dirty.decisionId)).status).toBe(409);
      const stale = await inspect();
      await writeFile(join(targetPath, "note"), "later");
      expect((await adopt(stale.decisionId, true)).status).toBe(409);
      expect(
        getProjectSourceByHost(harness.db, project.id, host.id),
      ).toBeNull();
      const current = await inspect();
      const before = await fixture.snapshot();
      expect((await adopt(current.decisionId, true)).status).toBe(201);
      expect((await adopt(current.decisionId, true)).status).toBe(409);
      expect(await fixture.snapshot()).toEqual(before);
      expect(await readFile(join(targetPath, "note"), "utf8")).toBe("later");
      expect(
        projectSourceOwnsPath(harness.db, project.id, host.id, targetPath),
      ).toBe(false);
      expect(fixture.stats).toMatchObject({
        commands: 0,
        starts: 0,
        attachments: 0,
      });
    } finally {
      await fixture.dispose();
    }
  });
}, 30000);
