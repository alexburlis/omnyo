// @vitest-environment jsdom
import {
  act,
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
  type ChannelSummary,
  type MessageSummary,
  type TeamChatBootstrap,
} from "../contract-shared.js";
import { TeamChatPanel } from "../app.js";
import { ChannelTimeline } from "../app/ChannelTimeline.js";
import { ChatMarkdown } from "../app/ChatMarkdown.js";
import { ChatSidebar } from "../app/ChatSidebar.js";
import { avatarTintStyle } from "../app/depth.js";
import { MessageComposer } from "../app/MessageComposer.js";
import { SearchModal } from "../app/SearchModal.js";
import { SlackImportView } from "../app/SlackImportView.js";
import { ThreadsView } from "../app/ThreadsView.js";

function makeChannel(
  id: string,
  name: string | null,
  overrides?: Partial<ChannelSummary>,
): ChannelSummary {
  return {
    id,
    kind: "public",
    slug: name ? name.toLowerCase() : null,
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
    memberUserIds: ["local-owner", "user-alice"],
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
      makeChannel(GENERAL_CHANNEL_ID, "general", {
        projectId: "proj-1",
        topic: "Daily standup",
      }),
      makeChannel("ch_design", "design", {
        projectId: "proj-1",
        topic: "Design critiques",
      }),
      makeChannel("ch_other", "backend-ops", {
        projectId: "proj-2",
        kind: "private",
        topic: "Database maintenance",
      }),
      makeChannel("dm_alice", null, {
        kind: "dm",
        slug: null,
        dmPeerUserId: "user-alice",
        memberUserIds: ["local-owner", "user-alice"],
      }),
    ],
    archivedChannels: [
      makeChannel("ch_arch", "legacy-alerts", {
        archivedAt: 1_700_000_050_000,
        topic: "Old alerts",
      }),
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
    totalUnreadCount: 0,
    mentionOrDmUnreadCount: 0,
    totalThreadUnreadCount: 0,
    ...overrides,
  };
}

