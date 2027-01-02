import { execFile } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import ts from "typescript";
import {
  atomicWriteFile,
  mapLimit,
  resolveGitCommonCacheDir,
  sha256Hex,
} from "./build-cache.mjs";
import { analyzeOverlays } from "./overlay-layers.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));

/** Keep each repeated use distinct, including two overlays in the same component. */
export function sourceSites(source, file, onSite) {
  const counts = new Map();
  const nodes = [];

  const { layers, sites } = analyzeOverlays(
    source,
    file,
    onSite && ((_, node) => nodes.push(node)),
  );

  const keys = sites.map((site, index) => {
    const n = (counts.get(site) ?? 0) + 1;
    counts.set(site, n);
    const key = file + "#" + site + (n === 1 ? "" : " #" + n);
    onSite?.(key, nodes[index]);

    return key;
  });

  return { layers, sites: keys };
}

const cacheDir = resolveGitCommonCacheDir(root, "overlays");

const maxCacheBytes = 4 * 1024 * 1024;

async function analyzerKey() {
  const sources = await Promise.all(
    [
      import.meta.url,
      new URL("./overlay-layers.mjs", import.meta.url),
      import.meta.resolve("typescript"),
    ].map(async (url) => sha256Hex(await readFile(new URL(url)))),
  );

  return sha256Hex(JSON.stringify([process.version, ts.version, ...sources]));
}

async function readInventory(path, key) {
  try {
    if ((await stat(path)).size > maxCacheBytes) return null;
    const { checksum, entries } = JSON.parse(await readFile(path, "utf8"));

    if (checksum === sha256Hex(key + JSON.stringify(entries))) return entries;
  } catch (error) {
    if (error.code !== "ENOENT")
      console.warn("Discarding unreadable overlay inventory:", error.message);
  }

  return null;
}

export async function scanOverlayFiles(
  files,
  { directory, cacheFile, key, analyze = sourceSites },
) {
  const prior = cacheFile ? await readInventory(cacheFile, key) : null;

  const results = await mapLimit(files, 48, async (file) => {
    const source = await readFile(join(directory, file), "utf8");
    const digest = sha256Hex(source);
    const cached = prior?.[file];

    if (cached?.digest === digest) return [file, cached];

    const { layers, sites } = analyze(source, file);

    return [file, { digest, layers, sites }];
  });

  const unchanged =
    prior &&
    Object.keys(prior).length === results.length &&
    results.every(([file, entry]) => prior[file] === entry);

  if (cacheFile && !unchanged) {
    const entries = Object.fromEntries(results);
    const checksum = sha256Hex(key + JSON.stringify(entries));
    const data = JSON.stringify({ checksum, entries });

    if (Buffer.byteLength(data) <= maxCacheBytes) {
      try {
        await atomicWriteFile(cacheFile, data);
      } catch (error) {
        console.warn("Unable to save overlay inventory:", error.message);
      }
    }
  }

  const layers = {};
  const sites = [];

  for (const [file, result] of results) {
    if (result.layers) layers[file] = result.layers;
    sites.push(...result.sites);
  }

  return { layers, sites: sites.sort() };
}

export async function listOverlayFiles(directory = root) {
  const list = async (...flags) => {
    const { stdout } = await promisify(execFile)(
      "git",
      [
        "ls-files",
        "-z",
        ...flags,
        "--",
        "apps",
        "packages",
        "plugins",
        "standalone-plugins",
        "examples",
      ],
      { cwd: directory, maxBuffer: 8 * 1024 * 1024 },
    );

    return stdout.split("\0");
  };

  const [files, deleted] = await Promise.all([
    list("--cached", "--others", "--exclude-standard"),
    list("--deleted"),
  ]);

  const missing = new Set(deleted);

  return files
    .filter(
      (file) =>
        !missing.has(file) &&
        /\.(?:[cm]?[jt]sx?|s?css|html?|astro|svelte|vue)$/u.test(file) &&
        !/(?:^|\/)(?:__tests__|__fixtures__|test|tests|fixtures|node_modules|dist|build|generated|bundled-types|\.ladle\/catalog\/examples)\/|\.(?:stories|test|spec|bench|gen|generated|d)\./u.test(
          file,
        ),
    )
    .sort();
}

