import {
  createResourceGrant,
  appendStoredThreadEvent,
  listStoredEventRows,
  getPersonalProject,
  projectAttachments,
  getMembershipGeneration,
  revokeResourceGrant,
  acquireProjectAttachmentOwnership,
  createPromptHistoryEntry,
  threads,
} from "@omnyo/db";
import {
  encodeClientTurnRequestIdNumber,
  threadScope,
  turnScope,
  THREAD_CONTEXT_CLEAR_OPERATION,
  type PromptInput,
} from "@omnyo/domain";
import { TUNNEL_PROOF_HEADER } from "@omnyo/tunnel-client";
import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { storeAttachment } from "../../src/services/projects/attachments.js";
import {
  seedEvent,
  seedQueuedMessage,
  seedThread,
  seedThreadFixture,
} from "../helpers/seed.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";

function caller(
  harness: TestAppHarness,
  userId = "reader",
  role: "owner" | "admin" | "member" = "member",
) {
  const headers = {
    "x-omnyo-gate-auth": "session",
    "x-omnyo-gate-user-id": userId,
    "x-omnyo-gate-user-role": role,
    [TUNNEL_PROOF_HEADER]: harness.tunnelProofToken,
  };

  return (path: string, extraHeaders: Record<string, string> = {}) =>
    harness.app.request(`/api/v1/${path}`, {
      headers: { ...headers, ...extraHeaders },
    });
}

function share(
  harness: TestAppHarness,
  userId: string,
  resourceId: string,
  resourceKind = "thread",
) {
  return createResourceGrant(harness.db, {
    resourceKind,
    resourceId,
    permission: "view",
    subjectType: "user",
    subjectId: userId,
    grantedByUserId: "local-owner",
    membershipGeneration: getMembershipGeneration(harness.db, userId)!,
  });
}

function conversation(
  harness: TestAppHarness,
  threadId: string,
  input: PromptInput[],
  start = 1,
) {
  const requestId = encodeClientTurnRequestIdNumber({ value: start });
  const scope = turnScope(`turn-${start}`);
  appendStoredThreadEvent(harness.db, harness.hub, {
    threadId,
    providerThreadId: "shared-test-provider",
    type: "client/turn/requested",
    scope: threadScope(),
    data: {
      direction: "outbound",
      requestId,
      input,
      target: { kind: "new-turn" },
      execution: {
        model: "model",
        reasoningLevel: "medium",
        permissionMode: "full",
        serviceTier: "default",
        source: "client/turn/requested",
      },
      initiator: "user",
      senderThreadId: null,
      request: { method: "turn/start", params: {} },
      source: "tell",
    },
  });
  appendStoredThreadEvent(harness.db, harness.hub, {
    threadId,
    providerThreadId: "shared-test-provider",
    type: "turn/started",
    scope,
    data: { providerThreadId: "shared-test-provider" },
  });
  appendStoredThreadEvent(harness.db, harness.hub, {
    threadId,
    providerThreadId: "shared-test-provider",
    type: "turn/input/accepted",
    scope,
    data: {
      providerThreadId: "shared-test-provider",
      clientRequestId: requestId,
    },
  });
  appendStoredThreadEvent(harness.db, harness.hub, {
    threadId,
    providerThreadId: "shared-test-provider",
    type: "item/completed",
    scope,
    data: {
      providerThreadId: "shared-test-provider",
      item: {
        type: "agentMessage",
        id: `answer-${start}`,
        text: "Visible answer",
      },
    },
  });
}

it("scopes list, counts, search and mentions before limits and removes access after revocation", async () => {
  await withTestHarness(async (harness) => {
    const fixture = seedThreadFixture(harness, {
      thread: { title: "Shared needle" },
    });

    const unrelated = seedThread(harness.deps, {
      projectId: fixture.project.id,
      title: "Private needle",
    });

    const hidden = seedThread(harness.deps, {
      projectId: fixture.project.id,
      title: "Hidden needle",
      visibility: "hidden",
    });

    const request = caller(harness);
    await request("team/me");
    harness.db
      .update(threads)
      .set({ parentThreadId: unrelated.id })
      .where(eq(threads.id, fixture.thread.id))
      .run();
    const granted = share(harness, "reader", fixture.thread.id);
    share(harness, "reader", hidden.id);
    const list = await request("threads?limit=1");
    expect(list.status).toBe(200);
    expect(await list.json()).toMatchObject([
      {
        id: fixture.thread.id,
        environmentId: null,
        environmentPath: null,
        environmentHostId: null,
        work: null,
      },
    ]);
    expect(await (await request("threads/count")).json()).toEqual({ total: 1 });
    expect(
      await (
        await request(`threads/count?parentThreadId=${unrelated.id}`)
      ).json(),
    ).toEqual({ total: 0 });

    const search = await (
      await request("threads/search?query=needle&limitPerGroup=1")
    ).json();

    expect(search.active.total).toBe(1);
    expect(search.active.results).toMatchObject([
      { thread: { id: fixture.thread.id, environmentPath: null } },
    ]);
    expect(JSON.stringify(search)).not.toContain(unrelated.id);
    revokeResourceGrant(harness.db, {
      id: granted.id,
      membershipGeneration: getMembershipGeneration(harness.db, "reader")!,
    });
    expect(await (await request("threads?limit=1")).json()).toEqual([]);
    expect(
      (
        await (
          await request("threads/search?query=needle&limitPerGroup=1")
        ).json()
      ).active.total,
    ).toBe(0);
  });
});

