import assert from "node:assert/strict";
import test from "node:test";
import {
  marketplaceCatalogSchema,
  filterMarketplace,
  marketplaceMaxBytes,
  workflowImportPath,
} from "./marketplace-contract.ts";
import { readMarketplace, matchReviewedSkills } from "./marketplace-service.ts";
import { curatedSnapshot } from "./curated-snapshot.ts";
import { catalog, skill, workflow, connector } from "./tests/marketplace-fixture.mjs";

test("catalog preserves all three kinds and rejects unsafe or inconsistent destinations", () => {
  assert.deepEqual(marketplaceCatalogSchema.parse(catalog), catalog);

  for (const item of [
    { ...skill, detailPath: "https://example.com" },
    { ...skill, sourceUrl: "javascript:alert(1)" },
    { ...skill, sourceUrl: "https://user:password@example.com/a" },
    { ...skill, setupUrl: "https://example.com/setup" },
    { ...connector, pluginId: "../sentry" },
    { ...connector, slug: "other-plugin" },
    { ...workflow, sha256: "invalid" },
    { ...workflow, stateMachineTemplate: "../escape" },
    {
      ...skill,
      source: "omnyo",
      slug: "customer-lab",
      detailPath: "/explore/skills/source/customer-lab",
      packSlug: "other-pack",
    },
    { ...skill, packSlug: "documentation-writer" },
    { ...skill, category: "Unreviewed" },
  ])
    assert.equal(
      marketplaceCatalogSchema.safeParse({ schemaVersion: 1, items: [item] }).success,
      false,
    );
  assert.equal(
    marketplaceCatalogSchema.safeParse({
      schemaVersion: 1,
      items: [
        {
          ...skill,
          source: "omnyo",
          publisher: "Omnyo",
          slug: "customer-lab",
          detailPath: "/explore/skills/source/customer-lab",
          revision: "1.0.0",
          packSlug: "customer-lab",
        },
      ],
    }).success,
    true,
  );
  assert.equal(
    marketplaceCatalogSchema.safeParse({ ...catalog, items: [skill, skill] }).success,
    false,
  );
  assert.equal(marketplaceCatalogSchema.safeParse({ schemaVersion: 2, items: [] }).success, false);
  assert.equal(
    marketplaceCatalogSchema.safeParse({
      ...catalog,
      items: Array.from({ length: 1025 }, (_, index) => ({
        ...skill,
        slug: `skill-${index}`,
        detailPath: `/explore/skills/source/skill-${index}`,
      })),
    }).success,
    false,
  );
});

test("search requires every whitespace term and composes exact filters", () => {
  const filters = { query: "review WRITING", kind: "", category: "", publisher: "" };
  assert.deepEqual(filterMarketplace(catalog.items, filters), [skill]);
  assert.deepEqual(
    filterMarketplace(catalog.items, { ...filters, query: "review", kind: "workflow" }),
    [workflow],
  );
  assert.deepEqual(
    filterMarketplace(catalog.items, {
      ...filters,
      query: "",
      publisher: "Omnyo",
      category: "Coding & architecture",
    }),
    [connector],
  );
  assert.deepEqual(filterMarketplace(catalog.items, { ...filters, query: "review missing" }), []);
  assert.deepEqual(
    filterMarketplace(catalog.items, { ...filters, query: `review${" ".repeat(74)} missing` }),
    [workflow, skill],
  );
});

test("only the exact public source revision and digest receive the reviewed installer", () => {
  const expected = { "documentation-writer": "github/awesome-copilot/documentation-writer" };
  assert.deepEqual(matchReviewedSkills(catalog, curatedSnapshot), expected);

  const seoSkills = [
    ["intro", "content/intro", "ab0c45d620755f2adba9afab18bbfb8c6d0e686bcaa9fb8775f35ac242b09834"],
    [
      "domain-migration",
      "seo/domain-migration",
      "4ec4fe14aa30d7a17d4e3d44144022fee42558d0f7dd99ac04cb8eeb94448497",
    ],
    [
      "internal-linking",
      "seo/internal-linking",
      "e1ca8bcb74af458e87e904732746180c0e8ecadd0bf74f658168ff76de803099",
    ],
  ].map(([slug, dir, sha256]) => ({
    ...skill,
    slug,
    title: slug,
    publisher: "Illyism/seo-skills",
    category: "Marketing & growth",
    detailPath: `/explore/skills/source/${slug}`,
    sourceUrl: `https://github.com/Illyism/seo-skills/blob/8611e46c9252823953d743c0ba5dc55e9d8c4649/${dir}/SKILL.md`,
    revision: "8611e46c9252823953d743c0ba5dc55e9d8c4649",
    sha256,
  }));

  assert.deepEqual(matchReviewedSkills({ schemaVersion: 1, items: seoSkills }, curatedSnapshot), {
    intro: "illyism/seo-skills/intro",
    "domain-migration": "illyism/seo-skills/domain-migration",
    "internal-linking": "illyism/seo-skills/internal-linking",
  });

  for (const change of [
    { source: "omnyo" },
    { sourceUrl: skill.sourceUrl.replace("github/awesome-copilot", "other/repository") },
    { revision: "other-revision" },
    { sha256: "a".repeat(64) },
  ])
    assert.deepEqual(
      matchReviewedSkills({ schemaVersion: 1, items: [{ ...skill, ...change }] }, curatedSnapshot),
      {},
    );
});

test("workflow navigation uses the verified share digest prefix or state-machine template", () => {
  assert.equal(
    workflowImportPath(workflow),
    "/plugins/automations/automations/import/1234567890abcdef1234567890abcdef",
  );

  const stateMachineWorkflow = marketplaceCatalogSchema.parse({
    schemaVersion: 1,
    items: [{ ...workflow, stateMachineTemplate: "sentry-auto-solve" }],
  }).items[0];

  assert.equal(stateMachineWorkflow.kind, "workflow");
  assert.equal(
    workflowImportPath(stateMachineWorkflow),
    "/plugins/state-machines/machines/new/sentry-auto-solve",
  );
});

test("fetch stays on the fixed origin, omits credentials and rejects redirects", async () => {
  let calls = 0;

  const result = await readMarketplace(async (url, options) => {
    calls++;
    assert.equal(url, "https://omnyohq.com/explore/marketplace.json?provider-setup=1");
    assert.equal(options.credentials, "omit");
    assert.equal(options.redirect, "error");
    assert.ok(options.signal instanceof AbortSignal);

    return new Response(JSON.stringify(catalog));
  });

  assert.equal(calls, 1);
  assert.deepEqual(result, catalog);
});

test("fetch exposes malformed, failed and oversized responses without a fallback", async () => {
  for (const response of [
    new Response("unavailable", { status: 503 }),
    new Response("invalid JSON"),
    new Response(JSON.stringify({ schemaVersion: 2, items: [] })),
    new Response(" ".repeat(marketplaceMaxBytes + 1)),
  ]) {
    let calls = 0;
    await assert.rejects(
      readMarketplace(async () => {
        calls++;

        return response;
      }),
    );
    assert.equal(calls, 1);
  }

  await assert.rejects(
    readMarketplace(async () => {
      throw new Error("Network refused");
    }),
    /Network refused/,
  );
});
