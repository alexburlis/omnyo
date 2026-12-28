import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderSlot, type PluginSdkTestFakes } from "@omnyo/plugin-sdk/testing/app";
import { LoopSection, useChatLoop, type ChatLoop, type LoopSource } from "../components/loop";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;

  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });

  return { promise, resolve, reject };
}

function makeLoop(overrides: Partial<ChatLoop> = {}): ChatLoop {
  return {
    prompt: "Check CI",
    intervalMs: 60_000,
    nextAtMs: Date.now() + 120_000,
    iterations: 1,
    maxIterations: 5,
    ...overrides,
  };
}

function LoopHarness({ threadId }: { threadId: string }) {
  const source = useChatLoop(threadId);

  return (
    <>
      <output aria-label="Loop prompt">{source.loop?.prompt ?? "None"}</output>
      <output aria-label="Loop now">{String(source.now)}</output>
      <LoopSection source={source} />
    </>
  );
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("Loop state machines", () => {
  it("schedules countdown ticks at the display-unit boundary across 30s polls", async () => {
    vi.useFakeTimers();
    const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");
    const fixedNextAtMs = Date.now() + 120_000;
    let count = 0;

    const sdk: PluginSdkTestFakes = {
      plugins: {
        async callRpc(args) {
          count += 1;

          return args.outputSchema.parse({
            loop: makeLoop({ iterations: count, nextAtMs: fixedNextAtMs }),
          });
        },
      },
    };

    renderSlot({ component: LoopHarness }, { threadId: "thr_loop" }, { sdk });
    await act(async () => {});
    expect(screen.getByLabelText("Loop prompt").textContent).toBe("Check CI");

    const oneSecondCallsAfterMount = setTimeoutSpy.mock.calls.filter(
      (call) => call[1] === 1_000,
    ).length;

    const minuteCallsAfterMount = setTimeoutSpy.mock.calls.filter(
      (call) => call[1] === 60_000,
    ).length;

    expect(oneSecondCallsAfterMount).toBe(0);
    expect(minuteCallsAfterMount).toBe(1);

    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(count).toBeGreaterThanOrEqual(2);

    const minuteCallsAfterPoll = setTimeoutSpy.mock.calls.filter(
      (call) => call[1] === 60_000,
    ).length;

    expect(minuteCallsAfterPoll).toBe(1);

    await act(() => vi.advanceTimersByTimeAsync(35_000));

    const oneSecondCallsBelowMinute = setTimeoutSpy.mock.calls.filter(
      (call) => call[1] === 1_000,
    ).length;

    expect(oneSecondCallsBelowMinute).toBeGreaterThanOrEqual(1);
  });

  it("ignores stale poll responses that resolve after an edit", async () => {
    const initial = makeLoop({ prompt: "Initial prompt" });
    const edited = makeLoop({ prompt: "Edited prompt" });
    const stalePoll = deferred<{ loop: ChatLoop | null }>();
    let pollCalls = 0;

    const sdk: PluginSdkTestFakes = {
      plugins: {
        async callRpc(args) {
          if (args.method === "pursue_state") {
            pollCalls += 1;

            if (pollCalls === 1) return args.outputSchema.parse({ loop: initial });

            return args.outputSchema.parse(await stalePoll.promise);
          }

          if (args.method === "pursue_edit_loop") return args.outputSchema.parse({ loop: edited });

          return args.outputSchema.parse({ loop: null });
        },
      },
    };

    let captured: LoopSource | undefined;

    function Probe() {
      captured = useChatLoop("thr_race");

      return <output aria-label="Prompt">{captured.loop?.prompt ?? "None"}</output>;
    }

    renderSlot({ component: Probe }, {}, { sdk });
    await waitFor(() => expect(screen.getByLabelText("Prompt").textContent).toBe("Initial prompt"));

    if (captured === undefined) throw new Error("Expected LoopSource");
    const refreshPromise = captured.refresh();
    await act(async () => {
      await captured?.edit("Edited prompt");
    });
    expect(screen.getByLabelText("Prompt").textContent).toBe("Edited prompt");

    await act(async () => {
      stalePoll.resolve({ loop: makeLoop({ prompt: "Stale poll prompt" }) });
      await refreshPromise;
    });
    expect(screen.getByLabelText("Prompt").textContent).toBe("Edited prompt");
  });

  it("locks out rapid double-clicks on Stop loop and clears errors on Edit and Cancel", async () => {
    const stopDeferred = deferred<void>();
    const editDeferred = deferred<void>();
    const stop = vi.fn(() => stopDeferred.promise);
    const edit = vi.fn(() => editDeferred.promise);

    const source: LoopSource = {
      loop: makeLoop(),
      now: Date.now(),
      refresh: async () => {},
      stop,
      edit,
    };

    renderSlot({ component: () => <LoopSection source={source} /> }, {});

    const stopButton = screen.getByRole("button", { name: "Stop loop" });
    fireEvent.click(stopButton);
    fireEvent.click(stopButton);
    expect(stop).toHaveBeenCalledTimes(1);

    await act(async () => {
      stopDeferred.reject(new Error("Stop failed"));
    });
    expect(await screen.findByRole("alert")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(screen.queryByRole("alert")).toBeNull();

    fireEvent.change(screen.getByRole("textbox", { name: "Loop prompt" }), {
      target: { value: "Updated prompt" },
    });

    const saveButton = screen.getByRole("button", { name: "Save" });
    fireEvent.click(saveButton);
    fireEvent.click(saveButton);
    expect(edit).toHaveBeenCalledTimes(1);

    await act(async () => {
      editDeferred.reject(new Error("Save failed"));
    });
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "Loop prompt" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
