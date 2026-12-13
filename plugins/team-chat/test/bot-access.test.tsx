// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import { renderSlot } from "@omnyo/plugin-sdk/testing/app";
import { afterEach, expect, it, vi } from "vitest";
import { MessageComposer } from "../app/MessageComposer";
import type { BotView, BotGrant } from "../bot-contract";

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.useRealTimers();
});

function setup(owner = false) {
  const grant: BotGrant = {
    grantId: "grant-a",
    channelId: "release",
    revision: 1,
    profile: {
      profileId: "a",
      assignmentId: "web",
      generation: 1,
      roleRevision: 1,
      assignmentRevision: 1,
      routeRevision: "v1",
      project: "Web",
      handle: "reviewer",
      routeLabel: "Restricted fixture",
      usage: "One turn",
    },
    memberId: "mia",
    context: "question",
    operations: ["ask", "read", "share"],
    expiresAt: Date.now() + 300000,
    issuedBy: "owner",
    lastUsedAt: null,
    scope: "room",
    state: "active",
  };

  const data: BotView = {
    available: true,
    admin: false,
    roomName: "release",
    generation: null,
    profiles: [],
    members: [],
    reviews: [],
    grants: [
      grant,
      {
        ...grant,
        grantId: "grant-b",
        scope: "personal",
        operations: ["ask", "read"],
        profile: {
          ...grant.profile,
          profileId: "b",
          project: "Mobile",
          assignmentId: "mobile",
        },
      },
    ],
  };

  const fact = {
    id: "member-selection",
    version: 1,
    deletionGeneration: 0,
    summary: "Calendar uses UTC.",
  };

  const facts = vi.fn(() => [fact]);
  const decideSlot = vi.fn(() => ({ ok: true }));
  const grantAccess = vi.fn(() => ({ ok: true }));
  const decide = vi.fn(() => ({ ok: true }));

  const history = vi.fn(() => [
    {
      requestId: "req",
      reply: null,
      result: {
        state: "answered",
        revision: "1",
        text: "Private notes. Public line.",
      },
    },
  ]);

  if (owner) {
    data.admin = true;
    data.members = [{ id: "mia", generation: 1, epoch: "current" }];
    data.profiles = [grant.profile];
    data.generation = 1;
    data.reviews = [
      {
        roomName: "release",
        channelId: "release",
        grantId: grant.grantId,
        revision: 1,
        expiresAt: grant.expiresAt,
        requestId: "req",
        reviewId: crypto.randomUUID(),
        handle: "reviewer",
        project: "Web",
        memberId: "mia",
        excerpt: "Public line.",
      },
    ];
  }

  const ask = vi.fn(() => ({ requestId: "req" }));
  const post = vi.fn(async () => {});
  const release = vi.fn(() => ({ ok: true }));

  const slot = renderSlot(
    { component: MessageComposer },
    {
      botUserId: owner ? "owner" : "mia",
      channelId: "release",
      channels: [],
      profiles: [],
      onSend: post,
      placeholder: "Room message",
      roomMessages: [
        {
          id: "m1",
          channelId: "release",
          seq: 1,
          parentMessageId: null,
          broadcastToChannel: false,
          authorUserId: "mia",
          body: "approved line. unrelated notes.",
          createdAt: 1,
          editedAt: null,
          deletedAt: null,
          reactions: [],
          attachments: [],
          replyCount: 0,
          latestReplyAt: null,
          replyParticipantUserIds: [],
          mentionUserIds: [],
          mentionsChannel: false,
        },
      ],
    },
    {
      rpc: {
        "bots.list": () => data,
        "bots.history": history,
        "bots.facts": facts,
        "bots.reviewSlot": decideSlot,
        "bots.grant": grantAccess,
        "bots.decide": decide,
        "bots.ask": ask,
        "bots.release": release,
      },
    },
  );

  return {
    data,
    slot,
    post,
    ask,
    release,
    grantAccess,
    decide,
    history,
    facts,
    fact,
    grant,
    decideSlot,
  };
}

