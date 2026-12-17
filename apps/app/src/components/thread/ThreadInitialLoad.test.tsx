// @vitest-environment jsdom

import { useEffect, useState } from "react";
import { useThreadReadTracking } from "@/hooks/useThreadReadTracking";
import { act, cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDeferredPromise } from "@omnyo/test-helpers";
import { PluginContext } from "@/components/plugin/plugin-context";
import { useRpc, useSettings } from "@/lib/plugin-sdk-hooks";
import {
  applyPluginCss,
  resetPluginCssForTest,
  usePluginCss,
} from "@/lib/plugin-css";
import {
  createPendingChat,
  retirePendingChatSurface,
} from "@/lib/pending-chat-creations";
import { makeThreadResponse } from "@/test/fixtures/thread-responses";
import {
  AfterThreadReadPaint,
  ThreadInitialLoad,
  useThreadInitialLoadPending,
} from "./ThreadInitialLoad";

function Conversation({ pending }: { pending: boolean }) {
  useThreadInitialLoadPending(pending, true);

  return <p>Conversation and notices</p>;
}

function Card() {
  const rpc = useRpc();
  const settings = useSettings();
  const [text, setText] = useState("Loading card");
  usePluginCss("cards");
  useEffect(() => {
    if (settings.isLoading) return;
    void rpc
      .call("state")
      .then(() => rpc.call("card"))
      .then(
        () => setText("Glance and prediction"),
        () => setText("Card failed to load"),
      );
  }, [rpc, settings.isLoading]);

  return <p>{text}</p>;
}

async function frames() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(50);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) =>
    setTimeout(() => callback(performance.now()), 16),
  );
  vi.stubGlobal("cancelAnimationFrame", clearTimeout);
  window.dispatchEvent(new KeyboardEvent("keydown"));
});

