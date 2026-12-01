import { afterEach, describe, expect, it, vi } from "vitest";
import { StormBuffer } from "./storm-buffer";

afterEach(() => vi.useRealTimers());

describe("StormBuffer", () => {
  it("flushes one selected item per window", () => {
    vi.useFakeTimers();
    const flushed: number[] = [];
    const storm = new StormBuffer<number>(
      1_000,
      (items) => Math.max(...items),
      (item) => flushed.push(item),
    );
    storm.push(1);
    storm.push(3);
    storm.push(2);

    vi.advanceTimersByTime(999);
    expect(flushed).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(flushed).toEqual([3]);
  });

  it("drops pending work when disposed", () => {
    vi.useFakeTimers();
    const flushed: number[] = [];
    const storm = new StormBuffer<number>(
      1_000,
      (items) => items[0] ?? null,
      (item) => flushed.push(item),
    );
    storm.push(1);
    storm.dispose();
    vi.runAllTimers();
    expect(flushed).toEqual([]);
  });

  it("ignores pushes after dispose and schedules no timer", () => {
    vi.useFakeTimers();
    const flushed: number[] = [];
    const storm = new StormBuffer<number>(
      1_000,
      (items) => items[0] ?? null,
      (item) => flushed.push(item),
    );
    storm.dispose();
    storm.push(1);
    expect(vi.getTimerCount()).toBe(0);
    vi.runAllTimers();
    expect(flushed).toEqual([]);
  });

  it("transitions to idle before flushItem so re-entrant pushes schedule a fresh window", () => {
    vi.useFakeTimers();
    const flushed: number[] = [];
    const storm = new StormBuffer<number>(
      1_000,
      (items) => items[0] ?? null,
      (item) => {
        flushed.push(item);
        if (item === 1) storm.push(2);
      },
    );
    storm.push(1);
    vi.advanceTimersByTime(1_000);
    expect(flushed).toEqual([1]);
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(1_000);
    expect(flushed).toEqual([1, 2]);
  });
});
