import { eq } from "drizzle-orm";
import { expect, it, onTestFinished } from "vitest";
import { createEnvironment } from "../../src/data/environments.js";
import { insertEvents } from "../../src/data/events.js";
import { recordPluginThreadWorkspaceRelease } from "../../src/data/plugin-thread-workspace-releases.js";
import {
  createThread,
  getThread,
  listThreadsWithPendingInteractionState,
} from "../../src/data/threads.js";
import { noopNotifier } from "../../src/notifier.js";
import { threads } from "../../src/schema.js";
import {
  createDbHostAndProject,
  makeEventInput,
} from "../helpers/event-fixtures.js";

function setup() {
  const { db, project, host } = createDbHostAndProject();
  onTestFinished(() => {
    db.$client.close();
  });

  const environment = createEnvironment(db, noopNotifier, {
    projectId: project.id,
    hostId: host.id,
    path: "/tmp/shared-workspace",
    providerOwnsPath: true,
    status: "ready",
  });

  const judge = createThread(db, noopNotifier, {
    projectId: project.id,
    environmentId: environment.id,
    providerId: "codex",
    status: "idle",
    visibility: "hidden",
    originPluginId: "pursue",
  });

  insertEvents(db, noopNotifier, [
    makeEventInput(judge.id, 1, "client/turn/requested"),
  ]);
  expect(
    db.transaction((tx) =>
      recordPluginThreadWorkspaceRelease(tx, {
        threadId: judge.id,
        environmentId: environment.id,
        pluginId: "pursue",
        turnRequestSequence: 1,
      }),
    ),
  ).toBe("released");

  return { db, project, environment, judge };
}

it("omits released judges only from the opt-in workspace lease list", () => {
  const { db, judge } = setup();

  const list = (workspaceLeaseOnly?: boolean) =>
    listThreadsWithPendingInteractionState(db, {
      archived: false,
      includeHidden: true,
      workspaceLeaseOnly,
    }).map(({ id }) => id);

  expect(list()).toEqual([judge.id]);
  expect(list(true)).toEqual([]);
  expect(list(false)).toEqual([judge.id]);
  expect(getThread(db, judge.id)).toMatchObject({
    id: judge.id,
    visibility: "hidden",
  });
});

it("retains a shared workspace owner and invalidates the filter when the judge resumes", () => {
  const { db, project, environment, judge } = setup();

  const worker = createThread(db, noopNotifier, {
    projectId: project.id,
    environmentId: environment.id,
    providerId: "codex",
    status: "idle",
  });

  const list = () =>
    listThreadsWithPendingInteractionState(db, {
      archived: false,
      includeHidden: true,
      workspaceLeaseOnly: true,
    })
      .map(({ id }) => id)
      .sort();

  expect(list()).toEqual([worker.id]);
  insertEvents(db, noopNotifier, [
    makeEventInput(judge.id, 2, "client/turn/requested"),
  ]);
  expect(list()).toEqual([worker.id, judge.id].sort());
});

it("keeps pinned or shelved active judges in the lease list", () => {
  const { db, judge } = setup();

  for (const field of ["pinnedAt", "shelvedAt"] as const) {
    db.update(threads)
      .set({ [field]: 1 })
      .where(eq(threads.id, judge.id))
      .run();
    expect(
      listThreadsWithPendingInteractionState(db, {
        archived: false,
        includeHidden: true,
        workspaceLeaseOnly: true,
      }).map(({ id }) => id),
    ).toEqual([judge.id]);
    db.update(threads)
      .set({ [field]: null })
      .where(eq(threads.id, judge.id))
      .run();
  }
});
