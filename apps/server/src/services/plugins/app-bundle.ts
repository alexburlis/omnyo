import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import semver from "semver";
import {
  importLegacyOwnedPluginIdV1,
  PLUGIN_SDK_MAJOR,
  PLUGIN_SDK_PACKAGE_NAME,
  PLUGIN_RUNTIME_ABI,
} from "@omnyo/domain";
import type {
  PluginDeferredSurface,
  PluginStartupHint,
} from "@omnyo/server-contract";
import {
  assertValidPluginCompactIconSvg,
  assertValidPluginIconSvg,
} from "@omnyo/plugin-build";

interface PluginArtifactMeta {
  sdkMajor: number;
  sdkVersion: string;
  artifactFormatVersion?: 1 | 2;
  sdkPackage?: string;
  runtimeAbi?: number;
  pluginId?: string;
  pluginVersion?: string;
  builtWith?: {
    coreVersion: string;
    pluginSdkVersion: string;
  };
}

interface PluginArtifactMetaParseResult {
  meta: PluginArtifactMeta | null;
  error: string | null;
}

interface PluginAppBundleInfo {
  jsUrl: string;
  cssUrl: string | null;
  jsBytes: number;
  hash: string;
  sdkMajor: number;
  sdkVersion: string;
  compatible: boolean;
  deferredSurfaces?: PluginDeferredSurface[];
  startupHints?: PluginStartupHint[];
}

const STARTUP_HINT_BY_SLOT: Readonly<Record<string, PluginStartupHint>> = {
  experimental_threadList: "thread-list",
  experimental_projectSidebarItems: "sidebar-items",
  experimental_sidebarEntry: "sidebar-items",
  experimental_sidebarFooterCard: "sidebar-items",
};

const DEFERRED_SURFACE_BY_SLOT: Readonly<
  Record<string, PluginDeferredSurface>
> = {
  settingsSection: "settings",
  fileOpener: "file-opener",
  experimental_browserToolbarAction: "browser",
  experimental_environmentProviderInputs: "environment-inputs",
  experimental_machineProviderInputs: "environment-inputs",
};

const KNOWN_EAGER_SLOT_NAMES: ReadonlySet<string> = new Set([
  "experimental_projectSidebarItems",
  "homepageSection",
  "experimental_appOverlay",
  "experimental_sidebarFooterCard",
  "experimental_titleBarCenter",
  "experimental_sidebarEntry",
  "navPanel",
  "threadPanelAction",
  "experimental_newThreadPanelAction",
  "pendingInteraction",
  "sidebarFooterAction",
  "experimental_threadList",
  "experimental_threadHeaderAction",
  "experimental_threadInfoSection",
  "experimental_needsYouSource",
  "experimental_threadCompanion",
  "experimental_threadView",
  "experimental_threadAction",
  "experimental_sourceCodeRenderer",
  "experimental_diffRenderer",
  "messageDirective",
  "experimental_codeFenceRenderer",
  "messageAction",
  "commandPaletteAction",
  "experimental_providerIcon",
  "experimental_timelineRenderer",
  "threadHeader",
]);

const ARRAY_OR_OBJECT_PROTO_METHODS: ReadonlySet<string> = new Set([
  "at",
  "slice",
  "push",
  "pop",
  "shift",
  "unshift",
  "splice",
  "concat",
  "flat",
  "flatMap",
  "map",
  "filter",
  "find",
  "findIndex",
  "some",
  "every",
  "includes",
  "indexOf",
  "forEach",
  "reduce",
  "reduceRight",
  "sort",
  "reverse",
  "join",
  "keys",
  "values",
  "entries",
]);

