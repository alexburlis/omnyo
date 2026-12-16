import { verifySpotlightWithAdmin } from "@omnyo/config/macos-spotlight";
import { spotlightChoices, spotlightVerified } from "@omnyo/domain";
import { execFile } from "node:child_process";
import { statSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  bundle,
  bundleForMode,
  executable,
  installedApp,
  verifyWorkerApp,
  type MacInstallMode,
} from "./macos-worker-app.js";
import {
  resolveFullDiskAccessStatus,
  standaloneBundle,
} from "./macos-permissions.js";
import { openMacosPrivacySettings } from "./macos-launch-agent-repair.js";
import {
  inspectMacosSpotlight,
  openMacosSpotlightSettings,
} from "./macos-spotlight.js";

const run = promisify(execFile);

export const workerChoiceScript = `on run argv
  if (count of argv) is 1 then
    display dialog (item 1 of argv) with title "Set up Omnyo" buttons {"Done"} default button 1 giving up after 120
    return "done"
  end if
  if (count of argv) is 2 then
    display dialog (item 1 of argv) with title "Full Disk Access" buttons {(item 2 of argv)} giving up after 600
    return "skip"
  end if
  try
    set resultBox to display dialog (item 1 of argv) with title "Set up Omnyo" buttons {(item 2 of argv), (item 3 of argv)} giving up after 600
  on error number -128
    return "skip"
  end try
  if gave up of resultBox then return "skip"
  return button returned of resultBox
end run`;

export function consoleActive() {
  return (
    statSync("/dev/console", { throwIfNoEntry: false })?.uid ===
    process.getuid?.()
  );
}

async function choose(message: string, first: string, second: string) {
  if (!consoleActive())
    throw new Error("Open setup in the signed-in user session");

  const { stdout } = await run(
    "/usr/bin/osascript",
    ["-e", workerChoiceScript, message, first, second],
    { timeout: 620_000 },
  );

  return stdout.trim();
}

async function ask(message: string, skip: string, next: string) {
  return (await choose(message, skip, next)) === next;
}

export async function confirmSetup(
  serverUrl: string,
  arch = process.arch,
): Promise<MacInstallMode | null> {
  const worker = "Worker only";
  const desktop = "Full Desktop";
  const intro = `${hostname()} is paired with ${new URL(serverUrl).origin}.\n\nWorker only runs jobs in the background. Check status in Terminal. No chat window.`;

  if (arch !== "arm64" && !(await installedApp(bundleForMode("desktop")))) {
    const accepted = await ask(
      `${intro}\n\nFull Desktop requires Apple silicon for automatic installation. Setup keeps your pairing and uses Omnyo Worker’s existing permissions when the Mac is idle.`,
      "Skip",
      worker,
    );

    return accepted ? "worker" : null;
  }

  const choice = await choose(
    `${intro}\n\nFull Desktop also lets you manage chats on this Mac.\n\nBoth keep your pairing. Setup installs the selected app if needed and uses its existing permissions when the Mac is idle.`,
    worker,
    desktop,
  );

  if (choice === worker) return "worker";

  if (choice === desktop) return "desktop";

  return null;
}

async function inform(message: string) {
  if (consoleActive())
    await run("/usr/bin/osascript", ["-e", workerChoiceScript, message], {
      timeout: 130_000,
    });
}

export async function showSetupProblem(message: string) {
  await inform(
    `${message}\n\nKeep your pairing. Choose Finish setup in Machines to try again.`,
  );
}

export async function showSetupResult(
  folders: string,
  spotlight: string,
  hostId: string,
) {
  const access =
    folders === "accessible"
      ? "A background task could open a protected folder."
      : folders === "skipped"
        ? "Protected folder access was skipped."
        : "Check Full Disk Access in System Settings. Omnyo couldn’t verify it.";

  const search =
    spotlight === "verified"
      ? "Spotlight exclusions were verified."
      : spotlight === "skipped"
        ? "Spotlight review was skipped."
        : "Review the folders in Spotlight Privacy. Omnyo couldn’t verify them.";

  await inform(
    `This Mac is paired and the Omnyo background service is running. ${bundle === standaloneBundle ? `To verify the worker in Terminal, run\n${executable} status ${hostId}` : "Open Omnyo in Applications to manage chats."}\n\n${access}\n\n${search}`,
  );
}

