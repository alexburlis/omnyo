import { randomUUID } from "node:crypto";
import { createConnection, migrate, noopNotifier, upsertHost } from "@omnyo/db";
import { it, expect } from "vitest";
import { poolTrafficContext } from "../../src/services/plugins/pool-traffic.js";
import { NotificationHub } from "../../src/ws/hub.js";
import {
  seedProjectWithSource,
  seedEnvironment,
  seedThread,
  seedThreadIdentity,
} from "../helpers/seed.js";

it("attributes only unambiguous owner chats on the requesting machine", () => {
  const db = createConnection(":memory:");
  migrate(db);
  const deps = { db, hub: new NotificationHub() };
  const hostId = upsertHost(db, noopNotifier, { name: "worker" }).id;
  const projectId = seedProjectWithSource(deps, { hostId }).project.id;
  const environmentId = seedEnvironment(deps, { hostId, projectId }).id;
  const providerThreadId = randomUUID();

  const seed = () => {
    const threadId = seedThread(deps, { projectId, environmentId }).id;
    seedThreadIdentity(deps, { threadId, environmentId, providerThreadId });

    return threadId;
  };

  const lookup = poolTrafficContext(db, true).lookup;
  const first = seed();
  expect(lookup(hostId, providerThreadId)).toBe(first);
  expect(lookup("other", providerThreadId)).toBeNull();
  expect(lookup(hostId, "not-a-session")).toBeNull();
  seed();
  expect(lookup(hostId, providerThreadId)).toBeNull();
});
