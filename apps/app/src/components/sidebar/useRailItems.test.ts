import { describe, expect, it } from "vitest";
import {
  DEFAULT_RAIL_SPACES,
  sortRailKeysToDefaultOrder,
} from "./useRailItems";

describe("sortRailKeysToDefaultOrder", () => {
  it("orders spaces, default tools, extra tools by title, then launcher last", () => {
    const sorted = sortRailKeysToDefaultOrder(
      [
        "tools",
        "custom/zeta",
        "canvas",
        "__core__/skills",
        "custom/alpha",
        "agents",
        "garden/docs",
        "bots",
        "inbox",
        "team",
        "work",
      ],
      {
        defaultToolKeys: ["garden/docs", "__core__/skills"],
        titleById: new Map([
          ["custom/zeta", "Zeta"],
          ["custom/alpha", "Alpha"],
        ]),
      },
    );

    expect(sorted).toEqual([
      ...DEFAULT_RAIL_SPACES,
      "garden/docs",
      "__core__/skills",
      "custom/alpha",
      "custom/zeta",
      "tools",
    ]);
  });

  it("preserves custom pins and unpinned spaces without adding or removing items", () => {
    const sorted = sortRailKeysToDefaultOrder(
      ["custom/notes", "team", "custom/alerts", "agents"],
      {
        defaultToolKeys: ["workspace-github/github"],
        titleById: new Map([
          ["custom/notes", "Notes"],
          ["custom/alerts", "Alerts"],
        ]),
      },
    );

    expect(sorted).toEqual(["agents", "team", "custom/alerts", "custom/notes"]);
  });

  it("falls back to key sorting when titles are missing or tied and deduplicates keys", () => {
    const sorted = sortRailKeysToDefaultOrder(
      [
        "custom/b",
        "custom/a",
        "custom/same-2",
        "custom/same-1",
        "custom/a",
        "tools",
      ],
      {
        defaultToolKeys: [],
        titleById: new Map([
          ["custom/same-2", "Same"],
          ["custom/same-1", "Same"],
        ]),
      },
    );

    expect(sorted).toEqual([
      "custom/a",
      "custom/b",
      "custom/same-1",
      "custom/same-2",
      "tools",
    ]);
  });
});
