// @vitest-environment jsdom

import {
  useEffect,
  useState,
  type ComponentType,
  type ReactElement,
} from "react";
import {
  act,
  cleanup,
  fireEvent,
  render as renderElement,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExperimentalCodeFenceRendererProps } from "@omnyo/plugin-sdk";
import { MemoryRouter } from "react-router-dom";
import { RouteNavigationProvider } from "@/components/ui/app-route-anchor";
import { resetAllCrashedPluginSlotsForTest } from "@/components/plugin/PluginSlotMount";
import { ConversationMessageContent } from "@/components/thread/timeline/ConversationMessageContent";
import { ThreadTimelineRows } from "@/components/thread/timeline/ThreadTimelineRows";
import { conversationRow } from "@/test/fixtures/thread-timeline-rows";
import { makePluginRegistrationSet } from "@/test/fixtures/plugins";
import {
  resetPluginSlotStoreForTest,
  setPluginSlotRegistrations,
  type PluginCodeFenceRendererSlot,
} from "@/lib/plugin-slots";
import {
  buildCodeFenceRendererRegistry,
  CodeFenceRendererHost,
  CodeFenceRendererRegistryProvider,
  resetRememberedCodeFenceRenderersForTest,
  type CodeFenceRendererRegistry,
  type RememberedCodeFenceRenderer,
} from "./markdown-code-fence-renderers";
import { resetCodeFenceBoxMemoryForTest } from "./code-fence-box-memory";
import {
  markPluginFrontendBootStarted,
  markPluginFrontendLoadingDeadlineReached,
  markPluginFrontendsSettled,
  resetPluginFrontendBootStateForTest,
  setPluginFrontendLoadFailed,
} from "@/lib/plugin-frontend-boot-state";
import { createDeferredPromise } from "@omnyo/test-helpers";
import { appQueryClient } from "@/lib/app-query-client";
import { bootPluginFrontends } from "@/lib/plugin-frontend-lazy";
import { MarkdownPreview } from "./markdown-preview";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";

function render(element: ReactElement) {
  return renderElement(element, { wrapper: TooltipProvider });
}

const MESSAGE = {
  id: "msg_1",
  threadId: "thr_1",
  turnId: "turn_1",
  projectId: "proj_1",
} as const;

function UiFence(props: ExperimentalCodeFenceRendererProps) {
  return (
    <div
      data-testid="ui-fence"
      data-code={props.code}
      data-language={props.language}
      data-index={String(props.index)}
      data-status={props.status}
      data-message-id={props.message.id}
      data-thread-id={props.message.threadId}
      data-turn-id={props.message.turnId ?? ""}
      data-project-id={props.message.projectId ?? ""}
    />
  );
}

function slot(
  component: ComponentType<ExperimentalCodeFenceRendererProps>,
  overrides: Partial<PluginCodeFenceRendererSlot> = {},
): PluginCodeFenceRendererSlot {
  return {
    id: "generative-ui",
    pluginId: "demo",
    generation: 1,
    languages: ["ui"],
    component,
    ...overrides,
  };
}

function renderedFences() {
  return screen.getAllByTestId("ui-fence").map((node) => ({
    code: node.getAttribute("data-code"),
    status: node.getAttribute("data-status"),
    index: node.getAttribute("data-index"),
  }));
}

function assistantMessage(
  registry: CodeFenceRendererRegistry,
  text: string,
  streaming = false,
) {
  return (
    <MemoryRouter>
      <RouteNavigationProvider>
        <CodeFenceRendererRegistryProvider registry={registry}>
          <ConversationMessageContent
            role="assistant"
            turnGit={null}
            attachments={null}
            id="msg_a"
            threadId="thr_a"
            turnId="turn_a"
            streaming={streaming}
            showActions={false}
            text={text}
            timestamp={0}
            projectId="proj_a"
          />
        </CodeFenceRendererRegistryProvider>
      </RouteNavigationProvider>
    </MemoryRouter>
  );
}