export function detectDeferredSurfaces(
  code: string,
): PluginDeferredSurface[] | undefined {
  if (
    /\.contentScripts\.register\s*\(/u.test(code) ||
    /\.slots(?:\?\.)?\s*\[/u.test(code) ||
    /\.commands\.(?:register|experimental_registerPaletteProvider)\s*\(/u.test(
      code,
    ) ||
    /\.composer\.(?:customize|experimental_registerCommand)\s*\(/u.test(code) ||
    /\.icons\.register\s*\(/u.test(code) ||
    /\.providers\.(?:registerAgent|registerEnvironment|registerMachine)\s*\(/u.test(
      code,
    )
  ) {
    return undefined;
  }

  const slotPattern = /\.slots(?:\?\.)?\.([A-Za-z0-9_]+)\s*(?:\?\.)?\(/gu;
  const surfaces = new Set<PluginDeferredSurface>();
  let matchedPluginSlotCount = 0;

  for (const match of code.matchAll(slotPattern)) {
    const slotName = match[1];

    if (slotName === undefined) continue;

    if (ARRAY_OR_OBJECT_PROTO_METHODS.has(slotName)) continue;
    matchedPluginSlotCount += 1;

    if (KNOWN_EAGER_SLOT_NAMES.has(slotName)) {
      return undefined;
    }

    const surface = DEFERRED_SURFACE_BY_SLOT[slotName];

    if (surface === undefined) {
      return undefined;
    }

    surfaces.add(surface);
  }

  if (matchedPluginSlotCount === 0 || surfaces.size === 0) {
    return undefined;
  }

  return [...surfaces].sort();
}

export function detectStartupHints(
  code: string,
): PluginStartupHint[] | undefined {
  const hints = new Set<PluginStartupHint>();

  for (const pattern of [
    /\.slots(?:\?\.)?\.([A-Za-z0-9_]+)\s*(?:\?\.)?\(/gu,
    /\.slots(?:\?\.)?\[\s*["']([A-Za-z0-9_]+)["']\s*\]\s*(?:\?\.)?\(/gu,
  ]) {
    for (const match of code.matchAll(pattern)) {
      const slotName = match[1];

      if (slotName === undefined || ARRAY_OR_OBJECT_PROTO_METHODS.has(slotName))
        continue;

      const hint = STARTUP_HINT_BY_SLOT[slotName];

      if (hint !== undefined) hints.add(hint);
    }
  }

  return hints.size === 0 ? undefined : [...hints].sort();
}

interface PluginAppState {
  hasApp: boolean;
  bundle: PluginAppBundleInfo | null;
}

interface PluginAppAssets {
  jsPath: string;
  cssPath: string | null;
  hash: string;
}

export interface PluginAppBundleSnapshot {
  state: PluginAppState;
  assets: PluginAppAssets | null;
}

const BRANDING_ASSET_CONTENT_TYPES: Record<string, string> = {
  svg: "image/svg+xml",
  png: "image/png",
  webp: "image/webp",
};

export type PluginBrandingAssetVariant = "icon" | "logo" | "logo-dark";

export interface PluginBrandingAssetSnapshot {
  url: string;
  bytes: Uint8Array;
  contentType: string;
  hash: string;
}

export interface PluginBrandingAssetSet {
  compactIcon: PluginBrandingAssetSnapshot | null;
  logo: PluginBrandingAssetSnapshot | null;
  logoDark: PluginBrandingAssetSnapshot | null;
  icons: ReadonlyMap<string, PluginBrandingAssetSnapshot>;
}

export function brandingAssetHash(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex").slice(0, 16);
}

async function loadPluginBrandingAsset(
  pluginId: string,
  manifestPath: string | undefined,
  variant: PluginBrandingAssetVariant,
): Promise<PluginBrandingAssetSnapshot | null> {
  if (manifestPath === undefined) return null;
  const bytes = await readFile(manifestPath);

  if (variant === "icon") {
    assertValidPluginCompactIconSvg(bytes);
  }

  const extension = manifestPath
    .slice(manifestPath.lastIndexOf(".") + 1)
    .toLowerCase();

  const contentType = BRANDING_ASSET_CONTENT_TYPES[extension];

  if (contentType === undefined) return null;
  const hash = brandingAssetHash(bytes);

  return {
    url: `/api/v1/plugins/${encodeURIComponent(pluginId)}/assets/${variant}?h=${hash}`,
    bytes,
    contentType,
    hash,
  };
}

async function loadPluginIconAsset(
  pluginId: string,
  name: string,
  path: string,
): Promise<PluginBrandingAssetSnapshot> {
  const bytes = await readFile(path);
  assertValidPluginIconSvg(
    bytes,
    `omnyo.branding.experimental_icons["${name}"]`,
  );
  const hash = brandingAssetHash(bytes);

  return {
    url: `/api/v1/plugins/${encodeURIComponent(pluginId)}/assets/icons/${encodeURIComponent(name)}.svg?h=${hash}`,
    bytes,
    contentType: "image/svg+xml",
    hash,
  };
}

export async function loadPluginBrandingAssets(
  pluginId: string,
  manifest: {
    branding: {
      compactIconPath?: string;
      logo?: { lightPath: string; darkPath?: string };
      icons: ReadonlyMap<string, string>;
    };
  },
): Promise<PluginBrandingAssetSet> {
  const icons = new Map<string, PluginBrandingAssetSnapshot>();

  for (const [name, path] of manifest.branding.icons) {
    icons.set(name, await loadPluginIconAsset(pluginId, name, path));
  }

  return {
    compactIcon: await loadPluginBrandingAsset(
      pluginId,
      manifest.branding.compactIconPath,
      "icon",
    ),
    logo: await loadPluginBrandingAsset(
      pluginId,
      manifest.branding.logo?.lightPath,
      "logo",
    ),
    logoDark: await loadPluginBrandingAsset(
      pluginId,
      manifest.branding.logo?.darkPath,
      "logo-dark",
    ),
    icons,
  };
}

function importLegacyArtifactCoreVersionV1(
  builtWith: Record<string, unknown>,
): string | null {
  const legacy = builtWith.bbVersion;
  const canonical = builtWith.coreVersion;

  if (
    typeof legacy !== "string" ||
    (canonical !== undefined && typeof canonical !== "string")
  )
    return null;

  if (canonical !== undefined && canonical !== legacy) return null;

  return legacy;
}

function parsePluginArtifactMeta(raw: string): PluginArtifactMetaParseResult {
  let json: unknown;

  try {
    json = JSON.parse(raw);
  } catch {
    return { meta: null, error: "metadata is not valid JSON" };
  }

  if (typeof json !== "object" || json === null || Array.isArray(json)) {
    return { meta: null, error: "metadata must be a JSON object" };
  }

  const meta = Object.fromEntries(Object.entries(json));

  if (
    typeof meta.sdkMajor !== "number" ||
    !Number.isSafeInteger(meta.sdkMajor) ||
    meta.sdkMajor < 0 ||
    typeof meta.sdkVersion !== "string" ||
    semver.valid(meta.sdkVersion) === null ||
    semver.major(meta.sdkVersion) !== meta.sdkMajor
  ) {
    return {
      meta: null,
      error:
        "sdkMajor must be a non-negative integer and must match the valid semver sdkVersion",
    };
  }

  if (
    (meta.sdkPackage !== undefined && typeof meta.sdkPackage !== "string") ||
    (meta.runtimeAbi !== undefined &&
      (typeof meta.runtimeAbi !== "number" ||
        !Number.isSafeInteger(meta.runtimeAbi)))
  )
    return {
      meta: null,
      error: "sdkPackage must be a string and runtimeAbi must be an integer",
    };

  const authoritativeKeys = [
    "sdkPackage",
    "runtimeAbi",
    "artifactFormatVersion",
    "pluginId",
    "pluginVersion",
    "builtWith",
  ];

  const hasAuthoritativeField = authoritativeKeys.some((key) => key in meta);

  if (!hasAuthoritativeField) {
    return {
      meta: { sdkMajor: meta.sdkMajor, sdkVersion: meta.sdkVersion },
      error: null,
    };
  }

  if (meta.artifactFormatVersion !== 1 && meta.artifactFormatVersion !== 2) {
    return {
      meta: null,
      error: `unknown artifactFormatVersion ${JSON.stringify(meta.artifactFormatVersion)}; supported values are 1 and 2`,
    };
  }

  if (typeof meta.pluginId !== "string" || meta.pluginId.length === 0) {
    return { meta: null, error: "pluginId must be a non-empty string" };
  }

  if (
    typeof meta.pluginVersion !== "string" ||
    meta.pluginVersion.length === 0
  ) {
    return { meta: null, error: "pluginVersion must be a non-empty string" };
  }

  if (
    typeof meta.builtWith !== "object" ||
    meta.builtWith === null ||
    Array.isArray(meta.builtWith)
  ) {
    return { meta: null, error: "builtWith must be an object" };
  }

  const builtWith = Object.fromEntries(Object.entries(meta.builtWith));

  const coreVersion =
    meta.artifactFormatVersion === 1
      ? importLegacyArtifactCoreVersionV1(builtWith)
      : typeof builtWith.coreVersion === "string" && !("bbVersion" in builtWith)
        ? builtWith.coreVersion
        : null;

  if (
    coreVersion === null ||
    coreVersion.length === 0 ||
    typeof builtWith.pluginSdkVersion !== "string" ||
    semver.valid(builtWith.pluginSdkVersion) === null
  ) {
    return {
      meta: null,
      error:
        "builtWith.coreVersion must be non-empty and builtWith.pluginSdkVersion must be a valid semver",
    };
  }

  if (builtWith.pluginSdkVersion !== meta.sdkVersion) {
    return {
      meta: null,
      error: `builtWith.pluginSdkVersion ${builtWith.pluginSdkVersion} does not match sdkVersion ${meta.sdkVersion}`,
    };
  }

  return {
    meta: {
      sdkMajor: meta.sdkMajor,
      sdkVersion: meta.sdkVersion,
      artifactFormatVersion: meta.artifactFormatVersion,
      ...(typeof meta.sdkPackage === "string"
        ? { sdkPackage: meta.sdkPackage }
        : {}),
      ...(typeof meta.runtimeAbi === "number"
        ? { runtimeAbi: meta.runtimeAbi }
        : {}),
      pluginId: meta.pluginId,
      pluginVersion: meta.pluginVersion,
      builtWith: {
        coreVersion,
        pluginSdkVersion: builtWith.pluginSdkVersion,
      },
    },
    error: null,
  };
}

export function parsePluginAppBundleMeta(
  raw: string,
): PluginArtifactMeta | null {
  return parsePluginArtifactMeta(raw).meta;
}

export function isPluginArtifactRuntimeCompatible(
  meta: PluginArtifactMeta | null,
): boolean {
  return (
    meta !== null &&
    meta.sdkMajor === PLUGIN_SDK_MAJOR &&
    meta.artifactFormatVersion === 2 &&
    meta.sdkPackage === PLUGIN_SDK_PACKAGE_NAME &&
    meta.runtimeAbi === PLUGIN_RUNTIME_ABI
  );
}

export function validatePluginArtifactMeta(args: {
  artifact: "server" | "app" | "host";
  raw: string;
  pluginId: string;
  pluginVersion: string;
}): string | null {
  const parsed = parsePluginArtifactMeta(args.raw);

  if (parsed.meta === null) {
    return `${args.artifact} artifact for plugin "${args.pluginId}" has invalid metadata: ${parsed.error ?? "unknown error"}`;
  }

  const meta = parsed.meta;

  if (meta.sdkMajor !== PLUGIN_SDK_MAJOR) {
    return `${args.artifact} artifact for plugin "${args.pluginId}" was built for SDK major ${meta.sdkMajor}, running SDK major is ${PLUGIN_SDK_MAJOR}; rebuild the ${args.artifact} artifact with this Omnyo version`;
  }

  const runtimeProblem = `${args.artifact} artifact for plugin "${args.pluginId}" does not match the Omnyo plugin runtime ABI ${PLUGIN_RUNTIME_ABI}; rebuild the ${args.artifact} artifact with ${PLUGIN_SDK_PACKAGE_NAME}`;

  if (meta.artifactFormatVersion === undefined) return runtimeProblem;

  const artifactPluginId =
    meta.artifactFormatVersion === 1 && meta.pluginId !== undefined
      ? importLegacyOwnedPluginIdV1(meta.pluginId)
      : meta.pluginId;

  if (artifactPluginId !== args.pluginId) {
    return `${args.artifact} artifact pluginId "${meta.pluginId}" does not match manifest pluginId "${args.pluginId}"`;
  }

  if (meta.pluginVersion !== args.pluginVersion) {
    return `${args.artifact} artifact pluginVersion "${meta.pluginVersion}" does not match manifest version "${args.pluginVersion}"`;
  }

  return isPluginArtifactRuntimeCompatible(meta) ? null : runtimeProblem;
}

export async function readPluginAppBundleMeta(
  rootDir: string,
): Promise<PluginArtifactMeta | null> {
  let raw: string;

  try {
    raw = await readFile(join(rootDir, "dist", "app.meta.json"), "utf8");
  } catch {
    return null;
  }

  return parsePluginAppBundleMeta(raw);
}

export async function loadPluginAppBundle(
  pluginId: string,
  rootDir: string,
): Promise<PluginAppBundleSnapshot> {
  const distDir = join(rootDir, "dist");
  const jsPath = join(distDir, "app.js");
  const cssPath = join(distDir, "app.css");
  let metaRaw: string;

  try {
    metaRaw = await readFile(join(distDir, "app.meta.json"), "utf8");
  } catch {
    return { state: { hasApp: true, bundle: null }, assets: null };
  }

  const meta = parsePluginAppBundleMeta(metaRaw);
  let js: Buffer;

  try {
    js = await readFile(jsPath);
  } catch {
    return { state: { hasApp: true, bundle: null }, assets: null };
  }

  if (meta === null) {
    return { state: { hasApp: true, bundle: null }, assets: null };
  }

  let css: Buffer | null;

  try {
    css = await readFile(cssPath);
  } catch {
    css = null;
  }

  const hasher = createHash("sha256").update(js);

  if (css !== null) hasher.update(css);
  hasher.update(metaRaw);
  hasher.update(pluginId);
  const hash = hasher.digest("hex").slice(0, 16);

  const assetUrl = (file: string) =>
    `/api/v1/plugin-app-assets/${hash}/${file}`;

  const code = js.toString("utf8");
  const deferredSurfaces = detectDeferredSurfaces(code);
  const startupHints = detectStartupHints(code);

  return {
    state: {
      hasApp: true,
      bundle: {
        jsUrl: assetUrl("app.js"),
        cssUrl: css !== null ? assetUrl("app.css") : null,
        jsBytes: js.byteLength,
        hash,
        sdkMajor: meta.sdkMajor,
        sdkVersion: meta.sdkVersion,
        compatible: isPluginArtifactRuntimeCompatible(meta),
        ...(deferredSurfaces === undefined ? {} : { deferredSurfaces }),
        ...(startupHints === undefined ? {} : { startupHints }),
      },
    },
    assets: isPluginArtifactRuntimeCompatible(meta)
      ? { jsPath, cssPath: css !== null ? cssPath : null, hash }
      : null,
  };
}
