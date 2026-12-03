import {
  exploreSkillFilePath,
  exploreSkillItemFilePath,
  exploreSkillPath,
  exploreSkillZipPath,
} from "./catalog";
import { exploreCatalog } from "./entries.server";
import type {
  MarketplaceItem,
  MarketplaceKind,
  MarketplacePackSummary,
} from "./marketplace";
import { marketplaceItems } from "./marketplace.server";
import { orderMarketplaceItems } from "./marketplace-view";
import {
  exploreSkillSource,
  exploreSkillSources,
  findSkillPackForGitHubSkill,
  type SkillPackResearch,
  type SkillPackUpstream,
} from "./skill-packs.server";

const PREVIEW_LINES = 48;

const RELATED_LIMIT = 6;

const editionFiles = import.meta.glob<string>(
  "../../public/skills/omnyo/*/*/SKILL.md",
  { query: "?raw", import: "default", eager: true },
);

export interface MarketplaceSkillPack {
  slug: string;
  title: string;
  path: string;
  sha256: string;
  packFilePath: string;
  zipFilePath: string;
  skillCount: number;
  itemFilePath: string;
  itemPackFilePath: string;
  itemZipFilePath: string;
  supportingFiles: readonly string[];
  upstream: SkillPackUpstream;
}

export interface MarketplaceDetail {
  item: MarketplaceItem;
  related: MarketplaceItem[];
  preview: { lines: string[]; truncated: boolean } | null;
  packResearch?: SkillPackResearch;
  skillPack?: MarketplaceSkillPack;
}

function markdownPreview(text: string | undefined) {
  if (text === undefined) return null;

  const body = text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n+/u, "").trimEnd();
  const lines = body.split("\n");

  return {
    lines: lines.slice(0, PREVIEW_LINES),
    truncated: lines.length > PREVIEW_LINES,
  };
}

function editionPreview(slug: string, version: string) {
  return markdownPreview(
    editionFiles[`../../public/skills/omnyo/${slug}/${version}/SKILL.md`],
  );
}

export function marketplaceDetail(
  kind: MarketplaceKind,
  slug: string,
): MarketplaceDetail | null {
  const item = marketplaceItems.find(
    (candidate) => candidate.kind === kind && candidate.slug === slug,
  );

  if (!item) return null;

  const related = orderMarketplaceItems(
    marketplaceItems.filter(
      (candidate) => candidate !== item && candidate.category === item.category,
    ),
    "featured",
  ).slice(0, RELATED_LIMIT);

  const packSource =
    item.kind === "skill" && item.source === "github"
      ? findSkillPackForGitHubSkill(item.publisher, item.slug)
      : undefined;

  const packSkillEntry = packSource?.skillEntry(item.slug);
  const packUpstream = packSource?.detail.upstream;

  const skillPack: MarketplaceSkillPack | undefined =
    packSource && packSkillEntry && packUpstream
      ? {
          slug: packSource.slug,
          title: packSource.detail.title,
          path: exploreSkillPath(packSource.slug),
          sha256: packSource.detail.sha256,
          packFilePath: exploreSkillFilePath(
            packSource.slug,
            packSource.detail.sha256,
          ),
          zipFilePath: exploreSkillZipPath(
            packSource.slug,
            packSource.detail.sha256,
          ),
          skillCount: packSource.detail.skills.length,
          itemFilePath: exploreSkillItemFilePath(
            packSource.slug,
            item.slug,
            packSkillEntry.sha256,
            "md",
          ),
          itemPackFilePath: exploreSkillItemFilePath(
            packSource.slug,
            item.slug,
            packSkillEntry.sha256,
            "pack",
          ),
          itemZipFilePath: exploreSkillItemFilePath(
            packSource.slug,
            item.slug,
            packSkillEntry.sha256,
            "zip",
          ),
          supportingFiles: packSkillEntry.supportingFiles,
          upstream: packUpstream,
        }
      : undefined;

  const preview =
    item.kind === "skill" && item.source === "omnyo"
      ? editionPreview(item.slug, item.revision)
      : markdownPreview(packSkillEntry?.skillMd);

  const packResearch =
    item.kind === "skill" && item.packSlug !== undefined
      ? exploreSkillSource(item.packSlug)?.detail.research
      : undefined;

  return {
    item,
    related,
    preview,
    ...(packResearch === undefined ? {} : { packResearch }),
    ...(skillPack === undefined ? {} : { skillPack }),
  };
}

export function listPublishedMarketplacePacks(): MarketplacePackSummary[] {
  const published = new Set(
    exploreCatalog.items
      .filter((item) => item.kind === "skill")
      .map((item) => item.slug),
  );

  const ordered = [...exploreSkillSources].sort((left, right) => {
    const leftUpstream = left.detail.upstream ? 0 : 1;
    const rightUpstream = right.detail.upstream ? 0 : 1;

    return leftUpstream - rightUpstream;
  });

  return ordered
    .filter((source) => published.has(source.slug))
    .map((source) => ({
      slug: source.slug,
      title: source.detail.title,
      summary: source.detail.summary,
      publisher: source.detail.upstream?.author ?? "Omnyo",
      license: source.detail.license,
      skillCount: source.detail.skills.length,
      path: exploreSkillPath(source.slug),
      sha256: source.detail.sha256,
      packFilePath: exploreSkillFilePath(source.slug, source.detail.sha256),
      zipFilePath: exploreSkillZipPath(source.slug, source.detail.sha256),
      skills: source.detail.items.map(({ id, sha256, supportingFiles }) => ({
        id,
        sha256,
        supportingFiles,
      })),
      ...(source.detail.upstream === undefined
        ? {}
        : { upstream: source.detail.upstream }),
    }));
}
