import {
  getThreadExecutionOverride,
  threads,
  listEvents,
  listThreadsWithPendingInteractionState,
  replaceStoredProviderModelCatalog,
} from "@omnyo/db";
import { eq } from "drizzle-orm";
import { threadSchema, turnScope } from "@omnyo/domain";
import { describe, expect, it } from "vitest";
import { assertOrdinaryThread } from "../../src/services/threads/bot-guard.js";
import { createThreadFromRequest } from "../../src/services/threads/thread-create.js";
import { assertModelAllowedForProvider } from "../../src/services/threads/thread-execution-override.js";
import { sendThreadMessage } from "../../src/services/threads/thread-send.js";
import { availableModelFixture } from "../helpers/available-models.js";
import {
  listQueuedThreadCommands,
  waitForQueuedCommand,
} from "../helpers/commands.js";
import { readJson } from "../helpers/json.js";
import { textInput } from "../helpers/prompt-input.js";
import {
  seedEnvironment,
  seedHostSession,
  seedProjectWithSource,
  seedThread,
  seedThreadRuntimeState,
  seedTurnStarted,
  seedStoredEvent,
} from "../helpers/seed.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";

const providerId = "claude-code";

const otherProvider = "acp-antigravity";

const foreign = "other-provider-only";

const listed = "claude-catalog-test";

const offline = "custom-offline-claude-model";

function workspace(harness: TestAppHarness) {
  const { host } = seedHostSession(harness.deps);
  const { project } = seedProjectWithSource(harness.deps, { hostId: host.id });

  const environment = seedEnvironment(harness.deps, {
    hostId: host.id,
    projectId: project.id,
  });

  function catalog(
    provider: string,
    models: string[],
    {
      selected = [],
      alias,
      scopeKey = "",
    }: { selected?: string[]; alias?: string; scopeKey?: string } = {},
  ) {
    replaceStoredProviderModelCatalog(harness.db, {
      row: {
        hostId: host.id,
        providerId: provider,
        scopeKey,
        fingerprint: "test-" + provider,
        modelsJson: JSON.stringify(
          models.map((model) => ({
            ...availableModelFixture({ model }),
            id: alias ?? model,
          })),
        ),
        selectedOnlyModelsJson: JSON.stringify(
          selected.map((model) => availableModelFixture({ model })),
        ),
        fetchedAt: Date.now(),
      },
      pruneWorkspaceRowsFetchedBefore: null,
    });
  }

  function idleThread(resume = true) {
    const thread = seedThread(harness.deps, {
      projectId: project.id,
      environmentId: environment.id,
      providerId,
      status: "idle",
    });

    if (!resume) return thread;

    const identity = {
      environmentId: environment.id,
      providerThreadId: "provider-" + thread.id,
      threadId: thread.id,
    };

    seedThreadRuntimeState(harness.deps, {
      ...identity,
      model: "claude-opus-4-8",
    });

    const turnId = "prior-" + thread.id;
    seedTurnStarted(harness.deps, { ...identity, turnId });
    seedStoredEvent(harness.deps, {
      ...identity,
      data: { status: "completed" },
      scope: turnScope(turnId),
      sequence: 4,
      type: "turn/completed",
    });

    return thread;
  }

  const create = (model: string) => ({
    origin: "app" as const,
    projectId: project.id,
    providerId,
    model,
    input: textInput("Start with this model"),
    environment: { type: "reuse" as const, environmentId: environment.id },
  });

  const post = (path: string, payload: unknown) =>
    harness.app.request("/api/v1/threads" + path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });

  return { host, project, environment, catalog, idleThread, create, post };
}