export async function verifyWorkerChild(dataDir: string) {
  await run(
    process.execPath,
    ["-e", 'require("node:fs").opendirSync(".").closeSync()'],
    { cwd: dataDir, timeout: 10_000 },
  );
}

function probeAccess(mode: "once" | "watch") {
  return run(
    process.execPath,
    [
      "-e",
      `
      const fs = require("node:fs");
      const library = require("node:path").join(require("node:os").homedir(), "Library");
      const owner = process.ppid;
      const deadline = Date.now() + 600_000;
      function check() {
        for (const folder of ["Mail", "Messages", "Safari"]) {
          try {
            fs.opendirSync(require("node:path").join(library,folder)).closeSync();
            console.log("accessible");
            return;
          } catch (error) {
            if (error.code !== "ENOENT") break;
          }
        }
        if (process.argv[1] === "watch" && process.ppid === owner && Date.now() < deadline)
          setTimeout(check, 750);
      }
      check();
      `,
      mode,
    ],
    { timeout: mode === "once" ? 10_000 : 610_000 },
  );
}

async function hasAccess() {
  const { stdout } = await probeAccess("once");

  return stdout.trim() === "accessible";
}

async function watchAccess(prompt: ReturnType<typeof probeAccess>) {
  const watcher = probeAccess("watch");

  const result = await Promise.race([
    prompt.then(
      ({ stdout }) => ({ kind: "prompt" as const, stdout }),
      () => ({ kind: "unavailable" as const }),
    ),
    watcher.then(
      ({ stdout }) => ({
        kind:
          stdout.trim() === "accessible"
            ? ("accessible" as const)
            : ("unverified" as const),
      }),
      () => ({ kind: "unverified" as const }),
    ),
  ]);

  const remaining =
    result.kind === "prompt" || result.kind === "unavailable"
      ? watcher
      : prompt;

  remaining.child.kill();
  await Promise.allSettled([remaining]);

  return result;
}

async function guideWithSettings(message: string) {
  await openMacosPrivacySettings({ permission: "fullDiskAccess" });

  if (!consoleActive()) return "skipped";

  const result = await watchAccess(
    run(
      "/usr/bin/osascript",
      [
        "-e",
        workerChoiceScript,
        message + " Setup continues automatically.",
        "Skip",
      ],
      { timeout: 620_000 },
    ),
  );

  if (result.kind === "prompt") return "skipped";

  return result.kind === "unavailable" ? "unverified" : result.kind;
}

async function requestWorkerAccess() {
  await verifyWorkerApp();

  if (!consoleActive()) return "skipped";

  if (await hasAccess()) return "accessible";

  if (bundle === standaloneBundle) {
    return guideWithSettings(
      "Turn on Omnyo Worker under Full Disk Access. If it’s missing, click + and choose /Applications/OmnyoWorker.app.",
    );
  }

  let profile: string | undefined;

  try {
    const marker = await run(
      "/usr/bin/plutil",
      [
        "-extract",
        "OmnyoWorkerDragPanel",
        "raw",
        "-o",
        "-",
        join(bundle, "Contents/Info.plist"),
      ],
      { timeout: 5000 },
    );

    if (marker.stdout.trim() !== "1") return "unavailable";

    profile = await mkdtemp(join(tmpdir(), "omnyo-worker-panel-"));
    const { HOME, USER, LOGNAME, TMPDIR, LANG } = process.env;

    const result = await watchAccess(
      run(
        executable,
        [
          "--omnyo-worker-full-disk-access",
          `--user-data-dir=${profile}`,
          "--omnyo-watch-full-disk-access",
        ],
        {
          timeout: 620_000,
          env: {
            HOME,
            USER,
            LOGNAME,
            TMPDIR,
            LANG,
            PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
          },
        },
      ),
    );

    if (result.kind !== "prompt") return result.kind;

    const replies = result.stdout
      .split(/\r?\n/u)
      .filter((line) => line.startsWith("omnyo-worker-panel:"));

    if (replies.length !== 1) return "unavailable";

    if (replies[0] === "omnyo-worker-panel:check")
      return (await hasAccess()) ? "accessible" : "unverified";

    if (replies[0] === "omnyo-worker-panel:skip") return "skipped";

    return "unavailable";
  } catch {
    return "unavailable";
  } finally {
    if (profile) await rm(profile, { recursive: true, force: true });
  }
}

