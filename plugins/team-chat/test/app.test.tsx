// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import { loadPluginApp, renderSlot } from "@omnyo/plugin-sdk/testing/app";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GENERAL_CHANNEL_ID, type TeamChatBootstrap } from "../contract.js";
import { ChannelTimeline } from "../app/ChannelTimeline.js";
import { ChatSidebar } from "../app/ChatSidebar.js";
import { MessageComposer } from "../app/MessageComposer.js";
import { SearchModal } from "../app/SearchModal.js";
import { ThreadPane } from "../app/ThreadPane.js";
import { TeamChatPanel } from "../app.js";
import { TeamChatRealtimeOverlay, teamChatBadge } from "../app/state.js";
import { SlackImportView } from "../app/SlackImportView.js";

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
        lastReadSeq: 0,
        latestSeq: 1,
        unreadCount: 1,
        mentionUnreadCount: 0,
        dmPeerUserId: null,
        memberUserIds: ["local-owner", "user-alice"],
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
        latestSeq: 0,
        unreadCount: 0,
        mentionUnreadCount: 0,
        dmPeerUserId: null,
        memberUserIds: ["local-owner"],
      },
      {
        id: "dm_alice",
        kind: "dm",
        slug: null,
        name: null,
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
        mentionUnreadCount: 1,
        dmPeerUserId: "user-alice",
        memberUserIds: ["local-owner", "user-alice"],
      },
    ],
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
    mentionOrDmUnreadCount: 1,
    totalThreadUnreadCount: 2,
    ...overrides,
  };
}