describe("plugins/team-chat clean-room UI redesign", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    window.localStorage.clear();
    HTMLElement.prototype.scrollIntoView = vi.fn();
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
    vi.useRealTimers();
  });

  it("shows message skeletons immediately and conversation context before messages settle", async () => {
    let resolveMessages!: (value: unknown) => void;

    const pendingMessages = new Promise((resolve) => {
      resolveMessages = resolve;
    });

    const data = makeBootstrap();
    renderSlot(
      { component: TeamChatPanel },
      { subPath: `c/${GENERAL_CHANNEL_ID}` },
      {
        rpc: {
          bootstrap: () => data,
          "messages.list": () => pendingMessages,
          "reads.mark": () => ({}),
        },
      },
    );
    expect(
      screen.getByRole("status", { name: "Loading messages" }),
    ).toBeTruthy();
    await screen.findByPlaceholderText("Message #general");
    expect(
      screen.getByRole("status", { name: "Loading messages" }),
    ).toBeTruthy();
    expect(screen.queryByText("Welcome to #general")).toBeNull();
    resolveMessages({
      channel: data.channels[0],
      messages: [makeMessage("progressive", GENERAL_CHANNEL_ID, 1)],
      hasMore: false,
    });
    await screen.findByText("Message progressive");
  });

  it("shows threads independently while bootstrap is pending and preserves them when it fails", async () => {
    let rejectBootstrap!: (error: Error) => void;

    const bootstrap = new Promise((_, reject) => {
      rejectBootstrap = reject;
    });

    const threads = vi.fn(() => ({
      threads: [
        {
          rootMessage: makeMessage("independent", GENERAL_CHANNEL_ID, 1),
          replies: [],
          channelId: GENERAL_CHANNEL_ID,
          channelName: "general",
          channelKind: "public",
          unreadCount: 0,
        },
      ],
      totalThreadUnreadCount: 0,
    }));

    renderSlot(
      { component: TeamChatPanel },
      { subPath: "threads" },
      {
        rpc: { bootstrap: () => bootstrap, "threads.listMine": threads },
      },
    );
    await screen.findByText("Message independent");
    expect(threads).toHaveBeenCalledTimes(1);
    rejectBootstrap(new Error("Bootstrap denied. Request ID: team-bootstrap"));
    await screen.findByText("Bootstrap denied. Request ID: team-bootstrap");
    expect(screen.getByText("Message independent")).toBeTruthy();
  });

  it("keeps messages and the composer draft when pins fail and retries only pins", async () => {
    const data = makeBootstrap();

    const messages = vi.fn(() => ({
      channel: data.channels[0],
      messages: [makeMessage("ready", GENERAL_CHANNEL_ID, 1)],
      hasMore: false,
    }));

    const pins = vi
      .fn()
      .mockRejectedValueOnce(new Error("Pins denied. Request ID: team-pins"))
      .mockResolvedValue({ messages: [] });

    renderSlot(
      { component: TeamChatPanel },
      { subPath: `c/${GENERAL_CHANNEL_ID}` },
      {
        rpc: {
          bootstrap: () => data,
          "messages.list": messages,
          "pins.list": pins,
          "reads.mark": () => ({}),
        },
      },
    );
    await screen.findByText("Message ready");
    const composer = screen.getByPlaceholderText("Message #general");
    fireEvent.change(composer, { target: { value: "Keep this draft" } });
    fireEvent.click(screen.getByRole("button", { name: "Pinned messages" }));
    await screen.findByText("Pins denied. Request ID: team-pins");
    expect(screen.getByText("Message ready")).toBeTruthy();
    expect((composer as HTMLTextAreaElement).value).toBe("Keep this draft");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await screen.findByText("No pinned messages in this conversation yet.");
    expect(pins).toHaveBeenCalledTimes(2);
    expect(messages).toHaveBeenCalledTimes(1);
  });

  it("shows export controls while independent importer metadata is pending", async () => {
    renderSlot(
      { component: SlackImportView },
      { initialTab: "export" },
      {
        rpc: {
          bootstrap: () => makeBootstrap(),
          "slackImport.getState": () => new Promise(() => {}),
        },
      },
    );
    await screen.findByRole("button", { name: "Generate Slack Export ZIP" });
    expect(
      screen.queryByRole("status", { name: "Loading Slack importer" }),
    ).toBeNull();
  });

  it("shows the search failure and retries instead of reporting no matches", async () => {
    const search = vi
      .fn()
      .mockRejectedValueOnce(
        new Error("Search unavailable. Request ID: team-search"),
      )
      .mockResolvedValue({ results: [] });

    renderSlot(
      { component: SearchModal },
      {
        open: true,
        onOpenChange: vi.fn(),
        profilesById: new Map(),
        onSelectResult: vi.fn(),
      },
      {
        rpc: { "search.messages": search },
      },
    );
    fireEvent.change(
      screen.getByPlaceholderText("Search channels and direct messages…"),
      {
        target: { value: "missing" },
      },
    );
    await screen.findByText("Search unavailable. Request ID: team-search");
    expect(screen.queryByText("No matching messages found.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await screen.findByText("No matching messages found.");
    expect(search).toHaveBeenCalledTimes(2);
  });

  it("aborts a hanging roster read after five seconds without hiding export controls", async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    globalThis.fetch = vi.fn((_url, options) => {
      signal = options?.signal ?? undefined;

      return new Promise<Response>(() => {});
    });
    await act(async () => {
      renderSlot(
        { component: SlackImportView },
        { initialTab: "export" },
        {
          rpc: {
            bootstrap: () => makeBootstrap(),
            "slackImport.getState": () => new Promise(() => {}),
          },
        },
      );
    });
    expect(
      screen.getByRole("button", { name: "Generate Slack Export ZIP" }),
    ).toBeTruthy();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(signal?.aborted).toBe(true);
    expect(screen.getByRole("alert").textContent).toContain(
      "Loading teammates took longer than 5 seconds.",
    );
    expect(
      screen.getByRole("button", { name: "Generate Slack Export ZIP" }),
    ).toBeTruthy();
  });

  it("filters conversations client-side across channels, Other channels, Archived, and DM handles with 0 RPC calls", async () => {
    const bootstrap = makeBootstrap();

    const slot = renderSlot(
      { component: ChatSidebar },
      { subPath: `c/${GENERAL_CHANNEL_ID}`, onNavigate: vi.fn() },
      {
        projectScope: { projectId: "proj-1" },
        rpc: { bootstrap: () => bootstrap },
      },
    );

    await screen.findByText("general");
    const rpcCountAfterLoad = slot.rpcCalls.length;

    expect(screen.queryByText("backend-ops")).toBeNull();
    expect(
      screen.getByText("Archived (1)").closest("details")?.open,
    ).toBeFalsy();

    const filterInput = screen.getByLabelText("Find a conversation");

    fireEvent.change(filterInput, { target: { value: "database" } });
    expect(screen.getByText("backend-ops")).toBeTruthy();
    expect(screen.queryByText("general")).toBeNull();
    expect(slot.rpcCalls).toHaveLength(rpcCountAfterLoad);

    fireEvent.change(filterInput, { target: { value: "legacy" } });
    expect(screen.getByText("legacy-alerts")).toBeTruthy();
    expect(screen.getByText("Archived (1)").closest("details")?.open).toBe(
      true,
    );

    fireEvent.change(filterInput, { target: { value: "alice" } });
    expect(screen.getByText("Alice")).toBeTruthy();
    expect(screen.queryByText("general")).toBeNull();

    fireEvent.change(filterInput, { target: { value: "nonexistent-xyz" } });
    expect(screen.getByText("No matching conversations")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect((filterInput as HTMLInputElement).value).toBe("");
    expect(screen.getByText("general")).toBeTruthy();
    expect(screen.queryByText("backend-ops")).toBeNull();
    expect(slot.rpcCalls).toHaveLength(rpcCountAfterLoad);
  });

  it("collapses and expands sidebar sections and stars/unstars conversations between header and Starred section", async () => {
    const bootstrap = makeBootstrap({
      initialChannelMessages: {
        channelId: GENERAL_CHANNEL_ID,
        messages: [],
        hasMore: false,
      },
    });

    function DualHarness({ subPath }: { subPath: string }) {
      return (
        <>
          <ChatSidebar subPath={subPath} onNavigate={vi.fn()} />
          <TeamChatPanel subPath={subPath} />
        </>
      );
    }

    renderSlot(
      { component: DualHarness },
      { subPath: `c/${GENERAL_CHANNEL_ID}` },
      {
        rpc: {
          bootstrap: () => bootstrap,
          "messages.list": () => ({
            channel: bootstrap.channels[0],
            messages: [],
            hasMore: false,
          }),
        },
      },
    );

    await screen.findByTestId("team-chat-panel");

    expect(screen.queryByRole("region", { name: "Starred" })).toBeNull();

    const starBtn = screen.getByRole("button", { name: "Star conversation" });
    expect(starBtn.getAttribute("aria-pressed")).toBe("false");

    fireEvent.click(starBtn);

    expect(
      screen
        .getByRole("button", { name: "Unstar conversation" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(window.localStorage.getItem("team-chat:starred-channels")).toBe(
      JSON.stringify([GENERAL_CHANNEL_ID]),
    );

    const starredRegion = screen.getByRole("region", { name: "Starred" });
    const channelsRegion = screen.getByRole("region", { name: "Channels" });

    expect(within(starredRegion).getByText("general")).toBeTruthy();
    expect(within(channelsRegion).getByText("general")).toBeTruthy();
    expect(
      within(starredRegion).queryByRole("button", { name: "Mute general" }),
    ).toBeNull();
    expect(
      screen.getAllByRole("button", { name: "Mute general" }),
    ).toHaveLength(1);

    const channelsToggle = within(channelsRegion).getByRole("button", {
      name: "Channels",
    });

    expect(channelsToggle.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(channelsToggle);
    expect(channelsToggle.getAttribute("aria-expanded")).toBe("false");
    expect(within(channelsRegion).queryByText("general")).toBeNull();

    fireEvent.change(screen.getByLabelText("Find a conversation"), {
      target: { value: "general" },
    });
    expect(within(channelsRegion).getByText("general")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    fireEvent.click(channelsToggle);
    expect(within(channelsRegion).getByText("general")).toBeTruthy();

    fireEvent.click(
      screen.getByRole("button", { name: "Unstar conversation" }),
    );
    expect(screen.queryByRole("region", { name: "Starred" })).toBeNull();
    expect(
      window.localStorage.getItem("team-chat:starred-channels"),
    ).toBeNull();
  });

  it("renders conditional bookmark bar only when bookmarks exist and preserves accessible Details name", async () => {
    const withoutBookmarks = makeBootstrap({
      initialChannelMessages: {
        channelId: GENERAL_CHANNEL_ID,
        messages: [],
        hasMore: false,
      },
    });

    const slot = renderSlot(
      { component: TeamChatPanel },
      { subPath: `c/${GENERAL_CHANNEL_ID}` },
      {
        rpc: {
          bootstrap: () => withoutBookmarks,
        },
      },
    );

    await screen.findByTestId("team-chat-panel");
    expect(screen.queryByRole("button", { name: "Add bookmark" })).toBeNull();
    expect(screen.getByRole("button", { name: "Details" })).toBeTruthy();
    slot.unmount();

    const withBookmarks = makeBootstrap({
      channels: [
        makeChannel(GENERAL_CHANNEL_ID, "general", {
          bookmarks: [
            {
              id: "bm_1",
              channelId: GENERAL_CHANNEL_ID,
              title: "Engineering Handbook",
              url: "https://example.com/handbook",
              emoji: null,
              kind: "link",
              createdBy: "local-owner",
              createdAt: 1_700_000_000_000,
            },
          ],
        }),
      ],
      initialChannelMessages: {
        channelId: GENERAL_CHANNEL_ID,
        messages: [],
        hasMore: false,
      },
    });

    renderSlot(
      { component: TeamChatPanel },
      { subPath: `c/${GENERAL_CHANNEL_ID}` },
      {
        rpc: {
          bootstrap: () => withBookmarks,
        },
      },
    );

    const link = await screen.findByRole("link", {
      name: "Engineering Handbook",
    });

    expect(link.getAttribute("href")).toBe("https://example.com/handbook");
    expect(screen.getByRole("button", { name: "Add bookmark" })).toBeTruthy();
  });

  it("toggles MessageComposer formatting toolbar, applies selection-aware markdown helpers, emoji picker, and @ quick insert", async () => {
    const bootstrap = makeBootstrap();

    const slot = renderSlot(
      { component: MessageComposer },
      {
        channelId: GENERAL_CHANNEL_ID,
        placeholder: "Message #general",
        profiles: bootstrap.profiles,
        channels: bootstrap.channels,
        onSend: vi.fn(async () => {}),
      },
    );

    const toggleToolbar = screen.getByRole("button", {
      name: "Toggle formatting toolbar",
    });

    expect(toggleToolbar.getAttribute("aria-pressed")).toBe("false");
    expect(screen.queryByRole("toolbar", { name: "Formatting" })).toBeNull();

    fireEvent.click(toggleToolbar);
    expect(toggleToolbar.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("toolbar", { name: "Formatting" })).toBeTruthy();

    const textarea = screen.getByPlaceholderText(
      "Message #general",
    ) as HTMLTextAreaElement;

    fireEvent.change(textarea, { target: { value: "hello world" } });
    textarea.setSelectionRange(6, 11);
    fireEvent.click(screen.getByRole("button", { name: "Bold" }));
    expect(textarea.value).toBe("hello **world**");
    expect(textarea.selectionStart).toBe(8);
    expect(textarea.selectionEnd).toBe(13);

    fireEvent.change(textarea, { target: { value: "note" } });
    textarea.setSelectionRange(0, 4);
    fireEvent.click(screen.getByRole("button", { name: "Italic" }));
    expect(textarea.value).toBe("*note*");

    fireEvent.change(textarea, { target: { value: "old" } });
    textarea.setSelectionRange(0, 3);
    fireEvent.click(screen.getByRole("button", { name: "Strikethrough" }));
    expect(textarea.value).toBe("~~old~~");

    fireEvent.change(textarea, { target: { value: "docs" } });
    textarea.setSelectionRange(0, 4);
    fireEvent.click(screen.getByRole("button", { name: "Insert link" }));
    expect(textarea.value).toBe("[docs](https://)");
    expect(textarea.selectionStart).toBe(7);
    expect(textarea.selectionEnd).toBe(15);

    fireEvent.change(textarea, { target: { value: "one\ntwo" } });
    textarea.setSelectionRange(0, 7);
    fireEvent.click(screen.getByRole("button", { name: "Bulleted list" }));
    expect(textarea.value).toBe("- one\n- two");

    fireEvent.change(textarea, { target: { value: "one\ntwo" } });
    textarea.setSelectionRange(0, 7);
    fireEvent.click(screen.getByRole("button", { name: "Numbered list" }));
    expect(textarea.value).toBe("1. one\n2. two");

    fireEvent.change(textarea, { target: { value: "quote" } });
    textarea.setSelectionRange(0, 5);
    fireEvent.click(screen.getByRole("button", { name: "Blockquote" }));
    expect(textarea.value).toBe("> quote");

    fireEvent.change(textarea, { target: { value: "fn()" } });
    textarea.setSelectionRange(0, 4);
    fireEvent.click(screen.getByRole("button", { name: "Inline code" }));
    expect(textarea.value).toBe("`fn()`");

    fireEvent.change(textarea, { target: { value: "let x = 1;" } });
    textarea.setSelectionRange(0, 10);
    fireEvent.click(screen.getByRole("button", { name: "Code block" }));
    expect(textarea.value).toBe("```\nlet x = 1;\n```");

    fireEvent.change(textarea, { target: { value: "Ship " } });
    textarea.setSelectionRange(5, 5);
    fireEvent.click(screen.getByRole("button", { name: "Insert emoji" }));
    const emojiDialog = screen.getByRole("dialog", { name: "Emoji picker" });
    const composer = screen.getByTestId("team-chat-composer");
    expect(composer.contains(emojiDialog)).toBe(false);
    expect(emojiDialog.hasAttribute("data-omnyo-portaled-overlay")).toBe(true);
    fireEvent.click(
      within(emojiDialog).getByRole("button", { name: ":rocket:" }),
    );
    expect(textarea.value).toBe("Ship 🚀");
    expect(screen.queryByRole("dialog", { name: "Emoji picker" })).toBeNull();

    fireEvent.change(textarea, { target: { value: "Ping " } });
    textarea.setSelectionRange(5, 5);
    fireEvent.click(screen.getByRole("button", { name: "Mention someone" }));
    expect(textarea.value).toBe("Ping @");

    const suggestions = await screen.findByRole("listbox", {
      name: "Suggestions",
    });

    expect(composer.contains(suggestions)).toBe(false);
    expect(document.activeElement).toBe(textarea);
    fireEvent.keyDown(textarea, { key: "Escape" });
    await waitFor(() =>
      expect(screen.queryByRole("listbox", { name: "Suggestions" })).toBeNull(),
    );
    expect(document.activeElement).toBe(textarea);

    slot.unmount();

    renderSlot(
      { component: MessageComposer },
      {
        channelId: GENERAL_CHANNEL_ID,
        rootMessageId: "msg_root",
        placeholder: "Reply in thread…",
        profiles: bootstrap.profiles,
        channels: bootstrap.channels,
        showAlsoSendToChannel: true,
        onSend: vi.fn(async () => {}),
      },
    );

    expect(screen.getByText("Also send to channel")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Insert emoji" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Mention someone" }),
    ).toBeNull();
  });

  it("opens a linked chat without turning it into a person mention", () => {
    const slot = renderSlot(
      { component: ChatMarkdown },
      { content: "See @thread:thr_release and `@thread:thr_example`" },
    );

    fireEvent.click(
      screen.getByRole("button", { name: "@thread:thr_release" }),
    );
    expect(slot.navigateCalls).toEqual([
      {
        method: "toThread",
        threadId: "thr_release",
        options: { experimental_userInitiated: true },
      },
    ]);
    expect(
      screen.queryByRole("button", { name: "@thread:thr_example" }),
    ).toBeNull();
  });

  it("renders ChatMarkdown language header above scrollable <pre>, ChannelTimeline single reply text node, ThreadsView markdown, and SearchModal clear button", async () => {
    const bootstrap = makeBootstrap();
    const profilesById = new Map(bootstrap.profiles.map((p) => [p.userId, p]));
    const channelsById = new Map(bootstrap.channels.map((c) => [c.id, c]));

    const mdSlot = renderSlot(
      { component: ChatMarkdown },
      {
        content: "```tsx\nconst ok = true;\n```",
      },
    );

    expect(screen.getByText("tsx")).toBeTruthy();
    const codeEl = screen.getByText("const ok = true;");
    expect(codeEl.closest("pre")?.className).toContain("overflow-x-auto");
    mdSlot.unmount();

    const rootMsg = makeMessage("msg_1", GENERAL_CHANNEL_ID, 1, {
      body: "Thread **root** @alice",
      replyCount: 2,
      latestReplyAt: 1_700_000_050_000,
      replyParticipantUserIds: ["local-owner", "user-alice"],
    });

    const timelineSlot = renderSlot(
      { component: ChannelTimeline },
      {
        messages: [rootMsg],
        profilesById,
        currentUserId: "local-owner",
        currentUserRole: "owner",
        lastReadSeq: 1,
        highlightMessageId: "msg_1",
        hasMore: false,
        loadingMore: false,
        onLoadMore: vi.fn(),
        onReplyThread: vi.fn(),
        onToggleReaction: vi.fn(),
        onEditMessage: vi.fn(async () => {}),
        onDeleteMessage: vi.fn(async () => {}),
        onCopyLink: vi.fn(),
      },
    );

    const row = screen.getByTestId("message-row-msg_1");
    expect(row.className).toContain("bg-surface-selected");
    expect(screen.getByText("2 replies")).toBeTruthy();
    const picker = within(row).getByRole("button", { name: "Pick emoji" });
    const actions = picker.closest(".omnyo-glass-popover");
    expect(actions).toBeTruthy();
    fireEvent.click(picker);

    const reactions = within(row)
      .getByTitle(":rocket:")
      .closest(".omnyo-glass-popover");

    expect(reactions).toBeTruthy();
    expect(reactions).not.toBe(actions);
    timelineSlot.unmount();

    const onOpenThread = vi.fn();

    const threadsSlot = renderSlot(
      { component: ThreadsView },
      {
        profilesById,
        channelsById,
        mentionHandles: new Set(["alice"]),
        onOpenThread,
      },
      {
        rpc: {
          "threads.listMine": () => ({
            threads: [
              {
                rootMessage: rootMsg,
                channelId: GENERAL_CHANNEL_ID,
                channelName: "general",
                channelKind: "public",
                lastReadSeq: 1,
                latestReplySeq: 2,
                unreadCount: 0,
                replies: [
                  makeMessage("msg_r1", GENERAL_CHANNEL_ID, 2, {
                    parentMessageId: "msg_1",
                    body: "Reply preview body",
                  }),
                ],
              },
            ],
          }),
        },
      },
    );

    await screen.findByText("root");
    expect(screen.getByText("root").tagName).toBe("STRONG");
    expect(screen.getByText("@alice").className).toContain("font-semibold");
    expect(screen.getByText(/Reply preview body/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open thread" }));
    expect(onOpenThread).toHaveBeenCalledWith(GENERAL_CHANNEL_ID, "msg_1");
    threadsSlot.unmount();

    renderSlot(
      { component: SearchModal },
      {
        open: true,
        onOpenChange: vi.fn(),
        activeChannelId: GENERAL_CHANNEL_ID,
        profilesById,
        channelsById,
        onSelectResult: vi.fn(),
      },
      {
        rpc: {
          "search.messages": () => ({ results: [] }),
        },
      },
    );

    const searchInput = screen.getByLabelText(
      "Search query",
    ) as HTMLInputElement;

    fireEvent.change(searchInput, { target: { value: "deploy" } });
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));

    await waitFor(() => {
      expect(searchInput.value).toBe("");
    });
  });

  it("gives each person one stable avatar tint that follows the theme", () => {
    const maya = avatarTintStyle("user_maya");

    expect(avatarTintStyle("user_maya")).toBe(maya);
    expect(maya.backgroundColor).toContain("var(--background)");
    expect(maya.color).toContain("var(--foreground)");

    const tints = new Set(
      ["user_maya", "user_sam", "user_alex", "bot_triage", "user_kim"].map(
        (userId) => avatarTintStyle(userId).backgroundColor,
      ),
    );

    expect(tints.size).toBeGreaterThan(1);
  });
});
