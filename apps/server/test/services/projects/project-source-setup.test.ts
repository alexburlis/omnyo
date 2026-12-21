import * as hostEnvironment from "../../../src/services/hosts/host-environment.js";
import * as gitCredentials from "../../../src/services/machines/git-credentials.js";
import { eq } from "drizzle-orm";
import { scriptedCheckout } from "../../helpers/checkout-worker.js";
import { reportEnvironmentHookProgress } from "../../../src/services/environments/environment-hooks.js";
import {
  createProjectSource,
  projects,
  updateProjectSource,
  getProjectSourceByHost,
  projectSourceOwnsPath,
  setProjectGitRemoteUrlIfMissing,
} from "@omnyo/db";
import { describe, expect, it, vi } from "vitest";
import {
  ensureProjectSourceOnHost,
  inspectProjectCheckout,
  adoptProjectCheckout,
} from "../../../src/services/projects/project-source-setup.js";
import {
  listQueuedCommands,
  reportQueuedCommandSuccess,
  reportQueuedCommandError,
  waitForQueuedCommand,
} from "../../helpers/commands.js";
import { seedHostSession, seedProjectWithSource } from "../../helpers/seed.js";
import { withTestHarness } from "../../helpers/test-app.js";

const remoteUrl = "https://example.test/team/project.git";

const targetPath = "/private/checkouts/project-id";

describe("automatic project source setup", () => {
  it.each(["missing", "recovered", "foreign"] as const)(
    "serializes concurrent setup of a %s target",
    async (target) => {
      await withTestHarness(async (harness) => {
        const original = seedHostSession(harness.deps, {
          id: "source-original",
        });

        const fresh = seedHostSession(harness.deps, { id: "source-fresh" });

        const { project } = seedProjectWithSource(harness.deps, {
          hostId: original.host.id,
        });

        setProjectGitRemoteUrlIfMissing(
          harness.db,
          harness.hub,
          project.id,
          remoteUrl,
        );

        const worker =
          target === "missing"
            ? scriptedCheckout(
                harness,
                fresh.host.id,
                fresh.session.id,
                targetPath,
                { respondToDefault: false },
              )
            : null;

        const args = {
          projectId: project.id,
          projectName: project.name,
          hostId: fresh.host.id,
          remoteUrl,
        };

        const logs = [vi.fn(), vi.fn()];

        const setup = Promise.allSettled([
          ensureProjectSourceOnHost(harness.deps, {
            ...args,
            report: { log: logs[0]!, step: vi.fn() },
          }),
          ensureProjectSourceOnHost(harness.deps, {
            ...args,
            report: { log: logs[1]!, step: vi.fn() },
          }),
        ]);

        const defaultPath = await waitForQueuedCommand(
          harness,
          ({ command }) => command.type === "project.clone_default_path",
        );

        expect(defaultPath.command).toEqual({
          type: "project.clone_default_path",
          projectSlug: `project-${project.id}`,
        });
        expect(
          listQueuedCommands(harness, "project.clone_default_path"),
        ).toHaveLength(1);
        await reportQueuedCommandSuccess(harness, defaultPath, {
          path: targetPath,
        });

        if (target === "missing") {
          const clone = await waitForQueuedCommand(
            harness,
            ({ command }) => command.type === "project.clone",
          );

          expect(listQueuedCommands(harness, "project.clone")).toHaveLength(1);
          expect(clone.command).toMatchObject({ remoteUrl, targetPath });

          if (clone.command.type !== "project.clone")
            throw new Error("Expected clone");

          const progress = {
            type: "environment.hook.progress" as const,
            operationId: clone.command.operationId,
            entry: {
              type: "output" as const,
              text: "Receiving objects: 42%",
              status: null,
            },
          };

          reportEnvironmentHookProgress(
            harness.deps,
            original.host.id,
            progress,
          );

          for (const log of logs) expect(log).not.toHaveBeenCalled();
          reportEnvironmentHookProgress(harness.deps, fresh.host.id, progress);

          for (const log of logs)
            expect(log).toHaveBeenCalledExactlyOnceWith(
              "Receiving objects: 42%\n",
            );
          worker!.complete();
          await reportQueuedCommandSuccess(harness, clone, {
            path: targetPath,
            gitRemoteUrl: remoteUrl,
          });
          await setup;
          reportEnvironmentHookProgress(harness.deps, fresh.host.id, progress);

          for (const log of logs) expect(log).toHaveBeenCalledTimes(1);
        } else {
          const inspect = await waitForQueuedCommand(
            harness,
            ({ command }) => command.type === "project.inspect_checkout",
          );

          expect(
            getProjectSourceByHost(harness.db, project.id, fresh.host.id),
          ).toBeNull();
          expect(listQueuedCommands(harness, "project.clone")).toEqual([]);

          if (inspect.command.type !== "project.inspect_checkout")
            throw new Error("Missing inspection");

          const reference = {
            path: targetPath,
            generation: inspect.command.generation,
          };

          await reportQueuedCommandSuccess(
            harness,
            inspect,
            target === "foreign"
              ? { ...reference, state: "blocked", reason: "wrong_remote" }
              : {
                  ...reference,
                  state: "ready",
                  head: "b".repeat(40),
                  branch: "main",
                  directoryIdentity: "1:2",
                  fingerprint: "a".repeat(64),
                  staged: 0,
                  unstaged: 0,
                  untracked: 0,
                },
          );
        }

        const results = await setup;
        expect(
          projectSourceOwnsPath(
            harness.db,
            project.id,
            fresh.host.id,
            targetPath,
          ),
        ).toBe(target === "missing");

        if (target !== "missing") {
          for (const result of results)
            expect(result).toMatchObject({
              status: "rejected",
              reason: {
                body: {
                  code:
                    target === "foreign"
                      ? "checkout_wrong_remote"
                      : "checkout_requires_choice",
                },
              },
            });
          expect(
            getProjectSourceByHost(harness.db, project.id, fresh.host.id),
          ).toBeNull();

          return;
        }

        const source = getProjectSourceByHost(
          harness.db,
          project.id,
          fresh.host.id,
        );

        expect(source).toMatchObject({ path: targetPath });
        expect(results).toEqual([
          { status: "fulfilled", value: source },
          { status: "fulfilled", value: source },
        ]);
        await expect(
          ensureProjectSourceOnHost(harness.deps, {
            ...args,
            projectName: "Renamed project",
          }),
        ).resolves.toEqual(source);
        expect(listQueuedCommands(harness, "project.clone")).toEqual([]);
        expect(
          listQueuedCommands(harness, "project.clone_default_path"),
        ).toEqual([]);
      });
    },
  );
});