export async function collectOverlays({
  cacheFile = cacheDir && join(cacheDir, "inventory.json"),
} = {}) {
  const [files, key] = await Promise.all([
    listOverlayFiles(),
    cacheFile ? analyzerKey() : null,
  ]);

  return scanOverlayFiles(files, { directory: root, cacheFile, key });
}

/** Only named functions with a body can serve as fixtures. */
export function fixtureExports(source, file) {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const exports = new Map();

  for (const node of tree.statements) {
    if (
      !ts.isFunctionDeclaration(node) ||
      !node.name ||
      !node.body?.statements.length ||
      !node.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
    )
      continue;

    const async = node.modifiers.some(
      (m) => m.kind === ts.SyntaxKind.AsyncKeyword,
    );

    exports.set(node.name.text, async ? "flow" : "surface");
  }

  return exports;
}

export function checkCoverage({ sites, legacy, registry, fixtures }) {
  const pending = new Set(sites);
  const seen = new Set();
  const ids = new Set();
  const issues = [];

  const claim = (site, id) => {
    if (seen.has(site)) issues.push("Duplicate overlay coverage for " + site);
    else if (!pending.delete(site))
      issues.push("Stale " + id + " site " + site);
    seen.add(site);
  };

  const group = (site) => site.replace(/ #\d+$/u, "");
  const legacyGroups = new Set(legacy.map(group));

  for (const site of legacy) claim(site, "legacy");

  for (const entry of registry) {
    const { id, kind, sites: covered } = entry;

    if (ids.has(id)) issues.push("Duplicate fixture " + id);
    ids.add(id);

    if (
      !["surface", "flow", "native"].includes(kind) ||
      fixtures.get(id) !== kind
    )
      issues.push("Missing or incompatible " + kind + " fixture " + id);

    if (!Array.isArray(covered) || !covered.length)
      issues.push("No production sites registered for " + id);
    else
      for (const site of covered) {
        claim(site, id);

        if (legacyGroups.has(group(site)))
          issues.push(
            "Register all siblings of " + site + " and remove them from legacy",
          );
      }

    if (
      kind === "surface" &&
      (typeof entry.selector !== "string" ||
        !entry.selector.trim() ||
        !entry.text?.trim())
    )
      issues.push("Expected a visible selector and text for " + id);

    if (
      entry.minActions !== undefined &&
      (!Number.isSafeInteger(entry.minActions) || entry.minActions < 1)
    )
      issues.push("Invalid action count for " + id);

    if (
      entry.activateLast !== undefined &&
      (!["touch", "click"].includes(entry.activateLast) || !entry.minActions)
    )
      issues.push("Invalid final action for " + id);

    if (entry.kind === "surface" && entry.viewports !== undefined)
      issues.push("Surface fixtures use the standard viewport matrix: " + id);

    if (
      entry.viewports !== undefined &&
      (!Array.isArray(entry.viewports) ||
        !entry.viewports.length ||
        entry.viewports.some(
          (size) =>
            !Array.isArray(size) ||
            size.length !== 3 ||
            size.some((v) => !Number.isFinite(v) || v <= 0),
        ))
    )
      issues.push("Invalid viewports for " + id);

    if (
      entry.placements !== undefined &&
      (!Array.isArray(entry.placements) ||
        !entry.placements.length ||
        entry.placements.some(
          (side) => !["top", "bottom", "left", "right"].includes(side),
        ))
    )
      issues.push("Invalid placements for " + id);
  }

  for (const id of fixtures.keys())
    if (!ids.has(id)) issues.push("Unregistered fixture " + id);

  for (const site of pending) issues.push("Unregistered overlay " + site);

  if (issues.length)
    throw new Error(
      issues.join("\n") +
        "\nAdd an executable fixture and its exact production site in apps/app/tests/overlay-registry.mjs. See DESIGN.md. The legacy list may only shrink.",
    );
}
