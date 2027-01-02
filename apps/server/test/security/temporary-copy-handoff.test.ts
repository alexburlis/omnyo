import type { PluginHookName } from "@omnyo/plugin-sdk";
import {
  invokePluginInline,
  pluginHookProvider,
  setPluginHookProvider,
  type PluginHookRegistration,
} from "../../src/services/plugins/plugin-extension-bridge.js";
import { registerHostRpcResponder } from "../helpers/host-rpc.js";
import {
  environments,
  getTerminalSession,
  hosts,
  LOCAL_OWNER_USER_ID,
  setPluginKvValue,
  threads,
} from "@omnyo/db";
import {
  INBOX_CALLER_THREAD_HEADER,
  MACHINE_ACCESS_REQUEST_HEADER,
} from "@omnyo/domain";
import { TUNNEL_PROOF_HEADER } from "@omnyo/tunnel-client";
import { eq } from "drizzle-orm";
import { expect, it, vi } from "vitest";
import {
  authorizeAutomaticAccess,
  decideMachineAccess,
  machineAccessState,
  revokeMachineAccess,
} from "../../src/services/hosts/machine-access.js";
import { bindAgentAutomations } from "../../src/services/plugins/active-agent-automation.js";
import {
  seedEnvironment,
  seedHostSession,
  seedThread,
  seedThreadFixture,
} from "../helpers/seed.js";
import {
  acknowledgeTerminalOpen,
  createFakeDaemonSocket,
  waitForDaemonMessage,
} from "../helpers/terminal-harness.js";
import {
  createTestDaemonHostKey,
  startTestServer,
  type TestAppHarness,
  withTestHarness,
} from "../helpers/test-app.js";

const plugin = "environment-temporary-copy";

const path = "/api/v1/plugins/" + plugin + "/cli";

function fixture(h: TestAppHarness) {
  const origin = seedThreadFixture(h, { session: { id: "origin" } });
  const socket = createFakeDaemonSocket();
  h.hub.registerDaemon(origin.session.id, origin.host.id, socket);
  const worker = seedHostSession(h.deps, { id: "worker" });
  h.db
    .update(hosts)
    .set({ connectMachineId: "mach_worker" })
    .where(eq(hosts.id, worker.host.id))
    .run();
  const projectId = origin.project.id;

  const inputs = {
    sourceHostId: origin.host.id,
    sourcePath: "/tmp/test-project",
  };

  const env = seedEnvironment(h.deps, {
    hostId: worker.host.id,
    projectId,
    environmentProviderId: "temporary-copy",
    environmentProviderPluginId: plugin,
    providerOwnsPath: true,
    path: "/worker/copy",
    environmentProviderSelection: {
      machine: { type: "existing", hostId: worker.host.id },
      inputs,
    },
  });

  const thread = seedThread(h.deps, {
    projectId,
    environmentId: env.id,
    status: "active",
  });

  const threadId = thread.id;

  const record = {
    ...inputs,
    threadId,
    targetHostId: worker.host.id,
    path: env.path!,
    branch: "omnyo/test",
    baseRef: "omnyo-base/" + threadId,
    baseCommit: "a".repeat(40),
  };

  h.db
    .update(environments)
    .set({ resource: record })
    .where(eq(environments.id, env.id))
    .run();

  const save = (value: unknown) =>
    setPluginKvValue(h.db, plugin, "copy:" + threadId, JSON.stringify(value));

  save(record);

  const headers = {
    authorization:
      "Bearer " + createTestDaemonHostKey({ hostId: worker.host.id }),
    [INBOX_CALLER_THREAD_HEADER]: threadId,
  };

  const gate = {
    "x-omnyo-gate-user-role": "owner",
    "x-omnyo-gate-auth": "machine",
    "x-omnyo-gate-machine-id": "mach_worker",
    [TUNNEL_PROOF_HEADER]: h.tunnelProofToken,
    [INBOX_CALLER_THREAD_HEADER]: threadId,
  };

  const body = {
    threadId,
    projectId,
    argv: ["run", threadId, "--", "git", "status"],
  };

  const post = (
    payload: unknown = body,
    caller: Record<string, string> = headers,
    endpoint = path,
  ) =>
    h.rawApp.request(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json", ...caller },
      body: JSON.stringify(payload),
    });

  const grant = () =>
    authorizeAutomaticAccess(h.deps, LOCAL_OWNER_USER_ID, {
      targetHostId: origin.host.id,
    });

  const revoke = () =>
    revokeMachineAccess(
      h.deps,
      LOCAL_OWNER_USER_ID,
      machineAccessState(h.deps, LOCAL_OWNER_USER_ID, false).automatic![0]!.id,
    );

  return {
    origin,
    worker,
    record,
    save,
    socket,
    headers,
    gate,
    body,
    env,
    post,
    grant,
    revoke,
  };
}

