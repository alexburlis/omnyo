// @vitest-environment jsdom

import { useEffect, useState } from "react";
import { PluginThreadPanelNavigationProvider } from "@/components/plugin/plugin-thread-panel-navigation";
import { PluginPanelTabContent } from "@/components/plugin/PluginPanelActions";
import { usePanelPluginPanels } from "@/components/secondary-panel/usePanelPluginPanels";
import { createPluginPanelFixedPanelTab } from "@/lib/fixed-panel-tabs-state";
import { makePluginRegistrationSet } from "@/test/fixtures/plugins";
import {
  usePluginSlots,
  setPluginSlotRegistrations,
  removePluginSlotRegistrations,
} from "@/lib/plugin-slots";
import { LazyMarkdownHtml } from "@/components/ui/lazy-markdown-html";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import type { PromptTextMention, ThreadListEntry } from "@omnyo/domain";
import { beforeAll, afterEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { ThreadTitleMentionResourcesProvider } from "@/components/thread/ThreadTitleMentions";
import { RouteNavigationProvider } from "@/components/ui/app-route-anchor";
import {
  MessageDirectiveRegistryProvider,
  type MessageDirectiveRegistry,
} from "@/components/ui/markdown-message-directives";
import { ConversationMessageContent } from "./ConversationMessageContent";
import {
  createVoiceTranscriptionJob,
  getVoiceTranscriptionJob,
  registerOptimisticVoiceEntry,
  resetVoiceTranscriptionStoreForTest,
} from "@/lib/voice-transcription-store";
import { USER_MESSAGE_CHAR_CAP } from "@omnyo/client-core";
import { renderWithProviders as render } from "@/test/renderWithProviders";
import { makeThreadListEntry as makeThreadListEntryFixture } from "@omnyo/test-helpers/domain-fixtures";

beforeAll(() => LazyMarkdownHtml.preload());

afterEach(() => {
  cleanup();
  resetVoiceTranscriptionStoreForTest();
});

function threadListEntry(
  overrides: Partial<ThreadListEntry> = {},
): ThreadListEntry {
  return makeThreadListEntryFixture({
    id: "thr_test",
    title: "Thread",
    titleFallback: "Thread",
    lastReadAt: 0,
    latestAttentionAt: 1,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  });
}

describe("assistant Canvas links", () => {
  afterEach(() => {
    cleanup();
    removePluginSlotRegistrations("canvas");
  });

  it("reveals the default panel and forwards repeated node links without opening the browser", () => {
    const threadId = "thr_board";
    const projectId = "proj_local";
    const path = "/projects/proj_local/threads/thr_board";
    const browser = vi.fn(() => true);
    const file = vi.fn(() => true);
    const reveal = vi.fn();
    const jump = vi.fn();
    setPluginSlotRegistrations(
      "canvas",
      makePluginRegistrationSet({
        threadPanelActions: [
          {
            id: "canvas",
            title: "Canvas",
            component: function Panel({
              threadId: board,
              params,
              experimental_navigation: navigation,
            }) {
              useEffect(() => {
                if (navigation) {
                  jump(board, params, navigation.fragment);
                  navigation.complete();
                }
              }, [board, params, navigation]);

              return <div>Board</div>;
            },
          },
        ],
      }),
    );

    function Transcript() {
      const [tab, setTab] = useState<ReturnType<
        typeof createPluginPanelFixedPanelTab
      > | null>(null);

      const openThreadPanel = usePanelPluginPanels({
        actions: usePluginSlots().threadPanelActions,
        isFocused: true,
        openPluginPanel: (args) => setTab(createPluginPanelFixedPanelTab(args)),
        reveal,
        slot: "threadPanelAction",
      });

      return (
        <PluginThreadPanelNavigationProvider
          openThreadPanel={openThreadPanel}
          projectId={projectId}
          threadId={threadId}
        >
          <ConversationMessageContent
            role="assistant"
            turnGit={null}
            attachments={null}
            id="msg_board"
            threadId={threadId}
            projectId={projectId}
            turnId="turn_board"
            showActions={false}
            streaming={false}
            timestamp={0}
            onOpenLink={browser}
            onOpenLocalFileLink={file}
            onOpenPluginPanel={openThreadPanel}
            text={[
              "[Kitchen prep](#canvas-node-kitchen-fuel)",
              "[Agenda](" +
                window.location.origin +
                path +
                "#canvas-node-agenda)",
              "[Elsewhere](https://example.org" + path + "#canvas-node-agenda)",
              "[Heading](#overview)",
              "[Another](/projects/proj_local/threads/thr_other#canvas-node-agenda)",
              "[File](/workspace/report.pdf)",
            ].join(" ")}
          />
          {tab && (
            <PluginPanelTabContent
              tab={tab}
              context={{ kind: "thread", threadId }}
            />
          )}
        </PluginThreadPanelNavigationProvider>
      );
    }

    render(
      <MemoryRouter>
        <RouteNavigationProvider>
          <Transcript />
        </RouteNavigationProvider>
      </MemoryRouter>,
    );
    const kitchen = screen.getByRole("link", { name: "Kitchen prep" });
    expect(screen.queryByText("Board")).toBeNull();
    expect(fireEvent.click(kitchen)).toBe(false);
    const panel = screen.getByText("Board");
    const agenda = screen.getByRole("link", { name: "Agenda" });
    expect(fireEvent.click(agenda)).toBe(false);
    expect(fireEvent.click(agenda)).toBe(false);
    expect(screen.getByText("Board")).toBe(panel);
    expect(jump.mock.calls).toEqual([
      [threadId, null, "#canvas-node-kitchen-fuel"],
      [threadId, null, "#canvas-node-agenda"],
      [threadId, null, "#canvas-node-agenda"],
    ]);
    expect(browser).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("link", { name: "Elsewhere" }));
    fireEvent.click(screen.getByRole("link", { name: "Heading" }));
    fireEvent.click(screen.getByRole("link", { name: /File/ }));
    expect(browser.mock.calls).toEqual([
      [{ href: "https://example.org" + path + "#canvas-node-agenda" }],
      [{ href: "#overview" }],
    ]);
    expect(file).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("link", { name: "Another" }));
    expect(reveal).toHaveBeenCalledTimes(3);
  });
});

