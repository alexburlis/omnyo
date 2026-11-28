import path from "node:path";
import { existsSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  defineRpcContract,
  type ExperimentalPluginRpcHandlerContext,
  type PluginApi,
} from "@omnyo/plugin-sdk";
import { z } from "zod";

const MAX_EDITABLE_BYTES = 8 * 1024 * 1024;

const MAX_TREE_ENTRIES = 10_000;

const ASSET_LEASE_TTL_MS = 60 * 60 * 1000;

const ASSET_LEASE_REFRESH_MARGIN_MS = 5 * 60 * 1000;

const sourceSchema = z
  .object({
    kind: z.enum(["workspace", "host", "thread-storage"]),
    threadId: z.string().nullable(),
    environmentId: z.string().nullable(),
    projectId: z.string().nullable(),
    experimental_hostId: z.string().optional(),
  })
  .strict();

const fileSchema = z
  .object({ path: z.string().min(1), source: sourceSchema })
  .strict();

export const rpcContract = defineRpcContract({
  assets: {
    input: z.null(),
    output: z.object({ baseUrl: z.string(), expiresAtMs: z.number() }),
  },
  read: {
    input: fileSchema,
    output: z.discriminatedUnion("kind", [
      z.object({
        kind: z.literal("text"),
        content: z.string(),
        sha256: z.string(),
        absolutePath: z.string(),
        relativePath: z.string(),
      }),
      z.object({ kind: z.literal("unsupported"), reason: z.string() }),
    ]),
  },
  tree: {
    input: z.object({ source: sourceSchema }).strict(),
    output: z.object({
      root: z.string(),
      entries: z.array(
        z.object({
          path: z.string(),
          kind: z.enum(["file", "directory"]),
        }),
      ),
      truncated: z.boolean(),
    }),
  },
  write: {
    input: fileSchema.extend({
      content: z.string(),
      expectedSha256: z.string().nullable(),
    }),
    output: z.discriminatedUnion("outcome", [
      z.object({ outcome: z.literal("written"), sha256: z.string() }),
      z.object({
        outcome: z.literal("conflict"),
        currentSha256: z.string().nullable(),
      }),
    ]),
  },
});

function hostPathApi(hostPath: string): path.PlatformPath {
  return /^(?:[A-Za-z]:[\\/]|\\\\)/.test(hostPath) ? path.win32 : path.posix;
}

function requireClient(context: ExperimentalPluginRpcHandlerContext): void {
  if (context.experimental_caller.kind !== "client") {
    throw new Error("Monaco editor caller is not authorized");
  }
}

function hasTraversalSegment(rawPath: string): boolean {
  return rawPath.split(/[\\/]/u).some((segment) => segment === "..");
}

function assertContainedPath(
  pathApi: path.PlatformPath,
  rootPath: string,
  targetPath: string,
): void {
  const relative = pathApi.relative(rootPath, targetPath);

  if (
    relative === "" ||
    relative === ".." ||
    relative.startsWith(`..${pathApi.sep}`) ||
    pathApi.isAbsolute(relative)
  ) {
    throw new Error("Host file path must stay within the environment root");
  }
}

function isBundleStale(moduleDir: string, bundleDir: string): boolean {
  const builtAtMs = statSync(path.join(bundleDir, "editor.js")).mtimeMs;
  const entryDir = path.join(moduleDir, "monaco-bundle");

  if (!existsSync(entryDir)) return false;

  const inputs = [
    path.join(moduleDir, "scripts", "stage-assets.mjs"),
    ...readdirSync(entryDir).map((name) => path.join(entryDir, name)),
    path.join(moduleDir, "package.json"),
  ];

  return inputs.some(
    (input) => existsSync(input) && statSync(input).mtimeMs > builtAtMs,
  );
}

async function ensureMonacoBundleDir(
  log: (message: string) => void,
): Promise<string> {
  const moduleDir = path.dirname(fileURLToPath(import.meta.url));

  const candidates = [
    path.join(moduleDir, "monaco"),
    path.join(moduleDir, "dist", "monaco"),
  ];

  const built = candidates.find((candidate) =>
    existsSync(path.join(candidate, "editor.js")),
  );

  if (built !== undefined && !isBundleStale(moduleDir, built)) return built;

  log(
    built === undefined
      ? "Monaco bundle missing; building it (first run in a source checkout)"
      : "Monaco bundle is older than its sources; rebuilding it",
  );
  const script = new URL("./scripts/stage-assets.mjs", import.meta.url).href;
  await import(script);

  const staged = candidates.find((candidate) =>
    existsSync(path.join(candidate, "editor.js")),
  );

  if (staged === undefined) {
    throw new Error(
      "could not build the Monaco bundle; run `pnpm --filter omnyo-plugin-monaco-editor build:monaco`",
    );
  }

  return staged;
}

