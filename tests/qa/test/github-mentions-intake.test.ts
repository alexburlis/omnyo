import { afterEach, expect, it, vi } from "vitest";
import { createFakePluginHost } from "../../../standalone-plugins/workspace-github/testing/plugin-host.js";
import {
  GitHubMentions,
  mentionMigrations,
  type MentionBinding,
  type MentionAuthority,
} from "../../../standalone-plugins/workspace-github/mentions.js";
import { connectorFixture } from "../../../plugins/automations/src/bot-connector-fixture.js";
import { createGitHubMentionReceiver } from "../../../plugins/automations/src/github-mentions-intake.js";

const hosts: ReturnType<typeof createFakePluginHost>[] = [];

afterEach(async () => {
  for (const host of hosts.splice(0)) await host.harness.dispose();
});

function fixture() {
  const peer = createFakePluginHost({ pluginId: "automations" });
  const plugin = createFakePluginHost({ pluginId: "workspace-github" });
  hosts.push(peer, plugin);
  const source = plugin.api.storage.database();
  plugin.api.storage.migrate(source, mentionMigrations);
  const db = peer.api.storage.database();
  const f = connectorFixture();
  peer.api.storage.migrate(db, [f.connectorMigration]);
  const revision = "2026-01-02T03:04:05Z";

  const binding: MentionBinding = {
    workspaceId: "workspace",
    principal: "owner",
    audience: "private",
    connectionId: "connection",
    bindingRevision: "b1",
    accountRevision: "c1",
    profileId: "reviewer",
    handle: "reviewer",
    roleRevision: "1",
    projectId: "web",
    assignmentId: "assignment",
    generation: 1,
    repository: "org/project",
    repositoryId: 901,
    objectId: "PR1",
    kind: "pr",
    number: 5,
    authorIds: ["mia"],
    identity: { mode: "app", appId: "7", installationId: 501 },
  };

  f.event.connector = "github";
  f.route.accountId = "app:7";
  f.route.intake.operation = "github.events.receive";
  f.route.intake.resourceId = "github:901:org/project#5";
  Object.assign(f.current, {
    workspaceId: "901",
    installationId: "app:7:501",
    objectRevision: revision,
    destination: null,
  });
  f.access.verifiedInstallation = (event) =>
    event.installationId === f.current.installationId &&
    event.workspaceId === f.current.workspaceId
      ? { selection: "unique", routes: [f.route] }
      : null;
  f.access.resolve = (event) => [
    { ...f.current, conversation: event.conversation },
  ];

  const registration = {
    registrationId: "github-a",
    artifact: "artifact",
    version: "1.0.0",
    bindings: [structuredClone(binding)],
  };

  const readPrivate = vi.fn(
    async (_request: string, _receipt: string) => "Private response",
  );

  const create = () =>
    createGitHubMentionReceiver(
      db,
      { access: f.access, active: () => registration, readPrivate },
      () => 100,
    );

  const authority: MentionAuthority = {
    resolve: async () => [binding],
    receive: create(),
    reconcileCheck: vi.fn(),
  };

  const comment = {
    id: "C1",
    body: "@reviewer what failed?",
    author: { __typename: "User", id: "mia", login: "mia" },
    updatedAt: revision,
    url: "https://github.com/org/project/pull/5#issuecomment-21",
    isMinimized: false,
  };

  const pageInfo = { hasNextPage: false, endCursor: null };

  const item = {
    id: "PR1",
    number: 5,
    comments: { nodes: [comment], pageInfo },
    reviews: { nodes: [], pageInfo },
    reviewThreads: { nodes: [], pageInfo },
  };

  function open() {
    return new GitHubMentions(source, authority, {
      app: async () => ({
        data: {
          repository: { databaseId: 901, nameWithOwner: "org/project", item },
        },
      }),
      personal: async () => {
        throw new Error("No personal route");
      },
      events: async () => ({
        streamId: "7:501:" + "a".repeat(32),
        scopeId: "b".repeat(64),
        nextCursor: 1,
        highWater: 1,
        verifiedUntil: Date.now() + 60000,
        reconcileRequired: true,
        events: [
          {
            sequence: 1,
            event: "issue_comment",
            repository: "org/project",
            number: 5,
          },
        ],
      }),
    });
  }

  return {
    f,
    readPrivate,
    db,
    authority,
    binding,
    create,
    registration,
    open,
    comment,
  };
}

