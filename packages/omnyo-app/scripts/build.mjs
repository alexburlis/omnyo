import { buildHostArtifact } from "./build-host-artifact.mjs";
import { buildPublicSdkDeclarations } from "./build-public-sdk-dts.mjs";
import { pruneOmnyoChunks } from "./prune-omnyo-chunks.mjs";
import {
  RUNTIME_MAC_SIGNING_TEAM_ENV,
  signRuntimeMacNativeCode,
} from "./sign-mac-native-code.mjs";
import { copyPrivateSdkArtifact } from "../../plugin-sdk/scripts/private-artifact.mjs";
import { constants as fsConstants } from "node:fs";
import {
  access,
  copyFile,
  cp,
  mkdir,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  buildNodeEsmEntry,
  copyDirectory,
} from "../../../scripts/build-utils.mjs";
import { readGitHeadRevisionSync } from "../../../scripts/lib/build-cache.mjs";
import {
  readWebSourceCommit,
  restampPackagedWebSourceCommit,
  uncommittedBuildInputs,
  writeWebBuildManifest,
} from "../../../scripts/web-build-manifest.mjs";

const scriptsDir = dirname(fileURLToPath(import.meta.url));

const packageRoot = resolve(scriptsDir, "..");

const workspaceRoot = resolve(packageRoot, "..", "..");

async function assertPathExists(pathToCheck, label) {
  try {
    await access(pathToCheck);
  } catch {
    throw new Error(
      `Missing ${label} at ${pathToCheck}. Build @omnyo/app, @omnyo/server, and @omnyo/host-daemon before packaging omnyo-app.`,
    );
  }
}

async function copyBuildOutput({ from, label, to, excludeSuffixes = [] }) {
  await assertPathExists(from, label);
  await copyDirectory({ from, to, excludeSuffixes });
}

async function buildPublicSdkDeclarationsStep() {
  await buildPublicSdkDeclarations({
    outPath: resolve(packageRoot, "dist", "index.d.ts"),
  });
}

const entrypoints = [
  ["omnyo-app", "omnyo-app.js"],
  ["omnyo", "omnyo.js"],
  ["omnyo-server", "omnyo-server.js"],
  ["omnyo-host-daemon", "omnyo-host-daemon.js"],
];

const [packageJson] = await Promise.all([
  readFile(resolve(packageRoot, "package.json"), "utf8").then((raw) =>
    JSON.parse(raw),
  ),
  rm(resolve(packageRoot, "dist"), { force: true, recursive: true }),
]);

await mkdir(resolve(packageRoot, "dist"), { recursive: true });

const started = performance.now();

async function copyFilteredHostDaemonOutput() {
  const fromRoot = resolve(workspaceRoot, "apps", "host-daemon", "dist");
  const toRoot = resolve(packageRoot, "host-daemon", "dist");

  await Promise.all([
    assertPathExists(fromRoot, "@omnyo/host-daemon dist"),
    rm(toRoot, { force: true, recursive: true }),
  ]);

  await mkdir(toRoot, { recursive: true });
  const entries = await readdir(fromRoot, { withFileTypes: true });

  await Promise.all(
    entries
      .filter((entry) => {
        const relative = `host-daemon/dist/${entry.name}`;

        return (
          !entry.name.endsWith(".map") &&
          packageJson.files.some(
            (included) =>
              included === relative || included.startsWith(`${relative}/`),
          )
        );
      })
      .map((entry) => {
        const from = resolve(fromRoot, entry.name);
        const to = resolve(toRoot, entry.name);

        return entry.isDirectory()
          ? cp(from, to, {
              force: false,
              mode: fsConstants.COPYFILE_FICLONE,
              recursive: true,
              filter: (src) => !src.endsWith(".map"),
            })
          : copyFile(from, to, fsConstants.COPYFILE_FICLONE);
      }),
  );
}

async function runBuildStep(name, operation) {
  process.stdout.write(
    JSON.stringify({
      buildStep: name,
      event: "start",
      elapsedMs: performance.now() - started,
    }) + "\n",
  );

  try {
    await operation();
    process.stdout.write(
      JSON.stringify({
        buildStep: name,
        event: "finish",
        elapsedMs: performance.now() - started,
      }) + "\n",
    );
  } catch (error) {
    process.stdout.write(
      JSON.stringify({
        buildStep: name,
        event: "failed",
        elapsedMs: performance.now() - started,
      }) + "\n",
    );
    throw error;
  }
}