it("does not register a checkout or dispatch a turn after private repository authentication fails", async () => {
  await withTestHarness(async (harness) => {
    const source = seedHostSession(harness.deps, { id: "private-source" });
    const target = seedHostSession(harness.deps, { id: "private-target" });

    const { project } = seedProjectWithSource(harness.deps, {
      hostId: source.host.id,
    });

    scriptedCheckout(harness, target.host.id, target.session.id, targetPath, {
      respondToDefault: false,
    });
    const log = vi.fn();

    const result = ensureProjectSourceOnHost(harness.deps, {
      projectId: project.id,
      projectName: project.name,
      hostId: target.host.id,
      report: { log, step: vi.fn() },
      remoteUrl,
    }).then(
      () => "unexpected success",
      () => "checkout failed",
    );

    const path = await waitForQueuedCommand(
      harness,
      ({ command }) => command.type === "project.clone_default_path",
    );

    await reportQueuedCommandSuccess(harness, path, { path: targetPath });

    const clone = await waitForQueuedCommand(
      harness,
      ({ command }) => command.type === "project.clone",
    );

    await reportQueuedCommandError(harness, clone, {
      errorCode: "git_auth_failed",
      errorMessage: "Repository access denied",
    });
    expect(await result).toBe("checkout failed");

    if (clone.command.type !== "project.clone")
      throw new Error("Expected clone");
    reportEnvironmentHookProgress(harness.deps, target.host.id, {
      type: "environment.hook.progress",
      operationId: clone.command.operationId,
      entry: { type: "output", text: "late output", status: null },
    });
    expect(log).not.toHaveBeenCalled();
    expect(
      getProjectSourceByHost(harness.db, project.id, target.host.id),
    ).toBeNull();
    expect(listQueuedCommands(harness, "thread.start")).toEqual([]);
  });
});

