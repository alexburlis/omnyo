// @vitest-environment jsdom

import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDeferredPromise } from "@omnyo/test-helpers";
import { sdk } from "@/lib/sdk";
import { makeTerminalSession } from "@/test/fixtures/terminal-sessions";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { shellCommandInput, useComposerTerminal } from "./composer-terminal";

describe("composer shell commands", () => {
  it("submits every line of a multi-line command with Enter", () => {
    expect(shellCommandInput("cd /tmp\r\necho hi\nls")).toBe(
      "cd /tmp\recho hi\rls\r",
    );
  });

  it("keeps overlapping launches on their own chat when switching machines", async () => {
    const { wrapper } = createQueryClientTestHarness();

    const first =
      createDeferredPromise<ReturnType<typeof makeTerminalSession>>();

    const second = makeTerminalSession({
      id: "term_b",
      hostId: "host_b",
      threadId: "thr_b",
    });

    const create = vi
      .spyOn(sdk.terminals, "create")
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce(second);

    vi.spyOn(sdk.terminals, "list").mockResolvedValue({ sessions: [] });
    vi.spyOn(sdk.terminals, "output").mockResolvedValue({
      chunks: [{ seq: 1, dataBase64: "JA==" }],
      nextSeq: 2,
      truncated: false,
      status: "running",
      exitCode: null,
      closeReason: null,
    });
    const input = vi.spyOn(sdk.terminals, "input").mockResolvedValue(second);

    const { result, rerender } = renderHook(
      (id: string) => useComposerTerminal(id),
      { wrapper, initialProps: "thr_a" },
    );

    try {
      const a = result.current!.run("first");
      await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
      rerender("thr_b");
      const b = result.current!.run("second");
      await act(async () => {
        first.resolve(
          makeTerminalSession({
            id: "term_a",
            hostId: "host_a",
            threadId: "thr_a",
          }),
        );
        await Promise.all([a, b]);
      });
      expect(create.mock.calls.map(([args]) => args.scope)).toEqual([
        { kind: "thread", threadId: "thr_a" },
        { kind: "thread", threadId: "thr_b" },
      ]);
      expect(
        input.mock.calls
          .map(([args]) => [args.terminalId, atob(args.dataBase64)])
          .sort(),
      ).toEqual([
        ["term_a", "first\r"],
        ["term_b", "second\r"],
      ]);
    } finally {
      vi.restoreAllMocks();
      localStorage.clear();
    }
  });

  it("keeps terminal mode separately for each chat", () => {
    const { wrapper } = createQueryClientTestHarness();

    const first = renderHook(() => useComposerTerminal("thr_mode_a"), {
      wrapper,
    });

    const second = renderHook(() => useComposerTerminal("thr_mode_b"), {
      wrapper,
    });

    expect(first.result.current?.shellMode).toBe(false);
    act(() => first.result.current?.setShellMode(true));
    expect(first.result.current?.shellMode).toBe(true);
    expect(second.result.current?.shellMode).toBe(false);

    act(() => first.result.current?.setShellMode(false));
    expect(first.result.current?.shellMode).toBe(false);
  });
});

describe("composer terminal lifecycle", () => {
  const session = makeTerminalSession({
    id: "term_saved",
    threadId: "thr_saved",
    hostId: "host_worker",
  });

  afterEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it("joins an in-flight inventory and resumes the persisted terminal after remount", async () => {
    localStorage.setItem(
      "omnyo.composerTerminals",
      JSON.stringify({ thr_saved: session.id }),
    );
    const listing = createDeferredPromise<{ sessions: (typeof session)[] }>();

    const list = vi
      .spyOn(sdk.terminals, "list")
      .mockReturnValue(listing.promise);

    const create = vi.spyOn(sdk.terminals, "create").mockResolvedValue(session);
    const input = vi.spyOn(sdk.terminals, "input").mockResolvedValue(session);
    const { wrapper } = createQueryClientTestHarness();

    const { result } = renderHook(
      () => useComposerTerminal("thr_saved", "host_worker"),
      { wrapper },
    );

    await waitFor(() => expect(list).toHaveBeenCalledOnce());
    await act(async () => {
      const running = result.current!.run("pwd");
      listing.resolve({ sessions: [session] });
      await running;
    });
    expect(create).not.toHaveBeenCalled();
    expect(input).toHaveBeenCalledExactlyOnceWith({
      terminalId: session.id,
      dataBase64: btoa("pwd\r"),
    });
  });

  it("keeps a launch hidden when dismissed and shares it between mounts", async () => {
    const created = createDeferredPromise<typeof session>();

    const create = vi
      .spyOn(sdk.terminals, "create")
      .mockReturnValueOnce(created.promise);

    vi.spyOn(sdk.terminals, "list").mockResolvedValue({ sessions: [session] });
    const { wrapper } = createQueryClientTestHarness();

    const { result } = renderHook(
      () => ({
        first: useComposerTerminal("thr_saved"),
        other: useComposerTerminal("thr_saved"),
      }),
      { wrapper },
    );

    act(() => result.current.first!.toggle());
    await waitFor(() => expect(result.current.other?.isStarting).toBe(true));
    act(() => result.current.first!.hide());
    act(() => result.current.other!.toggle());
    act(() => result.current.other!.hide());
    await act(async () => created.resolve(session));
    await waitFor(() =>
      expect(result.current.other?.session?.id).toBe(session.id),
    );
    expect(result.current.first?.isShown).toBe(false);
    expect(create).toHaveBeenCalledOnce();
  });

  it("refuses a mismatched worker before sending the command", async () => {
    const { wrapper } = createQueryClientTestHarness();
    vi.spyOn(sdk.terminals, "create").mockResolvedValue(session);
    const input = vi.spyOn(sdk.terminals, "input").mockResolvedValue(session);

    const { result } = renderHook(
      () => useComposerTerminal("thr_saved", "other"),
      { wrapper },
    );

    await act(async () => {
      await expect(result.current!.run("pwd")).rejects.toThrow(
        "different chat or machine",
      );
    });
    expect(input).not.toHaveBeenCalled();
  });

  it("ends only the chosen session after checking its foreground", async () => {
    localStorage.setItem(
      "omnyo.composerTerminals",
      JSON.stringify({ thr_saved: session.id }),
    );
    vi.spyOn(sdk.terminals, "list").mockResolvedValue({ sessions: [session] });

    const foreground = vi
      .spyOn(sdk.terminals, "foreground")
      .mockResolvedValue({ state: "idle" });

    const close = vi
      .spyOn(sdk.terminals, "close")
      .mockResolvedValue({ ...session, status: "exited" });

    const { wrapper } = createQueryClientTestHarness();

    const { result } = renderHook(() => useComposerTerminal("thr_saved"), {
      wrapper,
    });

    await waitFor(() => expect(result.current?.session?.id).toBe(session.id));
    act(() => result.current!.close());
    await waitFor(() =>
      expect(close).toHaveBeenCalledWith({
        mode: "force",
        terminalId: session.id,
      }),
    );
    expect(foreground).toHaveBeenCalledOnce();
  });
});
