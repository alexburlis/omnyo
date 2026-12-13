import { execFile } from "node:child_process";
import { statSync } from "node:fs";
import { hostname } from "node:os";
import { promisify } from "node:util";
import { bundle } from "./macos-worker-app.js";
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
  set resultBox to display dialog (item 1 of argv) with title "Set up Omnyo" buttons {(item 2 of argv), (item 3 of argv)} default button 1 giving up after 600
  if gave up of resultBox then return "skip"
  return button returned of resultBox
end run`;

export function consoleActive() {
  return (
    statSync("/dev/console", { throwIfNoEntry: false })?.uid ===
    process.getuid?.()
  );
}

async function ask(message: string, skip: string, next: string) {
  if (!consoleActive())
    throw new Error("Open setup in the signed-in user session");

  const { stdout } = await run(
    "/usr/bin/osascript",
    ["-e", workerChoiceScript, message, skip, next],
    { timeout: 620_000 },
  );

  return stdout.trim() === next;
}

export async function confirmSetup(serverUrl: string, installed: boolean) {
  return ask(
    `${hostname()} is connected to ${new URL(serverUrl).origin}.\n\n${installed ? "Omnyo will check the installed app" : "Omnyo will download the signed Mac app and install it in Applications"} and switch this Mac’s background service when it’s idle. Your pairing and work stay in place.\n\nAgents can use any access already granted to Omnyo. You can choose additional folder access and Spotlight exclusions separately.`,
    "Command line only",
    installed ? "Set up this Mac" : "Install and set up",
  );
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

export async function showSetupResult(folders: string, spotlight: string) {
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
    `This Mac is paired and the Omnyo background service is running. You can close this window.\n\n${access}\n\n${search}`,
  );
}

export async function verifyWorkerChild(dataDir: string) {
  await run(
    process.execPath,
    ["-e", 'require("node:fs").opendirSync(".").closeSync()'],
    { cwd: dataDir, timeout: 10_000 },
  );
}

export async function guideProtectedFolders() {
  if (
    !(await ask(
      "Normal projects can work without Full Disk Access. Grant it only if you trust agents on this Mac to read and change protected data, including mail and messages.",
      "Skip",
      "Open Settings",
    ))
  )
    return "skipped";
  await run("/usr/bin/open", ["-R", bundle]);
  await openMacosPrivacySettings({ permission: "fullDiskAccess" });

  if (
    !(await ask(
      "Drag Omnyo from Finder into Full Disk Access and turn it on. Approve the change in macOS, then check access here. You can finish later if macOS asks you to reopen the app.",
      "Later",
      "Check access",
    ))
  )
    return "skipped";

  const { stdout } = await run(
    process.execPath,
    [
      "-e",
      `
    const fs = require("node:fs");
    for (const folder of ["Mail", "Messages", "Safari"]) {
      try {
        fs.opendirSync(require("node:path").join(require("node:os").homedir(),"Library",folder)).closeSync();
        console.log("accessible");
        break;
      } catch (error) { if (error.code !== "ENOENT") break; }
    }
  `,
    ],
    { timeout: 10_000 },
  );

  if (stdout.trim() === "accessible") return "accessible";

  return "unverified";
}

export const workerSpotlightScript = `on run argv
  set selectedFolders to choose from list argv with title "Spotlight Privacy" with prompt "Choose folders to hide from Spotlight search. You’ll add them in System Settings. Leave your source folders searchable unless you want to hide them." OK button name "Review in Settings" cancel button name "Skip" with multiple selections allowed
  if selectedFolders is false then return ""
  set AppleScript's text item delimiters to linefeed
  return selectedFolders as text
end run`;

export async function guideSpotlight(dataDir: string) {
  if (!consoleActive()) return "skipped";
  const snapshot = await inspectMacosSpotlight({ dataDir });

  const choices = snapshot.recommendedFolders
    .filter(
      (folder) =>
        (!snapshot.exclusionsReadable || !folder.excluded) &&
        !/[\n\r]/u.test(folder.path),
    )
    .map(({ category, path }) => ({ label: `${category} — ${path}`, path }));

  if (!choices.length)
    return snapshot.exclusionsReadable ? "skipped" : "unverified";

  const { stdout } = await run(
    "/usr/bin/osascript",
    ["-e", workerSpotlightScript, ...choices.map(({ label }) => label)],
    { timeout: 600_000 },
  );

  const selected = new Set(stdout.split(/\r?\n/u));

  const paths = choices
    .filter(({ label }) => selected.has(label))
    .map(({ path }) => path);

  if (!paths.length) return "skipped";
  await run("/usr/bin/open", ["-R", ...paths]);
  await openMacosSpotlightSettings();

  if (
    !(await ask(
      "Open Search Privacy or Spotlight Privacy. Drag the selected folders from Finder into the list, then click Done. Omnyo won’t change indexing or rebuild your index.",
      "Later",
      "Check folders",
    ))
  )
    return "skipped";
  const live = await inspectMacosSpotlight({ dataDir });

  if (
    live.exclusionsReadable &&
    paths.every((path) =>
      live.recommendedFolders.some(
        (folder) => folder.path === path && folder.excluded,
      ),
    )
  )
    return "verified";

  return "unverified";
}
