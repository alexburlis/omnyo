// @vitest-environment jsdom
import { cleanup } from "@testing-library/react";
import { renderSlot } from "@omnyo/plugin-sdk/testing/app";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GENERAL_CHANNEL_ID } from "../contract.js";
import { ChannelTimeline } from "../app/ChannelTimeline.js";
import {
  TIMELINE_POSITION_SLOT,
  isTimelinePosition,
  restoredScrollTop,
  timelinePosition,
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
