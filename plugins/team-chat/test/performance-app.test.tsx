// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { renderSlot } from "@omnyo/plugin-sdk/testing/app";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  GENERAL_CHANNEL_ID,
  type ChannelBookmark,
  type ChannelSummary,
  type MessageSummary,
  type TeamChatBootstrap,
} from "../contract-shared.js";
import { ChatMarkdown } from "../app/ChatMarkdown.js";
import { ChatSidebar } from "../app/ChatSidebar.js";
import { MessageComposer } from "../app/MessageComposer.js";
import { ChatStore, type TeamChatRpcClient } from "../app/store.js";
import { SearchModal } from "../app/SearchModal.js";
import { TeamChatPanel } from "../app.js";
import { TeamChatRealtimeOverlay } from "../app/state.js";
import { parseTeamChatSubPath } from "../app/types.js";

function makeChannel(
  id: string,
  name: string,
  overrides?: Partial<ChannelSummary>,
): ChannelSummary {
  return {
    id,
    kind: "public",
    slug: name.toLowerCase(),
    name,
    topic: null,
    createdBy: "local-owner",
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    archivedAt: null,
    isMember: true,
    muted: false,
    lastReadSeq: 0,
    latestSeq: 0,
    unreadCount: 0,
    mentionUnreadCount: 0,
    dmPeerUserId: null,
    memberUserIds: ["local-owner"],
    bookmarks: [],
    ...overrides,
  };
}

function makeMessage(
  id: string,
  channelId: string,
  seq: number,
  overrides?: Partial<MessageSummary>,
): MessageSummary {
  return {
    id,
    channelId,
    seq,
    parentMessageId: null,
    broadcastToChannel: false,
    authorUserId: "user-alice",
    body: `Message ${id}`,
    createdAt: 1_700_000_000_000 + seq * 1_000,
    editedAt: null,
    deletedAt: null,
    reactions: [],
    attachments: [],
    replyCount: 0,
    latestReplyAt: null,
    replyParticipantUserIds: [],
    mentionUserIds: [],
    mentionsChannel: false,
    ...overrides,
  };
}

function makeBootstrap(
  overrides?: Partial<TeamChatBootstrap>,
): TeamChatBootstrap {
  return {
    currentUserId: "local-owner",
    currentUserRole: "owner",
    channels: [
      {
        id: GENERAL_CHANNEL_ID,
        kind: "public",
        slug: "general",
        name: "general",
        topic: "Daily standup",
        createdBy: "local-owner",
        createdAt: 1_700_000_000_000,
        updatedAt: 1_700_000_000_000,
        archivedAt: null,
        isMember: true,
        muted: false,
        lastReadSeq: 1,
        latestSeq: 1,
        unreadCount: 0,
        mentionUnreadCount: 0,
        dmPeerUserId: null,
        memberUserIds: ["local-owner", "user-alice"],
        bookmarks: [],
      },
      {
        id: "ch_priv",
        kind: "private",
        slug: "founders",
        name: "founders",
        topic: null,
        createdBy: "local-owner",
        createdAt: 1_700_000_000_000,
        updatedAt: 1_700_000_000_000,
        archivedAt: null,
        isMember: true,
        muted: false,
        lastReadSeq: 0,
        latestSeq: 1,
        unreadCount: 1,
        mentionUnreadCount: 0,
        dmPeerUserId: null,
        memberUserIds: ["local-owner"],
        bookmarks: [],
      },
    ],
    archivedChannels: [],
    profiles: [
      {
        userId: "local-owner",
        handle: "alex",
        displayName: "Alex",
        avatarUrl: null,
        role: "owner",
      },
      {
        userId: "user-alice",
        handle: "alice",
        displayName: "Alice",
        avatarUrl: null,
        role: "member",
      },
    ],
    onlineUserIds: ["user-alice"],
    totalUnreadCount: 1,
    mentionOrDmUnreadCount: 0,
    totalThreadUnreadCount: 0,
    ...overrides,
  };
}