it("reviews exactly one member fact with no attachment to the room post", async () => {
  const { grant, fact, ask } = setup();
  grant.operations.push("memory", "schedule");
  fireEvent.click(await screen.findByText("Bot access"));
  fireEvent.click(screen.getByRole("button", { name: /Open @reviewer · Web/ }));
  fireEvent.change(await screen.findByLabelText(/Question for @reviewer/), {
    target: { value: "which timezone?" },
  });
  fireEvent.change(await screen.findByLabelText(/Send one reviewed fact/), {
    target: { value: fact.id },
  });
  expect(screen.queryByLabelText(/Request a one-time/)).toBeNull();
  fireEvent.click(screen.getByText("Review question"));
  expect(screen.getByText("Private fact · Calendar uses UTC.")).toBeTruthy();
  expect(ask).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Post question to #release"));
  await waitFor(() =>
    expect(ask.mock.calls[0]).toMatchObject([
      { fact, body: "@bot:reviewer which timezone?" },
    ]),
  );
});

it("limits the admin review to a dated room question and keeps private facts out", async () => {
  const { grant, decideSlot, facts } = setup(true);

  const slot = {
    requestId: "approved",
    messageId: "message",
    question: "Which timezone?",
    runAt: Date.now() + 60000,
    status: "pending" as const,
  };

  grant.slots = [slot];
  grant.operations.push("schedule");
  fireEvent.click(
    await screen.findByRole("button", { name: "Bot access · 1 to review" }),
  );
  expect(screen.getByText(slot.question)).toBeTruthy();
  expect(facts).not.toHaveBeenCalled();
  expect(decideSlot).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Approve once"));
  await waitFor(() =>
    expect(decideSlot.mock.calls[0]).toMatchObject([
      { slot, approve: true, grantId: grant.grantId },
    ]),
  );
});

it("picks one assignment by keyboard and separates the question preview from room Send", async () => {
  const { ask, post } = setup();
  await screen.findByText("Bot access");
  const input = screen.getByPlaceholderText("Room message");
  fireEvent.change(input, { target: { value: "@rev" } });
  expect(screen.getAllByRole("option")).toHaveLength(2);
  fireEvent.keyDown(input, { key: "Enter" });

  const question = await screen.findByLabelText(
    /Question for @reviewer · Web · Room · #release/,
  );

  fireEvent.change(question, { target: { value: "why?" } });
  fireEvent.click(screen.getByText("Review question"));
  expect(screen.getByText(/Your question is visible to the room/)).toBeTruthy();
  expect(screen.getByText("Ask @reviewer?")).toBe(document.activeElement);
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(ask).not.toHaveBeenCalled();
  expect(screen.getByDisplayValue("why?")).toBeTruthy();
  fireEvent.click(screen.getByText("Review question"));
  fireEvent.click(screen.getByText("Post question to #release"));
  await waitFor(() => expect(ask).toHaveBeenCalledTimes(1));
  expect(ask.mock.calls[0]).toMatchObject([
    {
      body: "@bot:reviewer why?",
      target: { profileId: "a", assignmentId: "web" },
      excerpt: null,
    },
  ]);
  expect(post).not.toHaveBeenCalled();
});

it("clears the selected release when revoked and shows no room action in Personal", async () => {
  const { data, slot, release } = setup();
  fireEvent.click(await screen.findByText("Bot access"));
  fireEvent.click(screen.getByRole("button", { name: /Open @reviewer · Web/ }));
  fireEvent.change(await screen.findByLabelText(/Excerpt to share/), {
    target: { value: "Public line." },
  });
  fireEvent.click(screen.getByText("Review excerpt"));
  expect(screen.getByText("Public line.")).toBeTruthy();
  expect(screen.queryByText(/Private notes/)).toBeNull();
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(screen.getByDisplayValue("Public line.")).toBeTruthy();
  expect(screen.getByText("Review excerpt")).toBe(document.activeElement);
  expect(release).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Review excerpt"));
  data.grants.shift();
  await slot.emitRealtime("bot-access", { type: "changed" });
  await screen.findByText(/Your access or this review changed/);
  expect(screen.queryByText("Public line.")).toBeNull();
  expect(screen.queryByText("Share with owner")).toBeNull();
  expect(release).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Back"));
  fireEvent.click(
    screen.getByRole("button", { name: /Open @reviewer · Mobile/ }),
  );
  expect(
    await screen.findByLabelText(/Question for @reviewer · Mobile · Personal/),
  ).toBeTruthy();
  expect(screen.queryByLabelText(/Excerpt to share/)).toBeNull();
});

