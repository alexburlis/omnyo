import { randomUUID } from "node:crypto";
import path from "node:path";
import type { PluginApi } from "@omnyo/plugin-sdk";
import type { z } from "zod";
import {
  decodeSkillPack,
  encodeSkillPack,
  packArtifact,
  type PackArtifact,
} from "./pack-encoding.ts";
import { curatedEntries, curatedPackArtifact, loadCuratedFiles } from "./curated-artifacts.ts";
import { markdownSkillPack } from "./markdown-import.ts";
import { marketplaceOrigin } from "./marketplace-contract.ts";
import {
  marketplaceMarkdownUrl,
  matchReviewedSkills,
  readMarketplace,
} from "./marketplace-service.ts";
import { inspectPackDestination, installPackFiles } from "./pack-files.ts";
import { packHostContract } from "./pack-host-contract.ts";
import {
  maxPackBytes,
  packConfirmInput,
  packReviewInput,
  type PackDestinationScope,
  type SkillPack,
} from "./pack.ts";

const reviewTtl = 15 * 60 * 1000;

const maximumReviews = 24;

const artifactCacheTtlMs = 15 * 60 * 1000;

const maximumCachedArtifacts = 24;

type CachedArtifactEntry = {
  artifact: PackArtifact;
  pack: SkillPack;
  expires: number;
};

type RemotePackSource = Extract<ReviewRequest["source"], { kind: "published" | "marketplace" }>;

type Workspace = { projectId: string; environmentId: string | null };

type ReviewRequest = z.infer<typeof packReviewInput>;

export type PackTarget =
  | {
      kind: "global";
      scope: "global";
      dataDir: string;
      skillsRoot: string;
    }
  | {
      kind: "project";
      scope: "project";
      workspacePath: string;
      skillsRoot: string;
      hostId: string;
    };

interface Review {
  workspace: Workspace;
  target: PackTarget;
  workspaceIdentity: string;
  artifact: PackArtifact;
  pack: SkillPack;
  expires: number;
}

export async function resolvePackWorkspace(
  sdk: Pick<PluginApi["sdk"], "projects" | "environments">,
  workspace: Workspace,
  options?: { dataDir?: string; scope?: PackDestinationScope },
): Promise<PackTarget> {
  if (options?.scope === "global") {
    if (workspace.environmentId !== null) {
      throw new Error("Global skills do not use a project environment.");
    }

    await sdk.projects.get({ projectId: workspace.projectId });

    if (!options.dataDir) {
      throw new Error("Global skill storage directory is unavailable.");
    }

    return {
      kind: "global",
      scope: "global",
      dataDir: options.dataDir,
      skillsRoot: path.join(options.dataDir, "skills"),
    };
  }

  if (workspace.environmentId !== null) {
    const environment = await sdk.environments.get({ environmentId: workspace.environmentId });

    if (environment.projectId !== workspace.projectId) {
      throw new Error("The selected workspace does not belong to the destination project.");
    }

    if (environment.path) {
      return {
        kind: "project",
        scope: "project",
        workspacePath: environment.path,
        skillsRoot: path.join(environment.path, ".omnyo", "skills"),
        hostId: environment.hostId,
      };
    }

    throw new Error("Choose a project workspace with an existing folder for the skill pack.");
  }

  const project = await sdk.projects.get({ projectId: workspace.projectId });
  const source = project.sources.find((item) => item.isDefault);

  if (source?.hostId && source.path) {
    return {
      kind: "project",
      scope: "project",
      workspacePath: source.path,
      skillsRoot: path.join(source.path, ".omnyo", "skills"),
      hostId: source.hostId,
    };
  }

  if (options?.scope !== "project" && project.kind === "personal" && options?.dataDir) {
    return {
      kind: "global",
      scope: "global",
      dataDir: options.dataDir,
      skillsRoot: path.join(options.dataDir, "skills"),
    };
  }

  throw new Error(
    "Choose Global or a project with an existing checkout folder for the skill pack.",
  );
}