function hostedMarkdown(
  registry: CodeFenceRendererRegistry,
  content: string,
  streaming = false,
  remembered?: Readonly<Record<string, RememberedCodeFenceRenderer>>,
) {
  return (
    <CodeFenceRendererHost
      registry={registry}
      remembered={remembered}
      message={MESSAGE}
      openThreadPanel={null}
      streaming={streaming}
    >
      <MarkdownPreview content={content} />
    </CodeFenceRendererHost>
  );
}

function stubResizeObserverDeliveries(): () => void {
  const observers = new Set<{
    callback: ResizeObserverCallback;
    instance: ResizeObserver;
    targets: Set<Element>;
  }>();

  class ResizeObserverStub {
    private readonly record: {
      callback: ResizeObserverCallback;
      instance: ResizeObserver;
      targets: Set<Element>;
    };

    constructor(callback: ResizeObserverCallback) {
      this.record = {
        callback,
        instance: this as unknown as ResizeObserver,
        targets: new Set(),
      };
      observers.add(this.record);
    }

    observe(target: Element): void {
      this.record.targets.add(target);
    }

    unobserve(target: Element): void {
      this.record.targets.delete(target);
    }

    disconnect(): void {
      this.record.targets.clear();
      observers.delete(this.record);
    }
  }

  vi.stubGlobal("ResizeObserver", ResizeObserverStub);

  return () => {
    act(() => {
      for (const { callback, instance, targets } of [...observers]) {
        if (targets.size === 0) continue;

        callback(
          Array.from(targets, (target) => {
            const rect = target.getBoundingClientRect();
            const size = { blockSize: rect.height, inlineSize: rect.width };

            return {
              target,
              contentRect: rect,
              borderBoxSize: [size],
              contentBoxSize: [size],
              devicePixelContentBoxSize: [size],
            };
          }),
          instance,
        );
      }
    });
  };
}