describe("ConversationMessageContent assistant images", () => {
  it("serves local Markdown images through the thread host-file route", () => {
    render(
      <MemoryRouter>
        <RouteNavigationProvider>
          <ConversationMessageContent
            role="assistant"
            turnGit={null}
            attachments={null}
            id="msg_image"
            threadId="thr_image"
            turnId="turn_image"
            showActions={false}
            streaming={false}
            timestamp={0}
            text={
              '![Generated diagram](/workspace/output/diagram.png)\n\n<video src="/workspace/output/clip.mp4" title="Clip" controls></video>'
            }
          />
        </RouteNavigationProvider>
      </MemoryRouter>,
    );

    const diagram = screen.getByRole("img", { name: "Generated diagram" });
    expect(diagram.getAttribute("src")).toBe(
      "/api/v1/threads/thr_image/host-files/workspace/output/diagram.png?thumbnailWidth=640&thumbnailMode=fast",
    );
    expect(diagram.getAttribute("data-markdown-image-original-src")).toBe(
      "/api/v1/threads/thr_image/host-files/workspace/output/diagram.png",
    );
    expect(diagram.getAttribute("srcset")).toContain(
      "thumbnailWidth=320&thumbnailMode=fast 320w",
    );
    const clip = screen.getByLabelText<HTMLVideoElement>("Clip");
    clip.currentTime = 4;
    clip.muted = true;
    fireEvent.click(clip);
    expect(screen.getByRole("dialog").querySelector("video")).toBe(clip);
    fireEvent.wheel(clip, { deltaY: -300 });
    expect(screen.getByRole("slider", { name: "Seek" })).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Close video preview" }),
    );
    expect(document.activeElement).toBe(clip);
    expect(clip.currentTime).toBe(4);
    expect(clip.muted).toBe(true);
    expect(clip.getAttribute("src")).toBe(
      "/api/v1/threads/thr_image/host-files/workspace/output/clip.mp4",
    );
  });
});

