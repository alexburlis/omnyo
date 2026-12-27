import { describe, expect, it, vi } from "vitest";
import { selectTimelineCacheEvictions } from "./thread-timeline-retention-policy";

function timelines(sizesMiB: Record<string, number>) {
  return new Map(
    Object.entries(sizesMiB).map(([id, size]) => [
      id,
      { bytes: size * 1024 * 1024 },
    ]),
  );
}

describe("complete timeline retention", () => {
  it.each([47, 48])("retains %i MiB without probing query activity", (size) => {
    const active = vi.fn(() => false);
    expect(
      selectTimelineCacheEvictions(
        timelines({ chat: size }),
        new Set(["chat"]),
        active,
      ),
    ).toEqual([]);
    expect(active).not.toHaveBeenCalled();
  });

  it("only checks the oldest inactive timeline needed to reach the ceiling", () => {
    const active = vi.fn(() => false);
    expect(
      selectTimelineCacheEvictions(
        timelines({ oldest: 1, current: 48 }),
        new Set(["oldest", "current"]),
        active,
      ),
    ).toEqual(["oldest"]);
    expect(active.mock.calls).toEqual([["oldest"]]);
  });

  it("releases archived timelines before older unarchived conversations", () => {
    expect(
      selectTimelineCacheEvictions(
        timelines({ unarchived: 40, archived: 16 }),
        new Set(["unarchived"]),
        () => false,
      ),
    ).toEqual(["archived"]);
  });

  it("counts foreground data while protecting its active conversation", () => {
    expect(
      selectTimelineCacheEvictions(
        timelines({ foreground: 40, inactive: 20 }),
        undefined,
        (id) => id === "foreground",
      ),
    ).toEqual(["inactive"]);
  });

  it("does not discard a foreground response that alone exceeds the ceiling", () => {
    expect(
      selectTimelineCacheEvictions(
        timelines({ foreground: 49 }),
        new Set(["foreground"]),
        () => true,
      ),
    ).toEqual([]);
  });

  it("evicts oldest inactive threads when maxInactiveThreads is exceeded even under the byte ceiling", () => {
    expect(
      selectTimelineCacheEvictions(
        timelines({ t1: 1, t2: 1, t3: 1, t4: 1, active: 1 }),
        new Set(["t1", "t2", "t3", "t4", "active"]),
        (id) => id === "active",
        { maxInactiveThreads: 2 },
      ),
    ).toEqual(["t1", "t2"]);
  });

  it("evicts non-retained inactive threads before retained ones under maxInactiveThreads", () => {
    expect(
      selectTimelineCacheEvictions(
        timelines({ retained1: 1, archived1: 1, retained2: 1, active: 1 }),
        new Set(["retained1", "retained2", "active"]),
        (id) => id === "active",
        { maxInactiveThreads: 2 },
      ),
    ).toEqual(["archived1"]);
  });
});
