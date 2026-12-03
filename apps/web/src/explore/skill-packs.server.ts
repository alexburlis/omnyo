import { createHash } from "node:crypto";

import customerLab from "./customer-lab.json";
import customerLabBytes from "./customer-lab.json?raw";
import productUpdateReview from "./product-update-review.json";
import productUpdateReviewBytes from "./product-update-review.json?raw";
import seoSkills from "./seo-skills.json";
import seoSkillsBytes from "./seo-skills.json?raw";
import { createZipArchive } from "./zip.server";

const SHA256 = /^[a-f0-9]{64}$/u;

interface SkillPackFile {
  path: string;
  content: string;
}

interface SkillPackSkill {
  id: string;
  files: readonly SkillPackFile[];
}

interface SkillPackLayoutItem {
  kind: string;
  skillId?: string;
}

interface SkillPackLayoutNode {
  id: string;
  parentId: string | null;
  title: string;
  description: string;
  items: readonly SkillPackLayoutItem[];
}

interface SkillPackManifest {
  slug: string;
  title: string;
  description: string;
  publisher: string;
  version: string;
  license: string;
  skills: readonly SkillPackSkill[];
  prompts: readonly { title: string }[];
  layout?: readonly SkillPackLayoutNode[];
}

type SkillPackRelease = { sha256: string } & (
  | {
      state: "current" | "superseded";
      manifest: SkillPackManifest;
      bytes: string;
    }
  | { state: "withdrawn" }
);

export interface SkillPackResearch {
  title: string;
  url: string;
  description: string;
}

export interface SkillPackUpstream {
  author: string;
  authorUrl: string;
  websiteUrl?: string;
  repo: string;
  repoUrl: string;
  revision: string;
  licenseUrl: string;
}

export interface SkillPackSkillItem {
  id: string;
  sha256: string;
  supportingFiles: readonly string[];
  fileCount: number;
}

export interface SkillPackGroup {
  id: string;
  title: string;
  description: string;
  skillIds: readonly string[];
}

export interface SkillPackSkillDownload {
  id: string;
  sha256: string;
  skillMd: string;
  files: readonly SkillPackFile[];
  supportingFiles: readonly string[];
  singlePackBytes: () => string;
  singleZipBytes: () => Uint8Array;
}