it("shows the reviewed room and exact text without requesting another member's history", async () => {
  const { data, decide, history } = setup(true);
  fireEvent.click(await screen.findByText(/Bot access/));
  fireEvent.click(screen.getByText(/Review @reviewer reply/));
  expect(screen.getByText("Public line.")).toBeTruthy();
  expect(screen.queryByText(/Private notes/)).toBeNull();
  expect(screen.queryByText("Open conversation")).toBeNull();
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(decide).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText(/Review @reviewer reply/));
  fireEvent.click(screen.getByText("Post to #release"));
  await waitFor(() =>
    expect(decide).toHaveBeenCalledWith({
      ...data.reviews[0],
      decision: "post",
    }),
  );
  expect(history).not.toHaveBeenCalled();
});

it("starts a personal grant with only ask and read, and rejects past expiry", async () => {
  const { grantAccess } = setup(true);
  fireEvent.click(await screen.findByText(/Bot access/));
  fireEvent.click(screen.getByText("New grant"));
  fireEvent.change(screen.getByLabelText(/Workspace member/), {
    target: { value: "mia" },
  });
  const expiry = screen.getByLabelText(/Expires \(local time\)/);
  fireEvent.change(expiry, { target: { value: "2020-01-01T10:00" } });
  expect(screen.getByRole("alert").textContent).toContain("future");
  fireEvent.click(screen.getByText("Grant personal access"));
  expect(grantAccess).not.toHaveBeenCalled();
  fireEvent.change(expiry, { target: { value: "2099-01-01T10:00" } });
  fireEvent.click(screen.getByText("Grant personal access"));
  await waitFor(() =>
    expect(grantAccess).toHaveBeenCalledWith(
      expect.objectContaining({
        memberId: "mia",
        context: "question",
        room: null,
        operations: ["read", "ask"],
      }),
    ),
  );
});

it("clears room review text and actions when the owner session expires", async () => {
  vi.useFakeTimers();
  const { data, decide } = setup(true);
  data.reviewExpiresAt = Date.now() + 2000;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  fireEvent.click(screen.getByText(/Bot access/));
  fireEvent.click(screen.getByText(/Review @reviewer reply/));
  expect(screen.getByText("Public line.")).toBeTruthy();
  data.reviews = [];
  data.admin = false;
  delete data.reviewExpiresAt;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2000);
  });
  expect(screen.queryByText("Public line.")).toBeNull();
  expect(screen.queryByText("Post to #release")).toBeNull();
  expect(decide).not.toHaveBeenCalled();
});

it("previews the peer and sends only the purpose, selected excerpt and recipient after confirmation", async () => {
  const { ask, data } = setup();
  const g = data.grants[0]!;
  g.operations.push("handoff");
  g.context = "selected";
  data.grants.push({
    ...g,
    grantId: "copy",
    profile: {
      ...g.profile,
      handle: "copy",
      assignmentId: "copy",
      profileId: "c",
    },
  });
  data.handoffs = [{ id: "proof", phase: "active" }];
  fireEvent.click(await screen.findByText("Bot access"));
  expect(screen.getByRole("link").getAttribute("href")).toBe(
    "/plugins/automations/automations/handoff/proof",
  );
  fireEvent.click(screen.getByRole("button", { name: /Open @reviewer · Web/ }));
  fireEvent.change(await screen.findByLabelText(/Question for @reviewer/), {
    target: { value: "What changed?" },
  });
  fireEvent.change(screen.getByLabelText(/Room source/), {
    target: { value: "m1" },
  });
  fireEvent.change(screen.getByLabelText(/Exact excerpt/), {
    target: { value: "approved line." },
  });
  fireEvent.click(screen.getByLabelText(/@copy/));
  fireEvent.change(screen.getByLabelText(/Purpose for the peers/), {
    target: { value: "Explain this line." },
  });
  fireEvent.click(screen.getByText("Review question"));
  expect(screen.getByText(/The owner will see/).textContent).toContain("@copy");
  expect(ask).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Post question to #release"));
  await waitFor(() => expect(ask).toHaveBeenCalledTimes(1));
  expect(ask.mock.calls[0]).toMatchObject([
    {
      handoff: { targets: ["copy"], purpose: "Explain this line." },
      excerpt: { text: "approved line.", messageId: "m1" },
    },
  ]);
  expect(JSON.stringify(ask.mock.calls)).not.toMatch(
    /unrelated notes|Private notes/,
  );
});
