// @vitest-environment jsdom
import { cleanup, screen } from "@testing-library/react";
import { renderSlot } from "@omnyo/plugin-sdk/testing/app";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GENERAL_CHANNEL_ID } from "../contract.js";
import { ChannelTimeline } from "../app/ChannelTimeline.js";
import { ThreadPane } from "../app/ThreadPane.js";
import {
  THREAD_POSITION_SLOT,
  TIMELINE_POSITION_SLOT,
  isThreadPosition,
  isTimelinePosition,
  positionForEntryChange,
  restoredScrollTop,
  restoredThreadScrollTop,
  threadPosition,
  timelinePosition,
  type ThreadPosition,
  type TimelinePosition,
} from "../app/timeline-position.js";

const saved: TimelinePosition = {
  channelId: GENERAL_CHANNEL_ID,
  atBottom: false,
  fromBottom: 700,
  lastMessageId: "msg_2",
  tail: 0,
};

describe("timeline reading position", () => {
  it("measures the position from the end of the timeline", () => {
    expect(
      timelinePosition(
        { scrollTop: 800, scrollHeight: 2000, clientHeight: 500 },
        { channelId: "c1", lastMessageId: "m9", tail: 12 },
      ),
    ).toEqual({
      channelId: "c1",
      atBottom: false,
      fromBottom: 700,
      lastMessageId: "m9",
      tail: 12,
    });

    expect(
      timelinePosition(
        { scrollTop: 1499, scrollHeight: 2000, clientHeight: 500 },
        { channelId: "c1", lastMessageId: "m9", tail: 12 },
      ).atBottom,
    ).toBe(true);
  });

  it("returns to the same distance from the end, even after older pages loaded above", () => {
    expect(
      restoredScrollTop({ scrollHeight: 2000, clientHeight: 500 }, saved, 0),
    ).toBe(800);
    expect(
      restoredScrollTop({ scrollHeight: 5000, clientHeight: 500 }, saved, 0),
    ).toBe(3800);
  });

  it("keeps the reader in place when messages arrived below while they were away", () => {
    expect(
      restoredScrollTop({ scrollHeight: 2300, clientHeight: 500 }, saved, 300),
    ).toBe(800);
  });

  it("follows the latest message for a reader who was at the end", () => {
    expect(
      restoredScrollTop(
        { scrollHeight: 2300, clientHeight: 500 },
        { ...saved, atBottom: true, fromBottom: 0 },
        300,
      ),
    ).toBe(1800);
  });

  it("never scrolls past either end", () => {
    expect(
      restoredScrollTop({ scrollHeight: 600, clientHeight: 500 }, saved, null),
    ).toBe(0);
  });

  it("rejects a snapshot of another shape", () => {
    expect(isTimelinePosition(saved)).toBe(true);
    expect(isTimelinePosition({ ...saved, fromBottom: "far" })).toBe(false);
    expect(isTimelinePosition(null)).toBe(false);
  });
});

describe("ChannelTimeline position restore", () => {
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(
      2000,
    );
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(500);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  const message = (id: string, seq: number) => ({
    id,
    channelId: GENERAL_CHANNEL_ID,
    seq,
    parentMessageId: null,
    broadcastToChannel: false,
    authorUserId: "user-alice",
    body: `Message ${seq}`,
    createdAt: 1_700_000_000_000 + seq,
    editedAt: null,
    deletedAt: null,
    reactions: [],
    attachments: [],
    replyCount: 0,
    latestReplyAt: null,
    replyParticipantUserIds: [],
    mentionUserIds: [],
    mentionsChannel: false,
  });

  const props = (highlightMessageId: string | null) => ({
    messages: [message("msg_1", 1), message("msg_2", 2)],
    profilesById: new Map(),
    currentUserId: "local-owner",
    currentUserRole: "owner" as const,
    lastReadSeq: 2,
    highlightMessageId,
    hasMore: false,
    loadingMore: false,
    onLoadMore: vi.fn(),
    onReplyThread: vi.fn(),
    onToggleReaction: vi.fn(),
    onEditMessage: vi.fn(async () => {}),
    onDeleteMessage: vi.fn(async () => {}),
    onCopyLink: vi.fn(),
  });

  const scroller = (container: HTMLElement) => {
    const element = container.querySelector<HTMLElement>(".overflow-y-auto");

    if (!element) throw new Error("Missing timeline scroller");

    return element;
  };

  it("opens the channel where the reader left it and saves the position on leaving", () => {
    const slot = renderSlot({ component: ChannelTimeline }, props(null), {
      experimental_viewState: { [TIMELINE_POSITION_SLOT]: saved },
    });

    expect(scroller(slot.container).scrollTop).toBe(800);
    slot.unmount();

    expect(
      slot.inspection.experimental_viewState.get(TIMELINE_POSITION_SLOT),
    ).toMatchObject({
      channelId: GENERAL_CHANNEL_ID,
      atBottom: false,
      fromBottom: 700,
      lastMessageId: "msg_2",
    });
  });

  it("opens at the latest message without a saved position", () => {
    const slot = renderSlot({ component: ChannelTimeline }, props(null));

    expect(scroller(slot.container).scrollTop).toBe(2000);
  });

  it("ignores a position saved for another channel", () => {
    const slot = renderSlot({ component: ChannelTimeline }, props(null), {
      experimental_viewState: {
        [TIMELINE_POSITION_SLOT]: { ...saved, channelId: "another-channel" },
      },
    });

    expect(scroller(slot.container).scrollTop).toBe(2000);
  });

  it("lets a link to one message win over the saved position", () => {
    const slot = renderSlot({ component: ChannelTimeline }, props("msg_1"), {
      experimental_viewState: { [TIMELINE_POSITION_SLOT]: saved },
    });

    expect(scroller(slot.container).scrollTop).not.toBe(800);
  });
});