it("dispatches only the active copy's commands under an existing origin grant, without prompting", async () => {
  await withTestHarness(async (h) => {
    const f = fixture(h);

    const dispatch = vi
      .spyOn(h.pluginService, "runCliCommand")
      .mockResolvedValue({ exitCode: 0, stdout: "ok", stderr: "" });

    const { threadId } = f.body;
    const sha = "b1".repeat(20);
    const expected = ["--expect-commit", sha];
    expect(
      (await f.post({ ...f.body, argv: ["sync", threadId, ...expected] }))
        .status,
    ).toBe(403);
    expect(
      (
        await f.post(f.body, {
          ...f.headers,
          [MACHINE_ACCESS_REQUEST_HEADER]: "1",
        })
      ).status,
    ).toBe(403);
    expect(
      machineAccessState(h.deps, LOCAL_OWNER_USER_ID, true).requests,
    ).toEqual([]);
    f.grant();

    for (const argv of [
      ["run", "other", "--", "true"],
      ["other", threadId],
      ["sync", threadId, "--", "evil"],
      ["sync", "other", ...expected],
      ["sync", threadId, "--expect-commit"],
      ["sync", threadId, "--expect-commit", "HEAD"],
      ["sync", threadId, "--expect-commit", sha.toUpperCase()],
      ["sync", threadId, "--expect-commit", sha.slice(1)],
      ["sync", threadId, "--expect-commit", sha + "0"],
      ["sync", threadId, "--expect-commit", "--json", sha],
      ["sync", threadId, ...expected, ...expected],
      ["sync", threadId, "--json", ...expected, "--json"],
      ["sync", threadId, ...expected, "--detach"],
      ["pull", threadId, ...expected],
      ["return", threadId, ...expected],
      ["run", threadId, ...expected, "--", "id"],
      ["run", threadId, "--detach", "other", "--", "id"],
    ]) {
      expect((await f.post({ ...f.body, argv })).status).toBe(403);
    }

    expect((await f.post({ ...f.body, threadId: "other" })).status).toBe(403);
    expect((await f.post({ ...f.body, projectId: "other" })).status).toBe(403);
    expect(
      (await f.post(f.body, { authorization: f.headers.authorization })).status,
    ).toBe(403);
    expect(
      (
        await f.post(f.body, {
          ...f.headers,
          authorization:
            "Bearer " + createTestDaemonHostKey({ hostId: f.origin.host.id }),
        })
      ).status,
    ).toBe(403);
    expect(
      (await f.post(f.body, f.headers, "/api/v1/plugins/concurrency-limit/cli"))
        .status,
    ).toBe(403);
    expect(dispatch).not.toHaveBeenCalled();

    for (const argv of [
      f.body.argv,
      ["pull", threadId, "--json"],
      ["sync", threadId],
      ["sync", threadId, "--json"],
      ["sync", threadId, ...expected],
      ["sync", threadId, "--json", ...expected],
      ["sync", threadId, "--expect-commit", "a".repeat(64), "--json"],
    ]) {
      const res = await f.post(
        { ...f.body, argv },
        argv[0] === "pull" ? f.gate : f.headers,
      );

      expect(res.status, await res.text()).toBe(200);
      expect(dispatch).toHaveBeenLastCalledWith(
        plugin,
        argv,
        expect.objectContaining({
          threadId,
          projectId: f.body.projectId,
          callerSurface: "agent",
          experimental_copyHandoff: expect.any(Object),
        }),
        threadId,
      );
    }
  });
});