it.each(["before-spawn", "transfer", "checkout", "uncertain"] as const)(
  "reconciles %s once without another writer",
  async (fault) => {
    await withTestHarness(async (harness) => {
      const original = seedHostSession(harness.deps, { id: "host-origin" });
      const destination = seedHostSession(harness.deps, { id: "host-dest" });

      const { project } = seedProjectWithSource(harness.deps, {
        hostId: original.host.id,
      });

      setProjectGitRemoteUrlIfMissing(
        harness.db,
        harness.hub,
        project.id,
        remoteUrl,
      );

      const args = {
        mode: "resume" as const,
        projectId: project.id,
        hostId: destination.host.id,
        remoteUrl,
        targetPath,
        projectName: project.name,
      };

      const credentials = vi.spyOn(gitCredentials, "resolveGitCredentials");
      const environments = vi.spyOn(hostEnvironment, "resolveHostEnvironment");
      let inspections = 0;

      try {
        const settled = Promise.allSettled([
          ensureProjectSourceOnHost(harness.deps, args),
          ensureProjectSourceOnHost(harness.deps, args),
        ]);

        const active = fault === "checkout" || fault === "transfer";
        const operationId = "in-progress";

        for (let n = 0; n < (active ? 2 : 1); n++) {
          const inspect = await waitForQueuedCommand(
            harness,
            (q) => q.command.type === "project.inspect_checkout",
          );

          if (inspect.command.type !== "project.inspect_checkout")
            throw new Error("Missing inspection");
          expect(inspect.command.joinOperationId).toBe(
            n ? operationId : undefined,
          );

          inspections++;

          const fields = {
            path: targetPath,
            generation: inspect.command.generation,
          };

          if (active && !n)
            await reportQueuedCommandSuccess(harness, inspect, {
              ...fields,
              state: "running",
              operationId,
            });
          else if (fault === "before-spawn")
            await reportQueuedCommandSuccess(harness, inspect, {
              ...fields,
              state: "missing",
              fingerprint: "a".repeat(64),
            });
          else
            await reportQueuedCommandSuccess(harness, inspect, {
              ...fields,
              state: "blocked",
              reason: fault === "checkout" ? "incomplete" : "unknown_writer",
            });
        }

        const code =
          fault === "before-spawn"
            ? "checkout_requires_choice"
            : fault === "checkout"
              ? "checkout_incomplete"
              : "checkout_unknown_writer";

        for (const result of await settled)
          expect(result).toMatchObject({
            status: "rejected",
            reason: { body: { code } },
          });
        expect(inspections).toBe(active ? 2 : 1);
        expect(credentials).not.toHaveBeenCalled();
        expect(environments).not.toHaveBeenCalled();

        for (const command of [
          "project.clone",
          "project.checkout_claim",
          "environment.attach",
          "thread.start",
        ] as const)
          expect(listQueuedCommands(harness, command)).toHaveLength(0);
        expect(
          getProjectSourceByHost(harness.db, project.id, destination.host.id),
        ).toBeNull();
      } finally {
        credentials.mockRestore();
        environments.mockRestore();
      }
    });
  },
);

