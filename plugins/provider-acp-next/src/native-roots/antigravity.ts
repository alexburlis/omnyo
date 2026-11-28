import path from "node:path";
import {
  experimental_resolveVendorPluginRoots,
  type ExperimentalVendorPlugin,
} from "@omnyo/plugin-sdk/host";
import { z } from "zod";
import type {
  AcpNativeRootsEnvironment,
  AcpNativeRootsResolver,
  AcpNativeRootsResolverArgs,
  AcpResolvedSkillRoot,
} from "./resolver.js";
import {
  childDirectoryPaths,
  configuredSkillRoot,
  isPathWithinDirectory,
  readJsonFile,
  resolveConfiguredHomeDirectory,
  resolveConfiguredPath,
  resolveProjectAncestorDirectories,
  skillsRoot,
  type ResolvedRootOrigin,
} from "./shared.js";

const GEMINI_DIR_NAME = ".gemini";

const CONFIG_DIR_NAME = "config";

const WORKSPACE_CUSTOMIZATION_DIRS = [
  ".agents",
  ".agent",
  GEMINI_DIR_NAME,
] as const;

const MAX_INHERIT_DEPTH = 10;

const antigravityConfigSchema = z
  .object({
    plugins: z
      .record(
        z.string(),
        z.object({ enabled: z.boolean().optional() }).passthrough(),
      )
      .optional(),
  })
  .passthrough();

type AntigravityConfig = z.infer<typeof antigravityConfigSchema>;

const antigravitySkillsJsonSchema = z
  .object({
    inherits: z
      .array(z.object({ path: z.string().min(1) }).passthrough())
      .optional(),
    entries: z
      .array(z.object({ path: z.string().min(1) }).passthrough())
      .optional(),
  })
  .passthrough();

const antigravityPluginManifestSchema = z
  .object({
    name: z.string().min(1).optional(),
    disabled: z.boolean().optional(),
    skills: z.union([z.string(), z.array(z.string())]).optional(),
  })
  .passthrough();

type AntigravityPluginManifest = z.infer<
  typeof antigravityPluginManifestSchema
>;

export function resolveAntigravityGeminiDir(
  homeDir: string,
  env: AcpNativeRootsEnvironment,
): string {
  return resolveConfiguredHomeDirectory(
    homeDir,
    env.GEMINI_CLI_HOME,
    GEMINI_DIR_NAME,
  );
}

export function resolveAntigravityConfigDir(
  homeDir: string,
  env: AcpNativeRootsEnvironment,
): string {
  return path.join(resolveAntigravityGeminiDir(homeDir, env), CONFIG_DIR_NAME);
}

async function readAntigravityPluginManifest(
  pluginRootPath: string,
): Promise<AntigravityPluginManifest | null> {
  for (const relativePath of [
    "plugin.json",
    path.join(".antigravity-plugin", "plugin.json"),
    path.join(".gemini-plugin", "plugin.json"),
    path.join(".claude-plugin", "plugin.json"),
  ]) {
    const manifest = await readJsonFile(
      path.join(pluginRootPath, relativePath),
      antigravityPluginManifestSchema,
    );

    if (manifest !== null) {
      return manifest;
    }
  }

  return null;
}

async function collectSkillsJsonRoots(args: {
  filePath: string;
  basePath: string;
  projectRootPath: string | null;
  defaultOrigin: ResolvedRootOrigin;
  env: AcpNativeRootsEnvironment;
  homeDir: string;
  visited: Set<string>;
  depth: number;
}): Promise<AcpResolvedSkillRoot[]> {
  if (args.depth > MAX_INHERIT_DEPTH) {
    return [];
  }

  const canonical = path.resolve(args.filePath);

  if (args.visited.has(canonical)) {
    return [];
  }

  args.visited.add(canonical);
  const config = await readJsonFile(canonical, antigravitySkillsJsonSchema);

  if (config === null) {
    return [];
  }

  const roots: AcpResolvedSkillRoot[] = [];

  for (const inherited of config.inherits ?? []) {
    const inheritedPath = resolveConfiguredPath({
      basePath: args.basePath,
      env: args.env,
      homeDir: args.homeDir,
      value: inherited.path,
    });

    roots.push(
      ...(await collectSkillsJsonRoots({
        ...args,
        filePath: inheritedPath,
        basePath: path.dirname(inheritedPath),
        depth: args.depth + 1,
      })),
    );
  }

  for (const entry of config.entries ?? []) {
    const skillPath = resolveConfiguredPath({
      basePath: args.basePath,
      env: args.env,
      homeDir: args.homeDir,
      value: entry.path,
    });

    const origin: ResolvedRootOrigin =
      args.projectRootPath !== null &&
      isPathWithinDirectory(args.projectRootPath, skillPath)
        ? "project"
        : args.defaultOrigin;

    roots.push(configuredSkillRoot({ origin, recursive: false, skillPath }));
  }

  return roots;
}