const stages = await Promise.allSettled([
  runBuildStep("public-sdk-declarations", buildPublicSdkDeclarationsStep),
  runBuildStep("launchers-and-private-sdk", async () => {
    await Promise.all([
      ...entrypoints.map(([sourceName, outputName]) =>
        buildNodeEsmEntry({
          cleanDist: false,
          entryPoint: resolve(packageRoot, "src", "bin", `${sourceName}.ts`),
          executable: true,
          outfile: resolve(packageRoot, "dist", outputName),
          packageRoot,
          sourcemap: false,
        }),
      ),
      copyPrivateSdkArtifact(
        resolve(workspaceRoot, "packages", "plugin-sdk", "private-artifact"),
        resolve(packageRoot, "dist", "plugin-sdk"),
      ),
      buildNodeEsmEntry({
        cleanDist: false,
        entryPoint: resolve(packageRoot, "src", "public-sdk.ts"),
        outfile: resolve(packageRoot, "dist", "index.js"),
        packageRoot,
        sourcemap: false,
      }),
      buildNodeEsmEntry({
        cleanDist: false,
        entryPoint: resolve(packageRoot, "src", "state-admission.ts"),
        outfile: resolve(packageRoot, "dist", "state-admission.mjs"),
        packageRoot,
        sourcemap: false,
      }),
      buildNodeEsmEntry({
        cleanDist: false,
        entryPoint: resolve(packageRoot, "src", "machine-state.ts"),
        outfile: resolve(packageRoot, "dist", "machine-state.mjs"),
        packageRoot,
        sourcemap: false,
      }),
      buildNodeEsmEntry({
        cleanDist: false,
        entryPoint: resolve(packageRoot, "src", "launchd-supervisor.ts"),
        executable: true,
        outfile: resolve(packageRoot, "dist", "launchd-supervisor.mjs"),
        packageRoot,
        sourcemap: false,
      }),
      buildNodeEsmEntry({
        cleanDist: false,
        entryPoint: resolve(scriptsDir, "prune-omnyo-chunks.mjs"),
        outfile: resolve(packageRoot, "dist", "prune-omnyo-chunks.mjs"),
        packageRoot,
        sourcemap: false,
      }),
      buildNodeEsmEntry({
        cleanDist: false,
        entryPoint: resolve(
          workspaceRoot,
          "packages",
          "server-archive",
          "src",
          "runtime-identity.ts",
        ),
        outfile: resolve(packageRoot, "dist", "runtime-identity-verifier.js"),
        packageRoot,
        sourcemap: false,
      }),
    ]);
  }),
  runBuildStep("web-and-host-assets", async () => {
    await Promise.all([
      copyBuildOutput({
        from: resolve(workspaceRoot, "apps", "app", "dist"),
        label: "@omnyo/app dist",
        to: resolve(packageRoot, "app", "dist"),
      }),
      copyFilteredHostDaemonOutput(),
    ]);
  }),
  runBuildStep("server-and-builtin-assets", async () => {
    await Promise.all([
      copyBuildOutput({
        excludeSuffixes: [".map"],
        from: resolve(workspaceRoot, "apps", "server", "dist"),
        label: "@omnyo/server dist",
        to: resolve(packageRoot, "server", "dist"),
      }).then(() =>
        copyBuildOutput({
          excludeSuffixes: [".map"],
          from: resolve(workspaceRoot, "packages", "bundled-plugins", "dist"),
          label: "@omnyo/bundled-plugins dist",
          to: resolve(packageRoot, "server", "dist", "builtin-plugins"),
        }),
      ),
      copyFile(
        resolve(workspaceRoot, "LICENSE"),
        resolve(packageRoot, "dist", "LICENSE"),
        fsConstants.COPYFILE_FICLONE,
      ),
    ]);
  }),
]);

for (const stage of stages) {
  if (stage.status === "rejected") throw stage.reason;
}

await assertPathExists(
  resolve(packageRoot, "host-daemon", "dist", "omnyo-chunks"),
  "bundled omnyo CLI chunks",
);

await pruneOmnyoChunks(packageRoot);

const { createRuntimeIdentity } = await import(
  pathToFileURL(resolve(packageRoot, "dist", "runtime-identity-verifier.js"))
    .href
);

const { getRuntimeBuildIdentity } = await import(
  pathToFileURL(resolve(packageRoot, "server", "dist", "start-server.js")).href
);

await buildHostArtifact({
  packageRoot,
  protocolVersion: getRuntimeBuildIdentity().hostDaemonProtocolVersion,
});

const runtimeMacSigningTeam = process.env[RUNTIME_MAC_SIGNING_TEAM_ENV];

if (runtimeMacSigningTeam) {
  const signed = await signRuntimeMacNativeCode({
    root: packageRoot,
    relativeRoots: ["dist", "server/dist", "host-daemon/dist", "app/dist"],
    team: runtimeMacSigningTeam,
    entitlements: resolve(
      workspaceRoot,
      "apps",
      "desktop",
      "build",
      "entitlements.mac.inherit.plist",
    ),
  });

  process.stdout.write(
    `omnyo-app: signed ${signed.length} macOS native files with team ${runtimeMacSigningTeam}\n`,
  );
}

const packagedWebDist = resolve(packageRoot, "app", "dist");

await rm(resolve(packagedWebDist, "web-build.json"), { force: true });

const headCommit = readGitHeadRevisionSync(workspaceRoot);

if (headCommit !== null) {
  await restampPackagedWebSourceCommit({
    repoRoot: workspaceRoot,
    distDirectory: packagedWebDist,
    targetCommit: headCommit,
  });
}

const webSourceCommit = await readWebSourceCommit(packagedWebDist);

const uncommittedWebInputs = await uncommittedBuildInputs({
  repoRoot: workspaceRoot,
  commit: webSourceCommit,
});

if (uncommittedWebInputs.length === 0) {
  const webBuild = await writeWebBuildManifest({
    repoRoot: workspaceRoot,
    distDirectory: packagedWebDist,
  });

  process.stdout.write(
    `omnyo-app: web-only updates enabled (compatibility ${webBuild.compatibilityHash.slice(0, 12)})\n`,
  );
} else {
  process.stderr.write(
    `omnyo-app: web-only updates disabled for this runtime; build inputs differ from ${webSourceCommit}:\n  ${uncommittedWebInputs.slice(0, 10).join("\n  ")}\n`,
  );
}

const identity = await createRuntimeIdentity(packageRoot, {
  runtimeVersion: packageJson.version,
  hostDaemonProtocolVersion:
    getRuntimeBuildIdentity().hostDaemonProtocolVersion,
});

await writeFile(
  resolve(packageRoot, "dist", "runtime-identity.json"),
  JSON.stringify(identity) + "\n",
);

process.stdout.write("omnyo-app: built package assets\n");
