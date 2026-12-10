import { describe, expect, it } from "vitest";
import { fuzzyMatchText } from "./fuzzy-match-text";

const FUZZY_MATCH_QUERY_MAX_LENGTH = 256;

interface ThreadSearchFixture {
  id: string;
  title: string;
}

function getThreadSearchText(thread: ThreadSearchFixture): string {
  return thread.title;
}

function getThreadSearchAliases(
  thread: ThreadSearchFixture,
): readonly string[] {
  return [thread.id];
}

describe("fuzzyMatchText", () => {
  it("returns the first limited items for an empty query", () => {
    const items = ["Alpha", "Beta", "Gamma"];

    expect(
      fuzzyMatchText({
        items,
        query: "",
        getText: (item) => item,
        limit: 2,
      }).map((match) => match.item),
    ).toEqual(["Alpha", "Beta"]);
  });

  it("normalizes outer whitespace while preserving internal spacing", () => {
    const items = ["New thread", "New  thread", "Next thread"];

    expect(
      fuzzyMatchText({
        items,
        query: "  new  thread  ",
        getText: (item) => item,
        limit: items.length,
      }).map((match) => match.item),
    ).toEqual(["New  thread"]);
    expect(
      fuzzyMatchText({
        items,
        query: "  ",
        getText: (item) => item,
        limit: 2,
      }).map((match) => match.item),
    ).toEqual(["New thread", "New  thread"]);
  });

  it("matches non-contiguous title queries", () => {
    const threads: ThreadSearchFixture[] = [
      { id: "thr_research", title: "Research notes" },
      { id: "thr_prompt", title: "Prompt mention improvements" },
      { id: "thr_release", title: "Release checklist" },
    ];

    const matches = fuzzyMatchText({
      items: threads,
      query: "pmi",
      getText: getThreadSearchText,
      getAliases: getThreadSearchAliases,
      limit: 3,
    });

    expect(matches.map((match) => match.item.id)).toEqual(["thr_prompt"]);
    expect(matches[0].positions.length).toBeGreaterThan(0);
  });

  it("matches case-insensitively regardless of query casing", () => {
    const items = ["atlas-web", "Beacon API"];

    expect(
      fuzzyMatchText({
        items,
        query: "AW",
        getText: (item) => item,
        limit: items.length,
      }).map((match) => match.item),
    ).toEqual(["atlas-web"]);
    expect(
      fuzzyMatchText({
        items,
        query: "beacon api",
        getText: (item) => item,
        limit: items.length,
      }).map((match) => match.item),
    ).toEqual(["Beacon API"]);
  });

  it("matches secondary text values such as ids", () => {
    const threads: ThreadSearchFixture[] = [
      { id: "thr_alpha", title: "Design review" },
      { id: "thr_beta", title: "Implementation plan" },
    ];

    expect(
      fuzzyMatchText({
        items: threads,
        query: "beta",
        getText: getThreadSearchText,
        getAliases: getThreadSearchAliases,
        limit: 3,
      }).map((match) => match.item.id),
    ).toEqual(["thr_beta"]);
  });

  it("ranks primary text matches ahead of stronger alias matches", () => {
    const models = [
      {
        id: "openrouter/nvidia/nemotron-3-ultra-550b-a55b",
        label: "NVIDIA: Nemotron 3 Ultra",
      },
      {
        id: "openai/gpt-5.5",
        label: "GPT-5.5",
      },
    ];

    expect(
      fuzzyMatchText({
        items: models,
        query: "55",
        getText: (model) => model.label,
        getAliases: (model) => [model.id],
        limit: models.length,
      }).map((match) => match.item.label),
    ).toEqual(["GPT-5.5", "NVIDIA: Nemotron 3 Ultra"]);
  });

  it("keeps deterministic ordering for equal text matches", () => {
    const threads: ThreadSearchFixture[] = [
      { id: "thr_b", title: "Shared title" },
      { id: "thr_a", title: "Shared title" },
    ];

    expect(
      fuzzyMatchText({
        items: threads,
        query: "shared",
        getText: getThreadSearchText,
        getAliases: getThreadSearchAliases,
        limit: 3,
      }).map((match) => match.item.id),
    ).toEqual(["thr_b", "thr_a"]);
  });

  it("returns no matches when the query is too long", () => {
    expect(
      fuzzyMatchText({
        items: ["Alpha"],
        query: "a".repeat(FUZZY_MATCH_QUERY_MAX_LENGTH + 1),
        getText: (item) => item,
        limit: 3,
      }),
    ).toEqual([]);
  });
});