describe("ConversationMessageContent user images", () => {
  it("passes original attachment names and sizes through the user message", () => {
    render(
      <MemoryRouter>
        <RouteNavigationProvider>
          <ConversationMessageContent
            role="user"
            id="user_content_1"
            turnId={null}
            attachments={{
              webImages: 0,
              localImages: 0,
              localFiles: 1,
              imageUrls: [],
              localImagePaths: [],
              localFilePaths: ["uploaded-paste.txt"],
              localFileDetails: [
                {
                  path: "uploaded-paste.txt",
                  name: "Pasted text.txt",
                  sizeBytes: 3638577,
                },
              ],
            }}
            initiator="user"
            mentions={[]}
            senderThreadId={null}
            senderThreadTitle={null}
            senderIsPluginSideChat={false}
            systemMessageKind="unlabeled"
            systemMessageSubject={null}
            text="Inspect errors"
            timestamp={0}
            threadId="thr_paste"
            projectId="proj_paste"
            turnRequest={{
              clientRequestId: null,
              isGrouped: false,
              kind: "message",
              status: "accepted",
            }}
          />
        </RouteNavigationProvider>
      </MemoryRouter>,
    );
    expect(
      screen
        .getByRole("link", { name: "Pasted text.txt · 3.5 MB" })
        .getAttribute("href"),
    ).toBe(
      "/api/v1/projects/proj_paste/attachments/content?path=uploaded-paste.txt",
    );
  });

  it("uses the same local image routing as assistant messages", () => {
    render(
      <MemoryRouter>
        <RouteNavigationProvider>
          <ConversationMessageContent
            role="user"
            id="user_content_2"
            turnId={null}
            attachments={null}
            initiator="user"
            mentions={[]}
            senderThreadId={null}
            senderThreadTitle={null}
            senderIsPluginSideChat={false}
            systemMessageKind="unlabeled"
            systemMessageSubject={null}
            text="![diagram](output/diagram.png)"
            timestamp={0}
            threadId="thr_image"
            turnRequest={{
              clientRequestId: null,
              isGrouped: false,
              kind: "message",
              status: "accepted",
            }}
            workspaceRootPath="/workspace"
          />
        </RouteNavigationProvider>
      </MemoryRouter>,
    );

    const diagram = screen.getByRole("img", { name: "diagram" });
    expect(diagram.getAttribute("src")).toBe(
      "/api/v1/threads/thr_image/host-files/workspace/output/diagram.png?thumbnailWidth=640&thumbnailMode=fast",
    );
    expect(diagram.getAttribute("data-markdown-image-original-src")).toBe(
      "/api/v1/threads/thr_image/host-files/workspace/output/diagram.png",
    );
  });
});

describe("ConversationMessageContent user HTML", () => {
  it("shows typed HTML tags as literal text", () => {
    const { container } = render(
      <MemoryRouter>
        <RouteNavigationProvider>
          <ConversationMessageContent
            role="user"
            id="user_content_3"
            turnId={null}
            attachments={null}
            initiator="user"
            mentions={[]}
            senderThreadId={null}
            senderThreadTitle={null}
            senderIsPluginSideChat={false}
            systemMessageKind="unlabeled"
            systemMessageSubject={null}
            text={
              "<details><summary>x</summary>hidden</details>\n\ninline <b>bold</b> here"
            }
            timestamp={0}
            threadId="thr_html"
            turnRequest={{
              clientRequestId: null,
              isGrouped: false,
              kind: "message",
              status: "accepted",
            }}
            workspaceRootPath="/workspace"
          />
        </RouteNavigationProvider>
      </MemoryRouter>,
    );

    expect(container.querySelector("details, b")).toBeNull();
    expect(
      screen.getByText("<details><summary>x</summary>hidden</details>"),
    ).toBeTruthy();
    expect(screen.getByText("inline <b>bold</b> here")).toBeTruthy();
  });
});

