// @vitest-environment jsdom

import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { createDeferredPromise } from "@omnyo/test-helpers";
import type { ThreadWithIncludesResponse } from "@omnyo/server-contract";
import { sdk } from "@/lib/sdk";
import {
  makeThreadResponse,
  makeThreadTimelineResponse,
} from "@/test/fixtures/thread-responses";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { threadQueryKey } from "./queries/query-keys";
import { useDesktopOpenThread } from "./useDesktopOpenThread";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  delete window.omnyoDesktop;
});

function setup(threads: { id: string; projectId: string }[]) {
  const listener: { current: (threadId: string) => void } = {
    current: () => undefined,
  };

  const unsubscribe = vi.fn();
  window.omnyoDesktop = {
    onOpenThread: vi.fn((callback: (threadId: string) => void) => {
      listener.current = callback;

      return unsubscribe;
    }),
  } as unknown as Window["omnyoDesktop"];
  const openThread = vi.fn();
  const navigate = vi.fn();

  const { queryClient, wrapper } = createQueryClientTestHarness();
  onTestFinished(() => queryClient.clear());

  const getThread = vi
    .spyOn(sdk.threads, "get")
    .mockRejectedValue(new Error("not found"));

  const runtimeId = "runtime-desktop";
  vi.spyOn(sdk.server, "runtimeIdentity").mockResolvedValue({ runtimeId });

  const timeline = vi
    .spyOn(sdk.threads, "timeline")
    .mockResolvedValue(makeThreadTimelineResponse({ runtimeId }));

  const view = renderHook(
    () => useDesktopOpenThread({ threads, openThread, navigate }),
    { wrapper },
  );

  return {
    queryClient,
    getThread,
    timeline,
    open: (threadId: string) => listener.current(threadId),
    openThread,
    navigate,
    unsubscribe,
    view,
  };
}

describe("useDesktopOpenThread", () => {
  it("opens a listed chat in its project without fetching it", () => {
    const { open, openThread, navigate, getThread } = setup([
      { id: "thr_listed", projectId: "proj_one" },
    ]);

    open("thr_listed");

    expect(openThread).toHaveBeenCalledExactlyOnceWith(
      { projectId: "proj_one", threadId: "thr_listed" },
      "replace",
    );
    expect(getThread).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });

  it("starts an unlisted chat's timeline immediately and routes as soon as the shared detail arrives", async () => {
    const { open, openThread, navigate, getThread, timeline, queryClient } =
      setup([]);

    const detail = createDeferredPromise<ThreadWithIncludesResponse>();
    getThread.mockReturnValue(detail.promise);
    timeline.mockImplementation(() => new Promise(() => {}));
    open("thr_unlisted");

    expect(timeline).toHaveBeenCalledOnce();
    expect(openThread).not.toHaveBeenCalled();
    detail.resolve({
      ...makeThreadResponse({ id: "thr_unlisted", projectId: "proj_two" }),
      environment: null,
      host: null,
    });

    await waitFor(() =>
      expect(openThread).toHaveBeenCalledExactlyOnceWith(
        { projectId: "proj_two", threadId: "thr_unlisted" },
        "replace",
      ),
    );
    expect(getThread).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        threadId: "thr_unlisted",
        include: "environment,host",
      }),
    );
    expect(
      queryClient.getQueryData(threadQueryKey("thr_unlisted")),
    ).toMatchObject({
      projectId: "proj_two",
    });
    expect(navigate).not.toHaveBeenCalled();
  });

  it("keeps a later cached selection when an earlier project lookup finishes", async () => {
    const { open, openThread, navigate, getThread, queryClient } = setup([]);
    const detail = createDeferredPromise<ThreadWithIncludesResponse>();
    getThread.mockReturnValue(detail.promise);
    open("thr_first");
    queryClient.setQueryData(
      threadQueryKey("thr_last"),
      makeThreadResponse({ id: "thr_last", projectId: "proj_last" }),
    );
    open("thr_last");
    expect(openThread).toHaveBeenCalledExactlyOnceWith(
      { projectId: "proj_last", threadId: "thr_last" },
      "replace",
    );

    detail.resolve({
      ...makeThreadResponse({ id: "thr_first", projectId: "proj_first" }),
      environment: null,
      host: null,
    });
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(getThread).toHaveBeenCalledOnce();
    expect(openThread).toHaveBeenCalledOnce();
    expect(navigate).not.toHaveBeenCalled();
  });

  it("falls back to the chat route when the chat cannot be fetched", async () => {
    const { open, openThread, navigate } = setup([]);
    open("thr/missing");

    await waitFor(() =>
      expect(navigate).toHaveBeenCalledExactlyOnceWith(
        "/threads/thr%2Fmissing",
      ),
    );
    expect(openThread).not.toHaveBeenCalled();
  });

  it("stops listening when unmounted", () => {
    const { unsubscribe, view } = setup([]);
    view.unmount();

    expect(unsubscribe).toHaveBeenCalledOnce();
  });
});