it("refuses stale copies, inactive or unattended callers and changed sources", async () => {
  await withTestHarness(async (h) => {
    const f = fixture(h);

    const dispatch = vi
      .spyOn(h.pluginService, "runCliCommand")
      .mockResolvedValue({ exitCode: 0, stdout: "", stderr: "" });

    f.grant();

    for (const delta of [
      { threadId: "other" },
      { sourceHostId: "other" },
      { targetHostId: "other" },
      { sourcePath: "/other" },
      { branch: "other" },
      { path: "/other" },
      { baseCommit: "other" },
      { removalConfirmedAt: 0 },
    ]) {
      f.save({ ...f.record, ...delta });
      expect((await f.post()).status).toBe(403);
    }

    f.save(f.record);

    const unbind = bindAgentAutomations(h.db, () => ({
      active: () => "unavailable",
      list: () => [],
    }));

    expect((await f.post()).status).toBe(403);
    unbind();
    h.db
      .update(threads)
      .set({ status: "idle" })
      .where(eq(threads.id, f.body.threadId))
      .run();
    expect((await f.post()).status).toBe(403);
    h.db
      .update(threads)
      .set({ status: "active" })
      .where(eq(threads.id, f.body.threadId))
      .run();
    h.db
      .update(environments)
      .set({ path: "/replaced" })
      .where(eq(environments.id, f.env.id))
      .run();
    expect((await f.post()).status).toBe(403);
    h.db
      .update(environments)
      .set({ path: f.env.path, resource: { kind: "agent-workspace" } })
      .where(eq(environments.id, f.env.id))
      .run();
    expect((await f.post()).status).toBe(403);
    expect(dispatch).not.toHaveBeenCalled();
  });
});

it("revalidates after preparation and binds a single origin terminal to the requesting chat and grant", async () => {
  await withTestHarness(async (h) => {
    const f = fixture(h);
    f.grant();

    const dispatch = vi
      .spyOn(h.pluginService, "runCliCommand")
      .mockResolvedValue({ exitCode: 0, stdout: "", stderr: "" });

    const call = async () => {
      expect((await f.post()).status).toBe(200);

      return dispatch.mock.calls.at(-1)![2].experimental_copyHandoff!;
    };

    const start = { mode: "command" as const, command: "git status" };

    const prepared = {
      ...f.record,
      originCheckout: "/origin/isolated",
      originBase: "a".repeat(40),
    };

    const stale = await call();
    await expect(stale.launch(prepared, start)).rejects.toThrow();
    f.save(prepared);
    f.revoke();
    f.grant();
    await expect(stale.launch(prepared, start)).rejects.toThrow();
    const current = await call();
    await expect(
      current.launch({ ...prepared, originCheckout: "/other" }, start),
    ).rejects.toThrow();
    const creating = current.launch(prepared, start);
    const open = await waitForDaemonMessage(f.socket);

    if (open.type !== "terminal.open") throw new Error(open.type);
    acknowledgeTerminalOpen(
      { ...f.origin, socket: f.socket, harness: h },
      open,
      prepared.originCheckout,
    );
    const result = await creating;
    expect(result.id).toBe(open.terminalId);
    expect(
      getTerminalSession(h.db, { kind: "terminal", terminalId: result.id }),
    ).toMatchObject({
      threadId: f.body.threadId,
      hostId: f.origin.host.id,
      initialCwd: prepared.originCheckout,
      singleCommand: true,
    });
    await expect(current.launch(prepared, start)).rejects.toThrow();

    const read = () =>
      h.rawApp.request("/api/v1/terminals/" + result.id, {
        headers: f.headers,
      });

    expect((await read()).status).toBe(200);
    f.revoke();
    expect(() => current.assertAllowed(prepared)).toThrow();
    expect((await read()).status).toBe(403);
  });
});

