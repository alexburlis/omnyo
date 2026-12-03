import { describe, expect, it } from "vitest";

import seoSkillsPack from "./seo-skills.json";
import { workflowCatalog } from "../workflow-catalog/entries.server";
import {
  filterMarketplaceItems,
  marketplaceHref,
  marketplacePage,
  validateMarketplaceSearch,
} from "./marketplace";
import { marketplaceItems, marketplaceResponse } from "./marketplace.server";
import { publicSkills } from "./public-skill-catalog.server";

describe("Marketplace catalog", () => {
  it("projects the existing source skills and published workflows with both connectors", async () => {
    const response = marketplaceResponse(true);
    const body: unknown = await response.json();

    expect(response.headers.get("cache-control")).toBe("public, max-age=300");
    expect(body).toEqual({ schemaVersion: 1, items: marketplaceItems });
    expect(marketplaceItems.filter(({ kind }) => kind === "skill")).toEqual(
      publicSkills.map((skill) => ({ ...skill, kind: "skill" })),
    );
    expect(publicSkills).toHaveLength(550);
    expect(
      marketplaceItems.flatMap((item) =>
        item.kind === "workflow"
          ? [
              {
                slug: item.slug,
                sha256: item.sha256,
              },
            ]
          : [],
      ),
    ).toEqual(
      workflowCatalog.listings.map(({ slug }) => ({
        slug,
        sha256: workflowCatalog.detail(slug)?.release.sha256,
      })),
    );
    expect(
      marketplaceItems.flatMap((item) =>
        item.kind === "connector" ? [item.detailPath] : [],
      ),
    ).toEqual(["/explore/plugins/workspace-github", "/explore/plugins/sentry"]);
  });

  it("lists Poteto Mode with provider setup for clients that support it", async () => {
    const potetoMode = marketplaceItems.find(
      ({ slug }) => slug === "poteto-mode",
    );

    expect(potetoMode).toMatchObject({
      kind: "skill",
      license: "MIT",
      setupUrl: expect.stringMatching(
        /^https:\/\/github\.com\/cursor\/plugins\/blob\/.+\/pstack\/README\.md#install$/u,
      ),
    });
    expect(
      marketplaceItems.find(
        (item) => item.kind === "workflow" && item.slug === "sentry-auto-solve",
      ),
    ).toMatchObject({
      stateMachineTemplate: "sentry-auto-solve",
    });

    const legacyJson: unknown = await marketplaceResponse(false).json();

    expect(legacyJson).toMatchObject({
      items: expect.arrayContaining([
        expect.objectContaining({
          kind: "workflow",
          slug: "sentry-auto-solve",
        }),
      ]),
    });

    expect(
      (legacyJson as { items: Array<Record<string, unknown>> }).items.find(
        (item) => item.kind === "workflow" && item.slug === "sentry-auto-solve",
      ),
    ).not.toHaveProperty("stateMachineTemplate");

    await expect(marketplaceResponse().json()).resolves.toMatchObject({
      items: expect.not.arrayContaining([
        expect.objectContaining({ slug: "poteto-mode" }),
      ]),
    });
  });

  it("finds more than one kind and preserves filters in page links", () => {
    const matches = filterMarketplaceItems(marketplaceItems, {
      q: "  ReVIEW ",
    });

    expect(new Set(matches.map(({ kind }) => kind))).toEqual(
      new Set(["workflow", "connector", "skill"]),
    );

    const search = validateMarketplaceSearch({
      type: "skill",
      category: "Coding & architecture",
      page: "2",
    });

    const result = marketplacePage(marketplaceItems, search);

    expect(result.page).toBe(2);
    expect(result.items).toHaveLength(24);
    expect(
      result.items.every(
        (item) => item.kind === "skill" && item.category === search.category,
      ),
    ).toBe(true);
    expect(marketplaceHref(search)).toBe(
      "/explore?type=skill&category=Coding+%26+architecture&page=2",
    );
    expect(
      filterMarketplaceItems(marketplaceItems, {
        type: "connector",
        publisher: "Omnyo",
      }),
    ).toHaveLength(2);
  });

  it("includes all 32 Illyism/seo-skills entries pinned to MIT commit 8611e46 in both payloads", async () => {
    const seoEntries = marketplaceItems.filter(
      (item) =>
        item.kind === "skill" && item.publisher === "Illyism/seo-skills",
    );

    const expectedSlugs = seoSkillsPack.skills.map((skill) => skill.id);

    expect(expectedSlugs).toHaveLength(32);
    expect(seoEntries.map((item) => item.slug)).toEqual(expectedSlugs);

    for (const item of seoEntries) {
      expect(item).toMatchObject({
        kind: "skill",
        source: "github",
        category: "Marketing & growth",
        publisher: "Illyism/seo-skills",
        license: "MIT",
        revision: "8611e46c9252823953d743c0ba5dc55e9d8c4649",
      });
    }

    const legacyJson = (await marketplaceResponse(false).json()) as {
      items: Array<{ slug: string }>;
    };

    const modernJson = (await marketplaceResponse(true).json()) as {
      items: Array<{ slug: string }>;
    };

    for (const slug of expectedSlugs) {
      expect(legacyJson.items.some((item) => item.slug === slug)).toBe(true);
      expect(modernJson.items.some((item) => item.slug === slug)).toBe(true);
    }
  });
});
