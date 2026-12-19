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
  it.each([511, 512])(
    "retains %i MiB without probing query activity",
    (size) => {
      const active = vi.fn(() => false);
      expect(
        selectTimelineCacheEvictions(
          timelines({ chat: size }),
          new Set(["chat"]),
          active,
        ),
      ).toEqual([]);
      expect(active).not.toHaveBeenCalled();
    },
  );

  it("only checks the oldest inactive timeline needed to reach the ceiling", () => {
    const active = vi.fn(() => false);
    expect(
      selectTimelineCacheEvictions(
        timelines({ oldest: 1, current: 512 }),
        new Set(["oldest", "current"]),
        active,
      ),
    ).toEqual(["oldest"]);
    expect(active.mock.calls).toEqual([["oldest"]]);
  });

  it("releases archived timelines before older unarchived conversations", () => {
    expect(
      selectTimelineCacheEvictions(
        timelines({ unarchived: 400, archived: 120 }),
        new Set(["unarchived"]),
        () => false,
      ),
    ).toEqual(["archived"]);
  });

  it("counts foreground data while protecting its active conversation", () => {
    expect(
      selectTimelineCacheEvictions(
        timelines({ foreground: 400, inactive: 200 }),
        undefined,
        (id) => id === "foreground",
      ),
    ).toEqual(["inactive"]);
  });

  it("does not discard a foreground response that alone exceeds the ceiling", () => {
    expect(
      selectTimelineCacheEvictions(
        timelines({ foreground: 513 }),
        new Set(["foreground"]),
        () => true,
      ),
    ).toEqual([]);
  });
});