it("runs through the installed built-in plugin and the origin terminal without giving the worker plugin access", async () => {
  const h = await startTestServer();

  try {
    h.pluginService.bindSdk({ baseUrl: h.baseUrl });

    const loaded = await h.pluginService.install("builtin:" + plugin, {
      kind: "root",
    });

    expect(loaded.status, loaded.statusDetail ?? "").toBe("running");
    const f = fixture(h);
    const { threadId } = f.body;
    f.grant();

    const pull = await f.post({ ...f.body, argv: ["pull", threadId] });
    expect(await pull.json()).toMatchObject({
      exitCode: 0,
      stdout: "Nothing new to bring back.",
    });
    const cwd = "/origin/isolated";

    const capabilities = {
      version: 2,
      platform: "darwin",
      setupShell: "/bin/bash",
      xcode: false,
      iosSimulator: false,
    };

    for (const { host, session } of [f.origin, f.worker]) {
      registerHostRpcResponder(h, {
        hostId: host.id,
        sessionId: session.id,
        handle({ command }) {
          if (command.type !== "plugin.host.call")
            throw new Error(command.type);

          const ok = (output: import("@omnyo/domain").JsonValue) => ({
            ok: true as const,
            result: { output },
          });

          if (command.method === "capabilities") return ok(capabilities);

          if (command.method === "deleteRelay") return ok({ ok: true });

          if (host.id === f.origin.host.id) {
            if (command.method === "listSideRefs") return ok({ shas: [] });

            if (command.method === "applyCopyBack")
              return ok({ sideRefs: [], branchUpdated: true });

            if (command.method === "prepareOriginCheckout")
              return ok({ path: cwd, kept: null });
          } else if (command.method === "prepareCopyBack") {
            return ok({
              size: 0,
              sha256: "b".repeat(64),
              unsaved: null,
              refs: [{ name: "HEAD", sha: f.record.baseCommit }],
            });
          }

          throw new Error(command.method);
        },
      });
    }

    const terminals = h.deps.terminalSessions;
    const create = terminals.createTerminal.bind(terminals);

    const launch = vi
      .spyOn(terminals, "createTerminal")
      .mockImplementationOnce(async (args) => {
        h.hub.registerDaemon(f.origin.session.id, f.origin.host.id, f.socket);
        const creating = create(args);
        const open = await waitForDaemonMessage(f.socket);

        if (open.type !== "terminal.open") throw new Error(open.type);
        acknowledgeTerminalOpen(
          { ...f.origin, socket: f.socket, harness: h },
          open,
          cwd,
        );

        return creating;
      });

    const run = await f.post({
      ...f.body,
      argv: ["run", threadId, "--detach", "--json", "--", "git", "status"],
    });

    const result = await run.json();
    expect(result).toMatchObject({ exitCode: 0 });
    expect(launch).toHaveBeenCalledWith(
      expect.objectContaining({
        remoteCommandThreadId: threadId,
        payload: expect.objectContaining({
          target: { kind: "host_path", hostId: f.origin.host.id, cwd },
          start: {
            mode: "command",
            command: expect.stringContaining("git status"),
          },
        }),
      }),
    );
    const { terminalId } = JSON.parse(result.stdout);
    expect(
      (
        await h.rawApp.request("/api/v1/terminals/" + terminalId, {
          headers: f.headers,
        })
      ).status,
    ).toBe(200);
  } finally {
    await h.pluginService.stop();
    await h.close();
  }
}, 30_000);

it("honors a chat-only command grant and stops a queued step when its overflow route is revoked", async () => {
  await withTestHarness(async (h) => {
    const f = fixture(h);
    const { sourceHostId, sourcePath, targetHostId } = f.record;
    const owner = LOCAL_OWNER_USER_ID;
    const state = () => machineAccessState(h.deps, owner, false);

    const request = f.post(
      {
        cols: 100,
        rows: 30,
        start: { mode: "command", command: "pwd" },
        target: { kind: "host_path", hostId: sourceHostId, cwd: sourcePath },
      },
      { ...f.headers, [MACHINE_ACCESS_REQUEST_HEADER]: "1" },
      "/api/v1/terminals",
    );

    await vi.waitFor(() => expect(state().requests).toHaveLength(1));
    decideMachineAccess(h.deps, owner, state().requests[0]!.id, "chat");
    const open = await waitForDaemonMessage(f.socket);

    if (open.type !== "terminal.open") throw new Error(open.type);
    acknowledgeTerminalOpen(
      { ...f.origin, socket: f.socket, harness: h },
      open,
      sourcePath,
    );
    expect((await request).status).toBe(201);
    expect(state().grants).toMatchObject([
      { scope: "chat", threadId: f.body.threadId, capability: "command" },
    ]);
    expect(state().automatic).toEqual([]);

    const previous = pluginHookProvider();

    const registry: { [K in PluginHookName]: PluginHookRegistration<K>[] } = {
      "message.dispatch": [
        {
          pluginId: "concurrency-limit",
          handler: () => ({ action: "proceed" }),
        },
      ],
    };

    setPluginHookProvider({
      listHooks: (hook) => registry[hook],
      invokeHook: (_pluginId, _label, run) => invokePluginInline(run),
      decisionTimeoutMs: 1000,
    });

    try {
      const setRoute = (enabled: boolean) =>
        setPluginKvValue(
          h.db,
          "concurrency-limit",
          "configuration",
          JSON.stringify({
            overflow: {
              enabled,
              hosts: [],
              origins: [
                {
                  hostId: sourceHostId,
                  enabled: true,
                  destinationHostIds: [targetHostId],
                  includeLocalEdits: false,
                },
              ],
            },
          }),
        );

      h.db
        .update(environments)
        .set({
          environmentProviderSelection: {
            machine: { type: "existing", hostId: targetHostId },
            inputs: { sourceHostId, sourcePath, includeLocalEdits: false },
          },
        })
        .where(eq(environments.id, f.env.id))
        .run();
      setRoute(true);

      const dispatch = vi
        .spyOn(h.pluginService, "runCliCommand")
        .mockResolvedValue({ exitCode: 0, stdout: "", stderr: "" });

      expect((await f.post()).status).toBe(200);
      const handoff = dispatch.mock.calls[0]![2].experimental_copyHandoff!;
      handoff.assertAllowed(f.record);
      setRoute(false);
      expect(() => handoff.assertAllowed(f.record)).toThrow(
        /overflow permission changed/u,
      );
      expect((await f.post()).status).toBe(409);
      expect(dispatch).toHaveBeenCalledTimes(1);
    } finally {
      setPluginHookProvider(previous);
    }
  });
});

