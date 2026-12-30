import fs from "node:fs/promises";
import path from "node:path";
import matter from "gray-matter";
import { injectedSkillMetadataSchema } from "@omnyo/domain";
import {
  isBlockedSkillDirectory,
  REGISTRY_SKILL_PROVENANCE_FILE_NAME,
  resolveDataDirSkillsRootPath,
} from "@omnyo/config/skill-storage-paths";
import {
  extractFrontmatterAuthors,
  mergeSkillAuthors,
  readLicenseAuthors,
  readMarkdownHeader,
  readSkillInstalledAtMs,
} from "@omnyo/process-utils";
import type { ServerRuntimeConfig, ServerLogger } from "../../types.js";
import { getPluginSkillRootContributions } from "../plugins/plugin-agent-contributions.js";
import { generatedSkillsRootPath } from "../plugins/plugin-commands-skill.js";
import {
  mergeSkillCatalogEntries,
  type SkillMetadataSource,
} from "./injected-skills.js";

export class ServerCommandMetadata {
  private readonly roots = new Map<
    string,
    Map<string, { stamp: string; source: SkillMetadataSource | null }>
  >();
  private readonly pending = new Map<string, Promise<SkillMetadataSource[]>>();

  constructor(
    private readonly deps: {
      config: Pick<ServerRuntimeConfig, "dataDir" | "inheritedSkillsRootPaths">;
      logger: ServerLogger;
    },
  ) {}

  async dispose(): Promise<void> {
    await Promise.allSettled(this.pending.values());
    this.roots.clear();
  }

  async resolve(
    args: {
      projectSources: SkillMetadataSource[];
      sharedSources: SkillMetadataSource[];
    },
    serverSources?: Awaited<ReturnType<ServerCommandMetadata["serverSources"]>>,
  ) {
    return mergeSkillCatalogEntries(this.deps.logger, {
      ...args,
      ...(serverSources ?? (await this.serverSources())),
    });
  }

