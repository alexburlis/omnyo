import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { createFakePluginHost } from "@omnyo/plugin-sdk/testing";
import type { PluginApi } from "@omnyo/plugin-sdk";

const ctx = {
  experimental_callerUser: { userId: "local-owner", role: "owner" as const },
  callerSurface: "app" as const,
  experimental_humanActionContext: {
    sessionId: "review",
    ownerKey: "workspace",
    ownerInteractive: true as const,
    ownerAdminInteractive: true,
    expiresAt: Date.now() + 600000,
  },
};

type Job = {
  source: string;
  sourceId: string;
  registration: string;
  name: string;
};

type Target = { assignmentId: string; generation: number; projectId: string };

type List = {
  registration: string;
  profiles: {
    profileId: string;
    revision: number;
    assignments: (Target & { revision: number; bindings: Job[] })[];
  }[];
  jobs: Job[];
};

it("keeps three grouped jobs and a separate schedule through reload, pause, a blocked send and resume", async () => {
  const load = (file: string) =>
    new URL(
      "../../../../plugins/automations/src/" + file + ".ts",
      import.meta.url,
    ).pathname;

  const [{ default: activate }, { emptyLocal, assignmentRef }] =
    await Promise.all([
      vi.importActual<{ default(api: PluginApi): Promise<void> }>(
        load("server"),
      ),
      vi.importActual<{
        emptyLocal(): object;
        assignmentRef(a: Target): Target;
      }>(load("bot-profile-values")),
    ]);

  let host = createFakePluginHost({ pluginId: "automations" });
  const projectId = "web";

  const start = vi.fn(() => {
    throw new Error("Unapproved start");
  });

  const project = {
    id: projectId,
    name: "Web",
    kind: "standard",
    sources: [{ hostId: "mac", path: "/test" }],
  };

  function services() {
    const { sdk } = host.harness;
    sdk.stub("projects.list", async () => [project]);
    sdk.stub("projects.get", async () => project);
    sdk.stub("projects.defaultExecutionOptions", async () => null);
    sdk.stub("system.config", async () => ({ primaryHostId: "mac" }));
    sdk.stub("plugins.list", async () => ({ plugins: [] }));
    sdk.stub("threads.create", start);
  }

  const call = (name: string, input: unknown) =>
    host.harness.callRpc(name, input, ctx);

  const list = () => call("bot_profiles_list", { projectId }) as Promise<List>;

  const apply = async (command: object) => {
    const { registration } = (await call("bot_profiles_list", {
      projectId: null,
    })) as List;

    expect(
      await call("bot_profile_apply", {
        requestId: randomUUID(),
        registration,
        command,
      }),
    ).toMatchObject({ ok: true });
  };

  const change = async (action: string, job?: Job) => {
    const { profileId, revision, assignments } = (await list()).profiles[0]!;
    await apply({
      action,
      profileId,
      revision,
      ...(action === "enable"
        ? {}
        : { assignment: assignmentRef(assignments[0]!) }),
      ...(job && {
        job: {
          source: job.source,
          sourceId: job.sourceId,
          registration: job.registration,
        },
      }),
    });
  };

  try {
    services();
    await activate(host.api);

    for (const name of ["Check", "Monitor", "Report", "Independent"]) {
      await call("automations_create", {
        projectId,
        name,
        enabled: false,
        trigger: {
          triggerType: "schedule",
          cron: "0 * * * *",
          timezone: "UTC",
        },
        origin: "human",
        execution: {
          mode: "script",
          interpreter: "sh",
          script: "echo fixture",
        },
      });
    }

    const jobs = () =>
      host.api.storage
        .database()
        .prepare(
          "SELECT id,name,enabled,next_run_at,run_count FROM automations ORDER BY id",
        )
        .all();

    const before = jobs();
    expect(before).toHaveLength(4);
    await apply({
      action: "create",
      role: {
        name: "Reviewer",
        role: "Check changes",
        handle: "reviewer",
        playbook: "",
        skills: [],
      },
      projectId,
      local: emptyLocal(),
      proposalId: null,
    });
    const ids: string[] = [];

    for (const name of ["Check", "Monitor", "Report"]) {
      const job = (await list()).jobs.find((j) => j.name === name)!;
      await change("bind", job);
      ids.push(job.sourceId);
    }

    await change("enable");
    host = await host.harness.lifecycle.reload(activate);
    services();
    const a = (await list()).profiles[0]!.assignments[0]!;
    expect(a.bindings.map((b) => b.sourceId).sort()).toEqual(ids.sort());

    const target = {
      projectId,
      generation: a.generation,
      assignmentId: a.assignmentId,
    };

    await expect(
      host.harness.callRpc("bot_home_inspect", target, {
        ...ctx,
        experimental_callerUser: { role: "member", userId: "different" },
      }),
    ).rejects.toThrow();
    expect(await call("bot_home_pause", target)).toMatchObject({
      paused: true,
      homeId: null,
    });
    await expect(
      call("bot_home_ask", {
        target,
        question: "Send now",
        selection: null,
        roleRevision: "1",
        operationKey: randomUUID(),
      }),
    ).rejects.toThrow();
    await change("resumeAssignment");
    expect(await call("bot_home_inspect", target)).toMatchObject({
      paused: false,
      homeId: null,
      requests: [],
      hold: expect.any(String),
    });
    expect(start).not.toHaveBeenCalled();
    expect(jobs()).toEqual(before);
  } finally {
    await host.harness.dispose();
  }
});