async function guideWithFinder() {
  if (
    !(await ask(
      "The drag panel is unavailable in this copy of Omnyo. You can drag the app from Finder instead.",
      "Skip",
      "Show in Finder",
    ))
  )
    return "skipped";
  await run("/usr/bin/open", ["-R", bundle]);

  return guideWithSettings(
    "Drag Omnyo from Finder into Full Disk Access and turn it on.",
  );
}

export async function guideProtectedFolders() {
  if (!consoleActive()) return "skipped";

  if (resolveFullDiskAccessStatus() === "granted" && (await hasAccess()))
    return "accessible";

  if (
    !(await ask(
      "Normal projects can work without Full Disk Access. Grant it only if you trust agents on this Mac to read and change protected data, including mail and messages.",
      "Skip",
      "Open Settings",
    ))
  )
    return "skipped";

  const choice = await requestWorkerAccess();

  return choice === "unavailable" ? guideWithFinder() : choice;
}

export const workerSpotlightScript = `on run argv
  set recommendedCount to (item 1 of argv) as integer
  set folderList to items 2 thru -1 of argv
  set preselected to {}
  if recommendedCount > 0 then set preselected to items 1 thru recommendedCount of folderList
  set selectedFolders to choose from list folderList with title "Reduce Spotlight indexing" with prompt "Omnyo writes logs, databases and caches as you work. Choose folders to exclude in Search Privacy. Their contents won’t appear in Spotlight. Only Omnyo folders are preselected." default items preselected OK button name "Open Settings" cancel button name "Skip" with multiple selections allowed and empty selection allowed
  if selectedFolders is false then return ""
  set AppleScript's text item delimiters to linefeed
  return selectedFolders as text
end run`;

export async function guideSpotlight(dataDir: string) {
  if (!consoleActive()) return "skipped";
  const snapshot = await inspectMacosSpotlight({ dataDir, onboarding: true });

  if (snapshot.indexingState === "disabled") return "skipped";
  const choices = spotlightChoices(snapshot);

  if (!choices.length || !consoleActive()) return "skipped";

  const { stdout } = await run(
    "/usr/bin/osascript",
    [
      "-e",
      workerSpotlightScript,
      String(choices.filter((c) => c.recommended).length),
      ...choices.map(({ label }) => label),
    ],
    { timeout: 600_000 },
  );

  const selected = new Set(stdout.split(/\r?\n/u));

  const paths = choices
    .filter(({ label }) => selected.has(label))
    .map(({ path }) => path);

  if (!paths.length || !consoleActive()) return "skipped";
  await run("/usr/bin/open", ["-R", ...paths]);
  await openMacosSpotlightSettings();

  const instructions =
    "Drag the selected folders from Finder into Search Privacy in Spotlight settings, then click Done.";

  if (!snapshot.exclusionsReadable) {
    const verify = await ask(
      instructions +
        " To check the saved list once, choose Verify and approve the macOS administrator prompt.",
      "Continue without checking",
      "Verify",
    );

    if (!verify || !consoleActive()) return "unverified";
    const current = await inspectMacosSpotlight({ dataDir, onboarding: true });

    if (spotlightVerified(current, paths)) return "verified";

    if (current.exclusionsReadable || !consoleActive()) return "unverified";

    return (await verifySpotlightWithAdmin(paths)) === "verified"
      ? "verified"
      : "unverified";
  }

  const prompt = run(
    "/usr/bin/osascript",
    [
      "-e",
      workerChoiceScript,
      instructions + " Omnyo will check automatically.",
      "Later",
      "Continue",
    ],
    { timeout: 620_000 },
  );

  let timer: NodeJS.Timeout | undefined;
  let closed = false;

  const check = async () =>
    spotlightVerified(
      await inspectMacosSpotlight({ dataDir, onboarding: true }),
      paths,
    );

  const automatic = new Promise<"verified">((resolve, reject) => {
    const poll = () => {
      timer = setTimeout(() => {
        void check().then((verified) => {
          if (verified) resolve("verified");
          else if (!closed) poll();
        }, reject);
      }, 3000);
    };

    poll();
  });

  try {
    const result = await Promise.race([automatic, prompt]);

    if (result === "verified") return result;

    if (result.stdout.trim() !== "Continue") return "skipped";

    return (await check()) ? "verified" : "unverified";
  } finally {
    closed = true;
    clearTimeout(timer);
    prompt.child.kill();
    await Promise.allSettled([prompt]);
  }
}