export default async function plugin(api: PluginApi) {
  let assetLease: { baseUrl: string; expiresAtMs: number } | null = null;

  async function assets() {
    const now = Date.now();

    if (
      assetLease === null ||
      assetLease.expiresAtMs - now < ASSET_LEASE_REFRESH_MARGIN_MS
    ) {
      const bundleDir = await ensureMonacoBundleDir((message) =>
        api.log.info(message),
      );

      assetLease = await api.sdk.files.createPreview({
        rootPath: bundleDir,
        ttlMs: ASSET_LEASE_TTL_MS,
      });
    }

    return assetLease;
  }

  async function resolveRoot(
    source: z.infer<typeof sourceSchema>,
  ): Promise<{ rootPath: string; hostId?: string }> {
    if (source.kind === "thread-storage") {
      if (source.threadId === null) {
        throw new Error("This thread-storage file has no thread");
      }

      const { hostId, storageRootPath } = await api.sdk.threads.storageLocation(
        {
          threadId: source.threadId,
        },
      );

      return { rootPath: storageRootPath, hostId };
    }

    if (source.environmentId === null && source.kind === "workspace") {
      if (source.projectId === null) {
        throw new Error("This file has no environment or project");
      }

      const project = await api.sdk.projects.get({
        projectId: source.projectId,
      });

      const sources = project.sources;

      const checkout =
        source.experimental_hostId === undefined
          ? (sources.find((entry) => entry.isDefault) ?? sources[0])
          : sources.find(
              (entry) => entry.hostId === source.experimental_hostId,
            );

      if (checkout === undefined) {
        throw new Error("This project has no matching source checkout");
      }

      return { rootPath: checkout.path, hostId: checkout.hostId };
    }

    if (source.environmentId === null) {
      throw new Error("This file has no environment to resolve it against");
    }

    const environment = await api.sdk.environments.get({
      environmentId: source.environmentId,
    });

    if (!environment.path) {
      throw new Error("This environment has no workspace path");
    }

    return {
      rootPath: environment.path,
      ...(environment.hostId ? { hostId: environment.hostId } : {}),
    };
  }

  async function resolveTarget(
    source: z.infer<typeof sourceSchema>,
    filePath: string,
  ): Promise<{ path: string; rootPath: string; hostId?: string }> {
    if (filePath.includes("\0")) {
      throw new Error("Invalid file path");
    }

    const root = await resolveRoot(source);
    const pathApi = hostPathApi(root.rootPath);

    if (source.kind === "host") {
      if (!pathApi.isAbsolute(filePath) || hasTraversalSegment(filePath)) {
        throw new Error("Host file path must be a canonical absolute path");
      }

      const normalizedRoot = pathApi.resolve(root.rootPath);
      const normalizedTarget = pathApi.resolve(filePath);
      assertContainedPath(pathApi, normalizedRoot, normalizedTarget);

      return {
        path: normalizedTarget,
        rootPath: normalizedRoot,
        ...(root.hostId !== undefined ? { hostId: root.hostId } : {}),
      };
    }

    return {
      path: pathApi.join(root.rootPath, filePath),
      rootPath: root.rootPath,
      ...(root.hostId !== undefined ? { hostId: root.hostId } : {}),
    };
  }

  function relativeTo(root: string, target: string): string {
    const api = hostPathApi(root);

    return api.relative(root, target) || api.basename(target);
  }

  api.rpc.register(rpcContract, {
    assets: (_input, context) => {
      requireClient(context);

      return assets();
    },

    async read({ path: filePath, source }, context) {
      requireClient(context);
      const target = await resolveTarget(source, filePath);
      const file = await api.sdk.files.read(target);

      if (file.contentEncoding !== "utf8") {
        return {
          kind: "unsupported" as const,
          reason: "This file is not text",
        };
      }

      if (file.sizeBytes > MAX_EDITABLE_BYTES) {
        return {
          kind: "unsupported" as const,
          reason: `This file is too large to edit (${Math.round(file.sizeBytes / 1024 / 1024)} MB)`,
        };
      }

      return {
        kind: "text" as const,
        content: file.content,
        sha256: file.sha256,
        absolutePath: target.path,
        relativePath: relativeTo(target.rootPath, target.path),
      };
    },

    async tree({ source }, context) {
      requireClient(context);
      const root = await resolveRoot(source);

      const result = await api.sdk.files.listPaths({
        path: root.rootPath,
        includeFiles: true,
        includeDirectories: true,
        includeHidden: true,
        limit: MAX_TREE_ENTRIES,
        ...(root.hostId !== undefined ? { hostId: root.hostId } : {}),
      });

      return {
        root: root.rootPath,
        entries: result.paths.map((entry) => ({
          path: entry.path,
          kind: entry.kind,
        })),
        truncated: result.truncated,
      };
    },

    async write({ path: filePath, source, content, expectedSha256 }, context) {
      requireClient(context);

      if (source.kind === "host" && expectedSha256 === null) {
        throw new Error("Host file writes require expectedSha256");
      }

      const target = await resolveTarget(source, filePath);

      const result = await api.sdk.files.write({
        ...target,
        content,
        contentEncoding: "utf8",
        expectedSha256,
      });

      return result.outcome === "written"
        ? { outcome: "written" as const, sha256: result.sha256 }
        : { outcome: "conflict" as const, currentSha256: result.currentSha256 };
    },
  });
}
