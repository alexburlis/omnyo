// @vitest-environment jsdom

import { renderWithProviders as render } from "@/test/renderWithProviders";
import { useEffect } from "react";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import type { PluginMessageDirectiveProps } from "@omnyo/plugin-sdk";
import { loadPluginApp } from "@omnyo/plugin-sdk/testing/app";
import { experimental_useAppNavigate } from "@/lib/plugin-sdk-hooks";
import { MarkdownPreview } from "./markdown-preview";
import {
  buildMessageDirectiveRegistry,
  MESSAGE_DIRECTIVE_MOUNT_LIMIT,
  MessageDirectiveRegistryProvider,
} from "./markdown-message-directives";
import {
  resetAllCrashedPluginSlotsForTest,
  resetCrashedPluginSlots,
} from "@/components/plugin/PluginSlotMount";
import type { PluginMessageDirectiveSlot } from "@/lib/plugin-slots";
import { loadCodexApp } from "@/test/fixtures/codex-app";
import { ConversationMessageContent } from "@/components/thread/timeline/ConversationMessageContent";
import { MemoryRouter } from "react-router-dom";
import { RouteNavigationProvider } from "@/components/ui/app-route-anchor";
import { ThreadTimelineRows } from "@/components/thread/timeline/ThreadTimelineRows";
import {
  conversationRow,
  delegationRow,
} from "@/test/fixtures/thread-timeline-rows";
import {
  resetPluginSlotStoreForTest,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import { makePluginRegistrationSet as emptyRegistrationSet } from "@/test/fixtures/plugins";

function InlineVis(props: PluginMessageDirectiveProps) {
  return (
    <div
      data-testid="inline-vis"
      data-file={props.attributes.file ?? ""}
      data-source={props.source}
      data-message-id={props.message.id}
      data-thread-id={props.message.threadId}
      data-turn-id={props.message.turnId ?? ""}
      data-project-id={props.message.projectId ?? ""}
      data-can-open-workspace-file={String(props.openWorkspaceFile !== null)}
    >
      vis:{props.attributes.file}
    </div>
  );
}

function CrashVis(_props: PluginMessageDirectiveProps): never {
  throw new Error("directive boom");
}

function WorkspaceFileVis(props: PluginMessageDirectiveProps) {
  if (props.openWorkspaceFile === null) {
    return <span>workspace opener unavailable</span>;
  }

  return (
    <button
      type="button"
      onClick={() => props.openWorkspaceFile?.(props.attributes.file ?? "")}
    >
      Open workspace file
    </button>
  );
}

function ThreadPanelVis(_props: PluginMessageDirectiveProps) {
  const navigate = experimental_useAppNavigate();

  return (
    <button
      type="button"
      onClick={() =>
        navigate.openThreadPanel({
          actionId: "document",
          title: "Plan",
          params: { path: "plan.md" },
        })
      }
    >
      Open thread panel
    </button>
  );
}

function slot(
  overrides: Partial<PluginMessageDirectiveSlot> &
    Pick<PluginMessageDirectiveSlot, "id" | "pluginId" | "component">,
): PluginMessageDirectiveSlot {
  return {
    generation: 1,
    ...overrides,
  };
}

const MESSAGE = {
  id: "msg_1",
  threadId: "thr_1",
  turnId: "turn_1",
  projectId: "proj_1",
} as const;

afterEach(() => {
  cleanup();
  resetAllCrashedPluginSlotsForTest();
  resetPluginSlotStoreForTest();
  vi.restoreAllMocks();
});

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("MarkdownPreview message directives", () => {
  it("renders Codex completion, review, and template markers as chat content", async () => {
    const app = await loadPluginApp(loadCodexApp);

    const registry = buildMessageDirectiveRegistry(
      app.messageDirectives.map((entry) =>
        slot({ ...entry, pluginId: "provider-codex" }),
      ),
    );

    render(
      <MarkdownPreview
        content={[
          '::browser-complete{title="Checked the sample page"}',
          '::code-comment{title="[P1] Preserve the draft" body="Retrying currently clears the draft." file="/workspace/src/retry.ts" start=10 end=12 priority=1 confidence=0.9}',
          '::artifact-template{skill_name="artifact-template-standup" skill_directory="/templates/standup" display_name="Standup" artifact_kind="document"}',
          '::browser-complete{title=""}',
          '::unrecognized{title="Keep the source"}',
        ].join("\n\n")}
        messageDirectives={{
          registry,
          message: MESSAGE,
          openWorkspaceFile: null,
          openThreadPanel: null,
        }}
      />,
    );

    expect(screen.getByText("Checked the sample page")).toBeTruthy();
    expect(screen.getByText("[P1] Preserve the draft")).toBeTruthy();
    expect(
      screen.getByText("Retrying currently clears the draft."),
    ).toBeTruthy();
    expect(screen.getByText("/workspace/src/retry.ts:10–12")).toBeTruthy();
    expect(screen.getByText("90% confidence")).toBeTruthy();
    expect(screen.getByText("Standup")).toBeTruthy();
    expect(screen.getByText("$artifact-template-standup")).toBeTruthy();
    expect(screen.getByText('::browser-complete{title=""}')).toBeTruthy();
    expect(
      screen.getByText('::unrecognized{title="Keep the source"}'),
    ).toBeTruthy();
  });

  it("mounts a recognized leaf directive with attributes, source, and message", () => {
    const registry = buildMessageDirectiveRegistry([
      slot({ id: "inline-vis", pluginId: "demo", component: InlineVis }),
    ]);

    render(
      <MarkdownPreview
        content={'Intro\n\n::inline-vis{file="demo.html"}\n\nOutro'}
        messageDirectives={{
          registry,
          message: MESSAGE,
          openWorkspaceFile: null,
        }}
      />,
    );

    const mount = screen.getByTestId("inline-vis");
    expect(mount.getAttribute("data-file")).toBe("demo.html");
    expect(mount.getAttribute("data-source")).toBe(
      '::inline-vis{file="demo.html"}',
    );
    expect(mount.getAttribute("data-message-id")).toBe("msg_1");
    expect(mount.getAttribute("data-thread-id")).toBe("thr_1");
    expect(mount.getAttribute("data-turn-id")).toBe("turn_1");
    expect(mount.getAttribute("data-project-id")).toBe("proj_1");
    expect(screen.getByText("Intro")).toBeTruthy();
    expect(screen.getByText("Outro")).toBeTruthy();
  });

  it("keeps directives in fenced code and inline code literal", () => {
    const registry = buildMessageDirectiveRegistry([
      slot({ id: "inline-vis", pluginId: "demo", component: InlineVis }),
    ]);

    render(
      <MarkdownPreview
        content={[
          'Inline `::inline-vis{file="x.html"}` stays code.',
          "",
          "```",
          '::inline-vis{file="y.html"}',
          "```",
        ].join("\n")}
        messageDirectives={{
          registry,
          message: MESSAGE,
          openWorkspaceFile: null,
        }}
      />,
    );

    expect(screen.queryByTestId("inline-vis")).toBeNull();
    expect(screen.getByText('::inline-vis{file="x.html"}')).toBeTruthy();
    expect(screen.getByText('::inline-vis{file="y.html"}')).toBeTruthy();
  });

  it("renders unknown and incomplete directives as exact source text", () => {
    const registry = buildMessageDirectiveRegistry([
      slot({ id: "inline-vis", pluginId: "demo", component: InlineVis }),
    ]);

    render(
      <MarkdownPreview
        content={[
          '::not-registered{a="1"}',
          "",
          '::inline-vis{file="still-streaming',
        ].join("\n")}
        messageDirectives={{
          registry,
          message: MESSAGE,
          openWorkspaceFile: null,
        }}
      />,
    );

    expect(screen.queryByTestId("inline-vis")).toBeNull();
    expect(screen.getByText('::not-registered{a="1"}')).toBeTruthy();
    expect(screen.getByText('::inline-vis{file="still-streaming')).toBeTruthy();
  });

  it("mounts directives whose values contain quotes agents wrote unescaped or backslash-escaped", () => {
    const registry = buildMessageDirectiveRegistry([
      slot({ id: "inline-vis", pluginId: "demo", component: InlineVis }),
    ]);

    render(
      <MarkdownPreview
        content={[
          "Results:",
          '::inline-vis{file="\\"Commander can\'t\\"|"Opened" after 1.5 s"}',
          "",
          '::not-registered{a="say \\"hi\\""}',
        ].join("\n")}
        messageDirectives={{
          registry,
          message: MESSAGE,
          openWorkspaceFile: null,
        }}
      />,
    );

    expect(screen.getByTestId("inline-vis").getAttribute("data-file")).toBe(
      '"Commander can\'t"|"Opened" after 1.5 s',
    );
    expect(screen.getByText("Results:")).toBeTruthy();
    expect(screen.getByText('::not-registered{a="say "hi""}')).toBeTruthy();
  });

  it("mounts a leaf directive glued to trailing prose on the same line", () => {
    const registry = buildMessageDirectiveRegistry([
      slot({ id: "inline-vis", pluginId: "demo", component: InlineVis }),
    ]);

    render(
      <MarkdownPreview
        content={'::inline-vis{file="demo.html"}Next I will load the thread.'}
        messageDirectives={{
          registry,
          message: MESSAGE,
          openWorkspaceFile: null,
        }}
      />,
    );

    const mount = screen.getByTestId("inline-vis");
    expect(mount.getAttribute("data-file")).toBe("demo.html");
    expect(mount.getAttribute("data-source")).toBe(
      '::inline-vis{file="demo.html"}',
    );
    expect(screen.getByText("Next I will load the thread.")).toBeTruthy();
  });

  it("mounts a glued directive with a space and preserves trailing formatting", () => {
    const registry = buildMessageDirectiveRegistry([
      slot({ id: "inline-vis", pluginId: "demo", component: InlineVis }),
    ]);

    const { container } = render(
      <MarkdownPreview
        content={'::inline-vis{file="demo.html"} Next **bold** tail'}
        messageDirectives={{
          registry,
          message: MESSAGE,
          openWorkspaceFile: null,
        }}
      />,
    );

    expect(screen.getByTestId("inline-vis")).toBeTruthy();
    expect(screen.getByText("bold").tagName).toBe("STRONG");
    expect(container.textContent).toContain("Next");
    expect(container.textContent).toContain("tail");
  });

  it("mounts a directive after prose and preserves surrounding formatting", () => {
    const registry = buildMessageDirectiveRegistry([
      slot({ id: "inline-vis", pluginId: "demo", component: InlineVis }),
    ]);

    const { container } = render(
      <MarkdownPreview
        content={
          'Omnyo didnt **format this** [docs](https://example.com) ::inline-vis{file="demo.html"} Next **bold** tail'
        }
        messageDirectives={{
          registry,
          message: MESSAGE,
          openWorkspaceFile: null,
        }}
      />,
    );

    const mount = screen.getByTestId("inline-vis");
    expect(mount.getAttribute("data-file")).toBe("demo.html");
    expect(mount.getAttribute("data-source")).toBe(
      '::inline-vis{file="demo.html"}',
    );
    expect(screen.getByText("format this").tagName).toBe("STRONG");
    expect(screen.getByText("bold").tagName).toBe("STRONG");
    expect(
      screen.getByRole("link", { name: "docs" }).getAttribute("href"),
    ).toBe("https://example.com");
    expect(
      Array.from(container.querySelectorAll("p")).map(
        (node) => node.textContent,
      ),
    ).toEqual(["Omnyo didnt format this docs ", " Next bold tail"]);
    expect(mount.closest("p")).toBeNull();
    expect(container.textContent?.replaceAll("\n", "")).toBe(
      "Omnyo didnt format this docs vis:demo.html Next bold tail",
    );
  });

  it("mounts multiple directives in one paragraph in source order", () => {
    const registry = buildMessageDirectiveRegistry([
      slot({ id: "inline-vis", pluginId: "demo", component: InlineVis }),
    ]);

    const { container } = render(
      <MarkdownPreview
        content={
          'Prefix::inline-vis{file="first.html"} middle *text* ::inline-vis{file="second.html"} suffix'
        }
        messageDirectives={{
          registry,
          message: MESSAGE,
          openWorkspaceFile: null,
        }}
      />,
    );

    expect(
      screen
        .getAllByTestId("inline-vis")
        .map((node) => node.getAttribute("data-file")),
    ).toEqual(["first.html", "second.html"]);
    expect(
      Array.from(container.querySelectorAll("p")).map(
        (node) => node.textContent,
      ),
    ).toEqual(["Prefix", " middle text ", " suffix"]);
    expect(screen.getByText("text").tagName).toBe("EM");
  });

  it("leaves glued unknown and incomplete directives literal", () => {
    const registry = buildMessageDirectiveRegistry([
      slot({ id: "inline-vis", pluginId: "demo", component: InlineVis }),
    ]);

    render(
      <MarkdownPreview
        content={[
          '::not-registered{a="1"}trailing',
          "",
          '::inline-vis{file="still-streaming',
          "",
          "::inline-vis is the directive name",
        ].join("\n")}
        messageDirectives={{
          registry,
          message: MESSAGE,
          openWorkspaceFile: null,
        }}
      />,
    );

    expect(screen.queryByTestId("inline-vis")).toBeNull();
    expect(screen.getByText('::not-registered{a="1"}trailing')).toBeTruthy();
    expect(screen.getByText("::inline-vis is the directive name")).toBeTruthy();
  });

  it.each([
    String.raw`\::inline-vis{file="demo.html"}Next`,
    '&#58;:inline-vis{file="demo.html"}Next',
    String.raw`::inline-vis\{file="demo.html"\}Next`,
    ':::inline-vis{file="demo.html"}Next',
    'Prefix :::inline-vis{file="demo.html"}Next',
    'Prefix :inline-vis{file="demo.html"}Next',
    '*::inline-vis{file="demo.html"}*',
    '[::inline-vis{file="demo.html"}](https://example.com)',
    '::inline-vis{file="demo.html"\n}Next',
    '`::inline-vis{file="demo.html"}Next`',
    '```text\n::inline-vis{file="demo.html"}Next\n```',
  ])("keeps literal directive syntax inactive: %s", (content) => {
    const registry = buildMessageDirectiveRegistry([
      slot({ id: "inline-vis", pluginId: "demo", component: InlineVis }),
    ]);

    render(
      <MarkdownPreview
        content={content}
        messageDirectives={{
          registry,
          message: MESSAGE,
          openWorkspaceFile: null,
        }}
      />,
    );
    expect(screen.queryByTestId("inline-vis")).toBeNull();
  });

  it.each([
    ['file="my*report*.html"', "my*report*.html"],
    ['file="my`report`.html"', "my`report`.html"],
    [String.raw`file="C:\temp\new.html"`, String.raw`C:\temp\new.html`],
    ['file="my&#34;report}.html"', 'my"report}.html'],
    ["file='my report.html'", "my report.html"],
  ])("preserves directive attributes and source: %s", (body, file) => {
    const registry = buildMessageDirectiveRegistry([
      slot({ id: "inline-vis", pluginId: "demo", component: InlineVis }),
    ]);

    const source = `::inline-vis[label]{${body}}`;
    render(
      <MarkdownPreview
        content={`${source} Next **bold** [link](https://example.com)`}
        messageDirectives={{
          registry,
          message: MESSAGE,
          openWorkspaceFile: null,
        }}
      />,
    );
    const mount = screen.getByTestId("inline-vis");
    expect(mount.getAttribute("data-file")).toBe(file);
    expect(mount.getAttribute("data-source")).toBe(source);
    expect(screen.getByText("bold").tagName).toBe("STRONG");
    expect(
      screen.getByRole("link", { name: "link" }).getAttribute("href"),
    ).toBe("https://example.com");
  });

  it.each([
    '> ::inline-vis{file="demo.html"}Next **bold**\n> Continued',
    '- ::inline-vis{file="demo.html"}Next **bold**\n  Continued',
  ])("preserves surrounding block structure: %s", (content) => {
    const registry = buildMessageDirectiveRegistry([
      slot({ id: "inline-vis", pluginId: "demo", component: InlineVis }),
    ]);

    render(
      <MarkdownPreview
        content={content}
        messageDirectives={{
          registry,
          message: MESSAGE,
          openWorkspaceFile: null,
        }}
      />,
    );
    expect(screen.getByTestId("inline-vis").getAttribute("data-file")).toBe(
      "demo.html",
    );
    expect(screen.getByText("bold").tagName).toBe("STRONG");
    expect(screen.getByText(/Continued/)).toBeTruthy();
  });

  it("renders incidental prose colons literally without dropping text", () => {
    const registry = buildMessageDirectiveRegistry([
      slot({ id: "inline-vis", pluginId: "demo", component: InlineVis }),
    ]);

    const sentence =
      "Watchdog runs every 30 min UTC, next run 13:30. It checks a:b and :D too.";

    const { container } = render(
      <MarkdownPreview
        content={sentence}
        messageDirectives={{
          registry,
          message: MESSAGE,
          openWorkspaceFile: null,
        }}
      />,
    );

    const paragraphs = container.querySelectorAll("p");
    expect(paragraphs).toHaveLength(1);
    expect(paragraphs[0]?.textContent).toBe(sentence);
    expect(paragraphs[0]?.querySelector("div")).toBeNull();
    expect(screen.queryByTestId("inline-vis")).toBeNull();
  });

  it("keeps clock times intact and leaves the prose as a single text node", () => {
    const registry = buildMessageDirectiveRegistry([
      slot({ id: "inline-vis", pluginId: "demo", component: InlineVis }),
    ]);

    const sentence = "Meeting at 9:30 and 10:45 today.";

    const { container } = render(
      <MarkdownPreview
        content={sentence}
        messageDirectives={{
          registry,
          message: MESSAGE,
          openWorkspaceFile: null,
        }}
      />,
    );

    const paragraph = container.querySelector("p");
    expect(paragraph?.textContent).toBe(sentence);
    expect(paragraph?.childNodes).toHaveLength(1);
    expect(paragraph?.childNodes[0]?.nodeType).toBe(Node.TEXT_NODE);
  });

  it("leaves container directives on the default rendering path", () => {
    const registry = buildMessageDirectiveRegistry([
      slot({ id: "inline-vis", pluginId: "demo", component: InlineVis }),
    ]);

    render(
      <MarkdownPreview
        content={
          ':::note\nhello **world**\n\n::inline-vis{file="demo.html"}\n:::'
        }
        messageDirectives={{
          registry,
          message: MESSAGE,
          openWorkspaceFile: null,
        }}
      />,
    );

    expect(screen.getByText("world").tagName).toBe("STRONG");
    expect(screen.getByTestId("inline-vis").getAttribute("data-file")).toBe(
      "demo.html",
    );
  });

  it("falls back to original directive text when the plugin component crashes", () => {
    const registry = buildMessageDirectiveRegistry([
      slot({ id: "inline-vis", pluginId: "demo", component: CrashVis }),
    ]);

    render(
      <MarkdownPreview
        content={'::inline-vis{file="boom.html"}'}
        messageDirectives={{
          registry,
          message: MESSAGE,
          openWorkspaceFile: null,
        }}
      />,
    );

    expect(screen.getByText('::inline-vis{file="boom.html"}')).toBeTruthy();
    expect(screen.queryByText(/plugin demo crashed/i)).toBeNull();
    resetCrashedPluginSlots("demo");
  });

  it("does not activate directives without the messageDirectives prop", () => {
    render(<MarkdownPreview content={'::inline-vis{file="demo.html"}'} />);
    expect(screen.queryByTestId("inline-vis")).toBeNull();
    expect(screen.getByText(/::inline-vis/)).toBeTruthy();
  });

  it("hands null turn and project ids to the directive without substituting a value", () => {
    const registry = buildMessageDirectiveRegistry([
      slot({ id: "inline-vis", pluginId: "demo", component: InlineVis }),
    ]);

    render(
      <MarkdownPreview
        content={'::inline-vis{file="demo.html"}'}
        messageDirectives={{
          registry,
          message: {
            id: "msg_2",
            threadId: "thr_2",
            turnId: null,
            projectId: null,
          },
          openWorkspaceFile: null,
        }}
      />,
    );
    expect(
      screen.getByTestId("inline-vis").getAttribute("data-project-id"),
    ).toBe("");
    expect(screen.getByTestId("inline-vis").getAttribute("data-turn-id")).toBe(
      "",
    );
  });

  it.each(["leaf", "glued", "prefixed"])(
    "caps mounts in source order with %s directives",
    (syntax) => {
      const lines: string[] = [];

      for (let i = 0; i < MESSAGE_DIRECTIVE_MOUNT_LIMIT + 2; i += 1) {
        lines.push(
          `${syntax === "prefixed" ? "Prefix " : ""}::inline-vis{file="f${i}.html"}${syntax === "glued" && i === 0 ? "Next" : ""}`,
        );
      }

      const registry = buildMessageDirectiveRegistry([
        slot({ id: "inline-vis", pluginId: "demo", component: InlineVis }),
      ]);

      const { container } = render(
        <MarkdownPreview
          content={lines.join("\n")}
          messageDirectives={{
            registry,
            message: MESSAGE,
            openWorkspaceFile: null,
          }}
        />,
      );

      expect(screen.getAllByTestId("inline-vis")).toHaveLength(
        MESSAGE_DIRECTIVE_MOUNT_LIMIT,
      );
      expect(
        screen
          .getAllByTestId("inline-vis")
          .map((node) => node.getAttribute("data-file")),
      ).toEqual(
        Array.from(
          { length: MESSAGE_DIRECTIVE_MOUNT_LIMIT },
          (_, index) => `f${index}.html`,
        ),
      );
      expect(container.textContent).toContain(
        `::inline-vis{file="f${MESSAGE_DIRECTIVE_MOUNT_LIMIT}.html"}`,
      );
      expect(container.textContent).toContain(
        `::inline-vis{file="f${MESSAGE_DIRECTIVE_MOUNT_LIMIT + 1}.html"}`,
      );
    },
  );

  it("keeps a completed directive mounted while later assistant text streams", () => {
    let mountCount = 0;

    function StatefulVis(props: PluginMessageDirectiveProps) {
      useEffect(() => {
        mountCount += 1;
      }, []);

      return <div data-testid="stateful-vis">{props.attributes.file}</div>;
    }

    const registry = buildMessageDirectiveRegistry([
      slot({ id: "inline-vis", pluginId: "demo", component: StatefulVis }),
    ]);

    const messageDirectives = {
      registry,
      message: MESSAGE,
      openWorkspaceFile: null,
    };

    const view = render(
      <MarkdownPreview
        content={'::inline-vis{file="demo.html"}'}
        messageDirectives={messageDirectives}
      />,
    );

    expect(screen.getByTestId("stateful-vis")).toBeTruthy();
    expect(mountCount).toBe(1);

    view.rerender(
      <MarkdownPreview
        content={'::inline-vis{file="demo.html"}\n\nLater streamed prose.'}
        messageDirectives={messageDirectives}
      />,
    );

    expect(screen.getByTestId("stateful-vis")).toBeTruthy();
    expect(screen.getByText("Later streamed prose.")).toBeTruthy();
    expect(mountCount).toBe(1);
  });
});

describe.each(["assistant", "user"] as const)(
  "ConversationMessageContent %s directives",
  (role) => {
    const roleProps =
      role === "assistant"
        ? { role }
        : {
            role,
            initiator: "user" as const,
            mentions: [],
            senderThreadId: null,
            senderThreadTitle: null,
            senderIsPluginSideChat: false,
            systemMessageKind: "unlabeled" as const,
            systemMessageSubject: null,
            turnRequest: { kind: "message", status: "accepted" } as const,
          };

    it("activates directives with the exact conversation message context", () => {
      const registry = buildMessageDirectiveRegistry([
        slot({ id: "inline-vis", pluginId: "demo", component: InlineVis }),
      ]);

      render(
        <MemoryRouter>
          <RouteNavigationProvider>
            <MessageDirectiveRegistryProvider registry={registry}>
              <ConversationMessageContent
                {...roleProps}
                attachments={null}
                id="msg_a"
                threadId="thr_a"
                turnId="turn_a"
                showActions={false}
                text={'::inline-vis{file="a.html"}'}
                timestamp={0}
                projectId="proj_a"
              />
            </MessageDirectiveRegistryProvider>
          </RouteNavigationProvider>
        </MemoryRouter>,
      );
      expect(screen.getByTestId("inline-vis").getAttribute("data-file")).toBe(
        "a.html",
      );
      expect(
        screen.getByTestId("inline-vis").getAttribute("data-message-id"),
      ).toBe("msg_a");
      expect(
        screen.getByTestId("inline-vis").getAttribute("data-thread-id"),
      ).toBe("thr_a");
      expect(
        screen.getByTestId("inline-vis").getAttribute("data-turn-id"),
      ).toBe("turn_a");
      expect(
        screen.getByTestId("inline-vis").getAttribute("data-project-id"),
      ).toBe("proj_a");
      expect(
        screen
          .getByTestId("inline-vis")
          .getAttribute("data-can-open-workspace-file"),
      ).toBe("false");
    });

    it("opens a contained directive file through the timeline sidebar handler", () => {
      const onOpenLocalFileLink = vi.fn(() => true);

      const registry = buildMessageDirectiveRegistry([
        slot({
          id: "inline-vis",
          pluginId: "demo",
          component: WorkspaceFileVis,
        }),
      ]);

      render(
        <MemoryRouter>
          <RouteNavigationProvider>
            <MessageDirectiveRegistryProvider registry={registry}>
              <ConversationMessageContent
                {...roleProps}
                attachments={null}
                id="msg_a"
                threadId="thr_a"
                turnId="turn_a"
                showActions={false}
                text={'::inline-vis{file="charts/demo.html"}'}
                timestamp={0}
                projectId="proj_a"
                workspaceRootPath="/workspace/project"
                onOpenLocalFileLink={onOpenLocalFileLink}
              />
            </MessageDirectiveRegistryProvider>
          </RouteNavigationProvider>
        </MemoryRouter>,
      );

      fireEvent.click(
        screen.getByRole("button", { name: "Open workspace file" }),
      );
      expect(onOpenLocalFileLink).toHaveBeenCalledWith({
        lineRange: null,
        openTargetId: null,
        path: "/workspace/project/charts/demo.html",
      });
    });

    it("scopes directive thread-panel actions to the registering plugin", () => {
      const onOpenPluginPanel = vi.fn(() => true);

      const registry = buildMessageDirectiveRegistry([
        slot({
          id: "inline-vis",
          pluginId: "demo",
          component: ThreadPanelVis,
        }),
      ]);

      render(
        <QueryClientProvider client={new QueryClient()}>
          <MemoryRouter>
            <RouteNavigationProvider>
              <MessageDirectiveRegistryProvider registry={registry}>
                <ConversationMessageContent
                  {...roleProps}
                  attachments={null}
                  id="msg_a"
                  threadId="thr_a"
                  turnId="turn_a"
                  showActions={false}
                  text={'::inline-vis{file="plan.md"}'}
                  timestamp={0}
                  projectId="proj_a"
                  onOpenPluginPanel={onOpenPluginPanel}
                />
              </MessageDirectiveRegistryProvider>
            </RouteNavigationProvider>
          </MemoryRouter>
        </QueryClientProvider>,
      );

      fireEvent.click(
        screen.getByRole("button", { name: "Open thread panel" }),
      );
      expect(onOpenPluginPanel).toHaveBeenCalledWith({
        pluginId: "demo",
        actionId: "document",
        title: "Plan",
        params: { path: "plan.md" },
      });
    });

    it("rejects directive workspace paths that escape the worktree", () => {
      const onOpenLocalFileLink = vi.fn(() => true);

      const registry = buildMessageDirectiveRegistry([
        slot({
          id: "inline-vis",
          pluginId: "demo",
          component: WorkspaceFileVis,
        }),
      ]);

      render(
        <MemoryRouter>
          <RouteNavigationProvider>
            <MessageDirectiveRegistryProvider registry={registry}>
              <ConversationMessageContent
                {...roleProps}
                attachments={null}
                id="msg_a"
                threadId="thr_a"
                turnId="turn_a"
                showActions={false}
                text={'::inline-vis{file="../secret.html"}'}
                timestamp={0}
                workspaceRootPath="/workspace/project"
                onOpenLocalFileLink={onOpenLocalFileLink}
              />
            </MessageDirectiveRegistryProvider>
          </RouteNavigationProvider>
        </MemoryRouter>,
      );

      fireEvent.click(
        screen.getByRole("button", { name: "Open workspace file" }),
      );
      expect(onOpenLocalFileLink).not.toHaveBeenCalled();
    });
  },
);

describe("ThreadTimelineRows message directive subscription", () => {
  it("mounts user, assistant, and delegation directives from the slot store", () => {
    setPluginSlotRegistrations(
      "demo",
      emptyRegistrationSet({
        messageDirectives: [{ id: "inline-vis", component: InlineVis }],
      }),
    );

    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <ThreadTimelineRows
            initialExpanded={new Set(["del_1"])}
            threadId="thr_main"
            projectId="proj_main"
            timelineRows={[
              conversationRow({
                id: "user_1",
                role: "user",
                text: 'Prefix ::inline-vis{file="user.html"}',
                threadId: "thr_main",
                turnId: "turn_user",
              }),
              conversationRow({
                id: "asst_1",
                role: "assistant",
                text: '::inline-vis{file="top.html"}',
                threadId: "thr_main",
                turnId: "turn_top",
              }),
              delegationRow({
                id: "del_1",
                status: "pending",
                durationMs: null,
                output: '::inline-vis{file="nested.html"}',
                threadId: "thr_main",
                turnId: "turn_del",
                childRows: [],
              }),
            ]}
            threadRuntimeDisplayStatus="active"
            workspaceRootPath={undefined}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const mounts = screen.getAllByTestId("inline-vis");
    expect(mounts).toHaveLength(3);
    const files = mounts.map((node) => node.getAttribute("data-file")).sort();
    expect(files).toEqual(["nested.html", "top.html", "user.html"]);

    const userMount = mounts.find(
      (node) => node.getAttribute("data-file") === "user.html",
    );

    expect(userMount?.getAttribute("data-message-id")).toBe("user_1");
    expect(userMount?.getAttribute("data-thread-id")).toBe("thr_main");
    expect(userMount?.getAttribute("data-turn-id")).toBe("turn_user");
    expect(userMount?.getAttribute("data-project-id")).toBe("proj_main");
  });

  it.each(["", "Next"])(
    "renders colliding cross-plugin directives as literal text: %s",
    (tail) => {
      setPluginSlotRegistrations(
        "alpha",
        emptyRegistrationSet({
          messageDirectives: [{ id: "inline-vis", component: InlineVis }],
        }),
      );
      setPluginSlotRegistrations(
        "zeta",
        emptyRegistrationSet({
          messageDirectives: [{ id: "inline-vis", component: InlineVis }],
        }),
      );

      render(
        <MemoryRouter>
          <ThreadTimelineRows
            threadId="thr_main"
            projectId="proj_main"
            timelineRows={[
              conversationRow({
                id: "asst_1",
                role: "assistant",
                text: `::inline-vis{file="collide.html"}${tail}`,
                threadId: "thr_main",
              }),
            ]}
            threadRuntimeDisplayStatus="idle"
            workspaceRootPath={undefined}
          />
        </MemoryRouter>,
      );

      expect(screen.queryByTestId("inline-vis")).toBeNull();
      expect(
        screen.getByText(`::inline-vis{file="collide.html"}${tail}`),
      ).toBeTruthy();
      expect(console.warn as Mock).toHaveBeenCalled();
    },
  );

  it("mounts square-bracket status-table and file-card directives alongside surrounding prose", () => {
    function CaptureDirective(props: PluginMessageDirectiveProps) {
      return (
        <div
          data-testid="captured-directive"
          data-columns={props.attributes.columns ?? ""}
          data-rows={props.attributes.rows ?? ""}
          data-path={props.attributes.path ?? ""}
          data-title={props.attributes.title ?? ""}
          data-summary={props.attributes.summary ?? ""}
        />
      );
    }

    const registry = buildMessageDirectiveRegistry([
      slot({
        id: "status-table",
        pluginId: "inline-ui",
        component: CaptureDirective,
      }),
      slot({
        id: "file-card",
        pluginId: "inline-ui",
        component: CaptureDirective,
      }),
    ]);

    const content = [
      "boundary gap).",
      '::status-table[columns="Check | State | Target | Purpose" rows="ETA + Stage C | live | 02:34:00 UTC | Verify final yields, thread health, restoration, then advance to 1,800/hr; Expiry fallback | live | 04:09:43 UTC | Terminal cleanup check if ETA does not settle"]',
      "",
      "Artifacts Updated",
      '::file-card[path="/Users/developer/projects/acme/acme-worker/docs/plans/price-backfill.md" title="Backfill Plan Record" summary="Updated with Ramp 1 root cause, abe99d9 deploy, and Ramp 2 metrics"]',
      "",
      '::file-card[path="/Users/developer/.omnyo/thread-storage/thr_fixture_1/backfill-progress-receipt.json" title="Ramp 2 Progress Receipt" summary="Paired scraper + website ledger snapshot at 11+ completed calls"]',
    ].join("\n");

    render(
      <MarkdownPreview
        content={content}
        messageDirectives={{
          registry,
          message: MESSAGE,
          openWorkspaceFile: null,
          openThreadPanel: null,
        }}
      />,
    );

    const mounts = screen.getAllByTestId("captured-directive");
    expect(mounts).toHaveLength(3);
    expect(mounts[0]?.getAttribute("data-columns")).toBe(
      "Check | State | Target | Purpose",
    );
    expect(mounts[0]?.getAttribute("data-rows")).toBe(
      "ETA + Stage C | live | 02:34:00 UTC | Verify final yields, thread health, restoration, then advance to 1,800/hr; Expiry fallback | live | 04:09:43 UTC | Terminal cleanup check if ETA does not settle",
    );
    expect(mounts[1]?.getAttribute("data-path")).toBe(
      "/Users/developer/projects/acme/acme-worker/docs/plans/price-backfill.md",
    );
    expect(mounts[1]?.getAttribute("data-title")).toBe("Backfill Plan Record");
    expect(mounts[1]?.getAttribute("data-summary")).toBe(
      "Updated with Ramp 1 root cause, abe99d9 deploy, and Ramp 2 metrics",
    );
    expect(mounts[2]?.getAttribute("data-path")).toBe(
      "/Users/developer/.omnyo/thread-storage/thr_fixture_1/backfill-progress-receipt.json",
    );
    expect(mounts[2]?.getAttribute("data-title")).toBe(
      "Ramp 2 Progress Receipt",
    );
    expect(mounts[2]?.getAttribute("data-summary")).toBe(
      "Paired scraper + website ledger snapshot at 11+ completed calls",
    );
    expect(screen.getByText("boundary gap).")).toBeTruthy();
    expect(screen.getByText("Artifacts Updated")).toBeTruthy();
  });

  it.each([
    String.raw`\::inline-vis[file="demo.html"]`,
    ':::inline-vis[file="demo.html"]',
    '*::inline-vis[file="demo.html"]*',
    '[::inline-vis[file="demo.html"]](https://example.com)',
    '`::inline-vis[file="demo.html"]`',
    '::inline-vis[file="demo.html"',
  ])("keeps literal bracket directive syntax inactive: %s", (content) => {
    const registry = buildMessageDirectiveRegistry([
      slot({ id: "inline-vis", pluginId: "demo", component: InlineVis }),
    ]);

    render(
      <MarkdownPreview
        content={content}
        messageDirectives={{
          registry,
          message: MESSAGE,
          openWorkspaceFile: null,
          openThreadPanel: null,
        }}
      />,
    );

    expect(screen.queryByTestId("inline-vis")).toBeNull();
  });
});
