import { sleep, waitForChildExit } from "./child-process-helpers.mjs";
import { appendOutput, formatProcessOutput } from "./smoke-output.mjs";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import {
  createDesktopReleaseConfig,
  resolveDesktopBuildPlatform,
  resolveDesktopReleaseChannel,
} from "./desktop-release-channel.mjs";
import { createPackagedAppLaunchArguments } from "./packaged-app-launch.mjs";
import { resolvePackagedAppBinary } from "./packaged-app-paths.mjs";
import { smokePackagedNpm } from "./smoke-packaged-npm.mjs";

const scriptDirectory = dirname(fileURLToPath(import.meta.url));

const desktopPackageRoot = resolve(scriptDirectory, "..");

const releaseDir = join(desktopPackageRoot, "release");

const releaseChannel = resolveDesktopReleaseChannel(process.env);

const releaseConfig = createDesktopReleaseConfig(
  releaseChannel,
  resolveDesktopBuildPlatform(process.platform),
);

const startupTimeoutMs = 20_000;

const exitTimeoutMs = 5_000;

const outputFlushTimeoutMs = 2_000;

const postReadySettleMs = 300;

function writeJson(response, body) {
  response.writeHead(200, {
    "content-type": "application/json",
  });
  response.end(JSON.stringify(body));
}

function writeHtml(response, html) {
  response.writeHead(200, {
    "content-type": "text/html; charset=utf-8",
  });
  response.end(html);
}

function writeNotFound(response) {
  response.writeHead(404, {
    "content-type": "application/json",
  });
  response.end(JSON.stringify({ message: "not found" }));
}

function renderSmokePage(expectedDesktopPlatform, expectedDesktopVersion) {
  return `<!doctype html>
<meta charset="utf-8">
<title>Omnyo packaged desktop smoke</title>
<main>packaged desktop smoke</main>
<script>
(async () => {
  let ok = false;
  let reason = "";
  try {
    if (typeof window.omnyoDesktop !== "object" || window.omnyoDesktop === null) {
      reason = "missing window.omnyoDesktop";
    } else if (typeof window.omnyoDesktop.getInfo !== "function") {
      reason = "missing window.omnyoDesktop.getInfo";
    } else {
      const info = await window.omnyoDesktop.getInfo();
      const expectedPlatform = ${JSON.stringify(expectedDesktopPlatform)};
      const expectedVersion = ${JSON.stringify(expectedDesktopVersion)};
      ok =
        window.omnyoDesktop.platform === expectedPlatform &&
        window.omnyoDesktop.version === expectedVersion &&
        info.version === expectedVersion;
      reason = ok ? "" : "unexpected desktop bridge info";
    }
  } catch (error) {
    reason = error instanceof Error ? error.message : String(error);
  }
  const params = new URLSearchParams({
    ok: ok ? "1" : "0",
    reason,
  });
  await fetch("/smoke/preload-ready?" + params.toString(), { method: "POST" });
})();
</script>`;
}

async function readDesktopPackageVersion() {
  const packageJsonText = await readFile(
    join(desktopPackageRoot, "package.json"),
    "utf8",
  );

  const packageJson = z
    .object({ version: z.string().min(1) })
    .parse(JSON.parse(packageJsonText));

  return packageJson.version;
}

