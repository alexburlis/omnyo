import { describe, expect, it } from "vitest";
import {
  groupSpotlightChoices,
  spotlightChoices,
  spotlightRecommendation,
  spotlightVerified,
} from "../src/spotlight-onboarding.js";

describe("spotlight-onboarding", () => {
  it("classifies Omnyo as recommended and groups agents and caches cleanly", () => {
    const choices = spotlightChoices({
      exclusionsReadable: true,
      recommendedFolders: [
        { category: "caches", label: "~/.npm", excluded: false },
        { category: "agents", label: "~/.codex", excluded: false },
        { category: "omnyo", label: "~/.omnyo", excluded: false },
        { category: "omnyo", label: "~/Documents", excluded: false },
        {
          category: "caches",
          label: "~/Library/Developer/Xcode/DerivedData",
          excluded: false,
        },
        { category: "agents", label: "~/.agents", excluded: true },
        { category: "code", label: "~/projects", excluded: false },
      ].map((entry) => ({
        ...entry,
        path: entry.label.replace("~", "/Users/alex"),
      })),
    });

    expect(choices).toEqual([
      {
        path: "/Users/alex/.omnyo",
        label: "~/.omnyo",
        recommended: true,
        group: "omnyo",
      },
      {
        path: "/Users/alex/.npm",
        label: "~/.npm",
        recommended: false,
        group: "caches",
      },
      {
        path: "/Users/alex/.codex",
        label: "~/.codex",
        recommended: false,
        group: "agents",
      },
      {
        path: "/Users/alex/Library/Developer/Xcode/DerivedData",
        label: "~/Library/Developer/Xcode/DerivedData",
        recommended: false,
        group: "caches",
      },
    ]);

    expect(groupSpotlightChoices(choices)).toEqual([
      {
        id: "omnyo",
        title: "Omnyo",
        subtitle: "Logs, databases, and caches",
        recommended: true,
        folders: [choices[0]],
      },
      {
        id: "agents",
        title: "Coding agents",
        subtitle: ".codex",
        recommended: false,
        folders: [choices[2]],
      },
      {
        id: "caches",
        title: "Package & build caches",
        subtitle: ".npm, Xcode DerivedData",
        recommended: false,
        folders: [choices[1], choices[3]],
      },
    ]);
  });

  it("ignores non-recommended or invalid categories in spotlightRecommendation", () => {
    expect(spotlightRecommendation("~/.omnyo", "omnyo")).toBe(true);
    expect(spotlightRecommendation("~/.omnyo", "agents")).toBeNull();
    expect(spotlightRecommendation("~/.claude", "agents")).toBe(false);
    expect(spotlightRecommendation("~/projects", "code")).toBeNull();
  });

  it("verifies exclusions only when readable and every path is excluded", () => {
    const folders = [
      {
        path: "/Users/alex/.omnyo",
        label: "~/.omnyo",
        category: "omnyo",
        excluded: true,
      },
      {
        path: "/Users/alex/.npm",
        label: "~/.npm",
        category: "caches",
        excluded: false,
      },
    ];

    expect(
      spotlightVerified(
        { exclusionsReadable: false, recommendedFolders: folders },
        ["/Users/alex/.omnyo"],
      ),
    ).toBe(false);
    expect(
      spotlightVerified(
        { exclusionsReadable: true, recommendedFolders: folders },
        [],
      ),
    ).toBe(false);
    expect(
      spotlightVerified(
        { exclusionsReadable: true, recommendedFolders: folders },
        ["/Users/alex/.omnyo"],
      ),
    ).toBe(true);
    expect(
      spotlightVerified(
        { exclusionsReadable: true, recommendedFolders: folders },
        ["/Users/alex/.omnyo", "/Users/alex/.npm"],
      ),
    ).toBe(false);
  });
});
