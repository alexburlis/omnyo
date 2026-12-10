import { build } from "esbuild";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import {
  access,
  mkdtemp,
  mkdir,
  rm,
  writeFile,
  readFile,
} from "node:fs/promises";
import { tmpdir, loadavg, availableParallelism } from "node:os";
import { resolve, join } from "node:path";

const [distInput, outputInput, electron, ...flags] = process.argv.slice(2);

const mode = flags.includes("--trust-only") ? "--trust-only" : undefined;

if (!distInput || !outputInput || !electron)
  throw new Error(
    "Usage: run-native-first-open.mjs <candidate-dist> <output-directory> <existing-electron-binary> [--trust-only]",
  );

const dist = resolve(distInput);

const output = resolve(outputInput);

const { version: desktopVersion } = JSON.parse(
  await readFile("apps/desktop/package.json", "utf8"),
);

const scratch = await mkdtemp(join(tmpdir(), "omnyo-native-first-open-"));

await mkdir(output, { recursive: true });

const profile = join(scratch, "profile");

await mkdir(profile);

const main = join(scratch, "main.cjs");

const preload = join(scratch, "preload.cjs");

let child;

let timedOut = false;

let compiledDigests;

let hostAtLaunch;

try {
  await Promise.all([
    build({
      entryPoints: ["tests/qa/immediate-chat-read/native-first-open.ts"],
      outfile: main,
      bundle: true,
      platform: "node",
      format: "cjs",
      external: ["electron"],
      logLevel: "silent",
    }),
    build({
      entryPoints: ["apps/desktop/src/preload.ts"],
      define: {
        "process.env.OMNYO_DESKTOP_VERSION": JSON.stringify(desktopVersion),
      },
      outfile: preload,
      bundle: true,
      platform: "node",
      format: "cjs",
      external: ["electron"],
      logLevel: "silent",
    }),
  ]);
  compiledDigests = {
    harnessSha256: createHash("sha256")
      .update(await readFile(main))
      .digest("hex"),
    preloadSha256: createHash("sha256")
      .update(await readFile(preload))
      .digest("hex"),
  };
  const environment = { ...process.env };
  delete environment.ELECTRON_RUN_AS_NODE;

  if (flags.some((flag) => flag.startsWith("--fixture=")))
    delete environment.OMNYO_LOCAL_AUTH_TOKEN;
  hostAtLaunch = {
    at: new Date().toISOString(),
    loadAverage: loadavg(),
    logicalCpuCount: availableParallelism(),
  };
  child = spawn(
    electron,
    [
      `--user-data-dir=${profile}`,
      main,
      dist,
      preload,
      join(output, "receipt.json"),
      ...flags.filter(
        (flag) =>
          flag === "--remaining" ||
          flag === "--diagnostic" ||
          flag === "--navigation-only" ||
          flag === "--control" ||
          flag === "--cold-only" ||
          flag === "--empty-only" ||
          flag === "--profile-only" ||
          flag === "--tap-only" ||
          flag === "--trust-only" ||
          flag === "--live-installed-web" ||
          flag === "--live-synced-only" ||
          flag === "--skip-initial-history" ||
          flag === "--live-back-only" ||
          flag === "--live-saved-image-offline" ||
          flag === "--park-before-offline" ||
          flag === "--park-before-cold" ||
          flag === "--final-revisit" ||
          flag === "--isolated-snapshot-read" ||
          flag === "--live-preflight" ||
          flag === "--live-untimed" ||
          flag === "--live-network-only" ||
          flag === "--live-early-diagnostic" ||
          flag.startsWith("--fixture=") ||
          flag.startsWith("--live-binding=") ||
          flag.startsWith("--condition="),
      ),
    ],
    { env: environment, stdio: "ignore", detached: true },
  );

  const budgetMs =
    mode === "--trust-only"
      ? 60_000
      : flags.includes("--park-before-offline") ||
          flags.includes("--park-before-cold")
        ? 1080000
        : 480_000;

  let forceTimer;

  const stopChild = () => {
    if (!child?.pid) return;

    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {}

    forceTimer = setTimeout(() => {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {}
    }, 2000);
  };

  process.once("SIGINT", stopChild);
  process.once("SIGTERM", stopChild);

  let receiptCompleted = false;

  const receiptWatcher = setInterval(async () => {
    if (receiptCompleted) return;

    try {
      const receipt = JSON.parse(
        await readFile(join(output, "receipt.json"), "utf8"),
      );

      if (receipt.complete === true) {
        receiptCompleted = true;
        stopChild();
      }
    } catch {}
  }, 1000);

  const timer = setTimeout(() => {
    timedOut = true;

    stopChild();
  }, budgetMs);

  const exitCode = await new Promise((done, reject) => {
    child.once("error", reject);
    child.once("close", done);
  });

  clearInterval(receiptWatcher);
  clearTimeout(timer);
  clearTimeout(forceTimer);
  process.removeListener("SIGINT", stopChild);
  process.removeListener("SIGTERM", stopChild);

  const finalReceipt = JSON.parse(
    await readFile(join(output, "receipt.json"), "utf8").catch(() => "null"),
  );

  const measured =
    finalReceipt?.cases?.filter((row) => row.imageExpected !== undefined) ?? [];

  let functionalPass =
    finalReceipt?.complete === true &&
    !finalReceipt.error &&
    !finalReceipt.cases.some((row) => row.kind.endsWith("-operation-failed")) &&
    (mode === "--trust-only"
      ? finalReceipt.localOwnershipVerified === true
      : measured.length > 0) &&
    measured.every(
      (row) =>
        (row.imageOnly || typeof row.textMs === "number") &&
        (row.imageOnly || typeof row.titleMs === "number") &&
        (!row.imageExpected ||
          (typeof row.imageMs === "number" &&
            (row.kind.startsWith("unsynced") ||
              row.kind.startsWith("private-") ||
              row.blobImage === true))) &&
        (!row.kind.startsWith("private-") ||
          ((!row.imageExpected || row.intendedMediaVerified === true) &&
            (row.imageOnly || typeof row.sidebarFirstVisibleMs === "number") &&
            finalReceipt.cases.some(
              (digest) =>
                digest.kind === row.kind + "-digests" &&
                (row.imageOnly ||
                  typeof digest.visibleTextDigest === "string") &&
                (!row.imageExpected ||
                  (typeof digest.canonicalPixelDigest === "string" &&
                    typeof digest.sourceByteDigest === "string" &&
                    digest.sourceByteCount > 0)),
            ))),
    ) &&
    (!flags.some((flag) => flag.startsWith("--condition=")) ||
      finalReceipt.gates?.length > 0 ||
      finalReceipt.offlineControl?.requestFailed === true);

  if (flags.includes("--live-saved-image-offline")) {
    const expected = finalReceipt?.preload?.expectedBlobDigest;

    const offlineRows = measured.filter((row) =>
      row.kind.startsWith("private-saved-image-offline"),
    );

    functionalPass &&=
      finalReceipt?.preload?.readerEligible === true &&
      finalReceipt?.snapshotCheckpoints?.some(
        (point) =>
          point.label === "after-offline-document" &&
          point.readerEligible === true &&
          point.expectedBlobMatches === true,
      ) &&
      finalReceipt?.snapshotCheckpoints?.every(
        (point) =>
          point.readerEligible === true && point.expectedBlobMatches === true,
      ) &&
      finalReceipt?.offlineControl?.requestFailed === true &&
      offlineRows.some(
        (row) =>
          typeof row.imageMs === "number" &&
          finalReceipt.cases.some(
            (digest) =>
              digest.kind === row.kind + "-digests" &&
              digest.sourceByteDigest === expected &&
              typeof digest.decodedPixelDigest === "string",
          ),
      );
  }

  const diagnosticOnly =
    flags.includes("--live-network-only") ||
    flags.includes("--live-early-diagnostic") ||
    flags.includes("--live-preflight") ||
    flags.includes("--live-untimed");

  const misses = measured.flatMap((row) => {
    const metrics = [];

    if (!row.imageOnly) {
      metrics.push(["text", row.textMs], ["title", row.titleMs]);

      if (
        row.kind.startsWith("private-") ||
        row.kind === "startup-shell-held" ||
        typeof row.sidebarFirstVisibleMs === "number"
      )
        metrics.push(["firstSidebar", row.sidebarFirstVisibleMs]);
    }

    if (row.imageExpected) metrics.push(["image", row.imageMs]);

    return metrics
      .filter(([, ms]) => typeof ms !== "number" || ms >= 200)
      .map(([metric, ms]) => ({ kind: row.kind, metric, ms: ms ?? null }));
  });

  const unavailable = [
    ...(finalReceipt?.cases ?? [])
      .filter(
        (row) =>
          row.kind.endsWith("-operation-failed") ||
          row.kind.endsWith("-image-observation-failed"),
      )
      .map((row) => row.kind),
    ...(finalReceipt?.error || !finalReceipt?.complete
      ? [finalReceipt?.phase ?? "native-open"]
      : []),
  ];

  for (const kind of unavailable)
    misses.push({ kind, metric: "unobserved", ms: null });

  const assessment = {
    acceptedTiming: !diagnosticOnly && functionalPass,
    budget200ms: {
      met:
        !diagnosticOnly &&
        functionalPass &&
        measured.length > 0 &&
        misses.length === 0,
      misses,
    },
    indexSha256: finalReceipt?.indexSha256,
    functionalPass,
    rows: measured.map((row) => ({
      kind: row.kind,
      textMs: row.textMs,
      imageMs: row.imageMs,
      sidebarMs: row.sidebarMs,
      firstSidebarMs: row.sidebarFirstVisibleMs,
      imageFromLastActionMs: row.imageFromLastActionMs,
      titleMs: row.titleMs,
      within200ms: {
        text: typeof row.textMs === "number" && row.textMs < 200,
        image: typeof row.imageMs === "number" && row.imageMs < 200,
        title: typeof row.titleMs === "number" && row.titleMs < 200,
        firstSidebar:
          typeof row.sidebarFirstVisibleMs === "number" &&
          row.sidebarFirstVisibleMs < 200,
        sidebar: typeof row.sidebarMs === "number" && row.sidebarMs < 200,
      },
    })),
  };

  await writeFile(
    join(output, "assessment.json"),
    JSON.stringify(assessment, null, 2) + "\n",
  );

  if (!functionalPass && !diagnosticOnly) process.exitCode = 1;
  await writeFile(
    join(output, "process.json"),
    JSON.stringify({
      exitCode,
      desktopPreloadVersion: desktopVersion,
      ...compiledDigests,
      hostAtLaunch,
      receiptCompleted,
      timedOut,
      budgetSeconds: budgetMs / 1000,
      privateOutputDiscarded: true,
    }) + "\n",
  );
  console.log(JSON.stringify({ exitCode, timedOut, output }));
} finally {
  await rm(scratch, { recursive: true, force: true });
  await writeFile(
    join(output, "cleanup.json"),
    JSON.stringify({
      disposableProfileRemoved: await access(scratch).then(
        () => false,
        (error) => error.code === "ENOENT",
      ),
    }) + "\n",
  );
}