async function startSmokeServer({
  dataDir,
  expectedDesktopPlatform,
  expectedDesktopVersion,
}) {
  let resolvePreloadReady = () => {};

  const preloadReady = new Promise((resolvePromise) => {
    resolvePreloadReady = resolvePromise;
  });

  const server = createServer((request, response) => {
    if (request.url === "/health") {
      writeJson(response, { ok: true });

      return;
    }

    if (request.url === "/api/v1/system/config") {
      writeJson(response, {
        appVersion: expectedDesktopVersion,
        appearance: {
          customCss: null,
          faviconColor: "default",
          themeId: "default",
          resolvedCodeTheme: {
            dark: "pierre-dark",
            light: "pierre-light",
            files: {},
          },
        },
        customThemes: [],
        pluginThemes: [],
        dataDir,
        experiments: {
          serverMove: false,
          performanceDiagnostics: false,
        },
        featureFlags: {
          placeholder: false,
        },
        generalSettings: {},
        hostDaemonPort: 38887,
        primaryHostPlatform: null,
        voiceTranscriptionEnabled: false,
      });

      return;
    }

    if (request.url === "/" || request.url === "/index.html") {
      writeHtml(
        response,
        renderSmokePage(expectedDesktopPlatform, expectedDesktopVersion),
      );

      return;
    }

    if (request.url?.startsWith("/smoke/preload-ready") === true) {
      const url = new URL(request.url, "http://127.0.0.1");
      resolvePreloadReady({
        ok: url.searchParams.get("ok") === "1",
        reason: url.searchParams.get("reason") ?? "",
      });
      response.writeHead(204);
      response.end();

      return;
    }

    writeNotFound(response);
  });

  await new Promise((resolvePromise) => {
    server.listen(0, "127.0.0.1", resolvePromise);
  });

  const address = z
    .object({ port: z.number().int().positive() })
    .parse(server.address());

  return {
    close: async () => {
      await new Promise((resolvePromise, rejectPromise) => {
        server.close((error) => {
          if (error) {
            rejectPromise(error);

            return;
          }

          resolvePromise();
        });
      });
    },
    port: address.port,
    preloadReady,
  };
}

async function waitForOutputFlush(child) {
  await Promise.race([
    new Promise((resolveClosed) => {
      child.once("close", resolveClosed);
    }),
    sleep(outputFlushTimeoutMs),
  ]);
}

async function waitForPreloadReady({ child, preloadReady, stdout, stderr }) {
  return await new Promise((resolvePromise, rejectPromise) => {
    let exited = false;

    const timeout = setTimeout(() => {
      cleanup();
      rejectPromise(
        new Error(
          `Timed out waiting for the packaged Electron app to report ready.\n${formatProcessOutput(
            { stdout, stderr },
          )}`,
        ),
      );
    }, startupTimeoutMs);

    const handleExit = (code, signal) => {
      exited = true;
      cleanup();
      void waitForOutputFlush(child).then(() => {
        rejectPromise(
          new Error(
            `Packaged Electron app exited before startup completed: code=${String(
              code,
            )} signal=${String(signal)}.\n${formatProcessOutput({
              stdout,
              stderr,
            })}`,
          ),
        );
      });
    };

    const handleError = (error) => {
      cleanup();
      rejectPromise(
        new Error(
          `Could not launch packaged Electron app: ${
            error instanceof Error ? error.message : String(error)
          }.\n${formatProcessOutput({ stdout, stderr })}`,
        ),
      );
    };

    const cleanup = () => {
      clearTimeout(timeout);
      child.off("exit", handleExit);
      child.off("error", handleError);
    };

    child.once("exit", handleExit);
    child.once("error", handleError);
    preloadReady.then(
      (result) => {
        if (exited) return;
        cleanup();
        resolvePromise(result);
      },
      (error) => {
        if (exited) return;
        cleanup();
        rejectPromise(error);
      },
    );
  });
}

async function stopPackagedApp(child) {
  if (await waitForChildExit(child, 0)) {
    return;
  }

  child.kill("SIGTERM");

  if (await waitForChildExit(child, exitTimeoutMs)) {
    return;
  }

  child.kill("SIGKILL");
  await waitForChildExit(child, exitTimeoutMs);
}

async function hasValidPackagedNpmReceipt(appBinary) {
  const outDir =
    process.platform === "darwin"
      ? resolve(dirname(appBinary), "../../..")
      : dirname(appBinary);

  const receiptPath = join(
    dirname(outDir),
    `.smoke-npm-receipt-${basename(outDir)}.json`,
  );

  const resourcesPath =
    process.platform === "darwin"
      ? resolve(dirname(appBinary), "..", "Resources")
      : join(dirname(appBinary), "resources");

  try {
    const [receipt, binaryStat, runtimeIdentity] = await Promise.all([
      readFile(receiptPath, "utf8").then(JSON.parse),
      stat(appBinary, { bigint: true }),
      readFile(
        join(
          resourcesPath,
          "app.asar.unpacked",
          "node_modules",
          "omnyo-app",
          "dist",
          "runtime-identity.json",
        ),
        "utf8",
      ).then(JSON.parse),
    ]);

    const binarySignature = `${binaryStat.dev}:${binaryStat.ino}:${binaryStat.size}:${binaryStat.mtimeNs}`;

    return (
      receipt?.binarySignature === binarySignature &&
      receipt?.runtimeSha256 === runtimeIdentity?.runtimeSha256
    );
  } catch {
    return false;
  }
}

