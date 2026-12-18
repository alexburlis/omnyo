// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useState, type ComponentProps } from "react";
import { MemoryRouter, useNavigate } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { COMPACT_VIEWPORT_QUERY } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import { POINTER_COARSE_QUERY } from "@omnyo/shared-ui/hooks/use-pointer-coarse";
import { makeThreadWorkSummary } from "@omnyo/test-helpers/domain-fixtures";
import type { PluginMessageActionRegistration } from "@omnyo/plugin-sdk";
import {
  conversationRow,
  delegationRow,
  turnRow,
} from "@/test/fixtures/thread-timeline-rows";
import {
  resetPluginSlotStoreForTest,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import { makePluginRegistrationSet } from "@/test/fixtures/plugins";
import { installControlledResizeObserver } from "@/test/mocks/browser-apis";
import { renderWithProviders } from "@/test/renderWithProviders";
import { ThreadTimelineRows } from "./ThreadTimelineRows";

type RowsProps = ComponentProps<typeof ThreadTimelineRows>;

const registerActions = (
  pluginId: string,
  messageActions: readonly PluginMessageActionRegistration[],
) =>
  setPluginSlotRegistrations(
    pluginId,
    makePluginRegistrationSet({ messageActions }),
  );

const renderRows = (
  timelineRows: RowsProps["timelineRows"],
  props: Omit<Partial<RowsProps>, "timelineRows"> = {},
  initialEntries: ComponentProps<typeof MemoryRouter>["initialEntries"] = ["/"],
) =>
  renderWithProviders(
    <ThreadTimelineRows
      timelineRows={timelineRows}
      threadRuntimeDisplayStatus="idle"
      workspaceRootPath={undefined}
      {...props}
    />,
    { router: { initialEntries } },
  );

const toMarkup = (
  timelineRows: RowsProps["timelineRows"],
  props: Omit<Partial<RowsProps>, "timelineRows"> = {},
) =>
  renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <TooltipProvider>
          <ThreadTimelineRows
            timelineRows={timelineRows}
            threadRuntimeDisplayStatus="idle"
            workspaceRootPath={undefined}
            {...props}
          />
        </TooltipProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );

const renderSearchEntries = [
  {
    pathname: "/thread",
    state: { searchMessageSeq: 12, searchThreadId: "thr_main" },
  },
];

const btn = (name: string | RegExp) => screen.getByRole("button", { name });

const qBtn = (name: string | RegExp) => screen.queryByRole("button", { name });

const rowById = (container: ParentNode, id: string) =>
  container.querySelector<HTMLElement>(`[data-timeline-row-id="${id}"]`);

const makeAttachments = (
  overrides: Partial<
    NonNullable<Parameters<typeof conversationRow>[0]["attachments"]>
  > = {},
) => ({
  webImages: 0,
  localImages: 0,
  localFiles: 0,
  imageUrls: [],
  localImagePaths: [],
  localFilePaths: [],
  localFileDetails: [],
  ...overrides,
});

function selectMessageMenuItem(name: string) {
  const direct = qBtn(name);

  if (direct) {
    fireEvent.click(direct);

    return;
  }

  fireEvent.pointerDown(btn("Message actions"));
  fireEvent.click(screen.getByRole("menuitem", { name }));
}

function stubImmediateRaf() {
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
    callback(performance.now());

    return 1;
  });
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
}

function installQueuedRaf() {
  const frames = new Map<number, FrameRequestCallback>();
  let nextFrame = 0;
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
    frames.set(++nextFrame, callback);

    return nextFrame;
  });
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
    frames.delete(id);
  });

  return {
    frames,
    flush: () => {
      act(() => {
        const pending = [...frames.values()];
        frames.clear();

        for (const callback of pending) callback(performance.now());
      });
    },
  };
}

function stubScrollIntoView() {
  const scrollIntoView = vi.fn();
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: scrollIntoView,
  });

  return scrollIntoView;
}

function longPressTouch(target: Element, ms = 1200) {
  vi.spyOn(document, "elementFromPoint").mockReturnValue(target);
  vi.useFakeTimers();

  try {
    fireEvent.pointerDown(target, {
      pointerId: 1,
      pointerType: "touch",
      isPrimary: true,
      clientX: 10,
      clientY: 10,
    });
    act(() => vi.advanceTimersByTime(700));
    act(() => vi.advanceTimersByTime(ms - 700));
  } finally {
    vi.useRealTimers();
  }
}

function selectTextIn(fullText: string, selected: string) {
  const node = screen.getByText(fullText).firstChild;
  const rect = new DOMRect(10, 20, 30, 8);

  const range: Pick<
    Range,
    "commonAncestorContainer" | "getBoundingClientRect" | "getClientRects"
  > = {
    commonAncestorContainer: node!,
    getBoundingClientRect: () => rect,
    getClientRects: () => ({
      length: 1,
      item: (index: number) => (index === 0 ? rect : null),
      [Symbol.iterator]: () => [rect].values(),
    }),
  };

  const selection: Selection = Object.assign(Object.create(null), {
    anchorNode: node,
    focusNode: node,
    getRangeAt: () => range as Range,
    isCollapsed: false,
    rangeCount: 1,
    removeAllRanges: vi.fn(),
    toString: () => selected,
  });

  vi.spyOn(window, "getSelection").mockReturnValue(selection);

  fireEvent(document, new Event("selectionchange"));

  return node;
}

function mockSelectionMenuMedia({
  isCompactViewport = false,
  isPointerCoarse = false,
}: { isCompactViewport?: boolean; isPointerCoarse?: boolean } = {}) {
  vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
    matches:
      (query === COMPACT_VIEWPORT_QUERY && isCompactViewport) ||
      (query === POINTER_COARSE_QUERY && isPointerCoarse),
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }));
}

