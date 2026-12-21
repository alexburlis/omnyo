import {
  createConnection,
  createEnvironment,
  createProject,
  createThread,
  insertEvents,
  migrate,
  noopNotifier,
  upsertHost,
} from "@omnyo/db";
import { expect, it } from "vitest";
import {
  buildTurnHeaderEvents,
  timelineRequestId,
} from "../../../test/helpers/timeline-scenario.js";
import {
  activeAgentAutomation,
  bindAgentAutomations,
  listAgentAutomations,
} from "./active-agent-automation.js";

function fixture(ownerUserId = "local-owner") {
  const db = createConnection(":memory:");
  migrate(db);
  const host = upsertHost(db, noopNotifier, { name: "Source" });

  const { project } = createProject(db, noopNotifier, {
    name: "Project",
    source: { type: "local_path", hostId: host.id, path: "/project" },
  });

  const environment = createEnvironment(db, noopNotifier, {
    hostId: host.id,
    projectId: project.id,
    providerOwnsPath: false,
    status: "ready",
  });

  const thread = createThread(db, noopNotifier, {
    ownerUserId,
    projectId: project.id,
    environmentId: environment.id,
    providerId: "codex",
    status: "active",
  });

  const definition = {
    automationId: "auto_example",
    projectId: project.id,
    name: "Example",
    fingerprint: "stamp",
  };

  const run = { ...definition, runId: "run", requestId: timelineRequestId(1) };

  const reader = {
    list: () => [
      {
        ...definition,
        source: { type: "thread" as const, threadId: thread.id },
      },
    ],
    active: (id: string) => (id === thread.id ? run : null),
  };

  const headers = buildTurnHeaderEvents({ turn: 1, turnId: "turn" });
  const request = headers[0]!;

  const event = (sequence: number, entry: typeof request) =>
    insertEvents(db, noopNotifier, [
      { ...entry, threadId: thread.id, sequence },
    ]);

  function dispatch() {
    event(1, {
      ...request,
      data: JSON.stringify({
        ...JSON.parse(request.data),
        input: [
          {
            type: "text",
            mentions: [],
            text: "[omnyo automation due:auto_example]",
          },
        ],
      }),
    });
    event(2, headers[1]!);
  }

  return {
    db,
    host,
    definition,
    reader,
    dispatch,
    active: () => activeAgentAutomation({ db }, thread.id),
    accept: () => event(3, headers[2]!),
    steer: () =>
      event(4, buildTurnHeaderEvents({ turn: 2, turnId: "turn" })[0]!),
  };
}

it("resolves the target machine before dispatch and only grants an accepted exact request", ({
  onTestFinished,
}) => {
  const f = fixture();
  onTestFinished(() => {
    f.db.$client.close();
  });
  const dispose = bindAgentAutomations(f.db, () => f.reader);
  expect(listAgentAutomations(f)).toEqual([
    { ...f.definition, sourceHostId: f.host.id },
  ]);
  f.dispatch();
  expect(f.active()).toBe("unavailable");
  f.accept();

  const expected = {
    automationId: "auto_example",
    runId: "run",
    fingerprint: "stamp",
    name: "Example",
  };

  expect(f.active()).toEqual(expected);
  const replace = bindAgentAutomations(f.db, () => f.reader);
  dispose();
  expect(f.active()).toEqual(expected);
  f.steer();
  expect(f.active()).toBe("unavailable");
  replace();
  expect(f.active()).toBe("unavailable");
});

it("refuses a marker without an authenticated reader and a mismatched request", ({
  onTestFinished,
}) => {
  const f = fixture();
  onTestFinished(() => {
    f.db.$client.close();
  });
  expect(f.active()).toBeNull();
  f.dispatch();
  f.accept();
  expect(f.active()).toBe("unavailable");
  bindAgentAutomations(f.db, () => ({
    ...f.reader,
    active(id) {
      const run = f.reader.active(id);

      return run && { ...run, requestId: timelineRequestId(2) };
    },
  }));
  expect(f.active()).toBe("unavailable");
});

it("never lists or authorizes another owner's target", ({ onTestFinished }) => {
  const f = fixture("member");
  onTestFinished(() => {
    f.db.$client.close();
  });
  bindAgentAutomations(f.db, () => f.reader);
  expect(listAgentAutomations(f)).toEqual([]);
  f.dispatch();
  f.accept();
  expect(f.active()).toBe("unavailable");
});