async function smokePackagedApp() {
  const desktopVersion = await readDesktopPackageVersion();
  const desktopPlatform = resolveDesktopBuildPlatform(process.platform);

  const appBinary = await resolvePackagedAppBinary({
    executableName: releaseConfig.linuxExecutableName,
    platform: process.platform,
    productName: releaseConfig.applicationName,
    releaseDir,
  });

  if (!(await hasValidPackagedNpmReceipt(appBinary))) {
    await smokePackagedNpm(appBinary);
  }

  const smokeRoot = await realpath(
    await mkdtemp(join(tmpdir(), "omnyo-desktop-packaged-smoke-")),
  );

  const dataDir = join(smokeRoot, "data");
  const userDataDir = join(smokeRoot, "user-data");
  await mkdir(dataDir, { recursive: true });
  await mkdir(userDataDir, { recursive: true, mode: 0o700 });
  await writeFile(
    join(userDataDir, "product-profile-v1.json"),
    `${JSON.stringify({
      version: 1,
      kind: "fresh",
      applicationName: releaseConfig.profileName,
    })}\n`,
    { mode: 0o600 },
  );
  await writeFile(
    join(userDataDir, "private-updates.json"),
    JSON.stringify({ schema: 1, enabled: false }),
  );
  await writeFile(
    join(userDataDir, "server-target.json"),
    `${JSON.stringify({
      connectServer: null,
      customServerUrl: null,
      customServerUrls: [],
      target: "builtin",
    })}\n`,
  );

  const smokeServer = await startSmokeServer({
    dataDir,
    expectedDesktopPlatform: desktopPlatform,
    expectedDesktopVersion: desktopVersion,
  });

  const stdout = [];
  const stderr = [];

  const childEnv = {
    ...process.env,
    OMNYO_DATA_DIR: dataDir,

    OMNYO_DESKTOP_ATTACH_WITHOUT_PROMPT: "1",
    OMNYO_DESKTOP_OPEN_DEVTOOLS: "0",
    OMNYO_SERVER_PORT: String(smokeServer.port),
  };

  delete childEnv.OMNYO_DESKTOP_APP_URL;
  delete childEnv.OMNYO_DESKTOP_NODE_EXEC_PATH;
  delete childEnv.ELECTRON_RUN_AS_NODE;

  const child = spawn(
    appBinary,
    createPackagedAppLaunchArguments({
      platform: process.platform,
      userDataDir,
    }),
    {
      env: childEnv,
    },
  );

  child.stdout.on("data", (chunk) => {
    appendOutput(stdout, chunk);
  });
  child.stderr.on("data", (chunk) => {
    appendOutput(stderr, chunk);
  });

  try {
    const preloadReady = await waitForPreloadReady({
      child,
      preloadReady: smokeServer.preloadReady,
      stdout,
      stderr,
    });

    if (!preloadReady.ok) {
      throw new Error(
        `Packaged desktop preload bridge did not become ready: ${preloadReady.reason}`,
      );
    }

    await sleep(postReadySettleMs);

    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(
        `Packaged Electron app exited after startup: code=${String(
          child.exitCode,
        )} signal=${String(child.signalCode)}.\n${formatProcessOutput({
          stdout,
          stderr,
        })}`,
      );
    }

    console.log(`Packaged desktop smoke passed: ${appBinary}`);
  } finally {
    await stopPackagedApp(child);
    await smokeServer.close();
    await rm(smokeRoot, {
      force: true,
      maxRetries: 20,
      recursive: true,
      retryDelay: 250,
    });
  }
}

await smokePackagedApp().catch((error) => {
  const message =
    error instanceof Error ? (error.stack ?? error.message) : error;

  console.error(message);
  process.exitCode = 1;
});
