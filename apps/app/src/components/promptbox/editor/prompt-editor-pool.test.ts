// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  resetPromptEditorPoolForTest,
  schedulePromptEditorWarmup,
} from "./prompt-editor-pool";

afterEach(() => {
  resetPromptEditorPoolForTest();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("schedulePromptEditorWarmup", () => {
  it("defers idle warmup by delayMs and cancels cleanly on reset", () => {
    vi.useFakeTimers();
    vi.stubEnv("VITEST", undefined);
    const requestIdleCallback = vi.fn(() => 99);
    const cancelIdleCallback = vi.fn();
    vi.stubGlobal("requestIdleCallback", requestIdleCallback);
    vi.stubGlobal("cancelIdleCallback", cancelIdleCallback);

    schedulePromptEditorWarmup(4_500);
    expect(requestIdleCallback).not.toHaveBeenCalled();

    vi.advanceTimersByTime(4_499);
    expect(requestIdleCallback).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(requestIdleCallback).toHaveBeenCalledTimes(1);

    resetPromptEditorPoolForTest();
    expect(cancelIdleCallback).toHaveBeenCalledWith(99);
  });

  it("cancels a pending delayed warmup and schedules idle immediately when called with 0", () => {
    vi.useFakeTimers();
    vi.stubEnv("VITEST", undefined);
    const requestIdleCallback = vi.fn(() => 42);
    const cancelIdleCallback = vi.fn();
    vi.stubGlobal("requestIdleCallback", requestIdleCallback);
    vi.stubGlobal("cancelIdleCallback", cancelIdleCallback);

    schedulePromptEditorWarmup(500);
    expect(requestIdleCallback).not.toHaveBeenCalled();

    schedulePromptEditorWarmup(0);
    expect(requestIdleCallback).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(500);
    expect(requestIdleCallback).toHaveBeenCalledTimes(1);

    resetPromptEditorPoolForTest();
    expect(cancelIdleCallback).toHaveBeenCalledWith(42);
  });
});