describe("ConversationMessageContent assistant thread mentions", () => {
  it("renders an agent-authored thread token with the referenced thread title", () => {
    const mentionedThread = threadListEntry({
      id: "thr_xpxxt2ipz8",
      projectId: "proj_personal",
      title: "Plugin composer support on root new-thread page",
    });

    const messageDirectiveRegistry: MessageDirectiveRegistry = new Map([
      [
        "inline-vis",
        { status: "collision", pluginIds: ["plugin-a", "plugin-b"] },
      ],
    ]);

    render(
      <MemoryRouter>
        <RouteNavigationProvider>
          <ThreadTitleMentionResourcesProvider
            sectionNamesById={new Map()}
            projectNamesById={new Map()}
            threadById={new Map([[mentionedThread.id, mentionedThread]])}
          >
            <MessageDirectiveRegistryProvider
              registry={messageDirectiveRegistry}
            >
              <ConversationMessageContent
                role="assistant"
                turnGit={null}
                attachments={null}
                id="msg_spawned"
                threadId="thr_parent"
                turnId="turn_spawned"
                showActions={false}
                streaming={false}
                text="Spawned and parented: @thread:thr_xpxxt2ipz8"
                timestamp={0}
              />
            </MessageDirectiveRegistryProvider>
          </ThreadTitleMentionResourcesProvider>
        </RouteNavigationProvider>
      </MemoryRouter>,
    );

    const mentionLink = screen.getByRole("link", {
      name: "Plugin composer support on root new-thread page",
    });

    expect(mentionLink.getAttribute("href")).toBe("/threads/thr_xpxxt2ipz8");
    expect(screen.queryByText("@thread", { exact: false })).toBeNull();
  });
});

