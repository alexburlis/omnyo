import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: {
    plugin: { type: "string" },
    root: { type: "string" },
    "create-evidence-directory": { type: "boolean", default: false },
    "no-evidence": { type: "boolean", default: false },
    "skip-build": { type: "boolean", default: false },
    "allow-dirty": { type: "boolean", default: false },
    acceptance: { type: "boolean", default: false },
    "standalone-sdk": { type: "boolean", default: false },
  },
});

const standaloneRoot = import.meta.dirname;
const repoRoot = resolve(standaloneRoot, "..");

let pluginName = values.plugin ?? null;
let root;

if (values.root) {
  root = resolve(values.root);
} else if (pluginName) {
  if (!/^[a-z][a-z0-9-]*$/u.test(pluginName)) {
    throw new Error("Select a valid plugin folder with --plugin");
  }
  root = resolve(standaloneRoot, pluginName);
} else {
  const cwd = resolve(process.cwd());
  if (existsSync(join(cwd, "package.json"))) {
    root = cwd;
  } else {
    throw new Error("Select a plugin folder with --plugin <name> or --root <path>");
  }
}

const manifest = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
const omnyoManifest = manifest.omnyo ?? {};
const runtimeConfig = manifest.runtimePackage ?? {};

pluginName ??=
  runtimeConfig.pluginId ??
  (typeof manifest.name === "string"
    ? manifest.name.replace(/^omnyo-plugin-/u, "")
    : root.split(/[\\/]/u).pop());

const pluginId = runtimeConfig.pluginId ?? pluginName;
const acceptance = Boolean(values.acceptance);
const distPrefix = runtimeConfig.distPrefix === true;
const preserveModes = runtimeConfig.preserveModes === true;
const workflowSourceMarker = runtimeConfig.workflowSourceMarker === true;
const filePrefix = distPrefix ? "dist/" : "";

function git(...args) {
  return execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 60_000,
  }).trim();
}

function assertCommitted() {
  if (values["allow-dirty"] || acceptance) return;
  const excludeArgs = workflowSourceMarker
    ? ["."]
    : [".", ":(exclude)docs/evidence/runtime-package.json", ":(exclude)docs/evidence/runtime-install.json", ":!docs/evidence"];
  const uncommitted = git("status", "--porcelain", "--untracked-files=all", "--", ...excludeArgs);
  if (uncommitted !== "") {
    throw new Error(`Commit ${pluginName} before packaging it:\n${uncommitted}`);
  }
}

assertCommitted();

const sourceCommit = git("rev-parse", "HEAD");

if (!values["skip-build"]) {
  execFileSync("omnyo", ["plugin", "build", root], { cwd: root, stdio: "inherit" });
  if (typeof runtimeConfig.stageScript === "string") {
    execFileSync(process.execPath, [resolve(root, runtimeConfig.stageScript)], {
      cwd: root,
      stdio: "inherit",
    });
  }
  if (runtimeConfig.requireCleanAfterBuild === true) {
    assertCommitted();
  }
}

const files = new Map();
const modes = {};

async function addFile(relPath, absPath) {
  const bytes = await readFile(absPath);
  files.set(relPath, bytes);
  if (preserveModes) {
    modes[relPath] = (await stat(absPath)).mode & 0o777;
  }
}

async function collectDir(directory, prefix) {
  for (const item of await readdir(directory, { withFileTypes: true })) {
    const name = `${prefix}/${item.name}`;
    const full = join(directory, item.name);
    if (item.isDirectory()) {
      await collectDir(full, name);
    } else if (item.isFile()) {
      await addFile(name, full);
    } else {
      throw new Error("Runtime packages must contain only regular files");
    }
  }
}

const nextOmnyo = { ...omnyoManifest };
if (acceptance && typeof runtimeConfig.acceptanceName === "string") {
  nextOmnyo.name = runtimeConfig.acceptanceName;
}

if (omnyoManifest.server) {
  const serverPath = join(root, "dist", "server.js");
  if (typeof runtimeConfig.verifyServerPortable === "string") {
    const serverSource = await readFile(serverPath, "utf8");
    if (new RegExp(runtimeConfig.verifyServerPortable, "u").test(serverSource)) {
      throw new Error(
        "Build a portable server with omnyo plugin build before packaging; a source-preserving cache artifact cannot be relocated",
      );
    }
  }
  await addFile(`${filePrefix}server.js`, serverPath);
  const serverMeta = join(root, "dist", "server.meta.json");
  if (existsSync(serverMeta)) await addFile(`${filePrefix}server.meta.json`, serverMeta);
  nextOmnyo.server = `./${filePrefix}server.js`;
}

if (omnyoManifest.host) {
  await addFile(`${filePrefix}host.js`, join(root, "dist", "host.js"));
  const hostMeta = join(root, "dist", "host.meta.json");
  if (existsSync(hostMeta)) await addFile(`${filePrefix}host.meta.json`, hostMeta);
  nextOmnyo.host = `./${filePrefix}host.js`;
}

