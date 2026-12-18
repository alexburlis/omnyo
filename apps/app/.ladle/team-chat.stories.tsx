import { useEffect, useRef, useState, type ReactNode } from "react";
import type {
  AttachmentSummary,
  ChannelSummary,
  TeamChatBootstrap,
} from "../../../plugins/team-chat/contract-shared";
import { ChatSidebar } from "../../../plugins/team-chat/app/ChatSidebar";
import { MessageComposer } from "../../../plugins/team-chat/app/MessageComposer";
import { PluginSlotMount } from "../src/components/plugin/PluginSlotMount";
import { installStoryPluginRpc } from "./story-shell-stubs";

export default { title: "plugins/Team Chat" };

const CREATED_AT = 1_700_000_000_000;

const UPLOAD_PATH = "/api/v1/plugins/team-chat/http/attachments/upload";

const SCREENSHOT = `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><rect width="96" height="96" fill="#dbe4ff"/><rect x="14" y="20" width="68" height="10" rx="3" fill="#5c7cfa"/><rect x="14" y="40" width="46" height="8" rx="3" fill="#91a7ff"/><rect x="14" y="56" width="56" height="8" rx="3" fill="#91a7ff"/></svg>`;

function channel(
  id: string,
  name: string,
  unreadCount: number,
): ChannelSummary {
  return {
    id,
    kind: "public",
    slug: name,
    name,
    topic: null,
    createdBy: "local-owner",
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
    archivedAt: null,
    isMember: true,
    muted: false,
    lastReadSeq: 0,
    latestSeq: unreadCount,
    unreadCount,
    mentionUnreadCount: 0,
    dmPeerUserId: null,
    memberUserIds: ["local-owner", "user-alice"],
    bookmarks: [],
  };
}

const CHANNELS = [
  channel("ch_general", "general", 0),
  channel("ch_design", "design-reviews", 3),
  channel("ch_release", "release-notes-and-rollout", 0),
  channel("ch_support", "support", 1),
];

const BOOTSTRAP: TeamChatBootstrap = {
  currentUserId: "local-owner",
  currentUserRole: "owner",
  channels: CHANNELS,
  archivedChannels: [],
  profiles: [
    {
      userId: "local-owner",
      handle: "sam",
      displayName: "Sam",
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
  totalUnreadCount: 4,
  mentionOrDmUnreadCount: 0,
  totalThreadUnreadCount: 0,
};

/** One upload finishes, one never does and one is refused. */
function uploadResponse(fileName: string): Promise<Response> {
  if (fileName.endsWith(".mov")) return new Promise(() => {});

  if (fileName.endsWith(".log")) {
    return Promise.resolve(
      Response.json(
        { error: "The server has no space left for files" },
        { status: 507 },
      ),
    );
  }

  const attachment: AttachmentSummary = {
    id: `att_${fileName}`,
    channelId: "ch_general",
    messageId: null,
    uploaderUserId: "local-owner",
    status: "staged",
    fileName,
    mime: "image/svg+xml",
    sizeBytes: SCREENSHOT.length,
    width: 96,
    height: 96,
    isImage: true,
    downloadUrl: `data:image/svg+xml,${encodeURIComponent(SCREENSHOT)}`,
  };

  return Promise.resolve(Response.json({ attachment }));
}

function installUploads(): () => void {
  const originalFetch = globalThis.fetch;

  globalThis.fetch = (input, init) => {
    if (input === UPLOAD_PATH) {
      return uploadResponse(
        decodeURIComponent(new Headers(init?.headers).get("x-file-name") ?? ""),
      );
    }

    if (input === "/api/v1/team/me") {
      return Promise.resolve(
        Response.json({
          userId: "local-owner",
          role: "owner",
          displayName: "Sam",
          handle: "sam",
          hasExecutionHost: true,
        }),
      );
    }

    return originalFetch(input, init);
  };

  return () => {
    globalThis.fetch = originalFetch;
  };
}

function TeamChat({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const removeRpc = installStoryPluginRpc({
      "team-chat": {
        bootstrap: () => BOOTSTRAP,
        "attachments.delete": () => ({}),
      },
    });

    const removeUploads = installUploads();
    setReady(true);

    return () => {
      removeUploads();
      removeRpc();
    };
  }, []);

  return ready ? (
    <PluginSlotMount pluginId="team-chat" slotKind="navPanels" slotId="chat">
      {children}
    </PluginSlotMount>
  ) : null;
}

/** Puts files in the composer's own file input, as the file dialog would. */
function ComposerWithFiles() {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const input =
      ref.current?.querySelector<HTMLInputElement>("input[type=file]");

    if (input === null || input === undefined) return;

    const files = new DataTransfer();

    files.items.add(
      new File([SCREENSHOT], "settings-page-after-the-change.svg", {
        type: "image/svg+xml",
      }),
    );
    files.items.add(new File(["frames"], "walkthrough.mov"));
    files.items.add(new File(["trace"], "coordinator.log"));
    input.files = files.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }, []);

  return (
    <div ref={ref}>
      <MessageComposer
        channelId="ch_general"
        placeholder="Message #general"
        profiles={BOOTSTRAP.profiles}
        channels={CHANNELS}
        onSend={() => Promise.resolve()}
      />
    </div>
  );
}

export function SidebarAndComposer() {
  return (
    <TeamChat>
      <div className="flex h-dvh flex-col gap-4 bg-background p-3 text-foreground md:flex-row">
        <div className="min-h-72 w-full shrink-0 overflow-hidden rounded-xl border border-border bg-sidebar md:h-auto md:w-72">
          <ChatSidebar subPath="c/ch_general" onNavigate={() => {}} />
        </div>
        <div className="flex min-w-0 flex-1 flex-col justify-end">
          <ComposerWithFiles />
        </div>
      </div>
    </TeamChat>
  );
}