afterEach(() => {
  cleanup();
  resetPluginCssForTest();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("ThreadInitialLoad", () => {
  it("reveals ready conversation text while plugin settings, chained RPC data and styles are still pending", async () => {
    const settings = createDeferredPromise<Response>();
    const state = createDeferredPromise<Response>();
    const card = createDeferredPromise<Response>();
    const requests = [settings.promise, state.promise, card.promise];
    vi.stubGlobal(
      "fetch",
      vi.fn(() => requests.shift()),
    );
    applyPluginCss("cards", "/cards.css");

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    const content = (pending: boolean) => (
      <QueryClientProvider client={client}>
        <ThreadInitialLoad threadId="thr_test" fallback={<p>Loading chat</p>}>
          <Conversation pending={pending} />
          <PluginContext.Provider value="cards">
            <Card />
          </PluginContext.Provider>
        </ThreadInitialLoad>
      </QueryClientProvider>
    );

    const view = render(content(true));
    const conversation = screen.getByText("Conversation and notices");
    await frames();
    expect(getComputedStyle(conversation).visibility).toBe("hidden");
    view.rerender(content(false));
    await frames();
    expect(getComputedStyle(conversation).visibility).toBe("visible");
    await act(async () => {
      settings.resolve(Response.json({ ok: true, values: { enabled: true } }));
    });
    await frames();
    expect(getComputedStyle(conversation).visibility).toBe("visible");
    await act(async () => {
      state.resolve(Response.json({ ok: true, result: {} }));
    });
    await frames();
    expect(getComputedStyle(conversation).visibility).toBe("visible");
    await act(async () => {
      card.resolve(Response.json({ ok: true, result: {} }));
    });
    await frames();
    expect(
      getComputedStyle(screen.getByText("Glance and prediction")).visibility,
    ).toBe("visible");
    await act(async () => {
      document.head
        .querySelector('link[rel="stylesheet"]')!
        .dispatchEvent(new Event("load"));
    });
    await frames();
    expect(getComputedStyle(conversation).visibility).toBe("visible");
    expect(
      getComputedStyle(screen.getByText("Glance and prediction")).visibility,
    ).toBe("visible");
    expect(screen.queryByText("Loading chat")).toBeNull();
    view.rerender(content(true));
    await frames();
    expect(getComputedStyle(conversation).visibility).toBe("visible");
    client.clear();
  });

  it("reveals the plugin error instead of leaving the chat loading after a rejected request", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(
          Response.json({ ok: true, values: { enabled: true } }),
        )
        .mockRejectedValueOnce(new Error("offline")),
    );

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    render(
      <QueryClientProvider client={client}>
        <ThreadInitialLoad threadId="thr_test" fallback={<p>Loading chat</p>}>
          <PluginContext.Provider value="cards">
            <Card />
          </PluginContext.Provider>
        </ThreadInitialLoad>
      </QueryClientProvider>,
    );
    await frames();
    await frames();
    expect(
      getComputedStyle(screen.getByText("Card failed to load")).visibility,
    ).toBe("visible");
    expect(screen.queryByText("Loading chat")).toBeNull();
    client.clear();
  });

  it("reveals when the conversation arrives even while a plugin RPC remains stalled", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>(() => {})),
    );

    function StalledRead() {
      const rpc = useRpc();
      useEffect(() => {
        void rpc.call("card");
      }, [rpc]);

      return <p>Plugin card</p>;
    }

    function Conversation({ pending }: { pending: boolean }) {
      useThreadInitialLoadPending(pending, true);

      return <p>Conversation</p>;
    }

    const content = (pending: boolean) => (
      <ThreadInitialLoad threadId="thr_test" fallback={<p>Loading chat</p>}>
        <Conversation pending={pending} />
        <PluginContext.Provider value="cards">
          <StalledRead />
        </PluginContext.Provider>
      </ThreadInitialLoad>
    );

    const view = render(content(true));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_200);
    });
    expect(getComputedStyle(screen.getByText("Conversation")).visibility).toBe(
      "hidden",
    );
    view.rerender(content(false));
    await frames();
    expect(getComputedStyle(screen.getByText("Conversation")).visibility).toBe(
      "visible",
    );
    expect(getComputedStyle(screen.getByText("Plugin card")).visibility).toBe(
      "visible",
    );
  });

  it("commits the answer before a warm editor without waiting for another frame", async () => {
    const preload = vi.fn();
    render(
      <ThreadInitialLoad threadId="thr_warm" initiallyReady fallback={null}>
        <Conversation pending={false} />
        <AfterThreadReadPaint
          isEditorLoaded={() => true}
          preload={preload}
          fallback={<p>Loading editor</p>}
        >
          <p>Mounted editor</p>
        </AfterThreadReadPaint>
      </ThreadInitialLoad>,
    );
    expect(
      getComputedStyle(screen.getByText("Conversation and notices")).visibility,
    ).toBe("visible");
    expect(screen.queryByText("Mounted editor")).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.queryByText("Mounted editor")).toBeTruthy();
    expect(preload).not.toHaveBeenCalled();
  });

  it("keeps a loaded editor behind a pending conversation", async () => {
    const preload = vi.fn();
    render(
      <ThreadInitialLoad threadId="thr_pending" fallback={<p>Loading chat</p>}>
        <Conversation pending />
        <AfterThreadReadPaint
          isEditorLoaded={() => true}
          preload={preload}
          fallback={null}
        >
          <p>Mounted editor</p>
        </AfterThreadReadPaint>
      </ThreadInitialLoad>,
    );
    await frames();
    expect(screen.queryByText("Mounted editor")).toBeNull();
    expect(preload).not.toHaveBeenCalled();
  });

  it("uses the next task when the editor loads while the answer is pending", async () => {
    const preload = vi.fn();
    const isEditorLoaded = vi.fn(() => false);

    const content = (pending: boolean) => (
      <ThreadInitialLoad
        threadId="thr_preloaded"
        fallback={<p>Loading chat</p>}
      >
        <Conversation pending={pending} />
        <AfterThreadReadPaint
          isEditorLoaded={isEditorLoaded}
          preload={preload}
          fallback={null}
        >
          <p>Mounted editor</p>
        </AfterThreadReadPaint>
      </ThreadInitialLoad>
    );

    const view = render(content(true));
    await frames();
    expect(screen.queryByText("Mounted editor")).toBeNull();
    expect(isEditorLoaded).not.toHaveBeenCalled();
    isEditorLoaded.mockReturnValue(true);
    view.rerender(content(false));
    expect(screen.queryByText("Loading chat")).toBeNull();
    expect(screen.queryByText("Mounted editor")).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.queryByText("Mounted editor")).toBeTruthy();
    expect(preload).not.toHaveBeenCalled();
  });

  it("gives ready conversation content a frame before mounting the editor", async () => {
    const preload = vi.fn();

    const content = (pending: boolean) => (
      <ThreadInitialLoad threadId="thr_editor" fallback={<p>Loading chat</p>}>
        <Conversation pending={pending} />
        <AfterThreadReadPaint
          preload={preload}
          fallback={<p>Loading editor</p>}
        >
          <p>Mounted editor</p>
        </AfterThreadReadPaint>
      </ThreadInitialLoad>
    );

    const view = render(content(true));
    await frames();
    expect(preload).not.toHaveBeenCalled();
    expect(screen.queryByText("Mounted editor")).toBeNull();
    view.rerender(content(false));
    expect(screen.queryByText("Loading chat")).toBeNull();
    expect(screen.queryByText("Mounted editor")).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(16);
    });
    expect(screen.queryByText("Mounted editor")).toBeNull();
    expect(preload).toHaveBeenCalledOnce();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(
      getComputedStyle(screen.getByText("Mounted editor")).visibility,
    ).toBe("visible");
  });

  it("bounds the visible editor wait when the browser withholds the next frame", async () => {
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    const cancel = vi.fn();
    vi.stubGlobal("requestAnimationFrame", () => 123);
    vi.stubGlobal("cancelAnimationFrame", cancel);
    render(
      <AfterThreadReadPaint preload={() => {}} fallback={<p>Loading editor</p>}>
        <p>Mounted editor</p>
      </AfterThreadReadPaint>,
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(49);
    });
    expect(screen.queryByText("Mounted editor")).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(screen.getByText("Mounted editor")).toBeTruthy();
    expect(cancel).toHaveBeenCalledWith(123);
  });

  it("starts a fresh barrier on chat navigation without carrying readiness from the previous chat", async () => {
    const content = (threadId: string, pending: boolean) => (
      <ThreadInitialLoad
        threadId={threadId}
        key={threadId}
        fallback={<p>Loading chat</p>}
      >
        <Conversation pending={pending} />
      </ThreadInitialLoad>
    );

    const view = render(content("first", false));
    await frames();
    expect(
      getComputedStyle(screen.getByText("Conversation and notices")).visibility,
    ).toBe("visible");
    view.rerender(content("second", true));
    await frames();
    expect(
      getComputedStyle(screen.getByText("Conversation and notices")).visibility,
    ).toBe("hidden");
    view.rerender(content("second", false));
    await frames();
    expect(
      getComputedStyle(screen.getByText("Conversation and notices")).visibility,
    ).toBe("visible");
  });

  it("marks a chat that just took over from its starting view only for the entrance", async () => {
    const pending = createPendingChat({
      queueOwner: {},
      request: {
        projectId: "project-handoff",
        providerId: "codex",
        model: "model",
        reasoningLevel: "high",
        permissionMode: "full",
        environment: { type: "reuse", environmentId: "environment-handoff" },
        executionInputSources: { providerId: "explicit" },
        input: [{ type: "text", text: "start the chat", mentions: [] }],
      },
      create: async () =>
        makeThreadResponse({ id: "thr_handoff", projectId: "project-handoff" }),
      send: async () => {},
      renderer: () => null,
      prepare: async () => {},
    });

    await pending.completion;
    retirePendingChatSurface(pending.id);

    const view = render(
      <>
        <ThreadInitialLoad
          threadId="thr_handoff"
          initiallyReady
          fallback={null}
        >
          <p>Handed off</p>
        </ThreadInitialLoad>
        <ThreadInitialLoad threadId="thr_opened" initiallyReady fallback={null}>
          <p>Opened</p>
        </ThreadInitialLoad>
      </>,
    );

    const isMarked = (threadId: string) =>
      view.container
        .querySelector(`[data-thread-initial-load="${threadId}"]`)
        ?.hasAttribute("data-thread-handoff");

    expect(isMarked("thr_handoff")).toBe(true);
    expect(isMarked("thr_opened")).toBe(false);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });

    expect(isMarked("thr_handoff")).toBe(false);
  });
});

