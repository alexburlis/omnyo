// @vitest-environment jsdom

import { act, cleanup, renderHook } from "@testing-library/react";
import type { Root } from "mdast";
import type { Processor } from "unified";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const workerInstances: MockWorker[] = [];

class MockWorker {
  readonly listeners = new Map<string, Array<(event: Event) => void>>();
  readonly postMessage = vi.fn();
  readonly terminate = vi.fn();

  constructor() {
    workerInstances.push(this);
  }

  addEventListener(type: string, listener: (event: Event) => void) {
    const existing = this.listeners.get(type) ?? [];
    existing.push(listener);
    this.listeners.set(type, existing);
  }

  emitMessage(data: unknown) {
    for (const listener of this.listeners.get("message") ?? []) {
      listener(new MessageEvent("message", { data }));
    }
  }
}

vi.mock("./markdown-parse.worker.ts?worker&url", () => ({
  default: "/markdown-parse.worker.js",
}));

vi.mock("@/lib/same-origin-worker-url", () => ({
  sameOriginWorkerUrl: (url: string) => url,
}));

import {
  remarkPreparedMarkdown,
  usePreparedMarkdownParse,
} from "./markdown-parse-client";

beforeEach(() => {
  workerInstances.length = 0;
  vi.stubGlobal("Worker", MockWorker);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("markdown-parse-client", () => {
  it("reuses prepared.tree on first parse and clones only when reused a second time", () => {
    const tree: Root = {
      type: "root",
      children: [
        { type: "paragraph", children: [{ type: "text", value: "hello" }] },
      ],
    };

    const prepared = {
      id: 1,
      source: "hello",
      directives: false,
      tree,
    };

    const firstProcessor = {} as Processor;
    remarkPreparedMarkdown.call(firstProcessor, {
      directives: false,
      prepared,
      source: "hello",
    });

    const firstTree = firstProcessor.parser?.("hello", {} as never);
    expect(firstTree).toBe(tree);

    const secondProcessor = {} as Processor;
    remarkPreparedMarkdown.call(secondProcessor, {
      directives: false,
      prepared,
      source: "hello",
    });

    const secondTree = secondProcessor.parser?.("hello", {} as never);
    expect(secondTree).not.toBe(tree);
    expect(secondTree).toEqual(tree);

    expect(() =>
      remarkPreparedMarkdown.call({} as Processor, {
        directives: true,
        prepared,
        source: "hello",
      }),
    ).toThrow("Markdown parse does not match the current message.");
  });

  it("accepts a structurally valid worker reply envelope", () => {
    const config = {};

    const { result } = renderHook(() =>
      usePreparedMarkdownParse({
        config,
        directives: false,
        enabled: true,
        source: "hi",
      }),
    );

    const worker = workerInstances[0]!;
    const request = worker.postMessage.mock.calls[0]![0] as { id: number };
    const tree: Root = { type: "root", children: [] };

    act(() => {
      worker.emitMessage({
        id: request.id,
        source: "hi",
        directives: false,
        tree,
      });
    });

    expect(result.current).toEqual({
      id: request.id,
      source: "hi",
      directives: false,
      tree,
    });
  });

  it.each([
    null,
    "bad",
    {
      id: 0,
      source: "hi",
      directives: false,
      tree: { type: "root", children: [] },
    },
    {
      id: 1.5,
      source: "hi",
      directives: false,
      tree: { type: "root", children: [] },
    },
    {
      id: 1,
      source: 123,
      directives: false,
      tree: { type: "root", children: [] },
    },
    {
      id: 1,
      source: "hi",
      directives: false,
      tree: { type: "paragraph", children: [] },
    },
    {
      id: 1,
      source: "hi",
      directives: false,
      tree: { type: "root", children: "nope" },
    },
    { id: 1, source: "hi", directives: false },
  ])("rejects malformed worker envelope %j", (badPayload) => {
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});

    const config = {};

    const hook = renderHook(
      ({ source }) => {
        try {
          return {
            parsed: usePreparedMarkdownParse({
              config,
              directives: false,
              enabled: true,
              source,
            }),
            error: null as Error | null,
          };
        } catch (error) {
          return {
            parsed: null,
            error: error instanceof Error ? error : new Error(String(error)),
          };
        }
      },
      { initialProps: { source: "hi" } },
    );

    const worker = workerInstances[0]!;
    const request = worker.postMessage.mock.calls[0]![0] as { id: number };

    const payload =
      badPayload !== null &&
      typeof badPayload === "object" &&
      "id" in badPayload &&
      badPayload.id === 1
        ? { ...badPayload, id: request.id }
        : badPayload;

    act(() => {
      worker.emitMessage(payload);
    });

    expect(hook.result.current.error?.message).toBe(
      "Markdown worker returned an invalid parse.",
    );
    consoleError.mockRestore();
  });

  it("rejects worker error replies with Markdown parse failed.", () => {
    const config = {};

    const hook = renderHook(() => {
      try {
        return {
          parsed: usePreparedMarkdownParse({
            config,
            directives: false,
            enabled: true,
            source: "hi",
          }),
          error: null as Error | null,
        };
      } catch (error) {
        return {
          parsed: null,
          error: error instanceof Error ? error : new Error(String(error)),
        };
      }
    });

    const worker = workerInstances[0]!;
    const request = worker.postMessage.mock.calls[0]![0] as { id: number };

    act(() => {
      worker.emitMessage({
        id: request.id,
        source: "hi",
        directives: false,
        error: "boom",
      });
    });

    expect(hook.result.current.error?.message).toBe("Markdown parse failed.");
  });

  it("drops a cancelled in-flight parse without terminating the worker", () => {
    const config = {};

    const hook = renderHook(
      ({ source }) =>
        usePreparedMarkdownParse({
          config,
          directives: false,
          enabled: true,
          source,
        }),
      { initialProps: { source: "first" } },
    );

    const worker = workerInstances[0]!;
    const firstRequest = worker.postMessage.mock.calls[0]![0] as { id: number };

    hook.rerender({ source: "second" });
    expect(worker.terminate).not.toHaveBeenCalled();

    const firstTree: Root = {
      type: "root",
      children: [
        { type: "paragraph", children: [{ type: "text", value: "first" }] },
      ],
    };

    act(() => {
      worker.emitMessage({
        id: firstRequest.id,
        source: "first",
        directives: false,
        tree: firstTree,
      });
    });

    expect(hook.result.current).toBeNull();
    expect(workerInstances).toHaveLength(1);
    expect(worker.postMessage).toHaveBeenCalledTimes(2);

    const secondRequest = worker.postMessage.mock.calls[1]![0] as {
      id: number;
      source: string;
    };

    expect(secondRequest.source).toBe("second");

    const secondTree: Root = {
      type: "root",
      children: [
        { type: "paragraph", children: [{ type: "text", value: "second" }] },
      ],
    };

    act(() => {
      worker.emitMessage({
        id: secondRequest.id,
        source: "second",
        directives: false,
        tree: secondTree,
      });
    });

    expect(hook.result.current).toEqual({
      id: secondRequest.id,
      source: "second",
      directives: false,
      tree: secondTree,
    });
  });
});