it("shares only current human conversation and accepted prompts, without queued drafts or system content", async () => {
  await withTestHarness(async (harness) => {
    const { thread, project } = seedThreadFixture(harness);
    conversation(harness, thread.id, [
      { type: "text", mentions: [], text: "obsoletephrase" },
    ]);
    seedEvent(harness.deps, {
      threadId: thread.id,
      sequence: 5,
      type: "system/operation",
      scope: threadScope(),
      data: {
        operation: THREAD_CONTEXT_CLEAR_OPERATION,
        operationId: "clear",
        status: "completed",
        message: "Context cleared",
      },
    });
    conversation(
      harness,
      thread.id,
      [
        { type: "text", mentions: [], text: "visiblephrase" },
        {
          type: "text",
          mentions: [],
          text: "hiddenphrase",
          visibility: "agent-only",
        },
      ],
      6,
    );
    appendStoredThreadEvent(harness.db, harness.hub, {
      threadId: thread.id,
      type: "system/manager/user_message",
      scope: threadScope(),
      data: { text: "systemphrase" },
    });
    seedQueuedMessage(harness.deps, {
      threadId: thread.id,
      content: [{ type: "text", mentions: [], text: "draftphrase" }],
    });
    const request = caller(harness);
    await request("team/me");
    share(harness, "reader", project.id, "project");
    expect(
      await (await request(`projects/${project.id}/prompt-history`)).json(),
    ).toEqual([]);
    expect(
      (await (await request("threads/search?query=visiblephrase")).json())
        .active.total,
    ).toBe(0);
    const grant = share(harness, "reader", thread.id);

    const result = await (
      await request(`threads/${thread.id}/conversation`)
    ).json();

    expect(result.rows).toEqual([
      { seq: 6, role: "user", text: "visiblephrase" },
      { seq: 9, role: "assistant", text: "Visible answer" },
    ]);

    for (const path of [
      "prompt-history",
      `threads/${thread.id}/prompt-history`,
      `projects/${project.id}/prompt-history`,
    ]) {
      const response = await request(path);
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(JSON.stringify(body)).toContain("visiblephrase");

      for (const hidden of [
        "obsoletephrase",
        "hiddenphrase",
        "systemphrase",
        "draftphrase",
      ])
        expect(JSON.stringify(body)).not.toContain(hidden);
    }

    for (const term of [
      "obsoletephrase",
      "hiddenphrase",
      "systemphrase",
      "draftphrase",
    ])
      expect(
        (await (await request(`threads/search?query=${term}`)).json()).active
          .total,
      ).toBe(0);
    expect(
      (await (await request("threads/search?query=visiblephrase")).json())
        .active.total,
    ).toBe(1);
    expect(
      (
        await (
          await request("threads/search?query=visiblephrase%20answer")
        ).json()
      ).active.total,
    ).toBe(1);
    expect((await request(`threads/${thread.id}/events`)).status).toBe(404);
    revokeResourceGrant(harness.db, {
      id: grant.id,
      membershipGeneration: getMembershipGeneration(harness.db, "reader")!,
    });
    expect((await request(`threads/${thread.id}/conversation`)).status).toBe(
      404,
    );
    expect((await (await request("prompt-history")).json()).entries).toEqual(
      [],
    );
  });
});