it.each(["owner", "deleted", "registered", "replaced", "generation"] as const)(
  "rejects a stale confirmation when %s changes during inspection",
  async (change) => {
    await withTestHarness(async (harness) => {
      const { deps, db, hub } = harness;
      const origin = seedHostSession(deps, { id: "host-origin" });
      const { host } = seedHostSession(deps, { id: "host-target" });

      const { project } = seedProjectWithSource(deps, {
        hostId: origin.host.id,
      });

      setProjectGitRemoteUrlIfMissing(db, hub, project.id, remoteUrl);

      const key = {
        projectId: project.id,
        hostId: host.id,
        ownerUserId: project.ownerUserId,
        targetPath,
      };

      const respond = async (beforeReply: () => void, stale = false) => {
        const queued = await waitForQueuedCommand(
          harness,
          (q) => q.command.type === "project.inspect_checkout",
        );

        if (queued.command.type !== "project.inspect_checkout")
          throw new Error("Missing inspection");
        beforeReply();
        await reportQueuedCommandSuccess(harness, queued, {
          path: targetPath,
          generation: stale ? "previous-check" : queued.command.generation,
          state: "ready",
          head: "b".repeat(40),
          branch: "main",
          directoryIdentity: "1:2",
          fingerprint: "a".repeat(64),
          staged: 0,
          unstaged: 0,
          untracked: 0,
        });
      };

      const register = (path: string) =>
        createProjectSource(db, hub, {
          projectId: project.id,
          hostId: host.id,
          path,
          type: "local_path",
        });

      const existing = change === "replaced" ? register(targetPath) : null;
      const pending = inspectProjectCheckout(deps, key);
      await respond(() => {});
      const preview = await pending;

      if (preview.state !== "adopt" && preview.state !== "registered")
        throw new Error("Expected a confirmable checkout");

      const confirmed = expect(
        adoptProjectCheckout(deps, {
          ...key,
          decisionId: preview.decisionId,
        }),
      ).rejects.toMatchObject({ status: expect.any(Number) });

      await respond(() => {
        if (change === "owner" || change === "deleted")
          db.update(projects)
            .set(
              change === "owner"
                ? { ownerUserId: "other-owner" }
                : { deletedAt: Date.now() },
            )
            .where(eq(projects.id, project.id))
            .run();

        if (change === "registered") register(targetPath + "-elsewhere");

        if (existing)
          updateProjectSource(db, hub, existing.id, {
            path: targetPath + "-elsewhere",
          });
      }, change === "generation");
      await confirmed;
      const current = getProjectSourceByHost(db, project.id, host.id);

      if (change === "registered" || change === "replaced")
        expect(current).toMatchObject({ path: targetPath + "-elsewhere" });
      else expect(current).toBeNull();

      for (const command of [
        "project.clone",
        "project.checkout_claim",
        "environment.attach",
        "thread.start",
      ] as const)
        expect(listQueuedCommands(harness, command)).toHaveLength(0);
    });
  },
);

it("serializes explicit setup, automatic placement and Continue at the resolved destination", async () => {
  await withTestHarness(async (harness) => {
    const { deps, db, hub } = harness;
    const origin = seedHostSession(deps, { id: "host-origin" });
    const { host, session } = seedHostSession(deps, { id: "host-target" });
    const { project } = seedProjectWithSource(deps, { hostId: origin.host.id });
    setProjectGitRemoteUrlIfMissing(db, hub, project.id, remoteUrl);
    const worker = scriptedCheckout(harness, host.id, session.id, targetPath);

    const args = {
      projectId: project.id,
      hostId: host.id,
      remoteUrl,
      projectName: project.name,
    };

    const placement = ensureProjectSourceOnHost(deps, args);

    const clone = await waitForQueuedCommand(
      harness,
      (q) => q.command.type === "project.clone",
    );

    const joined = Promise.all([
      placement,
      ensureProjectSourceOnHost(deps, {
        ...args,
        targetPath,
        mode: "explicit",
      }),
      ensureProjectSourceOnHost(deps, { ...args, targetPath, mode: "resume" }),
    ]);

    await expect(
      ensureProjectSourceOnHost(deps, {
        ...args,
        targetPath: targetPath + "-elsewhere",
        mode: "explicit",
      }),
    ).rejects.toMatchObject({ status: 409 });
    expect(listQueuedCommands(harness, "project.clone")).toHaveLength(1);
    worker.complete();
    await reportQueuedCommandSuccess(harness, clone, {
      path: targetPath,
      gitRemoteUrl: remoteUrl,
    });
    const results = await joined;
    const source = getProjectSourceByHost(db, project.id, host.id);
    expect(source).toMatchObject({ path: targetPath });
    expect(results).toEqual([source, source, source]);
  });
});