export async function loadPackArtifact(
  source: ReviewRequest["source"],
  request: typeof fetch = fetch,
): Promise<PackArtifact> {
  if (source.kind === "local") return packArtifact(source.text);

  if (source.kind === "markdown") return encodeSkillPack(markdownSkillPack(source));

  if (source.kind === "marketplace") {
    const catalog = await readMarketplace(request);

    const item = catalog.items.find(
      (entry) => entry.kind === "skill" && entry.slug === source.slug,
    );

    if (item?.kind !== "skill" || item.sha256 !== source.digest)
      throw new Error("This marketplace skill changed. Open its current listing and review again.");

    if (item.setupUrl !== undefined)
      throw new Error("This skill requires the provider setup in its Marketplace listing.");

    const url = marketplaceMarkdownUrl(item);

    const reviewedId = matchReviewedSkills({ schemaVersion: 1, items: [item] }, curatedEntries)[
      item.slug
    ];

    const entry = curatedEntries.find((candidate) => candidate.id === reviewedId);

    if (entry) return curatedPackArtifact(entry, await loadCuratedFiles(entry));

    const text = await readSkillText(url, request, "text/markdown, text/plain");

    if (packArtifact(text).digest !== source.digest)
      throw new Error("The Markdown contents do not match the marketplace SHA-256 digest.");

    return encodeSkillPack(
      markdownSkillPack({
        filename: `${source.slug}.md`,
        text,
        license: item.license,
        allowPlain: false,
      }),
    );
  }

  const url = new URL(`/explore/skills/${source.slug}/file/${source.digest}`, marketplaceOrigin);

  return { text: await readSkillText(url, request, "application/json"), digest: source.digest };
}

async function readSkillText(url: URL, request: typeof fetch, accept: string) {
  const response = await request(url, {
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
    headers: { accept },
  });

  if (!response.ok || response.body === null) throw new Error("This skill release is unavailable.");

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;

  try {
    for (;;) {
      const result = await reader.read();

      if (result.done) break;

      length += result.value.byteLength;

      if (length > maxPackBytes) {
        await reader.cancel();
        throw new Error("Skill pack exceeds 768 KiB.");
      }

      chunks.push(result.value);
    }
  } finally {
    reader.releaseLock();
  }

  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
    Buffer.concat(chunks, length),
  );
}

function serverDataDir(api: Partial<PluginApi>): string | undefined {
  return api.server?.experimental_dataDir;
}

function samePackTarget(left: PackTarget, right: PackTarget): boolean {
  if (left.kind === "global" && right.kind === "global") {
    return left.dataDir === right.dataDir;
  }

  if (left.kind === "project" && right.kind === "project") {
    return left.hostId === right.hostId && left.workspacePath === right.workspacePath;
  }

  return false;
}