if (omnyoManifest.app) {
  await addFile(`${filePrefix}app.js`, join(root, "dist", "app.js"));
  const appMeta = join(root, "dist", "app.meta.json");
  if (existsSync(appMeta)) await addFile(`${filePrefix}app.meta.json`, appMeta);
  const appCss = join(root, "dist", "app.css");
  const hasAppCss = existsSync(appCss);
  if (hasAppCss) {
    await addFile(`${filePrefix}app.css`, appCss);
    files.set(
      "app-entry.js",
      Buffer.from(
        `import "./${filePrefix}app.css"; export { default } from "./${filePrefix}app.js";\n`,
      ),
    );
  } else {
    files.set("app-entry.js", Buffer.from(`export { default } from "./${filePrefix}app.js";\n`));
  }
  nextOmnyo.app = "./app-entry.js";
}

if (acceptance && typeof runtimeConfig.acceptanceEntry === "string") {
  const { build: compile } = await import("esbuild");
  const result = await compile({
    entryPoints: [resolve(root, runtimeConfig.acceptanceEntry)],
    bundle: true,
    platform: "node",
    target: "node22",
    format: "esm",
    external: ["@omnyo/plugin-sdk"],
    write: false,
    minify: true,
    keepNames: true,
  });
  files.set(`${filePrefix}server.js`, Buffer.from(result.outputFiles[0].contents));
}

const skillDirs = Array.isArray(omnyoManifest.skills)
  ? omnyoManifest.skills
  : existsSync(join(root, "skills"))
    ? ["skills"]
    : [];

