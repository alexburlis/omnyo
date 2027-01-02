// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentProps } from "react";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { MarkdownParseRequest } from "./markdown-parse-protocol";
import { MarkdownPreview } from "./markdown-preview";

class ControlledWorker extends EventTarget {
  static current: ControlledWorker | undefined;
  request: MarkdownParseRequest | undefined;
  terminated = false;

  constructor() {
    super();
    ControlledWorker.current = this;
  }

  postMessage(request: MarkdownParseRequest) {
    this.request = request;
  }

  terminate() {
    this.terminated = true;
  }

  reply() {
    const request = this.request;

    if (!request) throw new Error("Expected a requested Markdown parse");

    const tree = unified()
      .use(remarkParse)
      .use(remarkGfm)
      .use(remarkMath, { singleDollarTextMath: false })
      .parse(request.source);

    this.dispatchEvent(
      new MessageEvent("message", { data: { ...request, tree } }),
    );
  }
}

let client: QueryClient;

const padding = "x".repeat(100_001);

function preview(
  content: string,
  props: Partial<ComponentProps<typeof MarkdownPreview>> = {},
) {
  return (
    <QueryClientProvider client={client}>
      <MarkdownPreview content={content} {...props} />
    </QueryClientProvider>
  );
}

function worker() {
  const current = ControlledWorker.current;

  if (!current) throw new Error("Expected a Markdown worker");

  return current;
}

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  ControlledWorker.current = undefined;
  vi.stubGlobal("Worker", ControlledWorker);
});

afterEach(() => {
  cleanup();
  client.clear();
  vi.unstubAllGlobals();
});

it.each([true, false])(
  "renders static Markdown from its worker with incremental blocks %s",
  async (incrementalBlocks) => {
    const math = render(preview("$$x$$"));
    await waitFor(() =>
      expect(math.container.querySelector(".katex")).not.toBeNull(),
    );
    math.unmount();

    const source =
      "# Review\n\n| Name | Value |\n| --- | --- |\n| first | checked |\n\n" +
      "- list item\n\n```ts\nconst answer = 42;\n```\n\n" +
      "**Selected** ~~removed~~ [safe](https://example.com) [blocked](javascript:evil) $$x$$ " +
      padding;

    const view = render(preview(source, { incrementalBlocks }));
    expect(view.container.querySelector("strong")).toBeNull();
    expect(within(view.container).getByRole("status")).toBeDefined();
    await act(async () => worker().reply());

    const reference = render(
      preview(source, { promptMentions: { mentions: [] } }),
    );

    expect(view.container.innerHTML).toBe(reference.container.innerHTML);
    expect(view.container.querySelector("h1")?.textContent).toBe("Review");
    expect(view.container.querySelector("table")?.textContent).toContain(
      "checked",
    );
    expect(view.container.querySelector("li")?.textContent).toBe("list item");
    expect(view.container.querySelector("code")?.textContent).toBe(
      "const answer = 42;",
    );
    expect(view.container.querySelector("strong")?.textContent).toBe(
      "Selected",
    );
    expect(view.container.querySelector("del")?.textContent).toBe("removed");
    expect(view.container.querySelector(".katex")).not.toBeNull();
    expect(
      view.container.querySelector('a[href="https://example.com"]'),
    ).not.toBeNull();
    expect(view.container.querySelector('[href^="javascript:"]')).toBeNull();
  },
);

it("drops a replaced document and applies the latest image policy to the pending parse", async () => {
  const source = (title: string) =>
    `# ${title}\n\n![preview](https://example.com/a.png)\n\n${padding}`;

  const view = render(preview(source("First")));
  const first = worker();
  view.rerender(preview(source("Second")));
  expect(first.terminated).toBe(false);
  await act(async () => first.reply());
  expect(view.container.querySelector("h1")).toBeNull();
  const second = worker();
  view.rerender(preview(source("Second"), { imagePolicy: "alt-text" }));
  expect(second.terminated).toBe(false);
  expect(view.container.querySelector("h1")).toBeNull();
  await act(async () => second.reply());
  expect(view.container.querySelector("h1")?.textContent).toBe("Second");
  expect(view.container.querySelector("img")).toBeNull();
  expect(view.container.textContent).toContain("preview");
  const last = worker();
  view.unmount();
  expect(last.terminated).toBe(true);
});

