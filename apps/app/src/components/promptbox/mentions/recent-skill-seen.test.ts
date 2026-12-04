// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProviderCommandSuggestion } from "@omnyo/client-core";
import {
  RECENT_SKILL_PRUNE_WINDOW_MS,
  RECENT_SKILL_SEEN_STORAGE_KEY,
  RECENT_SKILL_WINDOW_MS,
  isRecentUnseenSkill,
  markRecentSkillSeen,
  recentSkillSeenKey,
  resetSeenRecentSkillsForTest,
} from "./recent-skill-seen";

function makeSkill(
  name: string,
  installedAt?: number,
): ProviderCommandSuggestion {
  return {
    kind: "command",
    name,
    source: "skill",
    origin: "user",
    description: "SEO skill",
    argumentHint: null,
    ...(installedAt !== undefined ? { installedAt } : {}),
  };
}

afterEach(() => {
  window.localStorage.clear();
  resetSeenRecentSkillsForTest();
  vi.restoreAllMocks();
});

describe("recent-skill-seen", () => {
  it("highlights only skills installed within 24 hours that have not been seen since install", () => {
    const now = 2_000_000_000_000;
    const recentSkill = makeSkill("seo-roast", now - 60_000);
    const oldSkill = makeSkill("old-skill", now - RECENT_SKILL_WINDOW_MS - 1);
    const noTimestampSkill = makeSkill("builtin-skill");

    const commandItem: ProviderCommandSuggestion = {
      kind: "command",
      name: "clear",
      source: "command",
      origin: "user",
      description: null,
      argumentHint: null,
      installedAt: now - 1_000,
    };

    const emptyMap = new Map<string, number>();

    expect(isRecentUnseenSkill(recentSkill, emptyMap, now)).toBe(true);
    expect(isRecentUnseenSkill(oldSkill, emptyMap, now)).toBe(false);
    expect(isRecentUnseenSkill(noTimestampSkill, emptyMap, now)).toBe(false);
    expect(isRecentUnseenSkill(commandItem, emptyMap, now)).toBe(false);
  });

  it("persists seen skills to localStorage, survives reload, and re-highlights when reinstalled newer", () => {
    const t0 = 2_000_000_000_000;
    const skill = makeSkill("seo-roast", t0 - 60_000);

    markRecentSkillSeen(skill, t0);

    const raw = window.localStorage.getItem(RECENT_SKILL_SEEN_STORAGE_KEY);
    expect(raw).not.toBeNull();

    resetSeenRecentSkillsForTest();

    const reloaded = new Map<string, number>(
      Object.entries(JSON.parse(raw!) as Record<string, number>),
    );

    expect(isRecentUnseenSkill(skill, reloaded, t0 + 1_000)).toBe(false);

    const reinstalled = makeSkill("seo-roast", t0 + 5_000);
    expect(isRecentUnseenSkill(reinstalled, reloaded, t0 + 10_000)).toBe(true);
  });

  it("prunes entries older than 48h and falls back cleanly when localStorage throws", () => {
    const now = 2_000_000_000_000;
    const staleKey = "user:ancient-skill";

    window.localStorage.setItem(
      RECENT_SKILL_SEEN_STORAGE_KEY,
      JSON.stringify({
        [staleKey]: now - RECENT_SKILL_PRUNE_WINDOW_MS - 10_000,
      }),
    );

    resetSeenRecentSkillsForTest();

    const setItemSpy = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new Error("QuotaExceededError");
      });

    const freshSkill = makeSkill("fresh-skill", now - 10_000);

    expect(() => markRecentSkillSeen(freshSkill, now)).not.toThrow();
    expect(setItemSpy).toHaveBeenCalled();

    const raw = window.localStorage.getItem(RECENT_SKILL_SEEN_STORAGE_KEY);
    const parsed = JSON.parse(raw!) as Record<string, number>;
    expect(parsed[recentSkillSeenKey(freshSkill)]).toBeUndefined();
    expect(
      isRecentUnseenSkill(
        freshSkill,
        new Map([[recentSkillSeenKey(freshSkill), now]]),
        now + 1000,
      ),
    ).toBe(false);
  });

  it("is idempotent across advancing timestamps, skips >=24h skills, and updates on reinstall", () => {
    const t0 = 2_000_000_000_000;
    const setItemSpy = vi.spyOn(Storage.prototype, "setItem");

    const recent = makeSkill("seo-roast", t0 - 60_000);
    const oldSkill = makeSkill("ahrefs-research", t0 - RECENT_SKILL_WINDOW_MS);

    markRecentSkillSeen(oldSkill, t0);
    expect(setItemSpy).not.toHaveBeenCalled();

    markRecentSkillSeen(recent, t0);
    expect(setItemSpy).toHaveBeenCalledTimes(1);

    markRecentSkillSeen(recent, t0 + 5_000);
    markRecentSkillSeen(recent, t0 + 10_000);
    expect(setItemSpy).toHaveBeenCalledTimes(1);

    const reinstalled = makeSkill("seo-roast", t0 + 2_000);

    markRecentSkillSeen(reinstalled, t0 + 12_000);
    expect(setItemSpy).toHaveBeenCalledTimes(2);
  });
});