for (const skillDir of skillDirs) {
  const normalized = String(skillDir).replace(/^\.\//u, "").replace(/\/+$/u, "");
  if (!normalized || normalized.includes("..")) continue;
  const full = join(root, normalized);
  if (existsSync(full)) {
    await collectDir(full, normalized);
  }
}

const extraDirs = Array.isArray(runtimeConfig.extraDirs) ? runtimeConfig.extraDirs : [];
for (const extraDir of extraDirs) {
  const normalized = String(extraDir).replace(/^\.\//u, "").replace(/\/+$/u, "");
  if (!normalized || normalized.includes("..")) continue;
  const full = join(root, normalized);
  if (existsSync(full)) {
    await collectDir(full, normalized);
  }
}

const extraFiles = Array.isArray(runtimeConfig.extraFiles) ? runtimeConfig.extraFiles : [];
for (const extraFile of extraFiles) {
  const normalized = String(extraFile).replace(/^\.\//u, "");
  if (!normalized || normalized.includes("..")) continue;
  const full = join(root, normalized);
  if (existsSync(full)) {
    await addFile(normalized, full);
  }
}

const brandingPaths = new Set();
if (typeof omnyoManifest.branding?.icon === "string" && omnyoManifest.branding.icon.startsWith("./")) {
  brandingPaths.add(omnyoManifest.branding.icon.slice(2));
}
if (omnyoManifest.branding?.experimental_icons && typeof omnyoManifest.branding.experimental_icons === "object") {
  for (const iconPath of Object.values(omnyoManifest.branding.experimental_icons)) {
    if (typeof iconPath === "string" && iconPath.startsWith("./")) {
      brandingPaths.add(iconPath.slice(2));
    }
  }
}
for (const relPath of brandingPaths) {
  if (relPath.includes("..") || files.has(relPath)) continue;
  const full = join(root, relPath);
  if (existsSync(full)) {
    await addFile(relPath, full);
  }
}

if (typeof runtimeConfig.requireFilePattern === "string") {
  const pattern = new RegExp(runtimeConfig.requireFilePattern, "u");
  if (![...files.keys()].some((name) => pattern.test(name))) {
    throw new Error(`${pluginName} has no runtime files matching ${runtimeConfig.requireFilePattern}`);
  }
}

for (const docName of ["README.md", "PLUGIN_OVERVIEW.md", "LICENSE", "NOTICE", "UPSTREAM.md"]) {
  const full = join(root, docName);
  if (existsSync(full) && !files.has(docName)) {
    await addFile(docName, full);
  }
}

const packagedDevDependencies = {};
if (values["standalone-sdk"]) {
  const sdkDir = resolve(repoRoot, "packages/plugin-sdk");
  const packDir = await mkdtemp(join(tmpdir(), "omnyo-sdk-pack-"));
  try {
    execFileSync("pnpm", ["pack", "--pack-destination", packDir], {
      cwd: sdkDir,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const packed = (await readdir(packDir)).find((name) => name.endsWith(".tgz"));
    if (!packed) throw new Error("Failed to pack @omnyo/plugin-sdk tarball");
    const relVendorPath = `vendor/${packed}`;
    await addFile(relVendorPath, join(packDir, packed));
    packagedDevDependencies["@omnyo/plugin-sdk"] = `file:./${relVendorPath}`;
  } finally {
    await rm(packDir, { recursive: true, force: true });
  }
}

const packagedManifest = {
  name: manifest.name,
  version: manifest.version,
  private: true,
  ...(manifest.license ? { license: manifest.license } : {}),
  type: "module",
  ...(manifest.author ? { author: manifest.author } : {}),
  ...(manifest.repository ? { repository: manifest.repository } : {}),
  ...(manifest.engines ? { engines: manifest.engines } : {}),
  omnyo: nextOmnyo,
  ...(Object.keys(packagedDevDependencies).length > 0
    ? { devDependencies: packagedDevDependencies }
    : {}),
};

files.set("package.json", Buffer.from(JSON.stringify(packagedManifest, null, 2) + "\n"));

const hashes = Object.fromEntries(
  [...files.keys()]
    .sort()
    .map((name) => [name, createHash("sha256").update(files.get(name)).digest("hex")]),
);

const hashPayload = preserveModes ? { hashes, modes } : hashes;
let build = createHash("sha256").update(JSON.stringify(hashPayload)).digest("hex").slice(0, 20);

if (workflowSourceMarker && !acceptance) {
  const top = await realpath(git("rev-parse", "--show-toplevel"));
  const canonicalRoot = await realpath(root);
  const sourceRoot = relative(top, canonicalRoot).replaceAll("\\", "/");
  const origin = git("remote", "get-url", "origin");
  const match =
    /^(?:https:\/\/github\.com\/|git@github\.com:)([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?$/u.exec(
      origin,
    );
  if (!match) throw new Error("Runtime source must belong to the configured plugin repository");

  const sourceFiles = {};
  for (const line of git("ls-tree", "--full-tree", "-r", "-z", sourceCommit, "--", sourceRoot)
    .split("\0")
    .filter(Boolean)) {
    const entry = /^([0-7]+) blob ([a-f0-9]+)\t(.+)$/u.exec(line);
    if (!entry || !entry[3].startsWith(`${sourceRoot}/`)) {
      throw new Error("Unsupported runtime source tree entry");
    }
    const relPath = entry[3].slice(sourceRoot.length + 1);
    if (!/^(?:docs|tests|\.vitest)\//u.test(relPath)) {
      sourceFiles[relPath] = { mode: entry[1], oid: entry[2] };
    }
  }
  if (!Object.keys(sourceFiles).length) throw new Error("Runtime source tree is empty");

  const metadata = {
    schema: 1,
    repository: match[1],
    root: sourceRoot,
    sourceCommit,
    baseCommit: sourceCommit,
    version: manifest.version,
    sourceFiles,
    runtimeFiles: [...files.keys()]
      .sort((a, b) => a.localeCompare(b))
      .map((relPath) => ({ path: relPath, sha256: hashes[relPath] })),
  };

  const marker = Buffer.from(JSON.stringify(metadata) + "\n");
  files.set("omnyo-workflow-source.json", marker);
  hashes["omnyo-workflow-source.json"] = createHash("sha256").update(marker).digest("hex");
  build = createHash("sha256").update(JSON.stringify(metadata)).digest("hex").slice(0, 20);
}

const destination = join(root, "dist", "runtime", build);
await mkdir(destination, { recursive: true });

for (const [name, bytes] of files) {
  await mkdir(dirname(join(destination, name)), { recursive: true });
  await writeFile(join(destination, name), bytes, { mode: modes[name] ?? 0o644 });
}

const receipt = {
  plugin: pluginId,
  version: manifest.version,
  sourceCommit,
  build,
  ...(acceptance ? { acceptance } : {}),
  hashes,
  ...(preserveModes ? { modes } : {}),
};

await writeFile(join(destination, "build.json"), JSON.stringify(receipt, null, 2) + "\n");

await writeFile(
  join(root, "dist", acceptance ? "runtime-acceptance.json" : "runtime-current.json"),
  JSON.stringify(
    {
      directory: destination,
      sourceCommit,
      build,
      version: manifest.version,
      ...(acceptance ? { acceptance } : {}),
    },
    null,
    2,
  ) + "\n",
);

const evidenceDir = join(root, "docs/evidence");
if (!values["no-evidence"] && (values["create-evidence-directory"] || existsSync(evidenceDir))) {
  await mkdir(evidenceDir, { recursive: true });
  await writeFile(
    join(evidenceDir, acceptance ? "acceptance-package.json" : "runtime-package.json"),
    JSON.stringify(receipt, null, 2) + "\n",
  );
}

console.log(
  JSON.stringify({
    plugin: pluginId,
    directory: destination,
    build,
    ...(acceptance ? { acceptance } : {}),
    standaloneSdk: Boolean(values["standalone-sdk"]),
    entrypoints: {
      server: nextOmnyo.server ?? null,
      app: nextOmnyo.app ?? null,
      host: nextOmnyo.host ?? null,
    },
    files: files.size,
  }),
);