export function createPackService(api: PluginApi, request: typeof fetch = fetch) {
  const host = api.hosts.experimental_client({ contract: packHostContract });
  const reviews = new Map<string, Review>();
  const cachedArtifacts = new Map<string, CachedArtifactEntry>();
  const inFlightArtifacts = new Map<string, Promise<CachedArtifactEntry>>();

  async function resolveRemoteArtifact(source: RemotePackSource): Promise<CachedArtifactEntry> {
    const cacheKey = `${source.kind}:${source.slug}:${source.digest}`;
    const now = Date.now();
    const cached = cachedArtifacts.get(cacheKey);

    if (cached) {
      if (cached.expires > now) {
        cachedArtifacts.delete(cacheKey);
        cachedArtifacts.set(cacheKey, cached);

        return cached;
      }

      cachedArtifacts.delete(cacheKey);
    }

    const pending = inFlightArtifacts.get(cacheKey);

    if (pending) return pending;

    const load = (async (): Promise<CachedArtifactEntry> => {
      const artifact = await loadPackArtifact(source, request);
      const pack = decodeSkillPack(artifact);

      if (
        source.kind === "published" &&
        (pack.slug !== source.slug || pack.publisher !== "omnyo")
      ) {
        throw new Error("The published pack identity does not match the selected listing.");
      }

      const loadedAt = Date.now();

      for (const [key, item] of cachedArtifacts) {
        if (item.expires <= loadedAt) cachedArtifacts.delete(key);
      }

      while (cachedArtifacts.size >= maximumCachedArtifacts) {
        const oldestKey = cachedArtifacts.keys().next().value;

        if (oldestKey === undefined) break;
        cachedArtifacts.delete(oldestKey);
      }

      const entry: CachedArtifactEntry = {
        artifact,
        pack,
        expires: loadedAt + artifactCacheTtlMs,
      };

      cachedArtifacts.set(cacheKey, entry);

      return entry;
    })();

    inFlightArtifacts.set(cacheKey, load);

    try {
      return await load;
    } finally {
      if (inFlightArtifacts.get(cacheKey) === load) inFlightArtifacts.delete(cacheKey);
    }
  }

  async function reviewArtifactWithTarget(
    workspace: Workspace,
    artifact: PackArtifact,
    target: PackTarget,
    decodedPack?: SkillPack,
  ) {
    const pack = decodedPack ?? decodeSkillPack(artifact);

    const { workspaceIdentity, destination, receipt } =
      target.kind === "global"
        ? await inspectPackDestination({
            workspacePath: target.dataDir,
            artifact,
            layout: "data-dir",
          })
        : await host.call(
            "inspect",
            { workspacePath: target.workspacePath, artifact },
            { hostId: target.hostId },
          );

    const now = Date.now();

    for (const [id, pending] of reviews) if (pending.expires <= now) reviews.delete(id);

    if (reviews.size >= maximumReviews)
      throw new Error("Too many active pack reviews. Try again when a review expires.");

    const reviewId = randomUUID();

    reviews.set(reviewId, {
      workspace,
      target,
      workspaceIdentity,
      artifact,
      pack,
      expires: now + reviewTtl,
    });

    return {
      ...workspace,
      reviewId,
      digest: artifact.digest,
      pack,
      scope: target.scope,
      destination,
      receipt,
      workspacePath: target.kind === "global" ? target.skillsRoot : target.workspacePath,
    };
  }

  async function confirmInternal(value: z.infer<typeof packConfirmInput>) {
    const { reviewId, digest } = packConfirmInput.parse(value);
    const review = reviews.get(reviewId);

    if (!review || review.expires <= Date.now() || review.artifact.digest !== digest) {
      throw new Error("The pack review expired or changed. Review the pack again.");
    }

    const target = await resolvePackWorkspace(api.sdk, review.workspace, {
      dataDir: serverDataDir(api),
      scope: review.target.scope,
    });

    if (!samePackTarget(target, review.target)) {
      throw new Error("The destination workspace changed. Review the pack again.");
    }

    const { receipt } =
      target.kind === "global"
        ? await installPackFiles({
            workspacePath: target.dataDir,
            workspaceIdentity: review.workspaceIdentity,
            artifact: review.artifact,
            layout: "data-dir",
          })
        : await host.call(
            "install",
            {
              workspacePath: target.workspacePath,
              workspaceIdentity: review.workspaceIdentity,
              artifact: review.artifact,
            },
            { hostId: target.hostId, timeoutMs: 45_000 },
          );

    return {
      projectId: review.workspace.projectId,
      environmentId: review.workspace.environmentId,
      scope: target.scope,
      digest,
      pack: review.pack,
      receipt,
      skillsRoot: target.skillsRoot,
    };
  }

  return {
    async reviewArtifact(workspace: Workspace, artifact: PackArtifact) {
      const target = await resolvePackWorkspace(api.sdk, workspace, {
        dataDir: serverDataDir(api),
      });

      return reviewArtifactWithTarget(workspace, artifact, target);
    },
    async review(value: ReviewRequest) {
      const { projectId, environmentId, scope, source } = packReviewInput.parse(value);
      const workspace = { projectId, environmentId };

      if (source.kind === "published" || source.kind === "marketplace") {
        const [entry, target] = await Promise.all([
          resolveRemoteArtifact(source),
          resolvePackWorkspace(api.sdk, workspace, {
            dataDir: serverDataDir(api),
            scope,
          }),
        ]);

        return reviewArtifactWithTarget(workspace, entry.artifact, target, entry.pack);
      }

      const [artifact, target] = await Promise.all([
        loadPackArtifact(source, request),
        resolvePackWorkspace(api.sdk, workspace, {
          dataDir: serverDataDir(api),
          scope,
        }),
      ]);

      return reviewArtifactWithTarget(workspace, artifact, target);
    },
    confirmWithTarget: confirmInternal,
    async confirm(value: z.infer<typeof packConfirmInput>) {
      const { projectId, environmentId, scope, digest, pack, receipt } =
        await confirmInternal(value);

      return { projectId, environmentId, scope, digest, pack, receipt };
    },
  };
}
