// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { usePluginPanelActions } from "@/components/plugin/PluginPanelActions";
import {
  resetPluginSlotStoreForTest,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import { makePluginRegistrationSet } from "@/test/fixtures/plugins";
import { usePendingSideChat } from "./usePendingSideChat";

afterEach(() => {
  cleanup();
  resetPluginSlotStoreForTest();
});

function setup() {
  const view = renderHook(
    ({ threadId, tab }) => usePendingSideChat(threadId, tab),
    { initialProps: { threadId: "source", tab: "info" } },
  );

  const opened = vi.fn();

  function start(key: string) {
    let finish!: () => void;

    const rpc = new Promise<void>((resolve) => {
      finish = resolve;
    });

    let pending!: Promise<void>;
    act(() => {
      pending = view.result.current.runSideChat(key, async (isCurrent) => {
        await rpc;

        if (isCurrent()) opened(key);
      });
    });

    return () =>
      act(async () => {
        finish();
        await pending;
      });
  }

  return { ...view, opened, start };
}

describe("pending side chat", () => {
  it("immediately previews a launcher click and only opens the resolved tab", async () => {
    let finish!: () => void;

    const rpc = new Promise<void>((resolve) => {
      finish = resolve;
    });

    const openPluginPanel = vi.fn();
    setPluginSlotRegistrations(
      "side-chat",
      makePluginRegistrationSet({
        threadPanelActions: [
          {
            id: "side-chat",
            title: "Start side chat",
            component: () => null,
            run: async ({ openPanel }) => {
              await rpc;
              openPanel({ title: "Side chat", params: { threadId: "fork" } });
            },
          },
        ],
      }),
    );

    const { result } = renderHook(() => {
      const { pending, runSideChat } = usePendingSideChat("source", "new-tab");

      const actions = usePluginPanelActions({
        threadId: "source",
        openPluginPanel,
        runSideChat,
      });

      return { pending, launch: actions[0]!.onSelect };
    });

    act(result.current.launch);
    expect(result.current.pending).toBe(true);
    expect(openPluginPanel).not.toHaveBeenCalled();
    await act(async () => {
      finish();
      await rpc;
    });
    expect(result.current.pending).toBe(false);
    expect(openPluginPanel).toHaveBeenCalledExactlyOnceWith({
      actionId: "side-chat",
      pluginId: "side-chat",
      title: "Side chat",
      paramsJson: JSON.stringify({ threadId: "fork" }),
    });
  });

  it("shows a tab before the RPC returns and opens once on a double click", async () => {
    const view = setup();
    const complete = view.start("new");
    expect(view.result.current.pending).toBe(true);
    expect(view.opened).not.toHaveBeenCalled();
    await view.start("new")();
    expect(view.result.current.pending).toBe(true);
    await complete();
    expect(view.opened).toHaveBeenCalledExactlyOnceWith("new");
    expect(view.result.current.pending).toBe(false);
  });

  it("keeps a reopened side chat pending when the dismissed request finishes", async () => {
    const view = setup();
    const previous = view.start("new");
    act(view.result.current.dismiss);
    const reopened = view.start("new");
    await previous();
    expect(view.opened).not.toHaveBeenCalled();
    expect(view.result.current.pending).toBe(true);
    await reopened();
    expect(view.opened).toHaveBeenCalledExactlyOnceWith("new");
  });

  it("ignores late responses after a close, another selection or navigation", async () => {
    const view = setup();
    const first = view.start("first");
    const second = view.start("second");
    await first();
    expect(view.result.current.pending).toBe(true);
    act(view.result.current.dismiss);
    await second();
    const third = view.start("third");
    view.rerender({ threadId: "source", tab: "diff" });
    await third();
    const fourth = view.start("fourth");
    view.rerender({ threadId: "other", tab: "diff" });
    await fourth();
    expect(view.opened).not.toHaveBeenCalled();
    expect(view.result.current.pending).toBe(false);
  });

  it("clears the temporary tab on failure and propagates the error", async () => {
    const view = setup();
    await act(async () => {
      await expect(
        view.result.current.runSideChat("new", async () => {
          throw new Error("offline");
        }),
      ).rejects.toThrow("offline");
    });
    expect(view.result.current.pending).toBe(false);
  });
});