function SameThreadSearchNavigationHarness() {
  const navigate = useNavigate();

  return (
    <>
      <button
        type="button"
        onClick={() =>
          navigate("/thread", {
            state: { searchMessageSeq: 12, searchThreadId: "thr_main" },
          })
        }
      >
        Open search match
      </button>
      <ThreadTimelineRows
        initialExpanded={new Set(["turn_with_match"])}
        threadId="thr_main"
        timelineRows={[
          turnRow({
            id: "turn_with_match",
            sourceSeqStart: 10,
            sourceSeqEnd: 20,
            threadId: "thr_main",
            children: [
              conversationRow({
                id: "nested_match",
                role: "assistant",
                text: "Nested answer containing the search result.",
                sourceSeqStart: 12,
                sourceSeqEnd: 12,
                threadId: "thr_main",
              }),
            ],
          }),
        ]}
        threadRuntimeDisplayStatus="idle"
        workspaceRootPath={undefined}
      />
    </>
  );
}

function EditActionAvailabilityHarness({
  onEditMessage,
}: {
  onEditMessage: NonNullable<RowsProps["onEditMessage"]>;
}) {
  const [rows] = useState(() => [
    conversationRow({
      id: "earlier_user_message",
      role: "user",
      text: "An earlier request.",
      sourceSeqStart: 3,
    }),
    conversationRow({
      id: "latest_user_message",
      role: "user",
      text: "The latest request.",
      sourceSeqStart: 7,
    }),
  ]);

  return (
    <ThreadTimelineRows
      timelineRows={rows}
      onEditMessage={onEditMessage}
      threadRuntimeDisplayStatus="active"
      workspaceRootPath={undefined}
    />
  );
}

function SearchOlderRowsHarness({
  onLoadOlderRows,
}: {
  onLoadOlderRows: () => Promise<void> | void;
}) {
  const [loadedOlderRows, setLoadedOlderRows] = useState(false);

  const latest = conversationRow({
    id: "latest_message",
    role: "assistant",
    text: "Latest answer.",
    sourceSeqStart: 30,
    sourceSeqEnd: 30,
    threadId: "thr_main",
  });

  const rows = loadedOlderRows
    ? [
        conversationRow({
          id: "older_match",
          role: "assistant",
          text: "Older answer containing the search result.",
          sourceSeqStart: 12,
          sourceSeqEnd: 12,
          threadId: "thr_main",
        }),
        latest,
      ]
    : [latest];

  return (
    <ThreadTimelineRows
      threadId="thr_main"
      timelineRows={rows}
      hasOlderTimelineRows={!loadedOlderRows}
      isLoadingOlderTimelineRows={false}
      onLoadOlderRows={async () => {
        await onLoadOlderRows();
        setLoadedOlderRows(true);
      }}
      threadRuntimeDisplayStatus="idle"
      workspaceRootPath={undefined}
    />
  );
}

function SearchOlderRowsFailedLoadHarness({
  onLoadOlderRows,
}: {
  onLoadOlderRows: () => void;
}) {
  const [isLoadingOlderRows, setIsLoadingOlderRows] = useState(false);

  return (
    <>
      <span data-testid="older-load-state">
        {isLoadingOlderRows ? "loading" : "idle"}
      </span>
      <ThreadTimelineRows
        threadId="thr_main"
        timelineRows={[
          conversationRow({
            id: "latest_message",
            role: "assistant",
            text: "Latest answer.",
            sourceSeqStart: 30,
            sourceSeqEnd: 30,
            threadId: "thr_main",
          }),
        ]}
        hasOlderTimelineRows
        isLoadingOlderTimelineRows={isLoadingOlderRows}
        onLoadOlderRows={() => {
          onLoadOlderRows();
          setIsLoadingOlderRows(true);

          return Promise.resolve().then(() => {
            setIsLoadingOlderRows(false);
            throw new Error("Older page failed");
          });
        }}
        threadRuntimeDisplayStatus="idle"
        workspaceRootPath={undefined}
      />
    </>
  );
}

afterEach(() => {
  cleanup();
  resetPluginSlotStoreForTest();
  vi.restoreAllMocks();
});