describe("plugins/team-chat app", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    window.localStorage.clear();
    HTMLElement.prototype.scrollIntoView = vi.fn();
    globalThis.fetch = vi.fn(async (url) => {
      const target = String(url);

      if (target === "/api/v1/team/me") {
        return new Response(
          JSON.stringify({
            userId: "local-owner",
            role: "owner",
            displayName: "Alex",
            handle: "alex",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }

      if (target === "/api/v1/team/members") {
        return new Response(
          JSON.stringify({
            members: makeBootstrap().profiles,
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

  it("shows our own presence and clears it when the last user disconnects", async () => {
    const loaded = await loadPluginApp(() => import("../app.js"));

    const Presence = loaded.sidebarFooterCards.find(
      (card) => card.id === "presence",
    )!.component;

    function Harness() {
      return (
        <>
          <TeamChatRealtimeOverlay />
          <Presence experimental_placement="footer" />
        </>
      );
    }

    const slot = renderSlot(
      { component: Harness },
      {},
      {
        rpc: {
          bootstrap: () => makeBootstrap({ onlineUserIds: ["local-owner"] }),
        },
      },
    );

    expect(await screen.findByLabelText("Online in Team Chat")).toBeDefined();
    await slot.emitRealtime("chat", { type: "presence", onlineUserIds: [] });
    expect(screen.getByLabelText("Offline in Team Chat")).toBeDefined();
    await slot.emitRealtime("chat", {
      type: "presence",
      onlineUserIds: ["user-alice"],
    });
    expect(screen.getByLabelText("Offline in Team Chat")).toBeDefined();
  });

  it("registers primary rail placement, badge hook, sidebar, realtime overlay, Mod+Shift+M, and ⌘K palette provider", async () => {
    const loaded = await loadPluginApp(() => import("../app.js"));
    const chatPanel = loaded.navPanels.find((p) => p.id === "chat");

    expect(chatPanel).toBeDefined();
    expect(chatPanel?.icon).toBe("Users");
    expect(chatPanel?.experimental_railPlacement).toBe("primary");
    expect(typeof chatPanel?.experimental_useBadge).toBe("function");
    expect(typeof chatPanel?.experimental_sidebar).toBe("function");
    expect(loaded.appOverlays.some((o) => o.id === "realtime")).toBe(true);
    expect(
      loaded.commandPaletteActions.find((c) => c.id === "open-chat")
        ?.defaultShortcut,
    ).toMatchObject({ key: "m", mod: true, shift: true });
    expect(loaded.paletteProviders.some((p) => p.id === "team-chat-jump")).toBe(
      true,
    );
  });

  it.each(["bootstrap", "messages.list"])(
    "retries a failed %s read from the Team page",
    async (method) => {
      const data = makeBootstrap();
      const bootstrap = vi.fn().mockResolvedValue(data);

      const messages = vi.fn().mockResolvedValue({
        channel: data.channels[0],
        messages: [],
        hasMore: false,
      });

      const failed = method === "bootstrap" ? bootstrap : messages;
      let rejectRead!: (error: Error) => void;

      const pending = new Promise<never>((_resolve, reject) => {
        rejectRead = reject;
      });

      failed.mockReturnValueOnce(pending);
      renderSlot(
        { component: TeamChatPanel },
        { subPath: `c/${GENERAL_CHANNEL_ID}` },
        {
          rpc: {
            bootstrap,
            "messages.list": messages,
            "reads.mark": () => ({}),
            "pins.list": () => ({ messages: [] }),
          },
        },
      );
      await waitFor(() => expect(failed).toHaveBeenCalledTimes(1));
      await act(async () => {
        rejectRead(new Error("The server did not respond"));
        await pending.catch(() => {});
      });

      const retry = await screen.findByRole(
        "button",
        { name: "Retry" },
        { timeout: 10_000 },
      );

      fireEvent.click(retry);
      await waitFor(() => expect(failed).toHaveBeenCalledTimes(2), {
        timeout: 10_000,
      });
      await screen.findByText("Welcome to #general");
      expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    },
  );

  it("renders ChatSidebar with Threads unread pill, public/private channels, and online DM dot", async () => {
    const loaded = await loadPluginApp(() => import("../app.js"));
    const Sidebar = loaded.navPanels[0]!.experimental_sidebar!;
    const onNavigate = vi.fn();

    renderSlot(
      { component: Sidebar },
      { subPath: `c/${GENERAL_CHANNEL_ID}`, onNavigate },
      {
        rpc: {
          bootstrap: () => makeBootstrap(),
        },
      },
    );

    await screen.findByTestId("team-chat-sidebar");
    await screen.findByText("Threads");
    await screen.findByText("general");
    await screen.findByText("founders");
    await screen.findByText("Alice");
    expect(screen.getByText("2")).toBeTruthy();
  });

  it("renders ChannelTimeline Markdown, lightbox, reactions, and ThreadPane responsive split vs drawer", async () => {
    const bootstrap = makeBootstrap();
    const profilesById = new Map(bootstrap.profiles.map((p) => [p.userId, p]));

    const rootMessage = {
      id: "msg_root",
      channelId: GENERAL_CHANNEL_ID,
      seq: 1,
      parentMessageId: null,
      broadcastToChannel: false,
      authorUserId: "user-alice",
      body: "Hello @alex check screenshot",
      createdAt: 1_700_000_000_000,
      editedAt: null,
      deletedAt: null,
      reactions: [
        { emoji: "🚀", count: 1, userIds: ["user-alice"], reactedByMe: false },
      ],
      attachments: [
        {
          id: "att_img",
          channelId: GENERAL_CHANNEL_ID,
          messageId: "msg_root",
          uploaderUserId: "user-alice",
          status: "attached" as const,
          fileName: "preview.png",
          mime: "image/png",
          sizeBytes: 120,
          width: 100,
          height: 80,
          isImage: true,
          downloadUrl:
            "/api/v1/plugins/team-chat/http/attachments/download?id=att_img",
        },
      ],
      replyCount: 1,
      latestReplyAt: 1_700_000_060_000,
      replyParticipantUserIds: ["local-owner"],
      mentionUserIds: ["local-owner"],
      mentionsChannel: false,
    };

    const onReplyThread = vi.fn();
    const onToggleReaction = vi.fn();

    const timelineSlot = renderSlot(
      { component: ChannelTimeline },
      {
        messages: [rootMessage],
        profilesById,
        currentUserId: "local-owner",
        currentUserRole: "owner",
        lastReadSeq: 0,
        highlightMessageId: null,
        hasMore: false,
        loadingMore: false,
        onLoadMore: vi.fn(),
        onReplyThread,
        onToggleReaction,
        onEditMessage: vi.fn(async () => {}),
        onDeleteMessage: vi.fn(async () => {}),
        onCopyLink: vi.fn(),
      },
    );

    await screen.findByText("New messages");
    await screen.findByText("1 reply");
    const previewImg = screen.getByAltText("preview.png");
    expect(previewImg.getAttribute("src")).toBe(
      "/api/v1/plugins/team-chat/http/attachments/download?id=att_img&w=640",
    );
    expect(previewImg.getAttribute("srcset")).toContain("&w=320 1x");
    expect(previewImg.getAttribute("srcset")).toContain("&w=640 2x");
    expect(previewImg.getAttribute("srcset")).toContain("&w=960 3x");
    expect(previewImg.getAttribute("loading")).toBe("lazy");
    expect(previewImg.getAttribute("decoding")).toBe("async");

    fireEvent.click(screen.getByText("1 reply"));
    expect(onReplyThread).toHaveBeenCalledWith("msg_root");

    fireEvent.click(previewImg.closest("button")!);
    await screen.findByRole("dialog");
    timelineSlot.unmount();

    const threadRpcCalls: string[] = [];

    const splitSlot = renderSlot(
      { component: ThreadPane },
      {
        rootMessageId: "msg_root",
        compact: false,
        profiles: bootstrap.profiles,
        profilesById,
        channels: bootstrap.channels,
        currentUserId: "local-owner",
        currentUserRole: "owner",
        onClose: vi.fn(),
        onCopyLink: vi.fn(),
      },
      {
        rpc: {
          "messages.getThread": () => {
            threadRpcCalls.push("messages.getThread");

            return {
              rootMessage,
              replies: [],
              channelId: GENERAL_CHANNEL_ID,
              channelName: "general",
              channelKind: "public",
            };
          },
          "messages.send": () => ({ message: rootMessage }),
        },
      },
    );

    await screen.findByText("Also send to channel");
    expect(threadRpcCalls).toContain("messages.getThread");
    splitSlot.unmount();

    renderSlot(
      { component: ThreadPane },
      {
        rootMessageId: "msg_root",
        compact: true,
        profiles: bootstrap.profiles,
        profilesById,
        channels: bootstrap.channels,
        currentUserId: "local-owner",
        currentUserRole: "owner",
        onClose: vi.fn(),
        onCopyLink: vi.fn(),
      },
      {
        rpc: {
          "messages.getThread": () => ({
            rootMessage,
            replies: [],
            channelId: GENERAL_CHANNEL_ID,
            channelName: "general",
            channelKind: "public",
          }),
        },
      },
    );

    await screen.findByRole("dialog");
  });

  it("preserves localStorage draft, supports @ autocomplete + chunked file attach, and runs FTS SearchModal", async () => {
    const bootstrap = makeBootstrap();
    const profilesById = new Map(bootstrap.profiles.map((p) => [p.userId, p]));
    const onSend = vi.fn(async () => {});

    globalThis.fetch = vi.fn(async (url) => {
      const target = String(url);

      if (target.endsWith("/upload-init")) {
        return new Response(
          JSON.stringify({
            attachmentId: "att_uploaded",
            fileName: "paste.png",
            maxChunkBytes: 4 * 1024 * 1024,
          }),
          { status: 201, headers: { "content-type": "application/json" } },
        );
      }

      if (target.includes("/upload-chunk")) {
        return new Response(JSON.stringify({ ok: true, receivedBytes: 4 }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }

      if (target.endsWith("/upload-complete")) {
        return new Response(
          JSON.stringify({
            attachment: {
              id: "att_uploaded",
              channelId: GENERAL_CHANNEL_ID,
              messageId: null,
              uploaderUserId: "local-owner",
              status: "staged",
              fileName: "paste.png",
              mime: "image/png",
              sizeBytes: 4,
              width: 1,
              height: 1,
              isImage: true,
              downloadUrl:
                "/api/v1/plugins/team-chat/http/attachments/download?id=att_uploaded",
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }

      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    const { rerender } = renderSlot(
      { component: MessageComposer },
      {
        channelId: GENERAL_CHANNEL_ID,
        placeholder: "Message #general",
        profiles: bootstrap.profiles,
        channels: bootstrap.channels,
        onSend,
      },
    );

    const textarea = screen.getByPlaceholderText(
      "Message #general",
    ) as HTMLTextAreaElement;

    fireEvent.change(textarea, { target: { value: "Hello @al" } });

    await screen.findByRole("listbox", { name: "Suggestions" });
    fireEvent.click(screen.getByText("Alice").closest("button")!);
    expect(
      window.localStorage.getItem(`team-chat:draft:${GENERAL_CHANNEL_ID}`),
    ).toBe("Hello @alice ");

    rerender(
      <MessageComposer
        channelId={GENERAL_CHANNEL_ID}
        placeholder="Message #general"
        profiles={bootstrap.profiles}
        channels={bootstrap.channels}
        onSend={onSend}
      />,
    );
    expect(
      (screen.getByPlaceholderText("Message #general") as HTMLTextAreaElement)
        .value,
    ).toBe("Hello @alice ");

    const fileInput = document.querySelector(
      'input[type="file"]',
    ) as HTMLInputElement;

    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:paste-preview");
    const pasteFile = new File(["abcd"], "paste.png", { type: "image/png" });
    fireEvent.change(fileInput, { target: { files: [pasteFile] } });

    await screen.findByRole("button", { name: "Remove paste.png" });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => {
      expect(onSend).toHaveBeenCalledWith({
        body: "Hello @alice ",
        attachmentIds: ["att_uploaded"],
        broadcastToChannel: undefined,
      });
    });

    const onSelectResult = vi.fn();
    renderSlot(
      { component: SearchModal },
      {
        open: true,
        onOpenChange: vi.fn(),
        profilesById,
        onSelectResult,
      },
      {
        rpc: {
          "search.messages": () => ({
            results: [
              {
                message: {
                  id: "msg_hit",
                  channelId: GENERAL_CHANNEL_ID,
                  seq: 5,
                  parentMessageId: null,
                  broadcastToChannel: false,
                  authorUserId: "user-alice",
                  body: "deployment checklist",
                  createdAt: 1_700_000_000_000,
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
                channelName: "general",
                channelKind: "public",
                snippet: "deployment checklist",
              },
            ],
          }),
        },
      },
    );

    const searchInput = screen.getByLabelText("Search query");
    fireEvent.change(searchInput, { target: { value: "deployment" } });

    await screen.findByText("deployment checklist");
    fireEvent.click(
      screen.getByText("deployment checklist").closest("button")!,
    );
    expect(onSelectResult).toHaveBeenCalledWith(GENERAL_CHANNEL_ID, "msg_hit");
  });

  it("loads ThreadPane once without an infinite RPC loop when bootstrap invalidates", async () => {
    const bootstrap = makeBootstrap();
    const profilesById = new Map(bootstrap.profiles.map((p) => [p.userId, p]));

    const rootMessage = {
      id: "msg_root",
      channelId: GENERAL_CHANNEL_ID,
      seq: 1,
      parentMessageId: null,
      broadcastToChannel: false,
      authorUserId: "user-alice",
      body: "Thread starter",
      createdAt: 1_700_000_000_000,
      editedAt: null,
      deletedAt: null,
      reactions: [],
      attachments: [],
      replyCount: 0,
      latestReplyAt: null,
      replyParticipantUserIds: [],
      mentionUserIds: [],
      mentionsChannel: false,
    };

    const slot = renderSlot(
      { component: ThreadPane },
      {
        rootMessageId: "msg_root",
        compact: false,
        profiles: bootstrap.profiles,
        profilesById,
        channels: bootstrap.channels,
        currentUserId: "local-owner",
        currentUserRole: "owner",
        onClose: vi.fn(),
        onCopyLink: vi.fn(),
      },
      {
        rpc: {
          bootstrap: () => makeBootstrap(),
          "messages.getThread": () => ({
            rootMessage,
            replies: [],
            channelId: GENERAL_CHANNEL_ID,
            channelName: "general",
            channelKind: "public",
          }),
        },
      },
    );

    await screen.findByText("Thread starter");
    await new Promise((resolve) => setTimeout(resolve, 60));

    const getThreadCalls = slot.rpcCalls.filter(
      (call) => call.method === "messages.getThread",
    );

    expect(getThreadCalls).toHaveLength(1);
  });

  it("ignores read.updated realtime events in TeamChatPanel instead of refetching messages", async () => {
    const bootstrap = makeBootstrap();
    bootstrap.channels[0]!.unreadCount = 0;
    bootstrap.channels[0]!.lastReadSeq = 1;

    function ChatHarness() {
      return (
        <>
          <TeamChatRealtimeOverlay />
          <TeamChatPanel subPath={`c/${GENERAL_CHANNEL_ID}`} />
        </>
      );
    }

    const slot = renderSlot(
      { component: ChatHarness },
      {},
      {
        rpc: {
          bootstrap: () => bootstrap,
          "messages.list": () => ({
            channel: bootstrap.channels[0],
            messages: [
              {
                id: "msg_1",
                channelId: GENERAL_CHANNEL_ID,
                seq: 1,
                parentMessageId: null,
                broadcastToChannel: false,
                authorUserId: "user-alice",
                body: "First message",
                createdAt: 1_700_000_000_000,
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
            hasMore: false,
          }),
        },
      },
    );

    await screen.findByText("First message");

    const beforeCount = slot.rpcCalls.filter(
      (call) => call.method === "messages.list",
    ).length;

    await slot.emitRealtime("chat", {
      type: "read.updated",
      channelId: GENERAL_CHANNEL_ID,
    });

    await new Promise((resolve) => setTimeout(resolve, 40));

    const afterReadCount = slot.rpcCalls.filter(
      (call) => call.method === "messages.list",
    ).length;

    expect(afterReadCount).toBe(beforeCount);

    await slot.emitRealtime("chat", {
      type: "message.created",
      channelId: GENERAL_CHANNEL_ID,
      messageId: "msg_2",
    });

    await waitFor(() => {
      const afterMsgCount = slot.rpcCalls.filter(
        (call) => call.method === "messages.list",
      ).length;

      expect(afterMsgCount).toBe(beforeCount + 1);
    });
  });

  it("registers slack-import settingsSection, shows owner first-run offer with dismiss, and renders SlackImportView + author badges", async () => {
    const loaded = await loadPluginApp(() => import("../app.js"));
    expect(loaded.settingsSections.some((s) => s.id === "slack-import")).toBe(
      true,
    );

    const offerBootstrap = makeBootstrap({
      showSlackImportOffer: true,
      slackImportStatus: "idle",
      channels: [
        {
          ...makeBootstrap().channels[0]!,
          latestSeq: 0,
          unreadCount: 0,
        },
      ],
    });

    const dismissedCalls: string[] = [];
    renderSlot(
      { component: TeamChatPanel },
      { subPath: `c/${GENERAL_CHANNEL_ID}` },
      {
        rpc: {
          bootstrap: () => offerBootstrap,
          "messages.list": () => ({
            channel: offerBootstrap.channels[0],
            messages: [],
            hasMore: false,
          }),
          "slackImport.dismiss": () => {
            dismissedCalls.push("dismissed");

            return { ok: true };
          },
        },
      },
    );

    expect(await screen.findByTestId("slack-first-run-offer")).toBeTruthy();
    expect(screen.getByText("Migrating from Slack?")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Skip — start fresh" }));
    await waitFor(() => expect(dismissedCalls).toHaveLength(1));

    cleanup();

    const importedBootstrap = makeBootstrap({
      profiles: [
        ...makeBootstrap().profiles,
        {
          userId: "slack:T1:U_BOT",
          handle: "deploybot",
          displayName: "Deploy Bot",
          avatarUrl: null,
          role: "member",
          source: "slack_bot",
        },
      ],
    });

    renderSlot(
      { component: ChannelTimeline },
      {
        messages: [
          {
            id: "msg_bot",
            channelId: GENERAL_CHANNEL_ID,
            seq: 2,
            parentMessageId: null,
            broadcastToChannel: false,
            authorUserId: "slack:T1:U_BOT",
            body: "Deployed release",
            createdAt: 1_700_000_000_000,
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
        profilesById: new Map(
          importedBootstrap.profiles.map((p) => [p.userId, p]),
        ),
        currentUserId: "local-owner",
        currentUserRole: "owner",
        lastReadSeq: 2,
        highlightMessageId: null,
        hasMore: false,
        loadingMore: false,
        onLoadMore: vi.fn(),
        onReplyThread: vi.fn(),
        onToggleReaction: vi.fn(),
        onEditMessage: vi.fn(async () => undefined),
        onDeleteMessage: vi.fn(async () => undefined),
        onCopyLink: vi.fn(),
      },
      {},
    );

    expect(await screen.findByText("Bot")).toBeTruthy();
    cleanup();

    renderSlot(
      { component: SlackImportView },
      {},
      {
        rpc: {
          bootstrap: () => makeBootstrap(),
          "slackImport.getState": () => ({
            job: {
              id: "imp_1",
              status: "scanned",
              uploadId: "slk_1",
              slackTeamId: "T1",
              slackTeamName: "Acme Slack",
              exportScope: "full_with_private_and_dms",
              perFileCapBytes: 100 * 1024 * 1024,
              totalBudgetBytes: 1024 * 1024 * 1024,
              summary: {
                slackTeamId: "T1",
                slackTeamName: "Acme Slack",
                exportScope: "full_with_private_and_dms",
                dateRangeMinMs: 1_700_000_000_000,
                dateRangeMaxMs: 1_700_100_000_000,
                publicChannelCount: 3,
                privateChannelCount: 2,
                dmCount: 4,
                mpimCount: 1,
                skippedArchivedCount: 2,
                skippedEmptyOrSlackbotDmCount: 1,
                activeHumanUserCount: 5,
                botUserCount: 1,
                deletedUserCount: 0,
                externalUserCount: 0,
                totalMessages: 420,
                eligibleFileCount: 12,
                eligibleFileBytes: 10_485_760,
                oversizedFileCount: 0,
                unknownSizeFileCount: 0,
                freeDiskBytes: 50_000_000_000,
                maxAllowedBudgetBytes: 30_000_000_000,
                channels: [
                  {
                    slackChannelId: "C1",
                    name: "general",
                    slackKind: "public",
                    isGeneral: true,
                    memberCount: 5,
                    messageCount: 200,
                    fileCount: 4,
                    fileBytes: 2_000_000,
                    oversizedCount: 0,
                  },
                ],
              },
              progress: null,
              errorMessage: null,
              createdAt: 1_700_000_000_000,
              updatedAt: 1_700_000_000_000,
              completedAt: null,
            },
            identities: [],
            skippedFilesCount: 0,
            showFirstRunOffer: false,
            freeDiskBytes: 50_000_000_000,
            maxAllowedBudgetBytes: 30_000_000_000,
          }),
        },
      },
    );

    expect(await screen.findByText("Ready to import: Acme Slack")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Import Workspace" }),
    ).toBeTruthy();
    expect(screen.getByText("Customize import limits & channels")).toBeTruthy();
  });

  it("sends, reacts, edits, deletes messages and dismisses Slack offer optimistically with rollback on failure", async () => {
    const bootstrap = makeBootstrap({
      showSlackImportOffer: true,
      channels: [
        {
          ...makeBootstrap().channels[0]!,
          latestSeq: 1,
          lastReadSeq: 1,
          unreadCount: 0,
        },
      ],
    });

    let rejectSend!: (err: Error) => void;
    let rejectReact!: (err: Error) => void;
    let rejectEdit!: (err: Error) => void;
    let rejectDelete!: (err: Error) => void;
    let rejectDismiss!: (err: Error) => void;

    renderSlot(
      { component: TeamChatPanel },
      { subPath: `c/${GENERAL_CHANNEL_ID}` },
      {
        rpc: {
          bootstrap: () => bootstrap,
          "messages.list": () => ({
            channel: bootstrap.channels[0],
            messages: [
              {
                id: "msg_1",
                channelId: GENERAL_CHANNEL_ID,
                seq: 1,
                parentMessageId: null,
                broadcastToChannel: false,
                authorUserId: "local-owner",
                body: "Original message",
                createdAt: 1_700_000_000_000,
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
            hasMore: false,
          }),
          "messages.send": () =>
            new Promise((_, reject) => {
              rejectSend = reject;
            }),
          "reactions.toggle": () =>
            new Promise((_, reject) => {
              rejectReact = reject;
            }),
          "messages.edit": () =>
            new Promise((_, reject) => {
              rejectEdit = reject;
            }),
          "messages.delete": () =>
            new Promise((_, reject) => {
              rejectDelete = reject;
            }),
          "slackImport.dismiss": () =>
            new Promise((_, reject) => {
              rejectDismiss = reject;
            }),
        },
      },
    );

    await screen.findByText("Original message");
    expect(screen.getByTestId("slack-first-run-offer")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Skip — start fresh" }));
    expect(screen.queryByTestId("slack-first-run-offer")).toBeNull();
    await waitFor(() => expect(rejectDismiss).toBeTypeOf("function"));
    rejectDismiss(new Error("Dismiss failed"));
    await screen.findByTestId("slack-first-run-offer");
    expect(screen.getByText("Dismiss failed")).toBeTruthy();

    const textarea = screen.getByPlaceholderText(
      "Message #general",
    ) as HTMLTextAreaElement;

    fireEvent.change(textarea, { target: { value: "Optimistic hello" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(screen.getByText("Optimistic hello")).toBeTruthy();
    expect(textarea.value).toBe("");

    await waitFor(() => expect(rejectSend).toBeTypeOf("function"));
    rejectSend(new Error("Send failed"));
    await waitFor(() => {
      expect(textarea.value).toBe("Optimistic hello");
      expect(screen.getAllByText("Optimistic hello")).toHaveLength(1);
      expect(screen.getByText("Send failed")).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "React 👍" }));
    expect(screen.getByText("1")).toBeTruthy();
    await waitFor(() => expect(rejectReact).toBeTypeOf("function"));
    rejectReact(new Error("Reaction failed"));
    await waitFor(() => {
      expect(screen.queryByText("1")).toBeNull();
      expect(screen.getByText("Reaction failed")).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "Edit message" }));
    const editBox = screen.getByDisplayValue("Original message");
    fireEvent.change(editBox, { target: { value: "Edited body" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(screen.getByText("Edited body")).toBeTruthy();
    await waitFor(() => expect(rejectEdit).toBeTypeOf("function"));
    rejectEdit(new Error("Edit failed"));
    await waitFor(() => {
      expect(screen.getByText("Original message")).toBeTruthy();
      expect(screen.getByText("Edit failed")).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "Delete message" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(screen.getByText("This message was deleted.")).toBeTruthy();
    await waitFor(() => expect(rejectDelete).toBeTypeOf("function"));
    rejectDelete(new Error("Delete failed"));
    await waitFor(() => {
      expect(screen.getByText("Original message")).toBeTruthy();
      expect(screen.getByText("Delete failed")).toBeTruthy();
    });
  });

  it("mutes, leaves, and creates channels optimistically in ChatSidebar with rollback", async () => {
    const bootstrap = makeBootstrap();
    let rejectMute!: (err: Error) => void;
    let rejectCreate!: (err: Error) => void;

    renderSlot(
      { component: ChatSidebar },
      { subPath: `c/${GENERAL_CHANNEL_ID}`, onNavigate: vi.fn() },
      {
        rpc: {
          bootstrap: () => bootstrap,
          "channels.update": () =>
            new Promise((_, reject) => {
              rejectMute = reject;
            }),
          "channels.create": () =>
            new Promise((_, reject) => {
              rejectCreate = reject;
            }),
        },
      },
    );

    await screen.findByText("general");

    fireEvent.click(screen.getByRole("button", { name: "Mute general" }));
    expect(screen.getByRole("button", { name: "Unmute general" })).toBeTruthy();
    await waitFor(() => expect(rejectMute).toBeTypeOf("function"));
    rejectMute(new Error("Mute failed"));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Mute general" })).toBeTruthy();
      expect(screen.getByText("Mute failed")).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "Create channel" }));
    fireEvent.change(screen.getByLabelText("Channel name"), {
      target: { value: "design-crit" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    expect(screen.getByText("design-crit")).toBeTruthy();
    await waitFor(() => expect(rejectCreate).toBeTypeOf("function"));
    rejectCreate(new Error("Create failed"));
    await waitFor(() => {
      expect(screen.queryByText("design-crit")).toBeNull();
      expect(screen.getByText("Create failed")).toBeTruthy();
    });
  });

  it("reveals touch message actions via Message actions button and long-press, and keeps sidebar Mute/Leave visible on touch (ENG-08)", async () => {
    const bootstrap = makeBootstrap();
    const profilesById = new Map(bootstrap.profiles.map((p) => [p.userId, p]));
    const onToggleReaction = vi.fn();

    const message = {
      id: "msg_touch",
      channelId: GENERAL_CHANNEL_ID,
      seq: 1,
      parentMessageId: null,
      broadcastToChannel: false,
      authorUserId: "local-owner",
      body: "Touch action verification message",
      createdAt: 1_700_000_000_000,
      editedAt: null,
      deletedAt: null,
      reactions: [],
      attachments: [],
      replyCount: 0,
      latestReplyAt: null,
      replyParticipantUserIds: [],
      mentionUserIds: [],
      mentionsChannel: false,
    };

    const timelineSlot = renderSlot(
      { component: ChannelTimeline },
      {
        messages: [message],
        profilesById,
        currentUserId: "local-owner",
        currentUserRole: "owner",
        lastReadSeq: 1,
        highlightMessageId: null,
        hasMore: false,
        loadingMore: false,
        onLoadMore: vi.fn(),
        onReplyThread: vi.fn(),
        onToggleReaction,
        onEditMessage: vi.fn(async () => {}),
        onDeleteMessage: vi.fn(async () => {}),
        onCopyLink: vi.fn(),
      },
    );

    const touchTrigger = await screen.findByRole("button", {
      name: "Message actions",
    });

    expect(touchTrigger.className).toContain(
      "[@media(hover:none)]:inline-flex",
    );
    expect(touchTrigger.className).toContain("pointer-coarse:inline-flex");
    expect(touchTrigger.getAttribute("aria-expanded")).toBe("false");

    const reactBtn = screen.getByRole("button", { name: "React 🚀" });
    const toolbar = reactBtn.parentElement!;
    expect(toolbar.className).toContain("opacity-0");

    fireEvent.click(touchTrigger);
    expect(touchTrigger.getAttribute("aria-expanded")).toBe("true");
    expect(toolbar.className).toContain("pointer-events-auto");
    expect(toolbar.className).toContain("opacity-100");

    fireEvent.click(reactBtn);
    expect(onToggleReaction).toHaveBeenCalledWith("msg_touch", "🚀");
    expect(touchTrigger.getAttribute("aria-expanded")).toBe("false");

    vi.useFakeTimers();

    class TouchPointerEvent extends MouseEvent {
      readonly pointerType: string;
      constructor(type: string, init: PointerEventInit = {}) {
        super(type, init);
        this.pointerType = init.pointerType ?? "touch";
      }
    }

    vi.stubGlobal("PointerEvent", TouchPointerEvent);

    try {
      const row = screen.getByTestId("message-row-msg_touch");
      fireEvent.pointerDown(row, {
        pointerType: "touch",
        clientX: 20,
        clientY: 20,
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(460);
      });
      expect(touchTrigger.getAttribute("aria-expanded")).toBe("true");
      fireEvent.keyDown(document, { key: "Escape" });
      expect(touchTrigger.getAttribute("aria-expanded")).toBe("false");
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }

    timelineSlot.unmount();

    const sidebarSlot = renderSlot(
      { component: ChatSidebar },
      { subPath: `c/${GENERAL_CHANNEL_ID}`, onNavigate: vi.fn() },
      { rpc: { bootstrap: () => bootstrap } },
    );

    const muteBtn = await screen.findByRole("button", { name: "Mute general" });
    expect(muteBtn.className).toContain("[@media(hover:none)]:opacity-100");
    expect(muteBtn.className).toContain("pointer-coarse:opacity-100");

    const leaveBtn = screen.getByRole("button", { name: "Leave founders" });
    expect(leaveBtn.className).toContain("[@media(hover:none)]:opacity-100");
    expect(leaveBtn.className).toContain("pointer-coarse:opacity-100");

    sidebarSlot.unmount();
  });
  it("puts scoped channels first with Other channels folded and DMs still visible", async () => {
    const bootstrap = makeBootstrap();
    bootstrap.channels[0]!.projectId = "project-one";
    bootstrap.channels[1]!.projectId = "project-two";
    renderSlot(
      { component: ChatSidebar },
      { subPath: `c/${GENERAL_CHANNEL_ID}`, onNavigate: vi.fn() },
      {
        projectScope: { projectId: "project-one" },
        rpc: { bootstrap: () => bootstrap },
      },
    );
    await screen.findByText("general");
    expect(screen.queryByText("founders")).toBeNull();
    expect(screen.getByText("Alice")).toBeTruthy();
    const other = screen.getByRole("button", { name: "Other channels" });
    expect(other.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(other);
    expect(screen.getByText("founders")).toBeTruthy();
    expect(other.getAttribute("aria-expanded")).toBe("true");
    expect(
      screen
        .getByText("general")
        .compareDocumentPosition(screen.getByText("founders")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("creates a channel in the scoped project and exposes the project field", async () => {
    const bootstrap = makeBootstrap();
    const create = vi.fn(() => new Promise(() => {}));
    renderSlot(
      { component: ChatSidebar },
      { subPath: `c/${GENERAL_CHANNEL_ID}`, onNavigate: vi.fn() },
      {
        projectScope: { projectId: "project-one" },
        sidebarThreads: {
          projects: [
            {
              id: "project-one",
              name: "Project One",
              isPersonal: false,
              href: "/projects/project-one",
              settingsHref: "/projects/project-one/settings",
            },
          ],
        },
        rpc: { bootstrap: () => bootstrap, "channels.create": create },
      },
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Create channel" }),
    );
    expect(
      screen.getByRole("combobox", { name: "Channel project" }).textContent,
    ).toBe("Project One");
    fireEvent.change(screen.getByLabelText("Channel name"), {
      target: { value: "Scoped channel" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() =>
      expect(create).toHaveBeenCalledWith(
        expect.objectContaining({
          name: "Scoped channel",
          projectId: "project-one",
        }),
      ),
    );
  });

  it("saves a changed channel project from channel details", async () => {
    const bootstrap = makeBootstrap();
    bootstrap.channels[0]!.projectId = "project-one";
    const update = vi.fn(() => new Promise(() => {}));
    renderSlot(
      { component: TeamChatPanel },
      { subPath: `c/${GENERAL_CHANNEL_ID}` },
      {
        sidebarThreads: {
          projects: [
            {
              id: "project-one",
              name: "Project One",
              isPersonal: false,
              href: "/projects/project-one",
              settingsHref: "/projects/project-one/settings",
            },
          ],
        },
        rpc: {
          bootstrap: () => bootstrap,
          "messages.list": () => ({
            channel: bootstrap.channels[0],
            messages: [],
            hasMore: false,
          }),
          "channels.update": update,
        },
      },
    );
    fireEvent.click(await screen.findByTitle("Edit topic & details"));
    const project = screen.getByRole("combobox", { name: "Channel project" });
    expect(project.textContent).toBe("Project One");
    fireEvent.click(project);
    fireEvent.click(await screen.findByRole("option", { name: "No project" }));
    fireEvent.click(screen.getByRole("button", { name: "Save details" }));
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith(
        expect.objectContaining({
          channelId: GENERAL_CHANNEL_ID,
          projectId: null,
        }),
      ),
    );
  });

  it("wires regular, archived and DM channel destinations while keeping Mute independent", async () => {
    const bootstrap = makeBootstrap();
    bootstrap.archivedChannels = [
      {
        ...bootstrap.channels[0]!,
        id: "archived",
        name: "Archived channel",
        archivedAt: 1,
      },
    ];

    const update = vi.fn(async () => ({
      channel: { ...bootstrap.channels[0]!, muted: true },
    }));

    const slot = renderSlot(
      { component: ChatSidebar },
      { subPath: `c/${GENERAL_CHANNEL_ID}`, onNavigate: vi.fn() },
      { rpc: { bootstrap: () => bootstrap, "channels.update": update } },
    );

    await screen.findByText("general");
    const details = screen.getByText("Archived (1)").closest("details");

    if (!details) throw new Error("Archived channel section missing");
    details.open = true;

    for (const [name, channelId] of [
      ["general", GENERAL_CHANNEL_ID],
      ["Alice", "dm_alice"],
      ["Archived channel", "archived"],
    ]) {
      const button = screen.getByText(name).closest("button");

      if (!button) throw new Error("Channel route button missing");
      fireEvent.click(button, { metaKey: true });
      expect(slot.navigateCalls.at(-1)).toMatchObject({
        method: "experimental_openPaneBeside",
        options: { panelPath: "chat", subPath: `c/${channelId}` },
      });
    }

    const before = slot.navigateCalls.length;
    fireEvent.click(screen.getByRole("button", { name: "Mute general" }), {
      metaKey: true,
    });
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith({
        channelId: GENERAL_CHANNEL_ID,
        muted: true,
      }),
    );
    expect(slot.navigateCalls).toHaveLength(before);
  });
});

it("marks only mentions and DMs as waiting while keeping thread replies informational", () => {
  expect(
    teamChatBadge({
      mentionOrDmUnreadCount: 2,
      totalThreadUnreadCount: 7,
      totalUnreadCount: 12,
    }),
  ).toMatchObject({ count: 2, tone: "attention" });
  expect(
    teamChatBadge({
      mentionOrDmUnreadCount: 0,
      totalThreadUnreadCount: 7,
      totalUnreadCount: 12,
    }),
  ).toMatchObject({
    count: 12,
    tone: "info",
    label: expect.stringContaining("7 unread thread replies"),
  });
});