describe("plugins/team-chat client performance & delta state", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    window.localStorage.clear();
    globalThis.fetch = vi.fn(async (url) => {
      if (String(url) === "/api/v1/team/me") {
        return new Response(
          JSON.stringify({
            userId: "local-owner",
            role: "owner",
            displayName: "Alex",
            handle: "alex",
            hasExecutionHost: true,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }

      return new Response("not found", { status: 404 });
    }) as typeof fetch;
  });

  afterEach(() => {
    cleanup();
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("mounts with 0 messages.list RPCs from initialChannelMessages and switches cached channels with 0 refetches", async () => {
    const initialMsg = makeMessage("msg_init", GENERAL_CHANNEL_ID, 1, {
      body: "Instant first paint",
    });

    const privMsg = makeMessage("msg_priv_1", "ch_priv", 1, {
      body: "Founders secret plan",
    });

    const bootstrap = makeBootstrap({
      initialChannelMessages: {
        channelId: GENERAL_CHANNEL_ID,
        messages: [initialMsg],
        hasMore: false,
      },
    });

    const slot = renderSlot(
      { component: TeamChatPanel },
      { subPath: `c/${GENERAL_CHANNEL_ID}` },
      {
        rpc: {
          bootstrap: () => bootstrap,
          "messages.list": (input) => {
            const { channelId } = input as { channelId: string };
            const target = bootstrap.channels.find((c) => c.id === channelId)!;

            return {
              channel: target,
              messages: channelId === "ch_priv" ? [privMsg] : [initialMsg],
              hasMore: false,
            };
          },
          "reads.mark": (input) => {
            const { channelId, seq } = input as {
              channelId: string;
              seq: number;
            };

            return {
              channelId,
              lastReadSeq: seq,
            };
          },
        },
      },
    );

    await screen.findByText("Instant first paint");
    expect(
      slot.rpcCalls.filter((c) => c.method === "messages.list"),
    ).toHaveLength(0);

    slot.rerender(<TeamChatPanel subPath="c/ch_priv" />);
    await screen.findByText("Founders secret plan");
    expect(
      slot.rpcCalls.filter((c) => c.method === "messages.list"),
    ).toHaveLength(1);

    slot.rerender(<TeamChatPanel subPath={`c/${GENERAL_CHANNEL_ID}`} />);
    await screen.findByText("Instant first paint");
    expect(
      slot.rpcCalls.filter((c) => c.method === "messages.list"),
    ).toHaveLength(1);
  });

  it("prefetches channel messages on sidebar hover without marking unread channels read", async () => {
    const bootstrap = makeBootstrap();

    const privMsg = makeMessage("msg_pref", "ch_priv", 1, {
      body: "Prefetched message",
    });

    const slot = renderSlot(
      { component: ChatSidebar },
      { subPath: `c/${GENERAL_CHANNEL_ID}`, onNavigate: vi.fn() },
      {
        rpc: {
          bootstrap: () => bootstrap,
          "messages.list": (input) => {
            const { channelId } = input as { channelId: string };

            return {
              channel: bootstrap.channels.find((c) => c.id === channelId),
              messages: [privMsg],
              hasMore: false,
            };
          },
          "reads.mark": () => ({ channelId: "ch_priv", lastReadSeq: 1 }),
        },
      },
    );

    const foundersBtn = await screen.findByText("founders");
    fireEvent.mouseEnter(foundersBtn.closest("button")!);

    await waitFor(() => {
      expect(
        slot.rpcCalls.filter((c) => c.method === "messages.list"),
      ).toHaveLength(1);
    });

    expect(slot.rpcCalls.filter((c) => c.method === "reads.mark")).toHaveLength(
      0,
    );
  });

  it("applies rich realtime delta events with 0 messages.list or bootstrap refetches and preserves viewer reactedByMe", async () => {
    const initialMsg = makeMessage("msg_1", GENERAL_CHANNEL_ID, 1, {
      body: "Baseline msg",
    });

    const bootstrap = makeBootstrap({
      initialChannelMessages: {
        channelId: GENERAL_CHANNEL_ID,
        messages: [initialMsg],
        hasMore: false,
      },
    });

    function Harness() {
      return (
        <>
          <TeamChatRealtimeOverlay />
          <TeamChatPanel subPath={`c/${GENERAL_CHANNEL_ID}`} />
        </>
      );
    }

    const slot = renderSlot(
      { component: Harness },
      {},
      {
        rpc: {
          bootstrap: () => bootstrap,
          "messages.list": () => ({
            channel: bootstrap.channels[0],
            messages: [initialMsg],
            hasMore: false,
          }),
          "reads.mark": (input) => {
            const { channelId, seq } = input as {
              channelId: string;
              seq: number;
            };

            return {
              channelId,
              lastReadSeq: seq,
            };
          },
        },
      },
    );

    await screen.findByText("Baseline msg");

    const bootCountAfterMount = slot.rpcCalls.filter(
      (c) => c.method === "bootstrap",
    ).length;

    expect(
      slot.rpcCalls.filter((c) => c.method === "messages.list"),
    ).toHaveLength(0);

    const incoming = makeMessage("msg_live", GENERAL_CHANNEL_ID, 2, {
      body: "Live delta message",
    });

    await slot.emitRealtime("chat", {
      type: "message.created",
      channelId: GENERAL_CHANNEL_ID,
      messageId: incoming.id,
      message: incoming,
    });

    await screen.findByText("Live delta message");

    await slot.emitRealtime("chat", {
      type: "message.updated",
      channelId: GENERAL_CHANNEL_ID,
      messageId: incoming.id,
      message: {
        ...incoming,
        body: "Live delta edited",
        editedAt: 1_700_000_005_000,
      },
    });

    await screen.findByText("Live delta edited");

    await slot.emitRealtime("chat", {
      type: "reaction.updated",
      channelId: GENERAL_CHANNEL_ID,
      messageId: incoming.id,
      reactions: [
        {
          emoji: "🔥",
          count: 2,
          userIds: ["user-alice", "local-owner"],
          reactedByMe: false,
        },
      ],
    });

    await screen.findByText("🔥");
    const myReactionBtn = screen.getByText("🔥").closest("button")!;
    expect(myReactionBtn.className).toContain("border-foreground/40");

    await slot.emitRealtime("chat", {
      type: "reaction.updated",
      channelId: GENERAL_CHANNEL_ID,
      messageId: incoming.id,
      reactions: [
        {
          emoji: "🔥",
          count: 1,
          userIds: ["user-alice"],
          reactedByMe: true,
        },
      ],
    });

    await waitFor(() => {
      const btn = screen.getByText("🔥").closest("button")!;
      expect(btn.className).not.toContain("border-foreground/40");
    });

    await slot.emitRealtime("chat", {
      type: "pin.updated",
      channelId: GENERAL_CHANNEL_ID,
      messageId: incoming.id,
      pinned: true,
      message: {
        ...incoming,
        body: "Live delta edited",
        editedAt: 1_700_000_005_000,
        pinned: true,
      },
    });

    await screen.findByText("Pinned");

    await slot.emitRealtime("chat", {
      type: "message.deleted",
      channelId: GENERAL_CHANNEL_ID,
      messageId: incoming.id,
      message: {
        ...incoming,
        body: "Live delta edited",
        deletedAt: 1_700_000_010_000,
      },
    });

    await screen.findByText("This message was deleted.");

    await slot.emitRealtime("chat", {
      type: "read.updated",
      channelId: "ch_priv",
      lastReadSeq: 1,
    });

    await new Promise((resolve) => setTimeout(resolve, 60));

    expect(
      slot.rpcCalls.filter((c) => c.method === "messages.list"),
    ).toHaveLength(0);
    expect(slot.rpcCalls.filter((c) => c.method === "bootstrap")).toHaveLength(
      bootCountAfterMount,
    );
  });

  it("handles bookmarks and archive optimistically with rollback on RPC error", async () => {
    const privChannel: ChannelSummary = {
      ...makeBootstrap().channels[1]!,
      unreadCount: 0,
      lastReadSeq: 0,
      latestSeq: 0,
    };

    const bootstrap = makeBootstrap({
      channels: [makeBootstrap().channels[0]!, privChannel],
      initialChannelMessages: {
        channelId: "ch_priv",
        messages: [],
        hasMore: false,
      },
    });

    let rejectBookmark!: (err: Error) => void;
    let rejectArchive!: (err: Error) => void;

    function SplitHarness() {
      return (
        <>
          <ChatSidebar subPath="c/ch_priv" onNavigate={vi.fn()} />
          <TeamChatPanel subPath="c/ch_priv" />
        </>
      );
    }

    renderSlot(
      { component: SplitHarness },
      {},
      {
        rpc: {
          bootstrap: () => bootstrap,
          "bookmarks.create": () =>
            new Promise<{ bookmark: ChannelBookmark }>((_, reject) => {
              rejectBookmark = reject;
            }),
          "channels.archive": () =>
            new Promise<{ ok: true }>((_, reject) => {
              rejectArchive = reject;
            }),
        },
      },
    );

    await screen.findByTestId("team-chat-panel");

    fireEvent.click(screen.getByRole("button", { name: "Members (1)" }));
    fireEvent.click(screen.getByRole("tab", { name: /Bookmarks/i }));
    fireEvent.change(screen.getByPlaceholderText("Bookmark title"), {
      target: { value: "Runbook" },
    });
    fireEvent.change(screen.getByPlaceholderText("https://..."), {
      target: { value: "https://example.com/runbook" },
    });
    fireEvent.click(screen.getAllByRole("button", { name: "Add" })[0]!);

    expect(screen.getByRole("tab", { name: "Bookmarks (1)" })).toBeTruthy();

    await waitFor(() => expect(rejectBookmark).toBeTypeOf("function"));
    rejectBookmark(new Error("Bookmark denied"));

    await waitFor(() => {
      expect(screen.getByRole("tab", { name: "Bookmarks (0)" })).toBeTruthy();
      expect(screen.getByText("Bookmark denied")).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("tab", { name: "About" }));
    fireEvent.click(screen.getByRole("button", { name: "Archive channel" }));
    expect(screen.getByText("Archived (1)")).toBeTruthy();

    await waitFor(() => expect(rejectArchive).toBeTypeOf("function"));
    rejectArchive(new Error("Archive failed"));

    await waitFor(() => {
      expect(screen.queryByText("Archived (1)")).toBeNull();
      expect(screen.getByText("Archive failed")).toBeTruthy();
    });
  });

  it("renders ChatMarkdown formatting, mentions, custom emojis, and blocks unsafe URLs", () => {
    const customEmojis = new Map([
      [
        "shipit",
        {
          name: "shipit",
          imageUrl: "/api/v1/plugins/team-chat/http/emojis/shipit.png",
          mime: "image/png",
          createdBy: "local-owner",
          createdAt: 1,
        },
      ],
    ]);

    renderSlot(
      { component: ChatMarkdown },
      {
        content: [
          "Check **bold** *italic* ~~old~~ `inline()` [good](https://example.com) [bad](javascript:alert(1)) [data](data:text/html,x) @alice :shipit:",
          "",
          "> quoted line",
          "",
          "- first bullet",
          "",
          "```ts",
          "const n = 42;",
          "```",
        ].join("\n"),
        mentionHandles: new Set(["alice"]),
        customEmojisByName: customEmojis,
      },
    );

    expect(screen.getByText("bold").tagName).toBe("STRONG");
    expect(screen.getByText("italic").tagName).toBe("EM");
    expect(screen.getByText("old").tagName).toBe("DEL");
    expect(screen.getByText("inline()").tagName).toBe("CODE");

    const goodLink = screen.getByRole("link", { name: "good" });
    expect(goodLink.getAttribute("href")).toBe("https://example.com");

    expect(screen.queryByRole("link", { name: "bad" })).toBeNull();
    expect(screen.queryByRole("link", { name: "data" })).toBeNull();

    expect(screen.getByText("@alice").className).toContain("font-semibold");
    expect(screen.getByAltText(":shipit:")).toBeTruthy();
    expect(screen.getByText("quoted line").closest("blockquote")).toBeTruthy();
    expect(screen.getByText("first bullet").closest("li")).toBeTruthy();
    expect(screen.getByText("const n = 42;").tagName).toBe("CODE");
  });

  it("navigates to optimistic channel immediately and queues send until channels.create resolves", async () => {
    let resolveCreate!: (val: { channel: ChannelSummary }) => void;
    const sentPayloads: Array<{ channelId: string; body: string }> = [];

    const generalChannel = makeChannel(GENERAL_CHANNEL_ID, "general");

    const bootstrap: TeamChatBootstrap = {
      currentUserId: "local-owner",
      currentUserRole: "owner",
      profiles: [
        {
          userId: "local-owner",
          handle: "owner",
          displayName: "Owner",
          avatarUrl: null,
          role: "owner",
          revokedAt: null,
          source: "omnyo",
        },
      ],
      channels: [generalChannel],
      archivedChannels: [],
      onlineUserIds: ["local-owner"],
      totalUnreadCount: 0,
      mentionOrDmUnreadCount: 0,
      totalThreadUnreadCount: 0,
      slackImportStatus: "idle",
      showSlackImportOffer: false,
      initialChannelMessages: {
        channelId: GENERAL_CHANNEL_ID,
        messages: [],
        hasMore: false,
      },
    };

    const mockHandlers = {
      bootstrap: () => bootstrap,
      "channels.create": () =>
        new Promise<{ channel: ChannelSummary }>((resolve) => {
          resolveCreate = resolve;
        }),
      "messages.send": (rawInput: unknown) => {
        const record =
          typeof rawInput === "object" && rawInput !== null
            ? (rawInput as { channelId: string; body: string })
            : { channelId: GENERAL_CHANNEL_ID, body: "" };

        sentPayloads.push(record);

        return {
          message: makeMessage("msg_real_new", record.channelId, 1, {
            authorUserId: "local-owner",
            body: record.body,
          }),
        };
      },
      "channels.markRead": () => ({
        channelId: GENERAL_CHANNEL_ID,
        lastReadSeq: 0,
      }),
    };

    function DualHarness({ subPath }: { subPath: string }) {
      return (
        <>
          <ChatSidebar subPath={subPath} onNavigate={() => {}} />
          <TeamChatPanel subPath={subPath} />
        </>
      );
    }

    const dualSlot = renderSlot(
      { component: DualHarness },
      { subPath: "c/ch_general" },
      { rpc: mockHandlers },
    );

    await screen.findByTestId("team-chat-panel");

    fireEvent.click(screen.getByRole("button", { name: "Create channel" }));
    fireEvent.change(screen.getByLabelText("Channel name"), {
      target: { value: "launch-room" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));

    await waitFor(() => {
      const latestNav = dualSlot.navigateCalls.at(-1);

      expect(
        latestNav &&
          "options" in latestNav &&
          latestNav.options &&
          "subPath" in latestNav.options
          ? latestNav.options.subPath
          : undefined,
      ).toMatch(/^c\/optimistic_ch_/u);
    });

    const latestNavCall = dualSlot.navigateCalls.at(-1) as {
      options: { subPath: string };
    };

    const optSubPath = latestNavCall.options.subPath;

    dualSlot.rerender(<DualHarness subPath={optSubPath} />);

    await waitFor(() => {
      expect(
        screen.getByRole("heading", { name: "#launch-room" }),
      ).toBeTruthy();
    });

    const input = screen.getByPlaceholderText("Message #launch-room");
    fireEvent.change(input, {
      target: { value: "Hello from optimistic room" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await screen.findByText("Hello from optimistic room");
    expect(sentPayloads).toHaveLength(0);

    await waitFor(() => expect(resolveCreate).toBeTypeOf("function"));
    const realChannel = makeChannel("ch_launch_real", "launch-room");
    resolveCreate({ channel: realChannel });

    await waitFor(() => {
      expect(sentPayloads).toEqual([
        expect.objectContaining({
          channelId: "ch_launch_real",
          body: "Hello from optimistic room",
        }),
      ]);
    });
  });

  it("allows submitting MessageComposer while file upload is in flight and resolves attachments", async () => {
    let resolveUploadInit!: (res: Response) => void;
    const onSend = vi.fn(async () => {});

    const onSendWithAttachments = vi.fn(
      async (args: { resolveAttachments?: () => Promise<unknown[]> }) => {
        if (args.resolveAttachments) {
          await args.resolveAttachments();
        }
      },
    );

    globalThis.fetch = vi.fn((url) => {
      const target = String(url);

      if (target.endsWith("/upload-init")) {
        return new Promise<Response>((resolve) => {
          resolveUploadInit = resolve;
        });
      }

      if (target.includes("/upload-chunk")) {
        return Promise.resolve(
          new Response(JSON.stringify({ ok: true, receivedBytes: 3 }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }

      if (target.endsWith("/upload-complete")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              attachment: {
                id: "att_finished",
                channelId: GENERAL_CHANNEL_ID,
                messageId: null,
                uploaderUserId: "local-owner",
                status: "staged",
                fileName: "demo.txt",
                mime: "text/plain",
                sizeBytes: 3,
                width: null,
                height: null,
                isImage: false,
                downloadUrl: "/file/att_finished",
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }

      return Promise.resolve(new Response("{}", { status: 404 }));
    });

    const rendered = renderSlot(
      { component: MessageComposer },
      {
        channelId: GENERAL_CHANNEL_ID,
        placeholder: "Message #general",
        profiles: [],
        channels: [],
        onSend,
        onSendWithAttachments,
      },
    );

    const fileInput = rendered.container.querySelector(
      'input[type="file"]',
    ) as HTMLInputElement;

    const testFile = new File(["abc"], "demo.txt", { type: "text/plain" });
    fireEvent.change(fileInput, { target: { files: [testFile] } });

    await screen.findByText("demo.txt");

    const sendBtn = screen.getByRole("button", { name: "Send" });
    expect((sendBtn as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(sendBtn);

    expect(onSendWithAttachments).toHaveBeenCalledTimes(1);

    const firstArg = onSendWithAttachments.mock.calls[0]![0] as {
      attachments: Array<{ fileName: string }>;
      resolveAttachments?: () => Promise<Array<{ id: string }>>;
    };

    expect(firstArg.attachments[0]?.fileName).toBe("demo.txt");
    expect(firstArg.resolveAttachments).toBeTypeOf("function");

    await waitFor(() => expect(resolveUploadInit).toBeTypeOf("function"));
    resolveUploadInit(
      new Response(
        JSON.stringify({
          attachmentId: "att_finished",
          fileName: "demo.txt",
          maxChunkBytes: 4 * 1024 * 1024,
        }),
        { status: 201, headers: { "content-type": "application/json" } },
      ),
    );

    await waitFor(() => {
      const settledPromise = onSendWithAttachments.mock.results[0]!
        .value as Promise<void>;

      return settledPromise;
    });
  });

  it("strips query params from subPath and Jumps from Pins without breaking channel route", async () => {
    expect(parseTeamChatSubPath("c/ch_general?msg=msg_pinned_1#frag")).toEqual({
      kind: "channel",
      channelId: "ch_general",
      rootMessageId: null,
    });

    const pinnedMsg = makeMessage("msg_pin_1", GENERAL_CHANNEL_ID, 1, {
      body: "Pinned **markdown** note",
      pinned: true,
    });

    const bootstrap: TeamChatBootstrap = {
      currentUserId: "local-owner",
      currentUserRole: "owner",
      profiles: [
        {
          userId: "user-alice",
          handle: "alice",
          displayName: "Alice",
          avatarUrl: null,
          role: "member",
          revokedAt: null,
          source: "omnyo",
        },
      ],
      channels: [
        {
          ...makeChannel(GENERAL_CHANNEL_ID, "general"),
          pinnedCount: 1,
        },
      ],
      archivedChannels: [],
      onlineUserIds: [],
      totalUnreadCount: 0,
      mentionOrDmUnreadCount: 0,
      totalThreadUnreadCount: 0,
      slackImportStatus: "idle",
      showSlackImportOffer: false,
      initialChannelMessages: {
        channelId: GENERAL_CHANNEL_ID,
        messages: [pinnedMsg],
        hasMore: false,
      },
    };

    const rendered = renderSlot(
      { component: TeamChatPanel },
      { subPath: "c/ch_general" },
      {
        rpc: {
          bootstrap: () => bootstrap,
          "pins.list": () => ({ messages: [pinnedMsg] }),
          "channels.markRead": () => ({
            channelId: GENERAL_CHANNEL_ID,
            lastReadSeq: 1,
          }),
        },
      },
    );

    await screen.findByTestId("team-chat-panel");

    fireEvent.click(screen.getByRole("button", { name: "Pinned messages" }));

    await waitFor(() => {
      const dialog = screen.getByRole("dialog");

      expect(within(dialog).getByRole("button", { name: "Jump" })).toBeTruthy();
      expect(within(dialog).getByText("markdown").tagName).toBe("STRONG");
    });

    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "Jump" }),
    );

    const latestNav = rendered.navigateCalls.at(-1) as
      | { options?: { subPath?: string } }
      | undefined;

    expect(latestNav?.options?.subPath).toBe("c/ch_general");
    expect(screen.getByRole("button", { name: "Details" })).toBeTruthy();
  });

  it("supports SearchModal toggle pills, keyboard navigation, and highlights", async () => {
    const onSelectResult = vi.fn();

    const generalChannel = makeChannel(GENERAL_CHANNEL_ID, "general");

    const hitOne = makeMessage("msg_hit_1", GENERAL_CHANNEL_ID, 1, {
      body: "Flamegraph trace one",
    });

    const hitTwo = makeMessage("msg_hit_2", GENERAL_CHANNEL_ID, 2, {
      body: "Flamegraph trace two",
      parentMessageId: "msg_hit_1",
    });

    renderSlot(
      { component: SearchModal },
      {
        open: true,
        onOpenChange: () => {},
        activeChannelId: GENERAL_CHANNEL_ID,
        profilesById: new Map(),
        channelsById: new Map([[GENERAL_CHANNEL_ID, generalChannel]]),
        onSelectResult,
      },
      {
        rpc: {
          "search.messages": () => ({
            results: [
              {
                message: hitOne,
                channelName: "general",
                channelKind: "public" as const,
                snippet: hitOne.body,
              },
              {
                message: hitTwo,
                channelName: "general",
                channelKind: "public" as const,
                snippet: hitTwo.body,
              },
            ],
          }),
        },
      },
    );

    const searchInput = screen.getByLabelText("Search query");
    fireEvent.change(searchInput, { target: { value: "flamegraph" } });

    await screen.findByText("trace one");

    const marks = document.querySelectorAll("mark");
    expect(marks.length).toBeGreaterThanOrEqual(2);

    fireEvent.click(screen.getByRole("button", { name: "Threads only" }));

    await waitFor(() => {
      expect(screen.queryByText("trace one")).toBeNull();
      expect(screen.getByText("trace two")).toBeTruthy();
    });

    fireEvent.keyDown(searchInput, { key: "Enter" });

    expect(onSelectResult).toHaveBeenCalledWith(
      GENERAL_CHANNEL_ID,
      "msg_hit_2",
      "msg_hit_1",
    );
  });
});

describe("Team Chat cache ownership", () => {
  const channelId = GENERAL_CHANNEL_ID;
  const rootMessageId = "root";
  const rootMessage = makeMessage(rootMessageId, channelId, 1);
  const channel = makeBootstrap().channels[0]!;
  const page = { messages: [rootMessage], hasMore: false, channel };

  function fixture() {
    const store = new ChatStore();
    store.syncFromResource(makeBootstrap(), false, null, vi.fn());
    const call = vi.fn();
    const rpc = { call } as unknown as TeamChatRpcClient;

    return { store, rpc, call };
  }

  it("drops departed channel history from warm and fresh searches", async () => {
    const { store, rpc, call } = fixture();
    call.mockResolvedValueOnce(page);
    await store.loadChannel(rpc, channelId, { skipMarkRead: true });

    const search = () =>
      store.searchLocalCachedMessages({
        query: "root",
        includeArchived: false,
        hasFile: false,
        onlyPinned: false,
      });

    expect(search()).toHaveLength(1);
    store.setCachedSearchResults("warm", search());
    store
      .beginOptimistic((current) => ({
        ...current,
        channels: current.channels.filter((ch) => ch.id !== channelId),
      }))
      .commit();
    expect(store.getCachedSearchResults("warm")).toBeUndefined();
    expect(search()).toEqual([]);
    expect(store.getChannelState(channelId).messages).toEqual([]);
  });

  it("does not restore channel messages from a late request after leaving", async () => {
    const { store, rpc, call } = fixture();
    let resolvePage!: (value: typeof page) => void;

    call.mockReturnValueOnce(
      new Promise<typeof page>((resolve) => {
        resolvePage = resolve;
      }),
    );
    const loading = store.loadChannel(rpc, channelId, { skipMarkRead: true });
    store.syncFromResource(
      makeBootstrap({ channels: [] }),
      false,
      null,
      vi.fn(),
    );
    resolvePage(page);
    await loading;
    expect(store.getChannelState(channelId).messages).toEqual([]);
  });
});