describe("ThreadTimelineRows actions", () => {
  it("renders the final answer without a second archive recap or completion report", () => {
    const recap = "The archive card contains the verified outcome.";
    const report = "Completed: Fixed spacing; verified: Chrome.";

    const work = makeThreadWorkSummary({
      primary: {
        label: "ready-to-archive",
        reason: { code: "assessed-complete", text: recap },
      },
      archive: { eligible: true, recommended: true, reason: recap },
      assessment: {
        availability: "available",
        reason: `${report} (not model-checked)`,
        sourceSeq: 42,
        suggestion: "omitted",
        noSuggestionReason: null,
        waitingOn: null,
        ask: null,
        recap,
      },
    });

    renderRows(
      [
        conversationRow({
          role: "assistant",
          text: `The composer is closer.\n\n${report}`,
          sourceSeqStart: 40,
          sourceSeqEnd: 41,
        }),
      ],
      { completion: work },
    );

    expect(screen.getByText("The composer is closer.")).toBeTruthy();
    expect(screen.queryByText(recap)).toBeNull();
    expect(screen.queryByText(report)).toBeNull();
  });

  it("renders no inline actions on touch and opens every action from a long press on an assistant message", async () => {
    mockSelectionMenuMedia({ isCompactViewport: true, isPointerCoarse: true });
    registerActions("side-chat", [
      {
        id: "reply-in-side-chat",
        title: "Reply in side chat",
        icon: "SideChat",
        run: vi.fn(),
      },
    ]);

    const { container } = renderRows(
      [
        conversationRow({
          id: "earlier_agent_message",
          role: "assistant",
          text: "An earlier answer.",
          threadId: "thr_touch",
        }),
        conversationRow({
          id: "latest_agent_message",
          role: "assistant",
          text: "The latest answer.",
          threadId: "thr_touch",
        }),
      ],
      {
        threadId: "thr_touch",
        canSpawnChild: true,
        onForkMessage: vi.fn(),
        onMessageAddToChat: vi.fn(),
      },
    );

    for (const id of ["earlier_agent_message", "latest_agent_message"]) {
      const message = rowById(container, id);
      expect(message?.querySelector('[aria-label="Copy message"]')).toBeNull();
      expect(
        message?.querySelector('[aria-label="Reply in side chat"]'),
      ).toBeNull();
      expect(message?.innerHTML).not.toContain("pointer-coarse:h-7");
    }

    longPressTouch(screen.getByText("An earlier answer."));
    const sheet = screen.getByRole("dialog", { name: "Message" });
    expect(
      [...sheet.querySelectorAll('[role="menuitem"]')].map(
        (item) => item.textContent,
      ),
    ).toEqual([
      "Copy message",
      "Select text",
      "Add to chat",
      "Fork into new chat",
      "Reply in side chat",
    ]);
  });

  it("does not open the message sheet from a long press on a link", () => {
    mockSelectionMenuMedia({ isCompactViewport: true, isPointerCoarse: true });
    renderRows(
      [
        conversationRow({
          id: "linked_agent_message",
          role: "assistant",
          text: "Read [the docs](https://example.com/docs).",
        }),
      ],
      { onMessageAddToChat: vi.fn() },
    );

    longPressTouch(screen.getByRole("link", { name: "the docs" }));
    expect(screen.queryByRole("dialog", { name: "Message" })).toBeNull();
  });

  it("renders no inline actions on touch and opens user message actions from a long press", async () => {
    mockSelectionMenuMedia({ isCompactViewport: true, isPointerCoarse: true });

    const { container } = renderRows(
      [
        conversationRow({
          id: "earlier_user_message",
          role: "user",
          text: "An earlier request.",
        }),
      ],
      { onSelectionAddToChat: vi.fn() },
    );

    expect(
      rowById(container, "earlier_user_message")?.querySelector(
        '[aria-label="Copy message"]',
      ),
    ).toBeNull();
    fireEvent.click(btn("Message actions"));
    const sheet = screen.getByRole("dialog", { name: "Message" });
    await waitFor(() =>
      expect(
        [...sheet.querySelectorAll('[role="menuitem"]')].map(
          (item) => item.textContent,
        ),
      ).toEqual(["Copy message", "Select text", "Add to chat"]),
    );
  });

  it("shows cached preview text without edit or plugin actions until the live timeline is available", () => {
    registerActions("preview-test", [
      { id: "mutate", title: "Plugin action", run: vi.fn() },
    ]);
    renderRows(
      [
        conversationRow({
          role: "user",
          text: "Cached recent message.",
          threadId: "thr_main",
        }),
      ],
      {
        readOnly: true,
        threadId: "thr_main",
        onEditMessage: vi.fn(),
        consumerMessageActions: [
          {
            id: "mutate",
            pluginId: null,
            icon: null,
            label: "Consumer action",
            run: vi.fn(),
          },
        ],
      },
    );

    expect(screen.getByText("Cached recent message.")).toBeTruthy();
    expect(qBtn("Edit message")).toBeNull();
    expect(qBtn("Plugin action")).toBeNull();
    expect(qBtn("Consumer action")).toBeNull();
  });

  it("keeps edit actions available while the thread is active", () => {
    const onEditMessage = vi.fn();
    renderWithProviders(
      <EditActionAvailabilityHarness onEditMessage={onEditMessage} />,
      { router: true },
    );

    const editButtons = screen.getAllByRole("button", { name: "Edit message" });
    expect(editButtons).toHaveLength(2);
    fireEvent.click(editButtons[0]!);
    expect(onEditMessage).toHaveBeenCalledWith(
      expect.objectContaining({ messageId: "earlier_user_message" }),
    );
  });

  it("does not offer edit for a steer request", () => {
    const markup = toMarkup(
      [
        conversationRow({
          role: "user",
          text: "Change direction.",
          turnRequest: {
            clientRequestId: null,
            isGrouped: false,
            kind: "steer",
            status: "accepted",
          },
        }),
      ],
      { onEditMessage: vi.fn() },
    );

    expect(markup).not.toContain('aria-label="Edit message"');
  });

  it("does not offer edit for one bubble in a grouped request", () => {
    const markup = toMarkup(
      [
        conversationRow({
          role: "user",
          text: "One message in a group.",
          turnRequest: {
            clientRequestId: null,
            isGrouped: true,
            kind: "message",
            status: "accepted",
          },
        }),
      ],
      { onEditMessage: vi.fn() },
    );

    expect(markup).not.toContain('aria-label="Edit message"');
  });

  it("offers edit for an attachment-only request without requiring add-to-chat", () => {
    const onEditMessage = vi.fn();
    renderRows(
      [
        conversationRow({
          role: "user",
          text: "",
          sourceSeqStart: 11,
          attachments: makeAttachments({
            localImages: 1,
            localFiles: 1,
            localImagePaths: ["uploads/screenshot.png"],
            localFilePaths: ["uploads/pasted.txt"],
            localFileDetails: [
              {
                path: "uploads/pasted.txt",
                name: "Pasted text.txt",
                sizeBytes: 3638577,
              },
            ],
          }),
        }),
      ],
      { onEditMessage },
    );

    fireEvent.click(btn("Edit message"));
    expect(onEditMessage).toHaveBeenCalledWith({
      messageId: expect.any(String),
      expectedRequestSequence: 11,
      input: [
        { type: "localImage", path: "uploads/screenshot.png" },
        {
          type: "localFile",
          path: "uploads/pasted.txt",
          name: "Pasted text.txt",
          sizeBytes: 3638577,
        },
      ],
    });
  });

  it("adds a copy action to a remote-image-only row", () => {
    const { container } = renderRows(
      [
        conversationRow({
          id: "actionable_user_message",
          role: "user",
          text: "A request with actions.",
        }),
        conversationRow({
          id: "remote_image_only_message",
          role: "user",
          text: "",
          attachments: makeAttachments({
            webImages: 1,
            imageUrls: ["https://example.com/remote.png"],
          }),
        }),
      ],
      { onSelectionAddToChat: vi.fn() },
    );

    const actionable = rowById(container, "actionable_user_message");
    expect(
      actionable?.querySelector('[aria-label="Message actions"]'),
    ).toBeNull();
    expect(
      actionable?.querySelector('[aria-label="Copy message"]'),
    ).not.toBeNull();
    expect(
      rowById(container, "remote_image_only_message")?.querySelector(
        '[aria-label="Copy message"]',
      ),
    ).not.toBeNull();
  });

  it("omits an empty action menu on an attachment-only row", () => {
    const { container } = renderRows([
      conversationRow({
        id: "copyable_user_message",
        role: "user",
        text: "A request that can be copied.",
      }),
      conversationRow({
        id: "local_attachment_only_message",
        role: "user",
        text: "",
        attachments: makeAttachments({
          localFiles: 1,
          localFilePaths: ["uploads/spec.md"],
        }),
      }),
    ]);

    const copyable = rowById(container, "copyable_user_message");
    expect(
      copyable?.querySelector('[aria-label="Message actions"]'),
    ).toBeNull();
    expect(
      copyable?.querySelector('[aria-label="Copy message"]'),
    ).not.toBeNull();
    expect(
      rowById(container, "local_attachment_only_message")?.querySelector(
        '[aria-label="Message actions"]',
      ),
    ).toBeNull();
  });

  it("hides assistant message actions inside completed turn summaries", () => {
    const markup = toMarkup(
      [
        turnRow({
          id: "turn_completed",
          status: "completed",
          durationMs: 1_000,
          children: [
            conversationRow({
              id: "agent_completed",
              role: "assistant",
              text: "Archived assistant response.",
            }),
          ],
        }),
      ],
      { initialExpanded: new Set(["turn_completed"]) },
    );

    expect(markup).toContain("Worked for");
    expect(markup).toContain("Archived assistant response.");
    expect(markup).not.toContain('aria-label="Copy message"');
  });

  it("keeps assistant message actions visible inside pending turn rows", () => {
    const { container } = renderRows(
      [
        turnRow({
          id: "turn_pending",
          status: "pending",
          durationMs: null,
          children: [
            conversationRow({
              id: "agent_pending",
              role: "assistant",
              text: "Streaming assistant response.",
            }),
          ],
        }),
      ],
      {
        initialExpanded: new Set(["turn_pending"]),
        threadRuntimeDisplayStatus: "active",
      },
    );

    const markup = container.innerHTML;
    expect(markup).toContain("Working");
    expect(container.textContent).toContain("Streaming assistant response.");
    expect(markup).toContain('aria-label="Copy message"');
    expect(markup).not.toContain('aria-label="Message actions"');
    expect(markup).toContain("message-focus-visible:opacity-100");
    expect(markup).not.toContain("hover:none");
  });

  it("hides assistant message actions inside delegation rows", () => {
    const { container } = renderRows(
      [
        conversationRow({
          id: "top_level_agent",
          role: "assistant",
          text: "Top-level agent response.",
        }),
        delegationRow({
          id: "delegation_with_child_answer",
          status: "pending",
          durationMs: null,
          output: "Nested final answer.",
          childRows: [
            conversationRow({
              id: "nested_agent_progress",
              role: "assistant",
              text: "Nested subagent progress.",
            }),
          ],
        }),
      ],
      {
        initialExpanded: new Set(["delegation_with_child_answer"]),
        threadRuntimeDisplayStatus: "active",
      },
    );

    const markup = container.innerHTML;
    expect(markup).toContain("Top-level agent response.");
    expect(container.textContent).toContain("Nested subagent progress.");
    expect(container.textContent).toContain("Nested final answer.");
    expect(markup.match(/aria-label="Copy message"/g)).toHaveLength(1);
  });

  it("passes agent message text to add-to-chat", () => {
    const onMessageAddToChat = vi.fn();
    renderRows(
      [
        conversationRow({
          role: "assistant",
          text: "Quote this agent response.",
        }),
      ],
      { onMessageAddToChat },
    );

    selectMessageMenuItem("Add to chat");
    expect(onMessageAddToChat).toHaveBeenCalledWith(
      "Quote this agent response.",
    );
  });

  it("passes agent message attachments to add-to-chat", () => {
    const onMessageAddToChat = vi.fn();
    renderRows(
      [
        conversationRow({
          role: "assistant",
          text: "Quote this agent response.",
          attachments: makeAttachments({
            webImages: 1,
            localImages: 1,
            localFiles: 1,
            imageUrls: ["https://example.com/remote.png"],
            localImagePaths: ["uploads/screenshot.png"],
            localFilePaths: ["uploads/spec.md"],
          }),
        }),
      ],
      { onMessageAddToChat },
    );

    selectMessageMenuItem("Add to chat");
    expect(onMessageAddToChat).toHaveBeenCalledWith(
      "Quote this agent response.",
      [
        {
          type: "localImage",
          path: "uploads/screenshot.png",
          name: "screenshot.png",
        },
        { type: "localFile", path: "uploads/spec.md", name: "spec.md" },
      ],
    );
  });

  it("passes regular user message text to add-to-chat", () => {
    const onSelectionAddToChat = vi.fn();
    renderRows(
      [conversationRow({ role: "user", text: "  Quote this user prompt.  " })],
      { onSelectionAddToChat },
    );

    selectMessageMenuItem("Add to chat");
    expect(onSelectionAddToChat).toHaveBeenCalledWith(
      "Quote this user prompt.",
    );
  });

  it("passes user message attachments to add-to-chat", () => {
    const onSelectionAddToChat = vi.fn();
    renderRows(
      [
        conversationRow({
          role: "user",
          text: "  Quote this user prompt.  ",
          attachments: makeAttachments({
            webImages: 1,
            localImages: 1,
            localFiles: 1,
            imageUrls: ["https://example.com/remote.png"],
            localImagePaths: ["uploads/screenshot.png"],
            localFilePaths: ["uploads/spec.md"],
          }),
        }),
      ],
      { onSelectionAddToChat },
    );

    selectMessageMenuItem("Add to chat");
    expect(onSelectionAddToChat).toHaveBeenCalledWith(
      "Quote this user prompt.",
      [
        {
          type: "localImage",
          path: "uploads/screenshot.png",
          name: "screenshot.png",
        },
        { type: "localFile", path: "uploads/spec.md", name: "spec.md" },
      ],
    );
  });

  it("shows add-to-chat for attachment-only user messages", () => {
    const onSelectionAddToChat = vi.fn();
    renderRows(
      [
        conversationRow({
          role: "user",
          text: "",
          attachments: makeAttachments({
            localFiles: 1,
            localFilePaths: ["uploads/spec.md"],
          }),
        }),
      ],
      { onSelectionAddToChat },
    );

    selectMessageMenuItem("Add to chat");
    expect(onSelectionAddToChat).toHaveBeenCalledWith("", [
      { type: "localFile", path: "uploads/spec.md", name: "spec.md" },
    ]);
  });

  it("hides user message add-to-chat when no add handler is supplied", () => {
    const markup = toMarkup([
      conversationRow({ role: "user", text: "No add-to-chat handler here." }),
    ]);

    expect(markup).toContain('aria-label="Copy message"');
    expect(markup).not.toContain('aria-label="Add to chat"');
  });

  it("does not let the previously selected row clear a new row selection", async () => {
    const onSelectionAddToChat = vi.fn();
    const { flush } = installQueuedRaf();

    renderRows(
      [
        conversationRow({
          id: "earlier_selection_row",
          role: "assistant",
          text: "Select this earlier answer.",
          sourceSeqEnd: 20,
        }),
        conversationRow({
          id: "later_selection_row",
          role: "assistant",
          text: "Select this later answer.",
          sourceSeqEnd: 40,
        }),
      ],
      { onSelectionAddToChat },
    );

    expect(
      selectTextIn("Select this later answer.", "later answer"),
    ).not.toBeNull();
    await act(async () => flush());
    await screen.findByRole("button", { name: "Add to chat" });

    expect(
      selectTextIn("Select this earlier answer.", "earlier answer"),
    ).not.toBeNull();
    await act(async () => flush());
    fireEvent.click(await screen.findByRole("button", { name: "Add to chat" }));
    expect(onSelectionAddToChat).toHaveBeenLastCalledWith("earlier answer");
  });

  it("shows the floating selection menu on coarse pointers", async () => {
    mockSelectionMenuMedia({ isPointerCoarse: true });
    const onSelectionAddToChat = vi.fn();
    stubImmediateRaf();

    renderRows(
      [
        conversationRow({
          role: "assistant",
          text: "Mobile selection should expose chat actions.",
        }),
      ],
      { onSelectionAddToChat },
    );

    const node = await act(async () =>
      selectTextIn(
        "Mobile selection should expose chat actions.",
        "chat actions",
      ),
    );

    expect(node).not.toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: "Add to chat" }));
    expect(onSelectionAddToChat).toHaveBeenCalledWith("chat actions");
  });

  it("keeps the floating selection menu on compact fine-pointer viewports", async () => {
    mockSelectionMenuMedia({ isCompactViewport: true });
    stubImmediateRaf();

    renderRows(
      [
        conversationRow({
          role: "assistant",
          text: "Compact fine pointer keeps the floating selection menu.",
        }),
      ],
      { onSelectionAddToChat: vi.fn() },
    );

    expect(
      selectTextIn(
        "Compact fine pointer keeps the floating selection menu.",
        "floating selection menu",
      ),
    ).not.toBeNull();
    await waitFor(() => expect(btn("Add to chat")).toBeTruthy());
  });

  it("ignores thread-search scroll state for a different thread", () => {
    stubImmediateRaf();
    const scrollIntoView = stubScrollIntoView();

    const { container } = renderRows(
      [
        conversationRow({
          id: "side_chat_message",
          role: "assistant",
          text: "Side chat answer.",
          sourceSeqStart: 12,
          sourceSeqEnd: 12,
          threadId: "thr_side_chat",
        }),
      ],
      { threadId: "thr_side_chat" },
      renderSearchEntries,
    );

    expect(scrollIntoView).not.toHaveBeenCalled();
    expect(
      rowById(container, "side_chat_message")?.classList.contains(
        "omnyo-search-flash",
      ),
    ).toBe(false);
  });

  it("scrolls thread-search matches to the nested row instead of the containing parent", async () => {
    stubImmediateRaf();
    stubScrollIntoView();

    const { container } = renderRows(
      [
        turnRow({
          id: "turn_with_match",
          sourceSeqStart: 10,
          sourceSeqEnd: 20,
          threadId: "thr_main",
          children: [
            conversationRow({
              id: "nested_match",
              role: "assistant",
              text: "Nested answer containing the search result.",
              sourceSeqStart: 12,
              sourceSeqEnd: 12,
              threadId: "thr_main",
            }),
          ],
        }),
      ],
      { threadId: "thr_main" },
      renderSearchEntries,
    );

    const nestedRow = await waitFor(() => {
      const row = rowById(container, "nested_match");

      if (row === null) throw new Error("Nested search row was not rendered");

      return row;
    });

    await waitFor(() =>
      expect(nestedRow.classList.contains("omnyo-search-flash")).toBe(true),
    );
    expect(
      rowById(container, "turn_with_match")?.classList.contains(
        "omnyo-search-flash",
      ),
    ).toBe(false);
    await waitFor(() =>
      expect(
        container.querySelector<HTMLElement>(
          '[data-timeline-row-list="top-level"]',
        )?.style.visibility,
      ).not.toBe("hidden"),
    );
  });

  it("cancels a queued search reveal when the rows unmount", () => {
    const { frames, flush } = installQueuedRaf();
    stubScrollIntoView();

    const view = renderRows(
      [
        conversationRow({
          id: "match",
          role: "assistant",
          text: "Answer containing the search result.",
          sourceSeqStart: 12,
          sourceSeqEnd: 12,
          threadId: "thr_main",
        }),
      ],
      { threadId: "thr_main" },
      renderSearchEntries,
    );

    expect(frames.size).toBeGreaterThan(0);
    flush();
    expect(HTMLElement.prototype.scrollIntoView).toHaveBeenCalled();
    expect(frames.size).toBeGreaterThan(0);
    view.unmount();

    const querySelector = vi.spyOn(document, "querySelector");
    flush();
    expect(querySelector).not.toHaveBeenCalled();
  });

  it("keeps the initial timeline hidden until an older linked message is positioned and stable", async () => {
    let resolvePage: (() => void) | undefined;

    const page = new Promise<void>((resolve) => {
      resolvePage = resolve;
    });

    const { flush } = installQueuedRaf();
    stubScrollIntoView();
    const onLoadOlderRows = vi.fn(() => page);

    const { container } = renderWithProviders(
      <SearchOlderRowsHarness onLoadOlderRows={onLoadOlderRows} />,
      {
        router: {
          initialEntries: [{ pathname: "/threads/thr_main", hash: "#msg=12" }],
        },
      },
    );

    await waitFor(() => expect(onLoadOlderRows).toHaveBeenCalledTimes(1));

    const list = container.querySelector<HTMLElement>(
      '[data-timeline-row-list="top-level"]',
    );

    expect(list?.style.visibility).toBe("hidden");
    await act(async () => resolvePage?.());

    const target = rowById(container, "older_match");
    expect(target).not.toBeNull();
    expect(list?.style.visibility).toBe("hidden");
    expect(target?.classList.contains("omnyo-search-flash")).toBe(false);

    if (target === null) throw new Error("Expected linked message");
    let targetTop = 100;
    vi.spyOn(target, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, targetTop, 100, 80),
    );

    flush();
    expect(list?.style.visibility).toBe("hidden");
    targetTop = 150;
    flush();
    expect(list?.style.visibility).toBe("hidden");
    expect(target.classList.contains("omnyo-search-flash")).toBe(false);

    for (let index = 0; index < 5; index += 1) flush();
    expect(list?.style.visibility).not.toBe("hidden");
    expect(target.classList.contains("omnyo-search-flash")).toBe(true);
    expect(target.scrollIntoView).toHaveBeenCalledWith({
      block: "start",
      inline: "nearest",
    });
  });

  it("loads older timeline rows before scrolling to an older thread-search match", async () => {
    const onLoadOlderRows = vi.fn();
    stubImmediateRaf();
    stubScrollIntoView();

    const { container } = renderWithProviders(
      <SearchOlderRowsHarness onLoadOlderRows={onLoadOlderRows} />,
      { router: { initialEntries: renderSearchEntries } },
    );

    await waitFor(() => expect(onLoadOlderRows).toHaveBeenCalledTimes(1));

    const olderRow = await waitFor(() => {
      const row = rowById(container, "older_match");

      if (row === null) throw new Error("Older search row was not rendered");

      return row;
    });

    await waitFor(() =>
      expect(olderRow.classList.contains("omnyo-search-flash")).toBe(true),
    );
  });

  it("does not retry failed older-row auto-loading until rows advance", async () => {
    const onLoadOlderRows = vi.fn();

    const { container } = renderWithProviders(
      <SearchOlderRowsFailedLoadHarness onLoadOlderRows={onLoadOlderRows} />,
      { router: { initialEntries: renderSearchEntries } },
    );

    await waitFor(() => expect(onLoadOlderRows).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(screen.getByTestId("older-load-state").textContent).toBe("idle"),
    );
    await act(
      async () => new Promise((resolve) => window.setTimeout(resolve, 0)),
    );

    expect(onLoadOlderRows).toHaveBeenCalledTimes(1);
    expect(
      container.querySelector<HTMLElement>(
        '[data-timeline-row-list="top-level"]',
      )?.style.visibility,
    ).not.toBe("hidden");
  });

  it("renders plugin message actions on user and assistant rows with the narrow message reference", () => {
    const run = vi.fn();
    registerActions("demo", [
      { id: "summarize", title: "Summarize", icon: "Zap", run },
    ]);
    const onOpenPluginPanel = vi.fn().mockReturnValue(true);

    const { container } = renderRows(
      [
        conversationRow({
          id: "user_row",
          role: "user",
          text: "A user request.",
          sourceSeqEnd: 7,
          threadId: "thr_main",
        }),
        conversationRow({
          id: "assistant_row",
          role: "assistant",
          text: "An assistant answer.",
          sourceSeqEnd: 9,
          threadId: "thr_main",
        }),
      ],
      { threadId: "thr_main", onOpenPluginPanel },
    );

    expect(
      rowById(container, "user_row")?.querySelector('[aria-label="Summarize"]'),
    ).not.toBeNull();

    const assistantAction = rowById(container, "assistant_row")?.querySelector(
      '[aria-label="Summarize"]',
    );

    expect(assistantAction).not.toBeNull();
    fireEvent.click(assistantAction!);
    expect(run).toHaveBeenCalledTimes(1);
    const context = run.mock.calls[0]![0];
    expect(context.threadId).toBe("thr_main");
    expect(context.message).toEqual({
      id: "assistant_row",
      threadId: "thr_main",
      role: "assistant",
      text: "An assistant answer.",
      sourceSeqEnd: 9,
      experimental_messageSeq: 9,
    });
    expect(context.selectedText).toBeUndefined();
    expect(context.openPanel({ actionId: "panel", params: { a: 1 } })).toBe(
      true,
    );
    expect(onOpenPluginPanel).toHaveBeenCalledWith({
      pluginId: "demo",
      actionId: "panel",
      params: { a: 1 },
    });
  });

  it("starts the side-chat preview on click and ignores a dismissed reply", async () => {
    let finish!: () => void;

    const rpc = new Promise<void>((resolve) => {
      finish = resolve;
    });

    registerActions("side-chat", [
      {
        id: "reply-in-side-chat",
        title: "Reply in side chat",
        run: async ({ openPanel }) => {
          await rpc;
          openPanel({ actionId: "side-chat", params: { threadId: "fork" } });
        },
      },
    ]);

    let active = true;

    const runSideChat = vi.fn(
      async (
        _key: string,
        run: (isCurrent: () => boolean) => void | Promise<void>,
      ) => {
        await run(() => active);
      },
    );

    const onOpenPluginPanel = Object.assign(
      vi.fn(() => true),
      { runSideChat },
    );

    renderRows(
      [
        conversationRow({
          role: "assistant",
          text: "An answer.",
          sourceSeqEnd: 8,
          threadId: "thr_main",
        }),
      ],
      { threadId: "thr_main", onOpenPluginPanel },
    );

    fireEvent.click(btn("Reply in side chat"));
    expect(runSideChat).toHaveBeenCalledOnce();
    expect(onOpenPluginPanel).not.toHaveBeenCalled();
    active = false;
    finish();
    await runSideChat.mock.results[0]!.value;
    expect(onOpenPluginPanel).not.toHaveBeenCalled();
  });

  it("omits plugin message actions when the surface has no thread identity", () => {
    registerActions("demo", [
      { id: "summarize", title: "Summarize", run: vi.fn() },
    ]);

    const markup = toMarkup([
      conversationRow({ role: "assistant", text: "An answer." }),
    ]);

    expect(markup).not.toContain('aria-label="Summarize"');
  });

  it("contains plugin message action errors without breaking the timeline", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    registerActions("demo", [
      {
        id: "explodes",
        title: "Explodes",
        run: () => {
          throw new Error("kaboom");
        },
      },
      {
        id: "rejects",
        title: "Rejects",
        run: () => Promise.reject(new Error("async kaboom")),
      },
    ]);
    renderRows(
      [
        conversationRow({
          role: "assistant",
          text: "An answer.",
          threadId: "thr_main",
        }),
      ],
      { threadId: "thr_main" },
    );

    fireEvent.click(btn("Explodes"));
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('messageAction "explodes" failed: kaboom'),
    );
    fireEvent.click(btn("Rejects"));

    return waitFor(() =>
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('messageAction "rejects" failed: async kaboom'),
      ),
    );
  });

  it("renders consumer message actions filtered by role with the message reference", () => {
    const run = vi.fn();
    renderRows(
      [
        conversationRow({
          id: "user_row",
          role: "user",
          text: "A user request.",
          sourceSeqEnd: 7,
          threadId: "thr_main",
        }),
        conversationRow({
          id: "assistant_row",
          role: "assistant",
          text: "An assistant answer.",
          sourceSeqEnd: 9,
          threadId: "thr_main",
        }),
      ],
      {
        threadId: "thr_main",
        consumerMessageActions: [
          {
            id: "send-to-main",
            pluginId: null,
            icon: "ArrowTurnBackward",
            label: "Send to main thread",
            roles: ["assistant"],
            run,
          },
        ],
      },
    );

    const rowsWithAction = screen.getAllByRole("button", {
      name: "Send to main thread",
    });

    expect(rowsWithAction).toHaveLength(1);
    expect(
      rowsWithAction[0]!
        .closest("[data-timeline-row-id]")
        ?.getAttribute("data-timeline-row-id"),
    ).toBe("assistant_row");
    fireEvent.click(rowsWithAction[0]!);
    expect(run).toHaveBeenCalledWith({
      id: "assistant_row",
      threadId: "thr_main",
      role: "assistant",
      text: "An assistant answer.",
      sourceSeqEnd: 9,
      experimental_messageSeq: 9,
    });
  });

  it("renders roleless consumer actions on both roles and contains run errors", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    renderRows(
      [
        conversationRow({
          id: "user_row",
          role: "user",
          text: "A user request.",
          threadId: "thr_main",
        }),
        conversationRow({
          id: "assistant_row",
          role: "assistant",
          text: "An assistant answer.",
          threadId: "thr_main",
        }),
      ],
      {
        threadId: "thr_main",
        consumerMessageActions: [
          {
            id: "explodes",
            pluginId: null,
            icon: null,
            label: "Explodes",
            run: () => {
              throw new Error("kaboom");
            },
          },
        ],
      },
    );

    const buttons = screen.getAllByRole("button", { name: "Explodes" });
    expect(buttons).toHaveLength(2);
    fireEvent.click(buttons[0]!);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('messageAction "explodes" failed: kaboom'),
    );
  });

  it.each([
    { isCompactViewport: false, isPointerCoarse: false },
    { isCompactViewport: true, isPointerCoarse: false },
    { isCompactViewport: true, isPointerCoarse: true },
  ])(
    "suppresses slot actions on embedded surfaces with media %j",
    async (media) => {
      mockSelectionMenuMedia(media);
      const run = vi.fn();
      const sendToMain = vi.fn();
      const addToChat = vi.fn();
      registerActions("demo", [
        { id: "summarize", title: "Summarize selection", run },
      ]);
      stubImmediateRaf();

      const view = renderRows(
        [
          conversationRow({
            id: "embedded_answer",
            role: "assistant",
            text: "Select this embedded answer.",
            threadId: "thr_main",
          }),
        ],
        {
          threadId: "thr_main",
          includePluginMessageActions: false,
          onSelectionAddToChat: addToChat,
          consumerMessageActions: [
            {
              id: "send",
              pluginId: null,
              icon: "ArrowTurnBackward",
              label: "Send to main thread",
              roles: ["assistant"],
              run: sendToMain,
            },
          ],
        },
      );

      expect(qBtn("Summarize selection")).toBeNull();

      if (!media.isPointerCoarse) {
        fireEvent.click(btn("Send to main thread"));
        expect(sendToMain).toHaveBeenCalledTimes(1);
      }

      expect(
        selectTextIn("Select this embedded answer.", "embedded answer"),
      ).not.toBeNull();
      const add = await screen.findByRole("button", { name: "Add to chat" });
      expect(qBtn("Summarize selection")).toBeNull();
      expect(
        screen.queryAllByRole("button", { name: "Send to main thread" }),
      ).toHaveLength(media.isPointerCoarse ? 0 : 1);
      fireEvent.click(add);
      expect(addToChat).toHaveBeenCalledWith("embedded answer");

      if (media.isPointerCoarse) {
        fireEvent.click(btn("Message actions"));
        fireEvent.click(
          await screen.findByRole("menuitem", { name: "Send to main thread" }),
        );
        expect(sendToMain).toHaveBeenCalledTimes(1);
      }

      expect(run).not.toHaveBeenCalled();
      view.unmount();
    },
  );

  it("passes the recorded steer sequence to slot and consumer actions", () => {
    const slotRun = vi.fn();
    const consumerRun = vi.fn();
    registerActions("demo", [
      { id: "link", title: "Plugin link", run: slotRun },
    ]);
    renderRows(
      [
        {
          ...conversationRow({
            role: "user",
            text: "A steer.",
            threadId: "thr_main",
            sourceSeqEnd: 19,
          }),
          messageSeq: 12,
        },
      ],
      {
        threadId: "thr_main",
        consumerMessageActions: [
          {
            id: "link",
            pluginId: null,
            icon: null,
            label: "Consumer link",
            run: consumerRun,
          },
        ],
      },
    );

    fireEvent.click(btn("Plugin link"));
    fireEvent.click(btn("Consumer link"));
    expect(slotRun.mock.calls[0]![0].message).toMatchObject({
      sourceSeqEnd: 19,
      experimental_messageSeq: 12,
    });
    expect(consumerRun.mock.calls[0]![0]).toMatchObject({
      sourceSeqEnd: 19,
      experimental_messageSeq: 12,
    });
  });

  it("passes the highlighted text to plugin selection actions", async () => {
    const run = vi.fn();
    registerActions("demo", [
      { id: "summarize", title: "Summarize selection", run },
    ]);
    stubImmediateRaf();

    renderRows(
      [
        conversationRow({
          id: "selectable_row",
          role: "assistant",
          text: "Select part of this answer.",
          sourceSeqEnd: 11,
          threadId: "thr_main",
        }),
      ],
      { threadId: "thr_main" },
    );
    expect(
      selectTextIn("Select part of this answer.", "part of this answer"),
    ).not.toBeNull();

    const selectionAction = await waitFor(() => {
      const menuButton = screen
        .getAllByRole("button", { name: "Summarize selection" })
        .find((button) => !button.hasAttribute("aria-label"));

      if (menuButton === undefined)
        throw new Error("Selection menu action not rendered yet");

      return menuButton;
    });

    fireEvent.click(selectionAction);
    expect(run).toHaveBeenCalledTimes(1);
    const context = run.mock.calls[0]![0];
    expect(context.selectedText).toBe("part of this answer");
    expect(context.message).toEqual({
      id: "selectable_row",
      threadId: "thr_main",
      role: "assistant",
      text: "Select part of this answer.",
      sourceSeqEnd: 11,
      experimental_messageSeq: 11,
    });
    expect(context.openPanel({ actionId: "panel" })).toBe(false);
  });

  it("forces a manually collapsed same-thread search ancestor open", async () => {
    stubImmediateRaf();
    stubScrollIntoView();

    const { container } = renderWithProviders(
      <SameThreadSearchNavigationHarness />,
      {
        router: { initialEntries: ["/thread"] },
      },
    );

    expect(rowById(container, "nested_match")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { expanded: true }));
    await waitFor(() => expect(rowById(container, "nested_match")).toBeNull());

    fireEvent.click(btn("Open search match"));

    const nestedRow = await waitFor(() => {
      const row = rowById(container, "nested_match");

      if (row === null) throw new Error("Nested search row was not rendered");

      return row;
    });

    await waitFor(() =>
      expect(nestedRow.classList.contains("omnyo-search-flash")).toBe(true),
    );
  });
});

