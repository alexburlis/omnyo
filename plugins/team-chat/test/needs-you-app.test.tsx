// @vitest-environment jsdom
import { z } from "zod";
import { ChannelTimeline } from "../app/ChannelTimeline";
import { Component, type ReactNode } from "react";
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import { loadPluginApp, renderSlot } from "@omnyo/plugin-sdk/testing/app";
import type { ExperimentalNeedsYouItem } from "@omnyo/plugin-sdk/app";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  ChannelSummary,
  TeamAttentionItem,
  TeamChatBootstrap,
} from "../contract-shared";
import { scopedTeamChatBadge } from "../app/state";
import { useTeamNeedsYouItems } from "../app/needs-you";

function channel(
  id: string,
  change: Partial<ChannelSummary> = {},
): ChannelSummary {
  return {
    id,
    kind: "public",
    name: id,
    slug: id,
    topic: null,
    projectId: null,
    createdBy: "owner",
    createdAt: 1,
    updatedAt: 1,
    archivedAt: null,
    isMember: true,
    muted: false,
    lastReadSeq: 0,
    latestSeq: 0,
    unreadCount: 0,
    mentionUnreadCount: 0,
    dmPeerUserId: null,
    memberUserIds: ["owner"],
    ...change,
  };
}

const bootstrap: TeamChatBootstrap = {
  currentUserId: "owner",
  currentUserRole: "owner",
  channels: [],
  profiles: [
    {
      userId: "alice",
      handle: "alice",
      displayName: "Alice",
      avatarUrl: null,
      role: "member",
    },
  ],
  onlineUserIds: [],
  totalUnreadCount: 0,
  mentionOrDmUnreadCount: 0,
  totalThreadUnreadCount: 0,
};

const mention: TeamAttentionItem = {
  messageId: "mention",
  channelId: "channel-one",
  channelKind: "public",
  channelName: "one",
  projectId: "project-one",
  authorUserId: "alice",
  body: "Review the release",
  createdAt: 1,
  parentMessageId: "root-message",
};

const dm: TeamAttentionItem = {
  ...mention,
  messageId: "dm",
  channelId: "direct",
  channelKind: "dm",
  projectId: null,
  parentMessageId: null,
};

let visible: readonly ExperimentalNeedsYouItem[] = [];

function Probe() {
  visible = useTeamNeedsYouItems();

  return (
    <div>
      {visible.map((item) => (
        <span key={item.id}>{item.title}</span>
      ))}
    </div>
  );
}

afterEach(() => {
  cleanup();
  visible = [];
  vi.restoreAllMocks();
});

describe("scoped Team badge", () => {
  it("counts current-project mentions plus DMs without unrelated projects, muted channels or thread totals", () => {
    const data = {
      channels: [
        channel("one", {
          projectId: "project-one",
          mentionUnreadCount: 2,
          unreadCount: 8,
        }),
        channel("two", {
          projectId: "project-two",
          mentionUnreadCount: 7,
          unreadCount: 9,
        }),
        channel("dm", { kind: "dm", unreadCount: 3, mentionUnreadCount: 3 }),
        channel("muted", {
          projectId: "project-one",
          muted: true,
          mentionUnreadCount: 5,
          unreadCount: 6,
        }),
      ],
    };

    expect(scopedTeamChatBadge(data, "project-one")).toMatchObject({
      count: 5,
      tone: "attention",
    });
    expect(scopedTeamChatBadge(data, "project-two")).toMatchObject({
      count: 10,
      tone: "attention",
    });
    expect(
      scopedTeamChatBadge(
        {
          channels: [
            channel("one", { projectId: "project-one", unreadCount: 8 }),
          ],
        },
        "project-one",
      ),
    ).toMatchObject({ count: 8, tone: "info" });
  });
});

it("registers a Team Needs-you source", async () => {
  const app = await loadPluginApp(() => import("../app"));
  expect(app.needsYouSources.map((source) => source.id)).toEqual([
    "mentions-and-dms",
  ]);
});

