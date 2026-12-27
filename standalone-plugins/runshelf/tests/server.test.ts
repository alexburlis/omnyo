import { createFakePluginHost } from "@omnyo/plugin-sdk/testing";
import { describe, expect, it, vi } from "vitest";
import {
  finishOutputSchema,
  hostContract,
  listOutputSchema,
  reconcileOutputSchema,
  sessionOutputSchema,
} from "../contracts.ts";
import runshelfPlugin from "../server.ts";

interface HostCallRecord {
  hostId: string;
  method: string;
  args: string[];
}

interface WorkSummaryMock {
  activity: { id: string }[];
  waits: { id: string }[];
  requiredInput: { id: string }[];
  postponement: { reason: string } | null;
  primary: { reason: { code: string } };
}

interface InspectReply {
  ok: boolean;
  exitCode: number;
  data: {
    sessionID: string;
    control: {
      state: string;
      epoch: number;
      browserRetention: string;
      taskID?: string;
    };
  };
  errorCode: null;
  errorMessage: null;
}

function makeFakeHosts(initial: Record<string, "connected" | "disconnected">) {
  const status = new Map(Object.entries(initial));
  const calls: HostCallRecord[] = [];

  const inspectReply = vi.fn((_hostId: string, _sessionId: string): InspectReply => ({
    ok: true,
    exitCode: 0,
    data: {
      sessionID: "11111111-1111-4111-8111-111111111111",
      control: {
        state: "agent",
        epoch: 2,
        browserRetention: "temporary",
        taskID: "thr_1",
      },
    },
    errorCode: null,
    errorMessage: null,
  }));

  const finishReply = vi.fn((_hostId: string) => ({
    ok: true,
    exitCode: 0,
    data: {
      cleaned: ["11111111-1111-4111-8111-111111111111"],
      preserved: [],
      alreadyGone: [],
    },
    errorCode: null,
    errorMessage: null,
  }));

  const renewReply = vi.fn((_hostId: string) => ({
    ok: true,
    exitCode: 0,
    data: {
      renewed: [
        {
          sessionID: "11111111-1111-4111-8111-111111111111",
          epoch: 3,
          retentionMode: "temporary",
        },
      ],
    },
    errorCode: null,
    errorMessage: null,
  }));

  const execHandler = vi.fn(async (input: { args: string[] }, ctx: { hostId: string }) => {
    calls.push({ hostId: ctx.hostId, method: "exec", args: input.args });
    const [cmd, sub] = input.args;

    if (cmd === "up") {
      return {
        exitCode: 0,
        ok: true,
        data: {
          sessionID: "11111111-1111-4111-8111-111111111111",
          name: "research",
          control: { epoch: 1, browserRetention: "temporary" },
        },
        errorCode: null,
        errorMessage: null,
      };
    }

    if (cmd === "inspect") {
      return inspectReply(ctx.hostId, input.args[1] ?? "");
    }

    if (cmd === "task" && sub === "finish") {
      return finishReply(ctx.hostId);
    }

    if (cmd === "task" && sub === "renew") {
      return renewReply(ctx.hostId);
    }

    return {
      exitCode: 0,
      ok: true,
      data: {
        sessionID: "11111111-1111-4111-8111-111111111111",
        epoch: 2,
        control: { epoch: 2, browserRetention: "temporary" },
      },
      errorCode: null,
      errorMessage: null,
    };
  });

  return { status, calls, execHandler, inspectReply, finishReply, renewReply };
}