async function resolveAntigravityConfiguredSkillRoots(
  args: AcpNativeRootsResolverArgs,
  configDir: string,
  ancestorDirs: readonly string[],
  projectRootPath: string | null,
): Promise<AcpResolvedSkillRoot[]> {
  const visited = new Set<string>();
  const roots: AcpResolvedSkillRoot[] = [];

  roots.push(
    ...(await collectSkillsJsonRoots({
      filePath: path.join(configDir, "skills.json"),
      basePath: configDir,
      projectRootPath,
      defaultOrigin: "user",
      env: args.env,
      homeDir: args.homeDir,
      visited,
      depth: 0,
    })),
  );

  for (const directoryPath of ancestorDirs) {
    for (const customizationDir of [".agents", ".agent"] as const) {
      roots.push(
        ...(await collectSkillsJsonRoots({
          filePath: path.join(directoryPath, customizationDir, "skills.json"),
          basePath: directoryPath,
          projectRootPath,
          defaultOrigin: "project",
          env: args.env,
          homeDir: args.homeDir,
          visited,
          depth: 0,
        })),
      );
    }
  }

  return roots;
}

async function resolveAntigravityPluginSkillRoots(
  configDir: string,
  ancestorDirs: readonly string[],
  config: AntigravityConfig | null,
): Promise<AcpResolvedSkillRoot[]> {
  const candidates: { origin: ResolvedRootOrigin; pluginRootPath: string }[] =
    [];

  for (const directoryPath of ancestorDirs) {
    for (const customizationDir of WORKSPACE_CUSTOMIZATION_DIRS) {
      for (const pluginRootPath of await childDirectoryPaths(
        path.join(directoryPath, customizationDir, "plugins"),
      )) {
        candidates.push({ origin: "project", pluginRootPath });
      }
    }
  }

  for (const pluginRootPath of await childDirectoryPaths(
    path.join(configDir, "plugins"),
  )) {
    candidates.push({ origin: "user", pluginRootPath });
  }

  const plugins: ExperimentalVendorPlugin[] = [];
  const seen = new Set<string>();

  for (const candidate of candidates) {
    const key = path.resolve(candidate.pluginRootPath);

    if (seen.has(key)) {
      continue;
    }

    seen.add(key);

    const manifest = await readAntigravityPluginManifest(
      candidate.pluginRootPath,
    );

    if (manifest === null) {
      continue;
    }

    const dirName = path.basename(candidate.pluginRootPath);
    const configuredEnabled = config?.plugins?.[dirName]?.enabled;

    const enabled =
      configuredEnabled !== undefined
        ? configuredEnabled
        : manifest.disabled !== true;

    if (!enabled) {
      continue;
    }

    plugins.push({
      rootPath: candidate.pluginRootPath,
      name: manifest.name ?? dirName,
      origin: candidate.origin,
      ...(manifest.skills === undefined ? {} : { skills: manifest.skills }),
    });
  }

  const roots = await experimental_resolveVendorPluginRoots({
    plugins,
    layout: "claude",
  });

  return roots.skills;
}

export const resolveAntigravityNativeRoots: AcpNativeRootsResolver = async (
  args,
) => {
  const geminiDir = resolveAntigravityGeminiDir(args.homeDir, args.env);
  const configDir = path.join(geminiDir, CONFIG_DIR_NAME);
  const movedGeminiHome = Boolean(args.env.GEMINI_CLI_HOME?.trim());

  const config = await readJsonFile(
    path.join(configDir, "config.json"),
    antigravityConfigSchema,
  );

  const projectContext =
    args.cwd === null
      ? { directories: [] as string[], projectRootPath: null }
      : await resolveProjectAncestorDirectories(args.cwd);

  return {
    skills: [
      skillsRoot({
        origin: "user",
        path: path.join(configDir, "skills"),
        recursive: false,
      }),
      ...(movedGeminiHome
        ? [
            skillsRoot({
              origin: "user",
              path: path.join(geminiDir, "skills"),
              recursive: false,
            }),
          ]
        : []),
      ...(await resolveAntigravityConfiguredSkillRoots(
        args,
        configDir,
        projectContext.directories,
        projectContext.projectRootPath,
      )),
      ...(await resolveAntigravityPluginSkillRoots(
        configDir,
        projectContext.directories,
        config,
      )),
    ],
  };
};