describe("ThreadTimelineRows shared message column width", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("puts overflowing desktop actions in the menu after measuring the row list", async () => {
    mockSelectionMenuMedia({ isCompactViewport: true });
    const resizeObserver = installControlledResizeObserver();

    const { container } = renderRows(
      [
        conversationRow({
          id: "earlier_agent_message",
          role: "assistant",
          text: "An earlier answer.",
        }),
        conversationRow({
          id: "latest_agent_message",
          role: "assistant",
          text: "The latest answer.",
        }),
      ],
      {
        canSpawnChild: true,
        onForkMessage: vi.fn(),
        onMessageAddToChat: vi.fn(),
      },
    );

    const earlierMessage = rowById(container, "earlier_agent_message");

    if (!earlierMessage) throw new Error("Missing earlier assistant row");

    act(() => {
      resizeObserver.trigger(
        Array.from(resizeObserver.observed)
          .filter((node) => node.hasAttribute("data-timeline-row-list"))
          .map((target) => ({
            target,
            contentRect: new DOMRect(0, 0, 70, 600),
            borderBoxSize: [],
            contentBoxSize: [],
            devicePixelContentBoxSize: [],
          })),
      );
    });

    const trigger = earlierMessage.querySelector<HTMLButtonElement>(
      '[aria-label="Message actions"]',
    );

    if (!trigger) throw new Error("Missing overflow trigger");
    fireEvent.click(trigger);

    await screen.findByRole("dialog", { name: "Message actions" });
    expect(
      earlierMessage.querySelector('[aria-label="Copy message"]'),
    ).not.toBeNull();
    expect(
      earlierMessage.querySelector('[aria-label="Fork into new chat"]'),
    ).toBeNull();
  });
});