describe("thread model validation", () => {
  it("rejects ordinary overrides before a protected continuation", () =>
    withTestHarness(async (harness) => {
      const { catalog, idleThread, post } = workspace(harness);
      catalog(providerId, [listed]);
      catalog(otherProvider, [foreign]);
      const thread = idleThread();
      harness.db
        .update(threads)
        .set({ protectionDigest: "protected" })
        .where(eq(threads.id, thread.id))
        .run();
      const before = getThreadExecutionOverride(harness.db, thread.id);

      const response = await post("/" + thread.id + "/send", {
        model: foreign,
        input: textInput("resume"),
        mode: "auto",
      });

      expect(response.status).toBe(404);
      expect(await response.text()).not.toContain(thread.id);
      expect(() => assertOrdinaryThread(harness.db, thread.id)).toThrow(
        expect.objectContaining({
          status: 409,
          body: expect.objectContaining({ code: "bot_policy_hold" }),
        }),
      );
      expect(getThreadExecutionOverride(harness.db, thread.id)).toEqual(before);
      expect(
        listQueuedThreadCommands(harness, "turn.submit", thread.id),
      ).toEqual([]);
    }));

  const rejection = {
    code: "invalid_request",
    message: expect.stringContaining(
      'Model "' + foreign + '" is not available in ' + providerId,
    ),
  };

  it.each([true, false])(
    "rejects foreign models before creating a thread (target catalog loaded %s)",
    async (loaded) => {
      await withTestHarness(async (harness) => {
        const { catalog, create, project, post } = workspace(harness);

        if (loaded) catalog(providerId, [listed]);
        catalog(otherProvider, [foreign]);

        const request = create(foreign);
        const response = await post("", request);
        expect(response.status).toBe(400);
        expect(await readJson(response)).toMatchObject(rejection);
        await expect(
          createThreadFromRequest(harness.deps, {
            ...request,
            startedOnBehalfOf: null,
          }),
        ).rejects.toMatchObject({ status: 400, body: rejection });
        expect(
          listThreadsWithPendingInteractionState(harness.db, {
            projectId: project.id,
          }),
        ).toHaveLength(0);
      });
    },
  );

  it.each([
    { loaded: true, resume: false },
    { loaded: false, resume: false },
    { loaded: true, resume: true },
    { loaded: false, resume: true },
  ])(
    "rejects direct sends and client preferences before writes (catalog loaded $loaded, resume $resume)",
    async ({ loaded, resume }) => {
      await withTestHarness(async (harness) => {
        const { environment, catalog, idleThread, post } = workspace(harness);
        const thread = idleThread(resume);

        if (loaded) catalog(providerId, [listed]);
        catalog(otherProvider, [foreign]);

        const overrides = () =>
          getThreadExecutionOverride(harness.db, thread.id);

        const requests = () =>
          listEvents(harness.db, { threadId: thread.id }).filter(
            (event) => event.type === "client/turn/requested",
          );

        const before = requests();
        const initial = overrides();
        expect(initial).toEqual({
          modelOverride: null,
          reasoningLevelOverride: null,
        });

        const payload = {
          input: textInput("Send with a different provider's model"),
          mode: "auto" as const,
          model: foreign,
        };

        await expect(
          sendThreadMessage(harness.deps, {
            environment,
            payload,
            thread,
            trigger: "user",
          }),
        ).rejects.toMatchObject({ status: 400, body: rejection });

        const response = await post("/" + thread.id + "/send", {
          ...payload,
          executionInputSources: { model: "client-preference" },
        });

        expect(response.status).toBe(400);
        expect(await readJson(response)).toMatchObject(rejection);
        expect(overrides()).toEqual(initial);
        expect(requests()).toEqual(before);
        expect(
          listQueuedThreadCommands(harness, "thread.start", thread.id),
        ).toEqual([]);
        expect(
          listQueuedThreadCommands(harness, "turn.submit", thread.id),
        ).toEqual([]);
      });
    },
  );

  it.each([
    { model: listed, models: [listed] },
    { model: offline, models: [] },
    { model: offline, models: [listed] },
  ])(
    "passes $model through creation and sending with catalog $models",
    async ({ model, models }) => {
      await withTestHarness(async (harness) => {
        const { catalog, create, environment, idleThread, post } =
          workspace(harness);

        catalog(providerId, models);
        catalog(otherProvider, [foreign]);
        const response = await post("", create(model));
        expect(response.status).toBe(201);
        const created = threadSchema.parse(await readJson(response));

        const queued = await waitForQueuedCommand(
          harness,
          ({ command }) =>
            command.type === "thread.start" && command.threadId === created.id,
        );

        expect(queued.command).toMatchObject({
          providerId,
          options: { model },
        });
        const thread = idleThread();
        await sendThreadMessage(harness.deps, {
          environment,
          thread,
          trigger: "user",
          payload: {
            mode: "auto",
            input: textInput("Use the requested model"),
            model,
          },
        });

        const sent = await waitForQueuedCommand(
          harness,
          ({ command }) =>
            "threadId" in command && command.threadId === thread.id,
        );

        expect(sent.command).toMatchObject({
          type: "turn.submit",
          options: { model },
        });
      });
    },
  );

  it("accepts listed models, aliases, selected-only and custom models even when another provider claims them", async () => {
    await withTestHarness(async (harness) => {
      const { host, catalog } = workspace(harness);

      const models = [
        listed,
        "local-alias",
        "previously-selected",
        "local-preview",
      ];

      catalog(otherProvider, [...models, foreign]);
      catalog(providerId, [listed], {
        alias: "local-alias",
        selected: ["previously-selected"],
      });

      const deps = {
        ...harness.deps,
        config: { customModels: [{ providerId, model: "local-preview" }] },
      };

      const check = (model: string) =>
        assertModelAllowedForProvider(deps, {
          hostId: host.id,
          providerId,
          model,
        });

      expect(() => check(foreign)).toThrowError(
        expect.objectContaining({
          status: 400,
          body: expect.objectContaining(rejection),
        }),
      );

      for (const model of models) expect(() => check(model)).not.toThrow();
    });
  });

  it("keeps claims from another actor or host out of the selected provider's validation", async () => {
    await withTestHarness(async (harness) => {
      const { host, catalog } = workspace(harness);
      const sibling = seedHostSession(harness.deps, { id: "sibling-host" });
      catalog(otherProvider, [foreign], { scopeKey: "actor:alice" });

      const check = (hostId: string, ownerUserId: string) =>
        assertModelAllowedForProvider(harness.deps, {
          hostId,
          ownerUserId,
          providerId,
          model: foreign,
        });

      expect(() => check(host.id, "alice")).toThrowError(
        expect.objectContaining({ status: 400 }),
      );
      expect(() => check(host.id, "bob")).not.toThrow();
      expect(() => check(sibling.host.id, "alice")).not.toThrow();
    });
  });
});