describe("ThreadPane position restore", () => {
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(
      2000,
    );
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(500);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  const message = (
    id: string,
    seq: number,
    parentMessageId: string | null,
  ) => ({
    id,
    channelId: GENERAL_CHANNEL_ID,
    seq,
    parentMessageId,
    broadcastToChannel: false,
    authorUserId: "user-alice",
    body: `Thread message ${seq}`,
    createdAt: 1_700_000_000_000 + seq,
    editedAt: null,
    deletedAt: null,
    reactions: [],
    attachments: [],
    replyCount: 0,
    latestReplyAt: null,
    replyParticipantUserIds: [],
    mentionUserIds: [],
    mentionsChannel: false,
  });

  const open = (rootMessageId: string, position: ThreadPosition | null) =>
    renderSlot(
      { component: ThreadPane },
      {
        rootMessageId,
        compact: false,
        profiles: [],
        profilesById: new Map(),
        channels: [],
        currentUserId: "local-owner",
        currentUserRole: "owner" as const,
        onClose: vi.fn(),
        onCopyLink: vi.fn(),
      },
      {
        rpc: {
          "messages.getThread": () => ({
            rootMessage: message(rootMessageId, 1, null),
            replies: [
              message(`${rootMessageId}_a`, 2, rootMessageId),
              message(`${rootMessageId}_b`, 3, rootMessageId),
            ],
            channelId: GENERAL_CHANNEL_ID,
            channelName: "general",
            channelKind: "public",
          }),
        },
        ...(position
          ? { experimental_viewState: { [THREAD_POSITION_SLOT]: position } }
          : {}),
      },
    );

  const scroller = (container: HTMLElement) => {
    const element = container.querySelector<HTMLElement>(".overflow-y-auto");

    if (!element) throw new Error("Missing thread scroller");

    return element;
  };

  it("measures a thread position from the top and follows the end when there", () => {
    expect(
      threadPosition(
        { scrollTop: 300, scrollHeight: 2000, clientHeight: 500 },
        "root",
      ),
    ).toEqual({ rootMessageId: "root", atBottom: false, top: 300 });

    const position = { rootMessageId: "root", atBottom: false, top: 300 };

    expect(
      restoredThreadScrollTop(
        { scrollHeight: 2600, clientHeight: 500 },
        position,
      ),
    ).toBe(300);
    expect(
      restoredThreadScrollTop(
        { scrollHeight: 2600, clientHeight: 500 },
        { ...position, atBottom: true },
      ),
    ).toBe(2100);
    expect(isThreadPosition(position)).toBe(true);
    expect(isThreadPosition({ ...position, top: "high" })).toBe(false);
  });

  it("reopens a thread where the reader left it and saves the position on leaving", async () => {
    const slot = open("thread_restore", {
      rootMessageId: "thread_restore",
      atBottom: false,
      top: 300,
    });

    await screen.findByText("Thread message 3");
    expect(scroller(slot.container).scrollTop).toBe(300);
    slot.unmount();

    expect(
      slot.inspection.experimental_viewState.get(THREAD_POSITION_SLOT),
    ).toEqual({ rootMessageId: "thread_restore", atBottom: false, top: 300 });
  });

  it("opens a thread at its latest reply without a saved position", async () => {
    const slot = open("thread_fresh", null);

    await screen.findByText("Thread message 3");
    expect(scroller(slot.container).scrollTop).toBe(2000);
  });

  it("ignores a position saved for another thread", async () => {
    const slot = open("thread_other", {
      rootMessageId: "another-thread",
      atBottom: false,
      top: 300,
    });

    await screen.findByText("Thread message 3");
    expect(scroller(slot.container).scrollTop).toBe(2000);
  });
});

describe("a history entry change under a view that stayed on screen", () => {
  const here = { id: "here", top: 1 };
  const elsewhere = { id: "elsewhere", top: 2 };
  const onScreen = (position: { id: string }) => position.id === "here";

  it("puts the reader back at once after Back or Forward to the content on screen", () => {
    expect(
      positionForEntryChange(
        { read: () => here, readEntry: () => here },
        onScreen,
      ),
    ).toEqual({ apply: here, pending: null });
  });

  it("leaves the reader in place on a new visit to the content on screen", () => {
    expect(
      positionForEntryChange(
        { read: () => here, readEntry: () => null },
        onScreen,
      ),
    ).toEqual({ apply: null, pending: null });
  });

  it("holds a position for other content until it has loaded", () => {
    expect(
      positionForEntryChange(
        { read: () => elsewhere, readEntry: () => null },
        onScreen,
      ),
    ).toEqual({ apply: null, pending: elsewhere });
    expect(
      positionForEntryChange(
        { read: () => here, readEntry: () => elsewhere },
        onScreen,
      ),
    ).toEqual({ apply: null, pending: elsewhere });
  });

  it("does nothing without a saved position", () => {
    expect(
      positionForEntryChange(
        { read: () => null, readEntry: () => null },
        onScreen,
      ),
    ).toEqual({ apply: null, pending: null });
  });
});