afterEach(() => {
  cleanup();
  resetCodeFenceBoxMemoryForTest();
  resetRememberedCodeFenceRenderersForTest();
  resetPluginFrontendBootStateForTest();
  resetAllCrashedPluginSlotsForTest();
  resetPluginSlotStoreForTest();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("code fence renderers in assistant messages", () => {
  it("renders claimed fences with code, language, per-language index, status, and message", () => {
    const registry = buildCodeFenceRendererRegistry([slot(UiFence)]);

    const view = render(
      assistantMessage(
        registry,
        [
          "Intro",
          "",
          "```ui",
          "{ first }",
          "```",
          "",
          "```ts",
          "const between = 1;",
          "```",
          "",
          "```UI extra-meta",
          "{ second }",
          "```",
        ].join("\n"),
      ),
    );

    expect(renderedFences()).toEqual([
      { code: "{ first }", status: "closed", index: "0" },
      { code: "{ second }", status: "closed", index: "1" },
    ]);
    const first = screen.getAllByTestId("ui-fence")[0];
    expect(first?.getAttribute("data-language")).toBe("ui");
    expect(first?.getAttribute("data-message-id")).toBe("msg_a");
    expect(first?.getAttribute("data-thread-id")).toBe("thr_a");
    expect(first?.getAttribute("data-turn-id")).toBe("turn_a");
    expect(first?.getAttribute("data-project-id")).toBe("proj_a");
    expect(view.container.textContent).toContain("const between = 1;");
    expect(
      view.container.querySelectorAll('button[aria-label="Wrap long lines"]'),
    ).toHaveLength(1);
  });

  it("renders claimed fences in document order between the surrounding prose", () => {
    const registry = buildCodeFenceRendererRegistry([slot(UiFence)]);

    const view = render(
      assistantMessage(registry, "Before\n\n```ui\n{ a }\n```\n\nAfter"),
    );

    const fence = screen.getByTestId("ui-fence");
    const before = screen.getByText("Before");
    const after = screen.getByText("After");
    expect(view.container.contains(fence)).toBe(true);
    expect(
      before.compareDocumentPosition(fence) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      fence.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("keeps Omnyo's code block in user messages", () => {
    const registry = buildCodeFenceRendererRegistry([slot(UiFence)]);

    const view = render(
      <MemoryRouter>
        <RouteNavigationProvider>
          <CodeFenceRendererRegistryProvider registry={registry}>
            <ConversationMessageContent
              role="user"
              id="code_fence_user_1"
              turnId={null}
              attachments={null}
              initiator="user"
              mentions={[]}
              senderThreadId={null}
              senderThreadTitle={null}
              senderIsPluginSideChat={false}
              systemMessageKind="unlabeled"
              systemMessageSubject={null}
              text={"```ui\n{ mine }\n```"}
              timestamp={0}
              threadId="thr_a"
              turnRequest={{
                clientRequestId: null,
                isGrouped: false,
                kind: "message",
                status: "accepted",
              }}
            />
          </CodeFenceRendererRegistryProvider>
        </RouteNavigationProvider>
      </MemoryRouter>,
    );

    expect(screen.queryByTestId("ui-fence")).toBeNull();
    expect(view.container.textContent).toContain("{ mine }");
  });

  it("keeps one component instance and its state from the first streamed line until the reply has finished", () => {
    let mounts = 0;

    function StatefulFence(props: ExperimentalCodeFenceRendererProps) {
      const [clicks, setClicks] = useState(0);
      useEffect(() => {
        mounts += 1;
      }, []);

      return (
        <button
          type="button"
          data-testid="stateful-fence"
          data-code={props.code}
          data-status={props.status}
          data-index={String(props.index)}
          onClick={() => setClicks((value) => value + 1)}
        >
          clicks {clicks}
        </button>
      );
    }

    const registry = buildCodeFenceRendererRegistry([slot(StatefulFence)]);

    const steps: ReadonlyArray<readonly [string, string, string]> = [
      ["Intro\n\n```ui\n{ par", "{ par", "streaming"],
      ["Intro\n\n```ui\n{ partial }\n", "{ partial }", "streaming"],
      ["Intro\n\n```ui\n{ partial }\n```\n", "{ partial }", "closed"],
      [
        "Intro\n\n```ui\n{ partial }\n```\n\nLater prose.\n\nMore pro",
        "{ partial }",
        "closed",
      ],
    ];

    const view = render(assistantMessage(registry, steps[0]![0], true));
    fireEvent.click(screen.getByTestId("stateful-fence"));

    for (const [text, code, status] of steps) {
      view.rerender(assistantMessage(registry, text, true));
      const fence = screen.getByTestId("stateful-fence");
      expect(fence.getAttribute("data-code")).toBe(code);
      expect(fence.getAttribute("data-status")).toBe(status);
      expect(fence.getAttribute("data-index")).toBe("0");
      expect(fence.textContent).toBe("clicks 1");
    }

    expect(
      view.container.querySelectorAll("[data-markdown-preview]"),
    ).toHaveLength(2);
    expect(
      view.container
        .querySelectorAll("[data-markdown-preview]")[0]
        ?.contains(screen.getByTestId("stateful-fence")),
    ).toBe(true);

    view.rerender(
      assistantMessage(
        registry,
        "Intro\n\n```ui\n{ partial }\n```\n\nLater prose.\n\nMore prose.",
        false,
      ),
    );
    const settled = screen.getByTestId("stateful-fence");
    expect(settled.textContent).toBe("clicks 1");
    expect(settled.getAttribute("data-status")).toBe("closed");
    expect(screen.getByText("More prose.")).toBeTruthy();
    expect(mounts).toBe(1);
  });

  it("numbers fences across the settled and streaming regions of one reply", () => {
    const registry = buildCodeFenceRendererRegistry([slot(UiFence)]);

    const view = render(
      assistantMessage(
        registry,
        "```ui\n{ settled }\n```\n\nMiddle prose.\n\n```ui\n{ tail",
        true,
      ),
    );

    expect(
      view.container.querySelectorAll("[data-markdown-preview]"),
    ).toHaveLength(2);
    expect(renderedFences()).toEqual([
      { code: "{ settled }", status: "closed", index: "0" },
      { code: "{ tail", status: "streaming", index: "1" },
    ]);
  });

  it("reports a fence the reply never closed as unclosed once streaming stops", () => {
    const registry = buildCodeFenceRendererRegistry([slot(UiFence)]);
    const view = render(assistantMessage(registry, "```ui\n{ cut", true));
    expect(renderedFences()).toEqual([
      { code: "{ cut", status: "streaming", index: "0" },
    ]);
    view.rerender(assistantMessage(registry, "```ui\n{ cut", false));
    expect(renderedFences()).toEqual([
      { code: "{ cut", status: "unclosed", index: "0" },
    ]);
  });

  it("removes a fence's component when the fence leaves the message", async () => {
    const registry = buildCodeFenceRendererRegistry([slot(UiFence)]);
    const view = render(assistantMessage(registry, "```ui\n{ gone }\n```"));
    expect(screen.getAllByTestId("ui-fence")).toHaveLength(1);
    view.rerender(assistantMessage(registry, "Plain prose only."));
    await waitFor(() => {
      expect(screen.queryByTestId("ui-fence")).toBeNull();
    });
    expect(
      view.container.querySelector("[data-code-fence-parking]"),
    ).toBeNull();
  });

  it("keeps claimed fences through the sanitized HTML pipeline", () => {
    const registry = buildCodeFenceRendererRegistry([slot(UiFence)]);
    render(
      assistantMessage(
        registry,
        "<details><summary>More</summary>hidden</details>\n\n```ui\n<div>page</div>\n```",
      ),
    );

    return screen.findByTestId("ui-fence").then((fence) => {
      expect(fence.getAttribute("data-code")).toBe("<div>page</div>");
      expect(fence.getAttribute("data-status")).toBe("closed");
    });
  });

  it("isolates a crash to one fence and tries that fence again when its code changes", () => {
    function FragileFence(props: ExperimentalCodeFenceRendererProps) {
      if (props.code.includes("{ bad")) {
        throw new Error("fence boom");
      }

      return <UiFence {...props} />;
    }

    const registry = buildCodeFenceRendererRegistry([slot(FragileFence)]);

    const view = render(
      assistantMessage(registry, "```ui\n{ good }\n```\n\n```ui\n{ bad", true),
    );

    expect(renderedFences()).toEqual([
      { code: "{ good }", status: "closed", index: "0" },
    ]);
    expect(view.container.textContent).toContain("{ bad");
    expect(view.container.textContent).not.toContain("crashed");
    expect(
      view.container.querySelectorAll('button[aria-label="Wrap long lines"]'),
    ).toHaveLength(1);

    view.rerender(
      assistantMessage(
        registry,
        "```ui\n{ good }\n```\n\n```ui\n{ fixed }\n```",
        true,
      ),
    );
    expect(renderedFences()).toEqual([
      { code: "{ good }", status: "closed", index: "0" },
      { code: "{ fixed }", status: "closed", index: "1" },
    ]);
    expect(
      view.container.querySelectorAll('button[aria-label="Wrap long lines"]'),
    ).toHaveLength(0);
  });

  it("renders Omnyo's code block for a language two plugins claim, from the slot store", () => {
    function ZetaFence() {
      return <div data-testid="zeta-fence" />;
    }

    setPluginSlotRegistrations(
      "zeta",
      makePluginRegistrationSet({
        codeFenceRenderers: [
          { id: "zeta-ui", languages: ["ui", "app"], component: ZetaFence },
        ],
      }),
    );
    setPluginSlotRegistrations(
      "alpha",
      makePluginRegistrationSet({
        codeFenceRenderers: [
          { id: "alpha-ui", languages: ["ui"], component: UiFence },
        ],
      }),
    );

    const view = render(
      <MemoryRouter>
        <ThreadTimelineRows
          threadId="thr_main"
          projectId="proj_main"
          timelineRows={[
            conversationRow({
              id: "asst_1",
              role: "assistant",
              text: "```ui\n{ contested }\n```\n\n```app\n{ sole }\n```",
              threadId: "thr_main",
              turnId: "turn_top",
            }),
          ]}
          threadRuntimeDisplayStatus="active"
          workspaceRootPath={undefined}
        />
      </MemoryRouter>,
    );

    expect(screen.queryByTestId("ui-fence")).toBeNull();
    expect(screen.getAllByTestId("zeta-fence")).toHaveLength(1);
    expect(view.container.textContent).toContain("{ contested }");
    expect(console.warn).toHaveBeenCalledWith(
      '[plugin] code fence language "ui" claimed by multiple plugins (alpha, zeta); rendering Omnyo\'s code block',
    );
  });
});

describe("MarkdownPreview inside a code fence host", () => {
  it.each([
    ["an empty closed fence", "```ui\n```", "closed"],
    ["a closed fence with a blank body", "```ui\n\n```", "closed"],
    ["a longer closing fence", "```ui\na\n`````", "closed"],
    ["a shorter closing run", "````ui\na\n```", "unclosed"],
    ["an over-indented closing run", "```ui\na\n    ```", "unclosed"],
    ["a trailing newline without a closing fence", "```ui\na\n", "unclosed"],
    [
      "a closed fence in a nested list",
      "- x\n\n  - y\n\n    ```ui\n    a\n    ```",
      "closed",
    ],
    [
      "an open fence in a nested list",
      "- x\n\n  - y\n\n    ```ui\n    a\n",
      "unclosed",
    ],
    ["a closed fence in a blockquote", "> ```ui\n> a\n> ```", "closed"],
    ["an open fence in a blockquote", "> ```ui\n> a\n\nafter", "unclosed"],
    ["a closed tilde fence", "~~~ui\na\n~~~", "closed"],
  ])("derives the status from the source for %s", (_label, content, status) => {
    render(
      hostedMarkdown(buildCodeFenceRendererRegistry([slot(UiFence)]), content),
    );
    expect(screen.getByTestId("ui-fence").getAttribute("data-status")).toBe(
      status,
    );
  });

  it("renders Omnyo's original code block through Original", () => {
    function DelegatingFence({ Original }: ExperimentalCodeFenceRendererProps) {
      return (
        <section data-testid="delegating-fence">
          <Original />
        </section>
      );
    }

    render(
      hostedMarkdown(
        buildCodeFenceRendererRegistry([slot(DelegatingFence)]),
        "```ui\n{ delegated }\n```",
      ),
    );
    const wrapper = screen.getByTestId("delegating-fence");
    expect(wrapper.textContent).toContain("{ delegated }");
    expect(
      wrapper.querySelector('button[aria-label="Wrap long lines"]'),
    ).not.toBeNull();
  });

  it("leaves fences on Omnyo's code block outside a host", () => {
    const view = render(<MarkdownPreview content={"```ui\n{ plain }\n```"} />);
    expect(screen.queryByTestId("ui-fence")).toBeNull();
    expect(view.container.textContent).toContain("{ plain }");
  });
});

describe("buildCodeFenceRendererRegistry", () => {
  it("drops a language two plugins claim, keeps the rest, and warns once", () => {
    const warn = vi.fn();

    const alpha = slot(UiFence, {
      pluginId: "alpha",
      languages: ["ui", "app"],
    });

    const zeta = slot(UiFence, { pluginId: "zeta", languages: ["ui"] });
    const registry = buildCodeFenceRendererRegistry([zeta, alpha], { warn });

    expect(registry.has("ui")).toBe(false);
    expect(registry.get("app")).toBe(alpha);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      '[plugin] code fence language "ui" claimed by multiple plugins (alpha, zeta); rendering Omnyo\'s code block',
    );
  });
});

describe("a fence whose plugin renderer is still loading", () => {
  const REMEMBERED = { ui: { pluginId: "demo", id: "generative-ui" } };

  const CONTENT =
    "Before the card.\n\n```ui\n{ pending }\n```\n\nAfter the card.";

  function layOut(columnWidth: number) {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        if (this.hasAttribute("data-code-fence-placeholder")) {
          return new DOMRect(0, 100, columnWidth, 320);
        }

        if (this.textContent === "Before the card.") {
          return new DOMRect(0, 60, columnWidth, 28);
        }

        if (this.textContent === "After the card.") {
          return new DOMRect(0, 432, columnWidth, 28);
        }

        return new DOMRect(0, 0, columnWidth, 0);
      },
    );
  }

  function drawOnce(streaming: boolean, columnWidth = 600) {
    const deliverResizes = stubResizeObserverDeliveries();
    layOut(columnWidth);

    const drawn = render(
      hostedMarkdown(
        buildCodeFenceRendererRegistry([slot(UiFence)]),
        CONTENT,
        streaming,
      ),
    );

    deliverResizes();
    drawn.unmount();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }

  function reopen(columnWidth: number) {
    layOut(columnWidth);

    return render(
      hostedMarkdown(
        buildCodeFenceRendererRegistry([]),
        CONTENT,
        false,
        REMEMBERED,
      ),
    );
  }

  it("fills the box the renderer last drew with a skeleton, margins included", () => {
    drawOnce(false);

    const { container } = reopen(600);

    const reserved = container.querySelector<HTMLElement>(
      "[data-code-fence-reserved]",
    );

    expect(reserved?.style.height).toBe("320px");
    expect(reserved?.style.marginTop).toBe("12px");
    expect(reserved?.style.marginBottom).toBe("12px");
    expect(reserved?.textContent).toBe("");
  });

  it("keeps the box for each recent column width", () => {
    drawOnce(false, 600);
    drawOnce(false, 420);

    for (const width of [600, 420]) {
      const { container, unmount } = reopen(width);

      expect(
        container.querySelector<HTMLElement>("[data-code-fence-reserved]")
          ?.style.height,
      ).toBe("320px");
      unmount();
      vi.restoreAllMocks();
    }
  });

  it.each([
    ["the column is a different width", true, 420, false],
    ["the renderer only drew it while the reply streamed", false, 600, false],
    ["plugins settled without the renderer", true, 600, true],
  ])("shows Omnyo's code block when %s", (_label, finished, width, settled) => {
    drawOnce(!finished);
    markPluginFrontendBootStarted();

    if (settled) markPluginFrontendsSettled();

    const { container } = reopen(width);

    expect(container.querySelector("[data-code-fence-reserved]")).toBeNull();
    expect(container.textContent).toContain("{ pending }");
  });

  it.each([
    ["is still loading", false, false, "Waiting for demo to load."],
    ["failed to load", true, true, "demo didn't load."],
    ["was turned off", true, false, null],
  ])(
    "labels Omnyo's code block while the awaited plugin %s",
    (_label, settled, failed, status) => {
      markPluginFrontendBootStarted();
      markPluginFrontendLoadingDeadlineReached();
      setPluginFrontendLoadFailed(failed);

      if (settled) markPluginFrontendsSettled();

      const { container } = reopen(600);

      expect(container.textContent).toContain("{ pending }");
      expect(screen.queryByRole("status")?.textContent ?? null).toBe(status);
    },
  );
});

describe("the loading deadline for code fence renderers", () => {
  function DemoFence(props: ExperimentalCodeFenceRendererProps) {
    return <div data-testid="demo-fence">{props.code}</div>;
  }

  function registerDemoFence() {
    setPluginSlotRegistrations(
      "demo",
      makePluginRegistrationSet({
        codeFenceRenderers: [
          { id: "demo-ui", languages: ["ui"], component: DemoFence },
        ],
      }),
    );
  }

  function timeline(text: string) {
    return (
      <MemoryRouter>
        <RouteNavigationProvider>
          <ThreadTimelineRows
            threadId="thr_main"
            projectId="proj_main"
            workspaceRootPath={undefined}
            timelineRows={[
              conversationRow({
                id: "asst_1",
                role: "assistant",
                text,
                threadId: "thr_main",
                turnId: "turn_top",
              }),
            ]}
            threadRuntimeDisplayStatus="active"
          />
        </RouteNavigationProvider>
      </MemoryRouter>
    );
  }

  function rememberedWinners(): string | null {
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);

      if (key?.startsWith("omnyo.code-fence-resolved")) {
        return localStorage.getItem(key);
      }
    }

    return null;
  }

  afterEach(() => {
    localStorage.clear();
  });

  it("preserves a remembered renderer through lazy boot settlement and a late failure", async () => {
    registerDemoFence();
    markPluginFrontendsSettled();
    render(timeline("```ui\n{ first }\n```"));
    const remembered = rememberedWinners();
    expect(remembered).toContain("demo-ui");
    cleanup();
    resetPluginSlotStoreForTest();
    resetPluginFrontendBootStateForTest();

    const inventory = createDeferredPromise<Response>();
    const fetch = vi.fn().mockReturnValueOnce(inventory.promise);
    vi.stubGlobal("fetch", fetch);
    vi.useFakeTimers();

    try {
      render(timeline("```ui\n{ reopened }\n```"));
      const settled = vi.fn();
      await act(async () => {
        void bootPluginFrontends().then(settled);
        await vi.dynamicImportSettled();
        await vi.advanceTimersByTimeAsync(15_000);
      });
      expect(settled).toHaveBeenCalledOnce();
      expect(rememberedWinners()).toBe(remembered);
      expect(screen.getByRole("status").textContent).toBe(
        "Waiting for demo to load.",
      );

      await act(async () => {
        inventory.resolve(Response.json({}, { status: 503 }));
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(rememberedWinners()).toBe(remembered);
      expect(screen.getByRole("status").textContent).toBe("demo didn't load.");

      const retry = createDeferredPromise<Response>();
      fetch.mockReturnValueOnce(retry.promise);
      await act(async () => {
        void bootPluginFrontends();
        await vi.advanceTimersByTimeAsync(15_000);
      });
      expect(rememberedWinners()).toBe(remembered);
      await act(async () => {
        retry.resolve(Response.json({ plugins: [] }));
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(rememberedWinners()).toBe("{}");
      expect(screen.queryByRole("status")).toBeNull();
    } finally {
      appQueryClient.clear();
      vi.useRealTimers();
    }
  });

  it("shows the code once the deadline passes, keeps the remembered renderer, and swaps the card in when it arrives", () => {
    registerDemoFence();
    markPluginFrontendBootStarted();
    markPluginFrontendsSettled();
    render(timeline("```ui\n{ first }\n```"));
    const remembered = rememberedWinners();

    expect(remembered).toContain("demo-ui");
    cleanup();
    resetPluginSlotStoreForTest();
    resetPluginFrontendBootStateForTest();

    markPluginFrontendBootStarted();

    const { container } = render(timeline("```ui\n{ reopened }\n```"));

    expect(screen.queryByRole("status")).toBeNull();

    act(() => markPluginFrontendLoadingDeadlineReached());
    expect(container.textContent).toContain("{ reopened }");
    expect(screen.getByRole("status").textContent).toBe(
      "Waiting for demo to load.",
    );
    expect(rememberedWinners()).toBe(remembered);

    act(() => registerDemoFence());
    expect(screen.getByTestId("demo-fence").textContent).toBe("{ reopened }");
    expect(screen.queryByRole("status")).toBeNull();
  });
});
