import { describe, expect, it, vi } from "vitest";
import {
  countNeedsYou,
  reconcileNeedsYouReviews,
  type NeedsYouRow,
} from "./needs-you-model";

function review(
  source: "work" | "github",
  metadata: Partial<NonNullable<NeedsYouRow["experimental_review"]>> = {},
): NeedsYouRow {
  return {
    id: `${source}-id`,
    key: `${source}/source/id`,
    title: `${source} review`,
    kind: "review",
    space: source === "work" ? "work" : "tools",
    experimental_review: {
      repository: "example/work",
      number: 418,
      reviewer: "octocat",
      source,
      ...metadata,
    },
    open: vi.fn(),
    dismiss: async () => () => {},
  };
}

describe("Needs you review ownership", () => {
  it.each([true, false])(
    "prefers Work regardless of source order (%s)",
    (workFirst) => {
      const work = review("work", {
        repository: " Example/Work ",
        reviewer: " OctoCat ",
      });

      const github = review("github");
      const rows = workFirst ? [work, github] : [github, work];
      const reconciled = reconcileNeedsYouReviews(rows);
      expect(reconciled).toEqual([work]);
      expect(reconciled[0]).toBe(work);
      expect(countNeedsYou(reconciled)).toMatchObject({
        total: 1,
        bySpace: { work: 1, tools: 0 },
      });
      expect(rows).toEqual(workFirst ? [work, github] : [github, work]);
    },
  );

  it.each([true, false])(
    "does not compare first observation to an archived GitHub update (%s)",
    (workFirst) => {
      const archived = { ...review("github", { archived: true }), since: 20 };
      const observed = review("work");

      const decision = {
        ...observed,
        kind: "action" as const,
        experimental_review: undefined,
      };

      const failure = {
        ...observed,
        kind: "failed" as const,
        experimental_review: undefined,
      };

      expect(
        reconcileNeedsYouReviews([
          ...(workFirst ? [observed, archived] : [archived, observed]),
          decision,
          failure,
        ]),
      ).toEqual([observed, decision, failure]);
      expect(observed.open).not.toHaveBeenCalled();
    },
  );

  it("keeps different repositories, PRs and reviewers separate", () => {
    const rows = [
      review("work"),
      review("github", { repository: "example/other" }),
      review("github", { number: 419 }),
      review("github", { reviewer: "someone-else" }),
    ];

    expect(reconcileNeedsYouReviews(rows)).toEqual(rows);
  });

  it.each([true, false])(
    "suppresses archived Work claims and restores on Undo (%s)",
    (workFirst) => {
      const archived = review("work", { archived: true });
      const github = review("github");
      const rows = workFirst ? [archived, github] : [github, archived];
      expect(reconcileNeedsYouReviews(rows)).toEqual([]);
      const restored = review("work", { archived: false });
      expect(reconcileNeedsYouReviews([github, restored])).toEqual([restored]);
      expect(reconcileNeedsYouReviews([github])).toEqual([github]);
    },
  );

  it.each([true, false])(
    "honors a GitHub archive for the matching occurrence in either source order (%s)",
    (workFirst) => {
      const archived = { ...review("github", { archived: true }), since: 20 };
      const matching = { ...review("work"), since: 10 };
      const renewed = { ...matching, since: 30 };

      const otherReviewer = {
        ...review("work", { reviewer: "someone-else" }),
        since: 10,
      };

      expect(reconcileNeedsYouReviews([archived])).toEqual([]);
      expect(
        reconcileNeedsYouReviews(
          workFirst ? [matching, archived] : [archived, matching],
        ),
      ).toEqual([]);
      expect(
        reconcileNeedsYouReviews([archived, renewed, otherReviewer]),
      ).toEqual([renewed, otherReviewer]);
      expect(
        reconcileNeedsYouReviews([
          { ...archived, since: Number.NaN },
          matching,
        ]),
      ).toEqual([matching]);
      expect(
        reconcileNeedsYouReviews([
          { ...review("github"), since: 20 },
          matching,
        ]),
      ).toEqual([matching]);
    },
  );

  it("keeps an archived Work claim authoritative over another live Work claim", () => {
    const work = review("work");
    const archived = review("work", { archived: true });
    expect(
      reconcileNeedsYouReviews([work, archived, review("github")]),
    ).toEqual([]);
    expect(
      reconcileNeedsYouReviews([archived, work, review("github")]),
    ).toEqual([]);
  });

  it("preserves ordinary reviews, other item kinds and GitHub without Work", () => {
    const github = review("github");
    const ordinary = { ...github, experimental_review: undefined };

    const action: NeedsYouRow = {
      ...review("work", { archived: true }),
      kind: "action",
    };

    const rows = [github, ordinary, action];
    expect(reconcileNeedsYouReviews(rows)).toEqual(rows);
  });
});