it("inherits origin command handoff on verified overflowed temporary copies and revokes immediately when the route closes", async () => {
  await withTestHarness(async (h) => {
    const f = fixture(h);
    const { sourceHostId, sourcePath, targetHostId } = f.record;
    const owner = LOCAL_OWNER_USER_ID;

    const previous = pluginHookProvider();

    const registry: { [K in PluginHookName]: PluginHookRegistration<K>[] } = {
      "message.dispatch": [
        {
          pluginId: "concurrency-limit",
          handler: () => ({ action: "proceed" }),
        },
      ],
    };

    setPluginHookProvider({
      listHooks: (hook) => registry[hook],
      invokeHook: (_pluginId, _label, run) => invokePluginInline(run),
      decisionTimeoutMs: 1000,
    });

    const setRoute = (enabled: boolean) =>
      setPluginKvValue(
        h.db,
        "concurrency-limit",
        "configuration",
        JSON.stringify({
          overflow: {
            enabled,
            hosts: [],
            origins: [
              {
                hostId: sourceHostId,
                enabled: true,
                destinationHostIds: [targetHostId],
                includeLocalEdits: false,
              },
            ],
          },
        }),
      );

    try {
      h.db
        .update(environments)
        .set({
          environmentProviderSelection: {
            machine: { type: "existing", hostId: targetHostId },
            inputs: { sourceHostId, sourcePath, includeLocalEdits: false },
          },
        })
        .where(eq(environments.id, f.env.id))
        .run();
      setRoute(true);

      expect(machineAccessState(h.deps, owner, false).grants).toEqual([]);
      expect(machineAccessState(h.deps, owner, false).automatic).toEqual([]);

      const dispatch = vi
        .spyOn(h.pluginService, "runCliCommand")
        .mockResolvedValue({ exitCode: 0, stdout: "ok", stderr: "" });

      for (const argv of [
        ["sync", f.body.threadId],
        ["pull", f.body.threadId, "--json"],
        f.body.argv,
      ]) {
        const res = await f.post({ ...f.body, argv });
        expect(res.status, await res.text()).toBe(200);
      }

      const handoff = dispatch.mock.calls.at(-1)![2].experimental_copyHandoff!;

      const prepared = {
        ...f.record,
        originCheckout: "/origin/isolated",
        originBase: "a".repeat(40),
      };

      f.save(prepared);

      const creating = handoff.launch(prepared, {
        mode: "command",
        command: "git status",
      });

      const open = await waitForDaemonMessage(f.socket);

      if (open.type !== "terminal.open") throw new Error(open.type);
      acknowledgeTerminalOpen(
        { ...f.origin, socket: f.socket, harness: h },
        open,
        prepared.originCheckout,
      );
      const launched = await creating;

      const creatingUnrelated = h.deps.terminalSessions.createTerminal({
        ownerUserId: owner,
        payload: {
          cols: 80,
          rows: 24,
          target: {
            kind: "host_path",
            hostId: sourceHostId,
            cwd: "/origin/other",
          },
          start: { mode: "command", command: "pwd" },
        },
        remoteCommandThreadId: f.body.threadId,
      });

      const openUnrelated = await waitForDaemonMessage(f.socket, 1);

      if (openUnrelated.type !== "terminal.open")
        throw new Error(openUnrelated.type);
      acknowledgeTerminalOpen(
        { ...f.origin, socket: f.socket, harness: h },
        openUnrelated,
        "/origin/other",
      );
      const unrelated = await creatingUnrelated;

      const readLaunched = () =>
        h.rawApp.request("/api/v1/terminals/" + launched.id, {
          headers: f.headers,
        });

      const readUnrelated = () =>
        h.rawApp.request("/api/v1/terminals/" + unrelated.id, {
          headers: f.headers,
        });

      expect((await readLaunched()).status).toBe(200);
      expect((await readUnrelated()).status).toBe(403);
      expect(machineAccessState(h.deps, owner, false).grants).toEqual([]);

      setRoute(false);
      expect(() => handoff.assertAllowed(prepared)).toThrow(
        /overflow permission changed/u,
      );
      expect((await f.post()).status).toBe(409);
      expect((await readLaunched()).status).toBe(403);

      setRoute(true);
      h.db
        .update(hosts)
        .set({ maxPermissionMode: "accept-edits" })
        .where(eq(hosts.id, sourceHostId))
        .run();
      expect((await f.post()).status).toBe(403);
      h.db
        .update(hosts)
        .set({ maxPermissionMode: "full" })
        .where(eq(hosts.id, sourceHostId))
        .run();

      const unbind = bindAgentAutomations(h.db, () => ({
        active: () => ({
          automationId: "auto_1",
          projectId: f.body.projectId,
          name: "Auto",
          runId: "run_1",
          requestId: "req_1",
          fingerprint: "fp_1",
        }),
        list: () => [],
      }));

      try {
        expect((await f.post()).status).toBe(403);
      } finally {
        unbind();
      }
    } finally {
      setPluginHookProvider(previous);
    }
  });
});