describe("RunShelf cross-machine plugin", () => {
  it("routes follow-up commands to hosting machine and queues cleanup while offline", async () => {
    const fake = makeFakeHosts({
      "host-mac-pro": "connected",
      "host-macbook": "connected",
    });

    const host = createFakePluginHost({
      pluginId: "omnyo--runshelf",
      experimental_callHostRpc: (call) =>
        fake.execHandler(hostContract.exec.input.parse(call.input), {
          hostId: call.hostId,
        }),
      sdk: {
        hosts: {
          list: async () =>
            [...fake.status.entries()].map(([id, status]) => ({
              id,
              name: id,
              status,
            })),
        },
        threads: {
          get: async ({ threadId }: { threadId: string }) => ({
            id: threadId,
            status: "idle",
            archivedAt: null,
            deletedAt: null,
            environmentId: "env-1",
          }),
          experimental_work: async () => ({
            activity: [],
            waits: [],
            requiredInput: [],
            postponement: null,
            primary: { reason: { code: "idle" } },
          }),
        },
        environments: {
          get: async () => ({ id: "env-1", hostId: "host-macbook" }),
        },
      },
    });

    runshelfPlugin(host.api);

    // Explicitly start on Mac Pro even though thread runs on MacBook.
    const up = await host.harness.callRpcParsed(
      "up",
      {
        taskId: "thr_1",
        backend: "chromium",
        name: "research",
        machine: "host-mac-pro",
        url: "https://example.com",
      },
      { schema: sessionOutputSchema },
    );

    expect(up.reference?.machineId).toBe("host-mac-pro");
    expect(up.reference?.ownershipEpoch).toBe(1);

    // Follow-up navigates on Mac Pro automatically.
    await host.harness.callRpc("navigate", {
      taskId: "thr_1",
      session: "research",
      url: "https://example.com/docs",
    });
    const navCall = fake.calls.find((c) => c.args[0] === "browser");
    expect(navCall?.hostId).toBe("host-mac-pro");
    expect(navCall?.args).toContain("--expect-control-epoch");

    // Mac Pro goes offline: command refuses and never falls back to MacBook.
    fake.status.set("host-mac-pro", "disconnected");
    await host.harness.emitThreadEvent("experimental_host.disconnected", {
      // SAFETY: plugin only reads host.id from experimental_host.disconnected payload.
      host: {
        id: "host-mac-pro",
        name: "host-mac-pro",
        status: "disconnected",
      } as never,
    });
    await expect(
      host.harness.callRpc("click", {
        taskId: "thr_1",
        session: "research",
        ref: "e1",
      }),
    ).rejects.toThrow(/offline/i);
    expect(fake.calls.some((c) => c.hostId === "host-macbook")).toBe(false);

    // Task finishes while Mac Pro is offline -> cleanup queued durably.
    const finished = await host.harness.callRpcParsed(
      "finish",
      { taskId: "thr_1" },
      { schema: finishOutputSchema },
    );

    expect(finished.pending).toEqual(["11111111-1111-4111-8111-111111111111"]);

    // Mac Pro reconnects -> inspects ownership first, then delivers task finish.
    fake.status.set("host-mac-pro", "connected");
    await host.harness.emitThreadEvent("experimental_host.connected", {
      // SAFETY: plugin only reads host.id from experimental_host.connected payload.
      host: {
        id: "host-mac-pro",
        name: "host-mac-pro",
        status: "connected",
      } as never,
    });

    const listed = await host.harness.callRpcParsed(
      "list",
      { taskId: "thr_1" },
      { schema: listOutputSchema },
    );

    expect(listed.references).toEqual([]);
    expect(fake.inspectReply).toHaveBeenCalledTimes(1);
    expect(fake.finishReply).toHaveBeenCalledTimes(1);
  });

  it("preserves sessions when a human took over before queued cleanup delivers", async () => {
    const fake = makeFakeHosts({ "host-mac-pro": "connected" });
    fake.inspectReply.mockReturnValue({
      ok: true,
      exitCode: 0,
      data: {
        sessionID: "11111111-1111-4111-8111-111111111111",
        control: {
          state: "human",
          epoch: 5,
          browserRetention: "persistent",
        },
      },
      errorCode: null,
      errorMessage: null,
    });

    const host = createFakePluginHost({
      pluginId: "omnyo--runshelf",
      experimental_callHostRpc: (call) =>
        fake.execHandler(hostContract.exec.input.parse(call.input), {
          hostId: call.hostId,
        }),
      sdk: {
        hosts: {
          list: async () => [
            {
              id: "host-mac-pro",
              name: "host-mac-pro",
              status: fake.status.get("host-mac-pro") ?? "disconnected",
            },
          ],
        },
      },
    });

    runshelfPlugin(host.api);
    await host.harness.callRpc("up", {
      taskId: "thr_1",
      backend: "chromium",
      name: "research",
      machine: "host-mac-pro",
    });

    const res = await host.harness.callRpcParsed(
      "finish",
      { taskId: "thr_1" },
      { schema: finishOutputSchema },
    );

    expect(res.preserved).toEqual(["11111111-1111-4111-8111-111111111111"]);
    expect(fake.finishReply).not.toHaveBeenCalled();
  });

  it("renews leases for active statuses or open work and skips idle threads", async () => {
    const fake = makeFakeHosts({ "host-mac-pro": "connected" });
    let threadStatus = "active";

    let workSummary: WorkSummaryMock = {
      activity: [],
      waits: [],
      requiredInput: [],
      postponement: null,
      primary: { reason: { code: "idle" } },
    };

    const host = createFakePluginHost({
      pluginId: "omnyo--runshelf",
      experimental_callHostRpc: (call) =>
        fake.execHandler(hostContract.exec.input.parse(call.input), {
          hostId: call.hostId,
        }),
      sdk: {
        hosts: {
          list: async () => [{ id: "host-mac-pro", name: "host-mac-pro", status: "connected" }],
        },
        threads: {
          get: async ({ threadId }: { threadId: string }) => ({
            id: threadId,
            status: threadStatus,
            archivedAt: null,
            deletedAt: null,
            environmentId: "env-1",
          }),
          experimental_work: async () => workSummary,
        },
      },
    });

    runshelfPlugin(host.api);
    await host.harness.callRpc("up", {
      taskId: "thr_1",
      backend: "chromium",
      name: "research",
      machine: "host-mac-pro",
    });

    // Active status renews without reading experimental_work.
    await host.harness.callRpcParsed("reconcile", {}, { schema: reconcileOutputSchema });
    expect(fake.renewReply).toHaveBeenCalledTimes(1);

    // Idle with waits renews.
    threadStatus = "idle";
    workSummary = { ...workSummary, waits: [{ id: "wait-1" }] };
    await host.harness.callRpcParsed("reconcile", {}, { schema: reconcileOutputSchema });
    expect(fake.renewReply).toHaveBeenCalledTimes(2);

    // Idle with requiredInput renews.
    workSummary = {
      ...workSummary,
      waits: [],
      requiredInput: [{ id: "input-1" }],
    };
    await host.harness.callRpcParsed("reconcile", {}, { schema: reconcileOutputSchema });
    expect(fake.renewReply).toHaveBeenCalledTimes(3);

    // Idle with activity renews.
    workSummary = {
      ...workSummary,
      requiredInput: [],
      activity: [{ id: "act-1" }],
    };
    await host.harness.callRpcParsed("reconcile", {}, { schema: reconcileOutputSchema });
    expect(fake.renewReply).toHaveBeenCalledTimes(4);

    // Idle with no open work does not renew.
    workSummary = { ...workSummary, activity: [] };
    await host.harness.callRpcParsed("reconcile", {}, { schema: reconcileOutputSchema });
    expect(fake.renewReply).toHaveBeenCalledTimes(4);
  });

  it("tracks savedProfile sessions and finishes the session on archive without deleting the profile", async () => {
    const fake = makeFakeHosts({ "host-mac-pro": "connected" });
    fake.execHandler.mockImplementation(async (input, ctx) => {
      fake.calls.push({ hostId: ctx.hostId, method: "exec", args: input.args });
      const [cmd, sub] = input.args;

      if (cmd === "up") {
        return {
          exitCode: 0,
          ok: true,
          data: {
            sessionID: "11111111-1111-4111-8111-111111111111",
            name: "work",
            control: {
              epoch: 1,
              browserRetention: "savedProfile",
              browserProfileName: "work-login",
            },
          },
          errorCode: null,
          errorMessage: null,
        };
      }

      if (cmd === "inspect") {
        return {
          ok: true,
          exitCode: 0,
          data: {
            sessionID: "11111111-1111-4111-8111-111111111111",
            control: {
              state: "agent",
              epoch: 1,
              browserRetention: "savedProfile",
              browserProfileName: "work-login",
              taskID: "thr_profile",
            },
          },
          errorCode: null,
          errorMessage: null,
        };
      }

      if (cmd === "task" && sub === "finish") {
        return fake.finishReply(ctx.hostId);
      }

      return {
        exitCode: 0,
        ok: true,
        data: {
          sessionID: "11111111-1111-4111-8111-111111111111",
          epoch: 2,
          control: { epoch: 2, browserRetention: "savedProfile" },
        },
        errorCode: null,
        errorMessage: null,
      };
    });

    const host = createFakePluginHost({
      pluginId: "omnyo--runshelf",
      experimental_callHostRpc: (call) =>
        fake.execHandler(hostContract.exec.input.parse(call.input), {
          hostId: call.hostId,
        }),
      sdk: {
        hosts: {
          list: async () => [{ id: "host-mac-pro", name: "host-mac-pro", status: "connected" }],
        },
      },
    });

    runshelfPlugin(host.api);

    const up = await host.harness.callRpcParsed(
      "up",
      {
        taskId: "thr_profile",
        backend: "chromium",
        name: "work",
        machine: "host-mac-pro",
        browserProfile: "work-login",
      },
      { schema: sessionOutputSchema },
    );

    expect(up.reference?.retentionPolicy).toBe("savedProfile");
    expect(up.reference?.profileName).toBe("work-login");

    await host.harness.emitThreadEvent("thread.archived", {
      // SAFETY: plugin only reads thread.id from thread.archived payload.
      thread: { id: "thr_profile" } as never,
    });

    expect(fake.finishReply).toHaveBeenCalledTimes(1);
    expect(fake.calls.some((call) => call.args[0] === "profile" && call.args[1] === "delete")).toBe(
      false,
    );

    const listed = await host.harness.callRpcParsed(
      "list",
      { taskId: "thr_profile" },
      { schema: listOutputSchema },
    );

    expect(listed.references).toEqual([]);
  });
});