describe("ConversationMessageContent long user messages", () => {
  const rawThreadId = "thr_dcwivn5n8w";

  const mentionedThread = threadListEntry({
    id: rawThreadId,
    projectId: "proj_target",
    title: "Should stay code",
  });

  function renderLongUserMessage(
    text: string,
    mentions: PromptTextMention[] = [],
    browserAnnotations?: { itemId: string; comment: string }[],
  ) {
    return render(
      <MemoryRouter>
        <RouteNavigationProvider>
          <ThreadTitleMentionResourcesProvider
            sectionNamesById={new Map()}
            projectNamesById={new Map()}
            threadById={new Map([[mentionedThread.id, mentionedThread]])}
          >
            <ConversationMessageContent
              role="user"
              id="user_content_4"
              threadId="thr_user_content"
              turnId={null}
              attachments={null}
              initiator="user"
              mentions={mentions}
              browserAnnotations={browserAnnotations}
              senderThreadId={null}
              senderThreadTitle={null}
              senderIsPluginSideChat={false}
              systemMessageKind="unlabeled"
              systemMessageSubject={null}
              text={text}
              timestamp={0}
              turnRequest={{
                clientRequestId: null,
                isGrouped: false,
                kind: "message",
                status: "accepted",
              }}
            />
          </ThreadTitleMentionResourcesProvider>
        </RouteNavigationProvider>
      </MemoryRouter>,
    );
  }

  it("folds a batch of trailing pins into one accessible list of plain-text comments", () => {
    let text = "Please fix these. ";
    const mentions: PromptTextMention[] = [];

    const notes = Array.from({ length: 47 }, (_, i) => {
      const label = String(i + 1) + ". button";
      const itemId = "annotation:r" + i;
      const start = text.length;
      text += "@" + label + " ";
      mentions.push({
        start,
        end: text.length - 1,
        resource: {
          kind: "plugin",
          pluginId: "agent-annotations",
          label,
          itemId,
        },
      });

      return { itemId, comment: "Change " + i + "\n<b>literal</b>" };
    });

    const { container } = renderLongUserMessage(text, mentions, notes);

    const toggle = screen.getByRole("button", {
      name: "47 browser annotations",
    });

    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(container.textContent).toContain("Please fix these.");
    expect(container.textContent).not.toContain("47. button");
    fireEvent.click(toggle);
    expect(screen.getAllByRole("listitem")).toHaveLength(47);
    expect(screen.getAllByRole("listitem").at(-1)?.textContent).toContain(
      "47. buttonChange 46\n<b>literal</b>",
    );
    expect(container.querySelector("b")).toBeNull();
    fireEvent.click(toggle);
    expect(screen.queryByRole("list")).toBeNull();
  });

  it("renders the complete message after expanding a capped preview", () => {
    const hiddenTail = "FULL_MESSAGE_TAIL";
    const text = `${"a".repeat(USER_MESSAGE_CHAR_CAP)}\n\n${hiddenTail}`;

    render(
      <MemoryRouter>
        <RouteNavigationProvider>
          <ConversationMessageContent
            role="user"
            id="user_content_5"
            threadId="thr_user_content"
            turnId={null}
            attachments={null}
            initiator="user"
            mentions={[]}
            senderThreadId={null}
            senderThreadTitle={null}
            senderIsPluginSideChat={false}
            systemMessageKind="unlabeled"
            systemMessageSubject={null}
            text={text}
            timestamp={0}
            turnRequest={{
              clientRequestId: null,
              isGrouped: false,
              kind: "message",
              status: "accepted",
            }}
          />
        </RouteNavigationProvider>
      </MemoryRouter>,
    );

    expect(screen.queryByText(hiddenTail)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Show more" }));

    expect(screen.getByText(hiddenTail)).not.toBeNull();
    expect(screen.queryByText("[truncated]")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Show less" }));

    expect(screen.queryByText(hiddenTail)).toBeNull();
  });

  it("does not manufacture a pill when an inline-code span crosses the collapsed cap", () => {
    const text = `\`${rawThreadId} ${"x".repeat(USER_MESSAGE_CHAR_CAP)}\` tail`;
    const { container } = renderLongUserMessage(text);

    expect(screen.queryByRole("link", { name: "Should stay code" })).toBeNull();
    expect(container.querySelector("code")?.textContent).toContain(rawThreadId);

    fireEvent.click(screen.getByRole("button", { name: "Show more" }));

    expect(screen.queryByRole("link", { name: "Should stay code" })).toBeNull();
    expect(container.querySelector("code")?.textContent).toContain(rawThreadId);
  });

  it("does not close a capped mixed code span into an exact raw-id pill", () => {
    const prefix = "x".repeat(USER_MESSAGE_CHAR_CAP - rawThreadId.length - 1);
    const text = `${prefix}\`${rawThreadId} remains mixed\` tail`;
    const { container } = renderLongUserMessage(text);

    expect(screen.queryByRole("link", { name: "Should stay code" })).toBeNull();
    expect(container.querySelector("code")).toBeNull();
    expect(container.textContent).toContain(`\`${rawThreadId}`);

    fireEvent.click(screen.getByRole("button", { name: "Show more" }));

    expect(screen.queryByRole("link", { name: "Should stay code" })).toBeNull();
    expect(container.querySelector("code")?.textContent).toBe(
      `${rawThreadId} remains mixed`,
    );
  });

  it("preserves unmatched backticks in short and fully expanded messages", () => {
    const shortView = renderLongUserMessage("hello `world");

    expect(shortView.container.querySelector("code")).toBeNull();
    expect(shortView.container.textContent).toContain("hello `world");
    shortView.unmount();

    const longText = `hello \`world ${"tail ".repeat(USER_MESSAGE_CHAR_CAP)}`;
    const longView = renderLongUserMessage(longText);
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));

    expect(longView.container.querySelector("code")).toBeNull();
    expect(longView.container.textContent).toContain("hello `world");
  });

  it("does not manufacture a pill when a path suffix falls beyond the collapsed cap", () => {
    const prefix = `${"a".repeat(
      USER_MESSAGE_CHAR_CAP - rawThreadId.length - 1,
    )} `;

    const text = `${prefix}${rawThreadId}/path`;
    const { container } = renderLongUserMessage(text);

    expect(screen.queryByRole("link", { name: "Should stay code" })).toBeNull();
    expect(container.textContent).not.toContain(rawThreadId);

    fireEvent.click(screen.getByRole("button", { name: "Show more" }));

    expect(screen.queryByRole("link", { name: "Should stay code" })).toBeNull();
    expect(container.textContent).toContain(`${rawThreadId}/path`);
  });
});