function OverlayRead() {
  const rpc = useRpc();
  useEffect(() => {
    void rpc.call("diff", { threadId: "thr_overlay" });
  }, [rpc]);

  return null;
}

it("keeps both conversations visible while an overlay request for one chat is pending", async () => {
  const response = createDeferredPromise<Response>();
  vi.stubGlobal(
    "fetch",
    vi.fn(() => response.promise),
  );
  render(
    <>
      <ThreadInitialLoad threadId="thr_overlay" fallback={<p>Loading first</p>}>
        <p>First chat</p>
      </ThreadInitialLoad>
      <ThreadInitialLoad threadId="thr_other" fallback={<p>Loading second</p>}>
        <p>Second chat</p>
      </ThreadInitialLoad>
      <PluginContext.Provider value="cards">
        <OverlayRead />
      </PluginContext.Provider>
    </>,
  );
  await frames();
  expect(getComputedStyle(screen.getByText("First chat")).visibility).toBe(
    "visible",
  );
  expect(getComputedStyle(screen.getByText("Second chat")).visibility).toBe(
    "visible",
  );
  await act(async () => {
    response.resolve(Response.json({ ok: true, result: {} }));
  });
  await frames();
  expect(getComputedStyle(screen.getByText("First chat")).visibility).toBe(
    "visible",
  );
});

it("does not mark an unread chat read until the complete layout is revealed", async () => {
  const markThreadRead = {
    mutateAsync: vi.fn(async () => ({ lastReadAt: 20, latestAttentionAt: 20 })),
  };

  function ReadMarker() {
    useThreadReadTracking({
      markThreadRead,
      thread: { id: "thr_unread", lastReadAt: 10, latestAttentionAt: 20 },
    });

    return null;
  }

  const content = (pending: boolean) => (
    <ThreadInitialLoad threadId="thr_unread" fallback={<p>Loading chat</p>}>
      <Conversation pending={pending} />
      <ReadMarker />
    </ThreadInitialLoad>
  );

  const view = render(content(true));
  await frames();
  expect(markThreadRead.mutateAsync).not.toHaveBeenCalled();
  view.rerender(content(false));
  await frames();
  expect(markThreadRead.mutateAsync).toHaveBeenCalledTimes(1);
});
