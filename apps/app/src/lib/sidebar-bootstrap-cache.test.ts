// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import type { SidebarBootstrapResponse } from "@omnyo/server-contract";
import {
  clearCachedSidebarBootstrap,
  resetSidebarBootstrapCacheForTest,
  writeCachedSidebarBootstrap,
} from "./sidebar-bootstrap-cache";

function sampleBootstrap(name: string): SidebarBootstrapResponse {
  return {
    sections: [],
    groups: [],
    orderedProjectIds: ["p1"],
    projects: [
      {
        id: "p1",
        name,
        threads: [],
      },
    ],
    personalProject: {
      id: "personal",
      name: "Personal",
      threads: [],
    },
  } as unknown as SidebarBootstrapResponse;
}

describe("sidebar-bootstrap-cache write deduplication", () => {
  afterEach(() => {
    clearCachedSidebarBootstrap();
    resetSidebarBootstrapCacheForTest();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("skips duplicate localStorage writes when serialized bootstrap payload is unchanged", () => {
    vi.useFakeTimers();
    const setItem = vi.spyOn(Storage.prototype, "setItem");

    writeCachedSidebarBootstrap(sampleBootstrap("Alpha"));
    vi.advanceTimersByTime(1_500);
    expect(setItem).toHaveBeenCalledTimes(1);

    writeCachedSidebarBootstrap(sampleBootstrap("Alpha"));
    vi.advanceTimersByTime(1_500);
    expect(setItem).toHaveBeenCalledTimes(1);

    writeCachedSidebarBootstrap(sampleBootstrap("Beta"));
    vi.advanceTimersByTime(1_500);
    expect(setItem).toHaveBeenCalledTimes(2);
  });
});