describe("ConversationMessageContent user thread mentions", () => {
  it("renders a raw thread id in message text as a linked mention pill", () => {
    const mentionedThread = threadListEntry({
      id: "thr_dcwivn5n8w",
      projectId: "proj_personal",
      title: "Raw ID mention target",
    });

    render(
      <MemoryRouter>
        <RouteNavigationProvider>
          <ThreadTitleMentionResourcesProvider
            sectionNamesById={new Map()}
            projectNamesById={new Map()}
            threadById={new Map([[mentionedThread.id, mentionedThread]])}
          >
            <ConversationMessageContent
              role="user"
              id="user_content_6"
              threadId="thr_user_content"
              turnId={null}
              attachments={null}
              initiator="user"
              mentions={[]}
              senderThreadId={null}
              senderThreadTitle={null}
              senderIsPluginSideChat={false}
              systemMessageKind="unlabeled"
              systemMessageSubject={null}
              text="Continue in thr_dcwivn5n8w when this is ready."
              timestamp={0}
              turnRequest={{
                clientRequestId: null,
                isGrouped: false,
                kind: "message",
                status: "accepted",
              }}
            />
          </ThreadTitleMentionResourcesProvider>
        </RouteNavigationProvider>
      </MemoryRouter>,
    );

    const mentionLink = screen.getByRole("link", {
      name: "Raw ID mention target",
    });

    expect(mentionLink.getAttribute("href")).toBe("/threads/thr_dcwivn5n8w");
    expect(screen.queryByText("thr_dcwivn5n8w")).toBeNull();
  });

  it("routes a raw thread token through the target thread project", () => {
    const mentionedThread = threadListEntry({
      id: "thr_cross_project",
      projectId: "proj_target",
      title: "Cross-project mention",
    });

    render(
      <MemoryRouter>
        <RouteNavigationProvider>
          <ThreadTitleMentionResourcesProvider
            sectionNamesById={new Map()}
            projectNamesById={new Map()}
            threadById={new Map([[mentionedThread.id, mentionedThread]])}
          >
            <ConversationMessageContent
              role="user"
              id="user_content_7"
              threadId="thr_user_content"
              turnId={null}
              attachments={null}
              initiator="user"
              mentions={[]}
              senderThreadId={null}
              senderThreadTitle={null}
              senderIsPluginSideChat={false}
              systemMessageKind="unlabeled"
              systemMessageSubject={null}
              text="See @thread:thr_cross_project for the result."
              timestamp={0}
              turnRequest={{
                clientRequestId: null,
                isGrouped: false,
                kind: "message",
                status: "accepted",
              }}
            />
          </ThreadTitleMentionResourcesProvider>
        </RouteNavigationProvider>
      </MemoryRouter>,
    );

    expect(
      screen
        .getByRole("link", { name: "Cross-project mention" })
        .getAttribute("href"),
    ).toBe("/projects/proj_target/threads/thr_cross_project");
  });
});

describe("ConversationMessageContent automation messages", () => {
  it("renders an automation prompt as a compact expandable row without the marker", () => {
    const { container } = render(
      <MemoryRouter>
        <RouteNavigationProvider>
          <ConversationMessageContent
            role="user"
            id="user_content_8"
            turnId={null}
            attachments={null}
            initiator="user"
            mentions={[]}
            senderThreadId={null}
            senderThreadTitle={null}
            senderIsPluginSideChat={false}
            systemMessageKind="unlabeled"
            systemMessageSubject={null}
            text={
              "[bb automation due:auto_zto0dtbcxme]\n\nWeekday unread digest.\n\nSearch Gmail for AUTOMATION_PROMPT_TAIL."
            }
            projectId="proj_automation"
            timestamp={0}
            threadId="thr_automation"
            turnRequest={{
              clientRequestId: null,
              isGrouped: false,
              kind: "message",
              status: "accepted",
            }}
          />
        </RouteNavigationProvider>
      </MemoryRouter>,
    );

    expect(container.textContent).not.toContain("[bb automation due:");
    expect(
      screen.getByRole("link", { name: "Automation" }).getAttribute("href"),
    ).toBe("/plugins/automations/automations/proj_automation/auto_zto0dtbcxme");
    expect(container.querySelector("time")?.getAttribute("dateTime")).toBe(
      new Date(0).toISOString(),
    );
    expect(screen.getByText("Weekday unread digest.")).toBeTruthy();
    expect(container.textContent).not.toContain("AUTOMATION_PROMPT_TAIL");

    fireEvent.click(screen.getByRole("button", { name: /Automation/u }));

    expect(container.textContent).toContain("AUTOMATION_PROMPT_TAIL");
    expect(container.textContent).not.toContain("[bb automation due:");
  });
});