it("authorizes return handoff on active temporary copies without a standing command grant and validates flags", async () => {
  await withTestHarness(async (h) => {
    const f = fixture(h);
    const { threadId } = f.body;

    const dispatch = vi
      .spyOn(h.pluginService, "runCliCommand")
      .mockResolvedValue({ exitCode: 0, stdout: "ok", stderr: "" });

    for (const argv of [
      ["return", "other"],
      ["return", threadId, "--unknown"],
      ["return", threadId, "--continue"],
      ["return", threadId, "--continue", "   "],
      ["return", threadId, "--continue="],
      ["return", threadId, "--continue", "a", "--continue", "b"],
    ]) {
      expect((await f.post({ ...f.body, argv })).status).toBe(403);
    }

    const unbind = bindAgentAutomations(h.db, () => ({
      active: () => ({
        automationId: "auto_1",
        projectId: f.body.projectId,
        name: "Auto",
        runId: "run_1",
        requestId: "req_1",
        fingerprint: "fp_1",
      }),
      list: () => [],
    }));

    try {
      expect(
        (await f.post({ ...f.body, argv: ["return", threadId] })).status,
      ).toBe(403);
    } finally {
      unbind();
    }

    h.db
      .update(threads)
      .set({ status: "idle" })
      .where(eq(threads.id, threadId))
      .run();
    expect(
      (await f.post({ ...f.body, argv: ["return", threadId] })).status,
    ).toBe(403);
    h.db
      .update(threads)
      .set({ status: "active" })
      .where(eq(threads.id, threadId))
      .run();

    expect(dispatch).not.toHaveBeenCalled();

    for (const argv of [
      ["return", threadId],
      ["return", threadId, "--json", "--continue", "Run checks on origin"],
      ["return", threadId, "--continue=Finish on origin"],
    ]) {
      const res = await f.post({ ...f.body, argv });
      expect(res.status, await res.text()).toBe(200);
      expect(dispatch).toHaveBeenLastCalledWith(
        plugin,
        argv,
        expect.objectContaining({
          threadId,
          projectId: f.body.projectId,
          experimental_returnTemporaryCopy: expect.any(Function),
        }),
        threadId,
      );
    }
  });
});