it("replays a lost acknowledgement through one private admission and no connector outbox", async () => {
  const { f, authority, open, binding, readPrivate, db, create, comment } =
    fixture();

  readPrivate.mockRejectedValueOnce(new Error("Lost response"));
  const mentions = open();
  await mentions.sync("relay");
  expect(mentions.views(binding)).toEqual([]);
  expect(f.starts).toHaveLength(1);
  authority.receive = create();
  const restarted = open();
  await Promise.all([restarted.sync("refresh"), restarted.sync("relay")]);
  expect(f.starts).toHaveLength(1);
  expect(readPrivate).toHaveBeenCalledTimes(2);
  expect(readPrivate.mock.calls[0]?.slice(0, 2)).toEqual(
    readPrivate.mock.calls[1]?.slice(0, 2),
  );
  expect(restarted.views(binding)).toMatchObject([
    { body: "Private response", version: 0 },
  ]);
  expect(
    db.prepare("SELECT COUNT(*) AS n FROM bot_connector_events").get(),
  ).toEqual({ n: 1 });
  expect(
    db
      .prepare(
        "SELECT COUNT(*) AS n FROM bot_connector_requests WHERE phase='admitted'",
      )
      .get(),
  ).toEqual({ n: 1 });
  expect(
    db.prepare("SELECT COUNT(*) AS n FROM bot_connector_outbox").get(),
  ).toEqual({ n: 0 });
  expect(
    db.prepare("SELECT source FROM bot_connector_events").get(),
  ).not.toEqual(
    expect.objectContaining({ source: expect.stringContaining(comment.body) }),
  );
  comment.body = "No request";
  await restarted.sync("refresh");
  expect(restarted.views(binding)).toEqual([]);
  expect(f.calls).toEqual([]);
  expect(authority.reconcileCheck).not.toHaveBeenCalled();
});

it.each([
  "revoked",
  "registration",
  "workspace",
  "account",
  "installation",
  "actor",
  "generation",
] as const)("holds %s before reserving", async (reason) => {
  const { f, registration, open, binding, readPrivate } = fixture();

  switch (reason) {
    case "revoked":
      f.revoked.add("read");
      break;
    case "registration":
      registration.registrationId = "github-b";
      break;
    case "workspace":
      f.route.workspaceId = "other";
      break;
    case "account":
      f.route.accountId = "8";
      break;
    case "installation":
      f.current.installationId = "app:7:502";
      break;
    case "actor":
      f.current.actors = ["other"];
      break;
    case "generation":
      f.route.generation++;
      break;
  }

  const plugin = open();
  await plugin.sync("refresh");
  expect(plugin.views(binding)).toEqual([]);
  expect(f.starts).toEqual([]);
  expect(readPrivate).not.toHaveBeenCalled();
  expect(f.calls).toEqual([]);
});

it("rechecks revocation while the protected response is pending", async () => {
  const { f, open, binding, readPrivate } = fixture();
  readPrivate.mockImplementationOnce(async () => {
    f.revoked.add("read");

    return "No longer visible";
  });
  const plugin = open();
  await plugin.sync("refresh");
  expect(plugin.views(binding)).toEqual([]);
  expect(f.starts).toHaveLength(1);
  await plugin.sync("relay");
  expect(plugin.views(binding)).toEqual([]);
  expect(readPrivate).toHaveBeenCalledOnce();
  expect(f.calls).toEqual([]);
});