it("labels a pending user message until the server accepts it", () => {
  const message = (status: "pending" | "accepted") => (
    <MemoryRouter>
      <ConversationMessageContent
        role="user"
        id="pending-send"
        turnId={null}
        attachments={null}
        initiator="user"
        mentions={[]}
        senderThreadId={null}
        senderThreadTitle={null}
        senderIsPluginSideChat={false}
        systemMessageKind="unlabeled"
        systemMessageSubject={null}
        text="Run this on the other machine"
        timestamp={0}
        threadId="thr_pending"
        turnRequest={{
          clientRequestId: null,
          isGrouped: false,
          kind: "message",
          status,
        }}
      />
    </MemoryRouter>
  );

  const view = render(message("pending"));
  expect(screen.getByText("Sending")).toBeTruthy();
  view.rerender(message("accepted"));
  expect(screen.queryByText("Sending")).toBeNull();
});

describe("ConversationMessageContent undelivered automation messages", () => {
  it("names a rejected automation steer in the collapsed row", () => {
    render(
      <MemoryRouter>
        <RouteNavigationProvider>
          <ConversationMessageContent
            role="user"
            id="user_content_9"
            turnId={null}
            attachments={null}
            initiator="user"
            mentions={[]}
            senderThreadId={null}
            senderThreadTitle={null}
            senderIsPluginSideChat={false}
            systemMessageKind="unlabeled"
            systemMessageSubject={null}
            text={
              "[bb automation due:auto_zto0dtbcxme]\n\nWeekday unread digest."
            }
            timestamp={0}
            threadId="thr_automation"
            turnRequest={{
              clientRequestId: null,
              isGrouped: false,
              kind: "steer",
              status: "rejected",
            }}
          />
        </RouteNavigationProvider>
      </MemoryRouter>,
    );

    expect(screen.getByText("Steer failed")).toBeTruthy();
  });
});

describe("generated message attribution", () => {
  it("keeps an agent without a surviving sender thread out of the user bubble", () => {
    const { container } = render(
      <MemoryRouter>
        <RouteNavigationProvider>
          <ConversationMessageContent
            role="user"
            id="user_content_10"
            turnId={null}
            attachments={null}
            initiator="agent"
            mentions={[]}
            senderThreadId={null}
            senderThreadTitle={null}
            senderIsPluginSideChat={false}
            systemMessageKind="unlabeled"
            systemMessageSubject={null}
            text="A background result arrived"
            timestamp={0}
            threadId="thr_target"
            turnRequest={{
              clientRequestId: null,
              isGrouped: false,
              kind: "message",
              status: "accepted",
            }}
          />
        </RouteNavigationProvider>
      </MemoryRouter>,
    );

    expect(screen.getByText("Message from")).toBeTruthy();
    expect(screen.getByText("Agent")).toBeTruthy();
    expect(container.querySelector("[data-user-message-bubble]")).toBeNull();
  });

  it.each([
    [
      { kind: "script", label: "Verification runner" },
      "Script",
      "Verification runner",
    ],
    [{ kind: "plugin", pluginId: "resources" }, "Plugin", "resources"],
  ] as const)("shows typed external source %j", (source, kind, label) => {
    render(
      <MemoryRouter>
        <RouteNavigationProvider>
          <ConversationMessageContent
            role="user"
            id="user_content_11"
            turnId={null}
            attachments={null}
            initiator="user"
            mentions={[]}
            senderThreadId={null}
            senderThreadTitle={null}
            senderIsPluginSideChat={false}
            systemMessageKind="external-message"
            systemMessageSubject={{ kind: "message-source", source }}
            text="A background result arrived"
            timestamp={0}
            threadId="thr_target"
            turnRequest={{
              clientRequestId: null,
              isGrouped: false,
              kind: "steer",
              status: "accepted",
            }}
          />
        </RouteNavigationProvider>
      </MemoryRouter>,
    );
    expect(screen.getByText(kind)).toBeTruthy();
    expect(screen.getByText(label)).toBeTruthy();
  });
});