export interface CreateExploreSkillSourceOptions {
  research?: SkillPackResearch;
  upstream?: SkillPackUpstream;
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function extractSkillDescription(skillMd: string, fallback: string): string {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/u.exec(skillMd);

  if (!match?.[1]) return fallback;

  const lines = match[1].split(/\r?\n/u);
  const index = lines.findIndex((line) => /^description:\s*/u.test(line));

  if (index === -1) return fallback;

  const rest = lines[index].replace(/^description:\s*/u, "").trim();

  if (rest && rest !== ">-" && rest !== ">" && rest !== "|-" && rest !== "|") {
    const unquoted =
      (rest.startsWith('"') && rest.endsWith('"')) ||
      (rest.startsWith("'") && rest.endsWith("'"))
        ? rest.slice(1, -1)
        : rest;

    return unquoted.trim() || fallback;
  }

  const collected: string[] = [];

  for (let i = index + 1; i < lines.length; i += 1) {
    const line = lines[i];

    if (!/^\s+/u.test(line)) break;

    collected.push(line.trim());
  }

  return collected.join(" ").trim() || fallback;
}

function buildPackZip(manifest: SkillPackManifest): Uint8Array {
  const entries: Array<{ path: string; content: string }> = [];
  let rootLicense: string | undefined;

  for (const skill of manifest.skills) {
    for (const file of skill.files) {
      if (rootLicense === undefined && file.path === "LICENSE.md") {
        rootLicense = file.content;
      }

      entries.push({
        path: `${manifest.slug}/${skill.id}/${file.path}`,
        content: file.content,
      });
    }
  }

  if (rootLicense !== undefined) {
    entries.unshift({
      path: `${manifest.slug}/LICENSE.md`,
      content: rootLicense,
    });
  }

  return createZipArchive(entries);
}

function buildGroups(manifest: SkillPackManifest): SkillPackGroup[] {
  if (!manifest.layout?.length) return [];

  const root = manifest.layout.find((node) => node.parentId === null);

  if (!root) return [];

  return manifest.layout
    .filter((node) => node.parentId === root.id)
    .map((node) => ({
      id: node.id,
      title: node.title,
      description: node.description,
      skillIds: node.items
        .filter(
          (item): item is { kind: "skill"; skillId: string } =>
            item.kind === "skill" && typeof item.skillId === "string",
        )
        .map((item) => item.skillId),
    }))
    .filter((group) => group.skillIds.length > 0);
}

export function createExploreSkillSource(
  releases: readonly SkillPackRelease[],
  optionsOrResearch?: CreateExploreSkillSourceOptions | SkillPackResearch,
) {
  const options: CreateExploreSkillSourceOptions =
    optionsOrResearch === undefined
      ? {}
      : "title" in optionsOrResearch
        ? { research: optionsOrResearch }
        : optionsOrResearch;

  const byDigest = new Map<string, SkillPackRelease>();
  const zipCache = new Map<string, Uint8Array>();
  const versions = new Set<string>();
  const current = releases.find((release) => release.state === "current");

  if (!current || current.state !== "current") {
    throw new Error("A listed skill pack requires a current release.");
  }

  const { manifest } = current;

  for (const release of releases) {
    const { sha256 } = release;

    if (!SHA256.test(sha256) || byDigest.has(sha256)) {
      throw new Error(
        `Invalid or duplicate digest in skill pack ${manifest.slug}.`,
      );
    }

    if (release.state !== "withdrawn") {
      const digest = sha256Hex(release.bytes);

      if (
        digest !== sha256 ||
        release.manifest.slug !== manifest.slug ||
        release.manifest.publisher !== manifest.publisher ||
        versions.has(release.manifest.version) ||
        (release.state === "current" && release !== current)
      ) {
        throw new Error(`Invalid release in skill pack ${manifest.slug}.`);
      }

      versions.add(release.manifest.version);
    }

    byDigest.set(sha256, release);
  }

  const skillEntries = new Map<string, SkillPackSkillDownload>();
  const items: SkillPackSkillItem[] = [];

  for (const skill of manifest.skills) {
    const skillMdFile = skill.files.find((file) => file.path === "SKILL.md");

    if (!skillMdFile) {
      throw new Error(
        `Missing SKILL.md for skill ${skill.id} in ${manifest.slug}.`,
      );
    }

    const skillSha256 = sha256Hex(skillMdFile.content);

    const supportingFiles = skill.files
      .filter((file) => file.path !== "SKILL.md" && file.path !== "LICENSE.md")
      .map((file) => file.path);

    let cachedSinglePack: string | undefined;
    let cachedSingleZip: Uint8Array | undefined;

    items.push({
      id: skill.id,
      sha256: skillSha256,
      supportingFiles,
      fileCount: skill.files.length,
    });

    skillEntries.set(skill.id, {
      id: skill.id,
      sha256: skillSha256,
      skillMd: skillMdFile.content,
      files: skill.files,
      supportingFiles,
      singlePackBytes: () => {
        if (cachedSinglePack === undefined) {
          cachedSinglePack = JSON.stringify(
            {
              schemaVersion: 1,
              publisher: manifest.publisher,
              slug: skill.id,
              version: manifest.version,
              title: skill.id,
              description: extractSkillDescription(
                skillMdFile.content,
                manifest.description,
              ),
              license: manifest.license,
              skills: [{ id: skill.id, files: skill.files }],
              prompts: [],
            },
            null,
            2,
          );
        }

        return cachedSinglePack;
      },
      singleZipBytes: () => {
        if (cachedSingleZip === undefined) {
          cachedSingleZip = createZipArchive(
            skill.files.map((file) => ({
              path: `${skill.id}/${file.path}`,
              content: file.content,
            })),
          );
        }

        return cachedSingleZip;
      },
    });
  }

  const groups = buildGroups(manifest);

  return {
    slug: manifest.slug,
    detail: {
      title: manifest.title,
      summary: manifest.description,
      publisher: manifest.publisher,
      version: manifest.version,
      sha256: current.sha256,
      license: manifest.license,
      skills: manifest.skills.map(({ id }) => id),
      prompts: manifest.prompts.map(({ title }) => title),
      items,
      ...(groups.length > 0 ? { groups } : {}),
      ...(options.research === undefined ? {} : { research: options.research }),
      ...(options.upstream === undefined ? {} : { upstream: options.upstream }),
    },
    release: (sha256: string) => byDigest.get(sha256),
    zipBytes: (sha256: string) => {
      const release = byDigest.get(sha256);

      if (!release || release.state === "withdrawn") return undefined;

      let cached = zipCache.get(sha256);

      if (cached === undefined) {
        cached = buildPackZip(release.manifest);
        zipCache.set(sha256, cached);
      }

      return cached;
    },
    skillEntry: (skillId: string) => skillEntries.get(skillId),
  };
}

export type ExploreSkillSource = ReturnType<typeof createExploreSkillSource>;

const productUpdateReviewSource = createExploreSkillSource([
  {
    state: "current",
    sha256: "74f95c49f835bd54e06e4a8706240e0802ff81ca7ec3b469db55b2fa36a97cfc",
    manifest: productUpdateReview,
    bytes: productUpdateReviewBytes,
  },
]);

const customerLabSource = createExploreSkillSource(
  [
    {
      state: "current",
      sha256:
        "43b8639bcb9cd2d1d66904559403aa06822671039411316e4f0738fd06f6e414",
      manifest: customerLab,
      bytes: customerLabBytes,
    },
  ],
  {
    research: {
      title:
        "Semantic similarity rating for purchase intent (Maier et al., 2025)",
      url: "https://arxiv.org/pdf/2510.08338",
      description:
        "The Buyer Offer Panel’s optional scoring adapts the paper’s semantic similarity rating method. Use simulated reactions to find questions to test with real buyers.",
    },
  },
);

const seoSkillsSource = createExploreSkillSource(
  [
    {
      state: "current",
      sha256:
        "85815bb05258713b9b0fa9c60f0a5d0cdf8d75e216f781473bcd49f27c390f48",
      manifest: seoSkills,
      bytes: seoSkillsBytes,
    },
  ],
  {
    upstream: {
      author: "Ilias Ism",
      authorUrl: "https://github.com/Illyism",
      websiteUrl: "https://il.ly",
      repo: "Illyism/seo-skills",
      repoUrl: "https://github.com/Illyism/seo-skills",
      revision: "8611e46c9252823953d743c0ba5dc55e9d8c4649",
      licenseUrl:
        "https://github.com/Illyism/seo-skills/blob/8611e46c9252823953d743c0ba5dc55e9d8c4649/LICENSE.md",
    },
  },
);

export const exploreSkillSources: readonly ExploreSkillSource[] = [
  productUpdateReviewSource,
  customerLabSource,
  seoSkillsSource,
];

export const exploreSkillSource = (slug: string) =>
  exploreSkillSources.find((source) => source.slug === slug);

export const findSkillPackForGitHubSkill = (
  publisher: string,
  skillSlug: string,
) =>
  exploreSkillSources.find(
    (source) =>
      source.detail.upstream?.repo === publisher &&
      source.detail.skills.includes(skillSlug),
  );
