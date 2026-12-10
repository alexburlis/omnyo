const path = require("node:path");

const fs = require("node:fs");

const { getDefaultConfig } = require("expo/metro-config");

const { withNativewind } = require("nativewind/metro");

const projectRoot = __dirname;

const workspaceRoot = path.resolve(projectRoot, "../..");

const config = getDefaultConfig(projectRoot);

config.watchFolders = [workspaceRoot];

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

const blockedWorkspacePattern = new RegExp(
  `^${escapeRegExp(workspaceRoot)}[\\\\/](?:apps[\\\\/](?:app|desktop|server|website|demo|cli)|packages[\\\\/](?:omnyo-app|plugin-sdk|plugin-build|server-archive|host-daemon)|standalone-plugins|plugins|\\.git|coverage)(?:[\\\\/]|$)`,
);

const existingBlockList = Array.isArray(config.resolver.blockList)
  ? config.resolver.blockList
  : config.resolver.blockList
    ? [config.resolver.blockList]
    : [];

config.resolver.blockList = [...existingBlockList, blockedWorkspacePattern];

const metroCacheDir = process.env.OMNYO_METRO_CACHE_DIR?.trim();

if (metroCacheDir) {
  fs.mkdirSync(metroCacheDir, { recursive: true });
  const { createRequire } = require("node:module");
  const metroRequire = createRequire(require.resolve("expo/metro-config"));
  const { FileStore } = metroRequire("metro-cache");
  config.cacheStores = [new FileStore({ root: metroCacheDir })];
}

config.resolver.nodeModulesPaths = [
  path.resolve(projectRoot, "node_modules"),
  path.resolve(workspaceRoot, "node_modules"),
];

config.resolver.unstable_enablePackageExports = true;

const WORKSPACE_SCOPES = ["@omnyo/"];

const TS_EXTENSIONS = [".ts", ".tsx"];

const workspaceSourceRoots = ["packages", "apps", "plugins"].map((dir) =>
  path.join(workspaceRoot, dir),
);

function isWorkspaceSource(filePath) {
  return workspaceSourceRoots.some(
    (root) =>
      filePath.startsWith(root + path.sep) &&
      !filePath.includes(`${path.sep}node_modules${path.sep}`),
  );
}

const fileWithTsExtensionCache = new Map();

function fileWithTsExtension(base) {
  if (fileWithTsExtensionCache.has(base)) {
    return fileWithTsExtensionCache.get(base);
  }

  let resolved = null;

  for (const ext of TS_EXTENSIONS) {
    if (fs.existsSync(base + ext)) {
      resolved = base + ext;
      break;
    }
  }

  if (!resolved) {
    for (const ext of TS_EXTENSIONS) {
      const indexPath = path.join(base, `index${ext}`);

      if (fs.existsSync(indexPath)) {
        resolved = indexPath;
        break;
      }
    }
  }

  fileWithTsExtensionCache.set(base, resolved);

  return resolved;
}

function splitScopedSpecifier(moduleName) {
  const parts = moduleName.split("/");
  const packageName = parts.slice(0, 2).join("/");
  const subpath = parts.length > 2 ? "./" + parts.slice(2).join("/") : ".";

  return { packageName, subpath };
}

const workspacePackageDirCache = new Map();

function findWorkspacePackageDir(packageName) {
  if (workspacePackageDirCache.has(packageName)) {
    return workspacePackageDirCache.get(packageName);
  }

  let found = null;

  for (const nodeModules of config.resolver.nodeModulesPaths) {
    const candidate = path.join(nodeModules, packageName);

    if (fs.existsSync(path.join(candidate, "package.json"))) {
      found = fs.realpathSync(candidate);
      break;
    }
  }

  workspacePackageDirCache.set(packageName, found);

  return found;
}

const workspacePackageJsonCache = new Map();

const workspaceSourceCache = new Map();

function readWorkspacePackageJson(packageDir) {
  if (workspacePackageJsonCache.has(packageDir)) {
    return workspacePackageJsonCache.get(packageDir);
  }

  const parsed = JSON.parse(
    fs.readFileSync(path.join(packageDir, "package.json"), "utf8"),
  );

  workspacePackageJsonCache.set(packageDir, parsed);

  return parsed;
}

function resolveWorkspaceSource(moduleName) {
  if (workspaceSourceCache.has(moduleName)) {
    return workspaceSourceCache.get(moduleName);
  }

  const { packageName, subpath } = splitScopedSpecifier(moduleName);
  const packageDir = findWorkspacePackageDir(packageName);

  if (!packageDir || !isWorkspaceSource(packageDir + path.sep)) {
    workspaceSourceCache.set(moduleName, null);

    return null;
  }

  const packageJson = readWorkspacePackageJson(packageDir);

  const entry = packageJson.exports?.[subpath];

  if (!entry) {
    workspaceSourceCache.set(moduleName, null);

    return null;
  }

  const source =
    typeof entry === "string" ? entry : (entry.source ?? entry.default);

  const resolved =
    typeof source === "string" ? path.resolve(packageDir, source) : null;

  workspaceSourceCache.set(moduleName, resolved);

  return resolved;
}

const defaultResolveRequest = config.resolver.resolveRequest;

config.resolver.resolveRequest = (context, moduleName, platform) => {
  const resolve = defaultResolveRequest ?? context.resolveRequest;

  if (WORKSPACE_SCOPES.some((scope) => moduleName.startsWith(scope))) {
    const filePath = resolveWorkspaceSource(moduleName);

    if (filePath && fs.existsSync(filePath)) {
      return { type: "sourceFile", filePath };
    }
  }

  if (
    moduleName.startsWith(".") &&
    moduleName.endsWith(".js") &&
    isWorkspaceSource(context.originModulePath)
  ) {
    const base = path.resolve(
      path.dirname(context.originModulePath),
      moduleName.slice(0, -3),
    );

    const filePath = fileWithTsExtension(base);

    if (filePath) return { type: "sourceFile", filePath };
  }

  return resolve(context, moduleName, platform);
};

module.exports = withNativewind(config, { inlineRem: 16 });