it("opens the exact message and dismisses only that item with a matching Undo", async () => {
  let items = [mention, dm];

  const dismiss = vi.fn(async (input: unknown) => {
    const { messageId } = z.object({ messageId: z.string() }).parse(input);
    items = items.filter((item) => item.messageId !== messageId);

    return { token: "read-token" };
  });

  const restore = vi.fn(async () => {
    items = [mention, dm];

    return { ok: true };
  });

  const slot = renderSlot(
    { component: Probe },
    {},
    {
      rpc: {
        bootstrap: () => bootstrap,
        "attention.list": () => ({ items }),
        "attention.dismiss": dismiss,
        "attention.restore": restore,
      },
    },
  );

  await waitFor(() => expect(visible).toHaveLength(2));
  expect(visible[0]).toMatchObject({
    id: "mention",
    space: "team",
    kind: "mention",
    projectId: "project-one",
    title: "#one",
    description: "Alice: Review the release",
  });
  expect(visible[1]).toMatchObject({ projectId: null, title: "Alice" });
  visible[0]!.open();
  expect(slot.navigateCalls.at(-1)).toEqual({
    method: "toPluginPanel",
    path: "chat",
    options: { subPath: "c/channel-one/t/root-message" },
  });
  const undo = await act(async () => visible[0]!.dismiss());
  await waitFor(() => expect(visible.map((item) => item.id)).toEqual(["dm"]));
  expect(dismiss).toHaveBeenCalledWith({ messageId: "mention" });
  await act(async () => undo());
  await waitFor(() => expect(visible).toHaveLength(2));
  expect(restore).toHaveBeenCalledWith({
    messageId: "mention",
    token: "read-token",
  });
  expect(slot.rpcCalls.some((call) => call.method === "reads.mark")).toBe(
    false,
  );
});

it("surfaces a source failure instead of showing an empty live result", async () => {
  class Boundary extends Component<
    { children: ReactNode },
    { error: string | null }
  > {
    state = { error: null as string | null };
    static getDerivedStateFromError(error: Error) {
      return { error: error.message };
    }
    render() {
      return this.state.error ? (
        <div role="alert">{this.state.error}</div>
      ) : (
        this.props.children
      );
    }
  }

  vi.spyOn(console, "error").mockImplementation(() => {});
  renderSlot(
    {
      component: () => (
        <Boundary>
          <Probe />
        </Boundary>
      ),
    },
    {},
    {
      rpc: {
        bootstrap: () => bootstrap,
        "attention.list": () => {
          throw new Error("Team source unavailable");
        },
      },
    },
  );
  expect((await screen.findByRole("alert")).textContent).toBe(
    "Team source unavailable",
  );
});

it("keeps the New messages divider on an unread message after a narrow Archive", () => {
  HTMLElement.prototype.scrollIntoView = vi.fn();

  const messages = [1, 2].map((seq) => ({
    id: `message-${seq}`,
    channelId: "channel",
    seq,
    parentMessageId: null,
    broadcastToChannel: false,
    authorUserId: "alice",
    body: `Message ${seq}`,
    createdAt: seq,
    editedAt: null,
    deletedAt: null,
    reactions: [],
    attachments: [],
    replyCount: 0,
    latestReplyAt: null,
    replyParticipantUserIds: [],
    mentionUserIds: [],
    mentionsChannel: false,
  }));

  renderSlot(
    { component: ChannelTimeline },
    {
      messages,
      profilesById: new Map(
        bootstrap.profiles.map((profile) => [profile.userId, profile]),
      ),
      currentUserId: "owner",
      currentUserRole: "owner",
      lastReadSeq: 0,
      individuallyReadMessageIds: ["message-1"],
      highlightMessageId: null,
      hasMore: false,
      loadingMore: false,
      onLoadMore: vi.fn(),
      onReplyThread: vi.fn(),
      onToggleReaction: vi.fn(),
      onEditMessage: async () => {},
      onDeleteMessage: async () => {},
      onCopyLink: vi.fn(),
    },
  );
  expect(
    screen
      .getByText("New messages")
      .parentElement?.nextElementSibling?.getAttribute("data-testid"),
  ).toBe("message-row-message-2");
});