  async serverSources(unavailable?: () => void) {
    const config = this.deps.config;

    const readRoot = (
      root: string,
      options: { includeInstalledAt: boolean },
    ): Promise<SkillMetadataSource[]> => {
      const cacheKey = `${root}\0${options.includeInstalledAt ? "1" : "0"}`;
      const pending = this.pending.get(cacheKey);

      if (pending) return pending;

      const work = (async () => {
        const cached =
          this.roots.get(cacheKey) ??
          new Map<
            string,
            { stamp: string; source: SkillMetadataSource | null }
          >();

        const next = new Map<
          string,
          { stamp: string; source: SkillMetadataSource | null }
        >();

        let stat;

        try {
          stat = await fs.lstat(root);
        } catch (error) {
          if (
            typeof error === "object" &&
            error !== null &&
            "code" in error &&
            error.code === "ENOENT"
          )
            return [];
          throw error;
        }

        if (!stat.isDirectory()) return [];

        const entries = (await fs.readdir(root, { withFileTypes: true }))
          .filter((entry) => entry.isDirectory())
          .sort((a, b) => a.name.localeCompare(b.name));

        const results: SkillMetadataSource[] = [];

        for (let start = 0; start < entries.length; start += 8) {
          const batch = await Promise.all(
            entries
              .slice(start, start + 8)
              .map(async (entry): Promise<SkillMetadataSource | null> => {
                const candidate = path.join(root, entry.name);

                if (isBlockedSkillDirectory(candidate)) return null;
                const file = path.join(candidate, "SKILL.md");

                const [dirStat, fileStat, license] = await Promise.all([
                  fs.lstat(candidate).catch(() => null),
                  fs.lstat(file).catch((error: unknown) => {
                    if (
                      typeof error === "object" &&
                      error !== null &&
                      "code" in error &&
                      error.code === "ENOENT"
                    )
                      return null;
                    throw error;
                  }),
                  readLicenseAuthors(candidate),
                ]);

                if (!fileStat?.isFile()) return null;

                const dirBirthMs = dirStat?.birthtimeMs ?? 0;

                const stamp = `${dirBirthMs}:${fileStat.dev}:${fileStat.ino}:${fileStat.size}:${fileStat.mtimeMs}:${fileStat.ctimeMs}:${license.licenseStamp}:${options.includeInstalledAt ? "1" : "0"}`;
                const previous = cached.get(file);

                if (previous?.stamp === stamp) {
                  next.set(file, previous);

                  return previous.source !== null &&
                    (await this.validTree(candidate))
                    ? previous.source
                    : null;
                }

                const header = await readMarkdownHeader(file);
                let rawData: Record<string, unknown>;
                let data;

                try {
                  rawData = matter(header).data;
                  data = injectedSkillMetadataSchema.safeParse(rawData);
                } catch {
                  this.deps.logger.warn(
                    { candidatePath: candidate },
                    "Skipping invalid command metadata",
                  );

                  return null;
                }

                if (!data.success || data.data.name !== entry.name) return null;

                if (!(await this.validTree(candidate))) return null;

                const authors = mergeSkillAuthors(
                  extractFrontmatterAuthors(rawData),
                  license.authors,
                );

                const installedAt = options.includeInstalledAt
                  ? readSkillInstalledAtMs(dirStat ?? fileStat, fileStat)
                  : undefined;

                const source: SkillMetadataSource = {
                  kind: "metadata",
                  sourceType: "data-dir",
                  name: data.data.name,
                  description: data.data.description,
                  sourceRootPath: candidate,
                  ...(authors.length > 0 ? { authors } : {}),
                  ...(installedAt !== undefined ? { installedAt } : {}),
                };

                next.set(file, { stamp, source });

                return source;
              }),
          );

          results.push(...batch.filter((entry) => entry !== null));
        }

        this.roots.delete(cacheKey);
        this.roots.set(cacheKey, next);

        while (
          this.roots.size > 32 ||
          Buffer.byteLength(
            JSON.stringify([...this.roots.values()].map((files) => [...files])),
          ) >
            16 * 1024 * 1024
        ) {
          const oldest = this.roots.keys().next().value;

          if (oldest === undefined) break;
          this.roots.delete(oldest);
        }

        return results;
      })();

      this.pending.set(cacheKey, work);

      return work.finally(() => this.pending.delete(cacheKey));
    };

    const read = async (
      root: string,
      options: { includeInstalledAt: boolean },
    ) => {
      try {
        return await readRoot(root, options);
      } catch (error) {
        if (!unavailable) throw error;
        unavailable();

        return [];
      }
    };

    const generatedRoot = generatedSkillsRootPath(config.dataDir);

    const [
      dataDirSources,
      inheritedRootGroups,
      generatedRootSources,
      pluginSourceGroups,
    ] = await Promise.all([
      read(resolveDataDirSkillsRootPath(config.dataDir), {
        includeInstalledAt: true,
      }),
      Promise.all(
        config.inheritedSkillsRootPaths.map((rootPath) =>
          read(rootPath, { includeInstalledAt: true }),
        ),
      ),
      read(generatedRoot, { includeInstalledAt: false }),
      Promise.all(
        getPluginSkillRootContributions().map(
          async ({ pluginId, rootPath }) => ({
            pluginId,
            sources: await read(rootPath, { includeInstalledAt: false }),
          }),
        ),
      ),
    ]);

    const inheritedSourceGroups = [
      ...inheritedRootGroups,
      generatedRootSources,
    ];

    return { dataDirSources, inheritedSourceGroups, pluginSourceGroups };
  }

  private async validTree(root: string): Promise<boolean> {
    for (const entry of await fs.readdir(root, { withFileTypes: true })) {
      if (entry.name === REGISTRY_SKILL_PROVENANCE_FILE_NAME) return false;

      if (entry.isSymbolicLink() || (!entry.isDirectory() && !entry.isFile()))
        return false;

      if (
        entry.isDirectory() &&
        !(await this.validTree(path.join(root, entry.name)))
      )
        return false;
    }

    return true;
  }
}