it("keeps a completed long reply mounted across link handler refreshes", async () => {
  const source =
    "[Guide](https://example.com)\n\n```markdown\n" +
    "An example line of Markdown.\n".repeat(1_585) +
    "```\n\nEnd.";

  const reply = (onOpenLink: () => boolean) =>
    preview(source, {
      incrementalBlocks: true,
      streamingTailOwner: "long-reply",
      linkRouting: { onOpenLink },
    });

  const view = render(reply(() => true));
  await act(async () => worker().reply());
  const block = view.container.querySelector("pre");

  if (!block) throw new Error("Missing code block");

  for (let i = 0; i < 3; i++) {
    const open = vi.fn(() => true);
    view.rerender(reply(open));
    expect(view.container.querySelector('[role="status"]')).toBeNull();
    expect(block.isConnected).toBe(true);
    fireEvent.click(within(view.container).getByRole("link"));
    expect(open).toHaveBeenCalledWith({ href: "https://example.com" });
  }
});

it("does not reuse inserted line breaks after disabling soft break preservation", async () => {
  const source = "First\nSecond\n\n" + padding;

  const reply = (preserveSoftBreaks: boolean) =>
    preview(source, {
      threadMentions: { mentions: [], preserveSoftBreaks },
    });

  const view = render(reply(true));
  await act(async () => worker().reply());
  expect(view.container.querySelector("br")).not.toBeNull();
  view.rerender(reply(false));

  if (view.container.querySelector('[role="status"]')) {
    await act(async () => worker().reply());
  }

  expect(view.container.querySelector("p")?.textContent).toBe("First\nSecond");
  expect(view.container.querySelector("br")).toBeNull();
});

it("preserves selection at completion and hides superseded static content", async () => {
  const source = "**Selected** " + padding;
  const props = { incrementalBlocks: true, streamingTailOwner: "answer" };
  const view = render(preview(source, { ...props, streamingTail: true }));
  await act(async () => worker().reply());
  const selected = view.container.querySelector("strong")?.firstChild;

  if (!selected) throw new Error("Expected selectable prose");
  const range = document.createRange();
  range.selectNodeContents(selected);
  window.getSelection()?.removeAllRanges();
  window.getSelection()?.addRange(range);
  view.rerender(preview(source, { ...props, streamingTail: false }));
  expect(view.container.querySelector("strong")?.firstChild).toBe(selected);
  expect(window.getSelection()?.toString()).toBe("Selected");
  view.rerender(
    preview(source + " appended", { ...props, streamingTail: false }),
  );
  expect(view.container.querySelector("strong")).toBeNull();
  await act(async () => worker().reply());
  expect(view.container.textContent?.endsWith(" appended")).toBe(true);
});

it("uses the worker for completed messages over 20k chars while keeping streaming messages of that size on the main thread", async () => {
  const medium = "**Reply** " + "y".repeat(25_000);
  const streaming = render(preview(medium, { streamingTail: true }));
  expect(ControlledWorker.current).toBeUndefined();
  expect(streaming.container.querySelector("strong")?.textContent).toBe(
    "Reply",
  );
  streaming.unmount();

  const completed = render(preview(medium, { incrementalBlocks: true }));
  expect(ControlledWorker.current).toBeDefined();
  expect(within(completed.container).getByRole("status")).toBeDefined();
  await act(async () => worker().reply());
  expect(completed.container.querySelector("strong")?.textContent).toBe(
    "Reply",
  );
});