it("serves only a recorded visible attachment and rechecks cached requests after revocation", async () => {
  await withTestHarness(async (harness) => {
    const { thread, project } = seedThreadFixture(harness);

    const attachment = await storeAttachment(
      harness.db,
      harness.deps.config.dataDir,
      project.id,
      new File(["shared bytes"], "share.txt", { type: "text/plain" }),
    );

    const privateAttachment = await storeAttachment(
      harness.db,
      harness.deps.config.dataDir,
      project.id,
      new File(["private bytes"], "private.txt", { type: "text/plain" }),
    );

    conversation(harness, thread.id, [
      { type: "text", mentions: [], text: "Review this" },
      { type: "localFile", path: attachment.path },
    ]);
    acquireProjectAttachmentOwnership(harness.db, thread.id, [
      attachment.path,
      privateAttachment.path,
    ]);
    const request = caller(harness);
    await request("team/me");
    const grant = share(harness, "reader", thread.id);
    const endpoint = `projects/${project.id}/attachments/content?threadId=${thread.id}&path=${encodeURIComponent(attachment.path)}`;
    const response = await request(endpoint);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("shared bytes");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("content-security-policy")).toBe(
      "sandbox allow-scripts",
    );
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    const descriptors = await request(`threads/${thread.id}/attachments`);
    expect(descriptors.status).toBe(200);
    expect(await descriptors.json()).toEqual({
      attachments: [
        expect.objectContaining({
          path: attachment.path,
          name: "share.txt",
          url: expect.stringContaining(`threadId=${thread.id}`),
        }),
      ],
    });
    harness.db
      .update(threads)
      .set({ ownerUserId: "reader" })
      .where(eq(threads.id, thread.id))
      .run();
    expect((await request(endpoint)).status).toBe(404);
    expect(
      await (await request(`threads/${thread.id}/attachments`)).json(),
    ).toEqual({ attachments: [] });
    harness.db
      .update(threads)
      .set({ ownerUserId: "local-owner" })
      .where(eq(threads.id, thread.id))
      .run();

    expect(
      (
        await request(
          `projects/${project.id}/attachments/content?threadId=${thread.id}&path=${encodeURIComponent(privateAttachment.path)}`,
        )
      ).status,
    ).toBe(404);

    for (const path of [
      `threads/${thread.id}/thread-storage/files`,
      `threads/${thread.id}/thread-storage/location`,
      `threads/${thread.id}/thread-storage/files/secret.txt`,
      `threads/${thread.id}/host-files/etc/passwd`,
      `projects/${project.id}/files`,
    ])
      expect((await request(path)).status).toBe(404);
    revokeResourceGrant(harness.db, {
      id: grant.id,
      membershipGeneration: getMembershipGeneration(harness.db, "reader")!,
    });
    expect(
      (
        await request(endpoint, {
          "if-none-match": response.headers.get("etag")!,
        })
      ).status,
    ).toBe(404);
  });
});

it("does not give an owner or admin access to another person's unshared history", async () => {
  await withTestHarness(async (harness) => {
    const { thread, project } = seedThreadFixture(harness, {
      thread: { title: "privateforeign" },
    });

    createPromptHistoryEntry(harness.db, {
      threadId: thread.id,
      projectId: project.id,
      scope: "thread",
      requestSequence: 1,
      input: [{ type: "text", mentions: [], text: "privateforeign" }],
    });
    harness.db
      .update(threads)
      .set({ ownerUserId: "foreign-owner" })
      .where(eq(threads.id, thread.id))
      .run();

    for (const [userId, role] of [
      ["admin-reader", "admin"],
      ["local-owner", "owner"],
    ] as const) {
      const request = caller(harness, userId, role);
      await request("team/me");
      expect((await request(`threads/${thread.id}/conversation`)).status).toBe(
        404,
      );
      expect(
        (await (await request("threads/search?query=privateforeign")).json())
          .active.total,
      ).toBe(0);
      expect(
        JSON.stringify(await (await request("prompt-history")).json()),
      ).not.toContain("privateforeign");
    }
  });
});

it("keeps untracked legacy personal-project attachments private", async () => {
  await withTestHarness(async (harness) => {
    const project = getPersonalProject(harness.db)!;

    const attachment = await storeAttachment(
      harness.db,
      harness.deps.config.dataDir,
      project.id,
      new File(["legacy private"], "legacy.txt", { type: "text/plain" }),
    );

    harness.db
      .delete(projectAttachments)
      .where(eq(projectAttachments.projectId, project.id))
      .run();
    const path = `projects/${project.id}/attachments/content?path=${encodeURIComponent(attachment.path)}`;
    expect((await harness.app.request(`/api/v1/${path}`)).status).toBe(200);
    const request = caller(harness);
    await request("team/me");
    expect((await request(path)).status).toBe(404);
  });
});

it("paginates shared and owned prompt ties using the same ordering as SQLite", async () => {
  await withTestHarness(async (harness) => {
    const shared = seedThreadFixture(harness);
    const owned = seedThread(harness.deps, { projectId: shared.project.id });
    const request = caller(harness);
    await request("team/me");
    harness.db
      .update(threads)
      .set({ ownerUserId: "reader" })
      .where(eq(threads.id, owned.id))
      .run();
    conversation(
      harness,
      shared.thread.id,
      [{ type: "text", mentions: [], text: "Shared same-time prompt" }],
      1,
    );
    createPromptHistoryEntry(harness.db, {
      threadId: owned.id,
      projectId: shared.project.id,
      ownerUserId: "reader",
      scope: "thread",
      requestSequence: 1,
      createdAt: listStoredEventRows(harness.db, {
        threadId: shared.thread.id,
        types: ["client/turn/requested"],
      })[0]!.createdAt,
      input: [{ type: "text", mentions: [], text: "Owned same-time prompt" }],
    });
    share(harness, "reader", shared.thread.id);
    const first = await (await request("prompt-history?limit=1")).json();
    expect(first.entries).toHaveLength(1);
    expect(first.nextCursor).not.toBeNull();

    const second = await (
      await request(
        `prompt-history?limit=1&cursor=${encodeURIComponent(first.nextCursor)}`,
      )
    ).json();

    expect(second.entries).toHaveLength(1);
    expect(second.nextCursor).toBeNull();
    expect(first.entries[0].id > second.entries[0].id).toBe(true);
    expect(
      new Set([first.entries[0].threadId, second.entries[0].threadId]),
    ).toEqual(new Set([owned.id, shared.thread.id]));
  });
});