it("shows the display answer while Add to chat preserves the original completion report", () => {
  const onAddToChat = vi.fn();
  const text = "The answer.\n\nCompleted: The fix; verified: checks.";
  render(
    <MemoryRouter>
      <ConversationMessageContent
        role="assistant"
        turnGit={null}
        attachments={null}
        id="display-answer"
        threadId="thread-display"
        turnId="turn-display"
        showActions
        streaming={false}
        timestamp={0}
        text={text}
        displayText="The answer."
        onAddToChat={onAddToChat}
      />
    </MemoryRouter>,
  );
  expect(screen.getByText("The answer.")).toBeTruthy();
  expect(screen.queryByText(/Completed: The fix/u)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Add to chat" }));
  expect(onAddToChat).toHaveBeenCalledWith(text);
});

it("passes saved mention resources with the trimmed quote text", () => {
  const onAddToChat = vi.fn();

  const resource = {
    kind: "path",
    source: "workspace",
    entryKind: "file",
    path: "docs/spec.md",
    label: "Source spec",
  } satisfies PromptTextMention["resource"];

  render(
    <MemoryRouter>
      <ConversationMessageContent
        role="user"
        id="user_quote"
        turnId={null}
        attachments={null}
        initiator="user"
        mentions={[{ start: 9, end: 14, resource }]}
        senderThreadId={null}
        senderThreadTitle={null}
        senderIsPluginSideChat={false}
        systemMessageKind="unlabeled"
        systemMessageSubject={null}
        text="  Review @spec  "
        timestamp={0}
        threadId="thr_quote"
        onAddToChat={onAddToChat}
        turnRequest={{
          clientRequestId: null,
          isGrouped: false,
          kind: "message",
          status: "accepted",
        }}
      />
    </MemoryRouter>,
  );

  fireEvent.click(screen.getByRole("button", { name: "Add to chat" }));
  expect(onAddToChat).toHaveBeenCalledWith("Review @spec", undefined, [
    { start: 7, end: 12, resource },
  ]);
});

it("renders VoiceMessageStatusPill and hides Sent attachments and actions for pending voice messages", () => {
  const job = createVoiceTranscriptionJob({
    targetKey: "draft:voice-opt",
    mode: "send",
    durationMs: 6_000,
  });

  registerOptimisticVoiceEntry("user_voice_opt", {
    jobIds: [job.id],
    durationMs: job.durationMs,
    hasUploads: false,
  });

  render(
    <MemoryRouter>
      <ConversationMessageContent
        role="user"
        id="user_voice_opt"
        turnId={null}
        attachments={null}
        initiator="user"
        mentions={[]}
        senderThreadId={null}
        senderThreadTitle={null}
        senderIsPluginSideChat={false}
        systemMessageKind="unlabeled"
        systemMessageSubject={null}
        text=""
        timestamp={0}
        threadId="thr_voice"
        onAddToChat={vi.fn()}
        turnRequest={{
          clientRequestId: null,
          isGrouped: false,
          kind: "message",
          status: "accepted",
        }}
      />
    </MemoryRouter>,
  );

  const status = screen.getByRole("status");
  expect(status.querySelector(".omnyo-voice-eq-bar")).toBeTruthy();
  expect(status.querySelector('[data-icon="Spinner"]')).toBeNull();
  expect(screen.getByText(/Transcribing voice · 0:06/)).toBeTruthy();
  expect(screen.queryByText("Sent attachments")).toBeNull();
  expect(screen.queryByRole("button", { name: "Add to chat" })).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Cancel voice message" }));
  expect(getVoiceTranscriptionJob(job.id)?.phase.kind).toBe("cancelled");
});
