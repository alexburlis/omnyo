import { writeSync } from "node:fs";
import { join } from "node:path";
import { app } from "electron";
import {
  createMacosPermissionGuidanceController,
  type WorkerPanelResult,
} from "./macos-permission-guidance.js";

async function openWorkerPanel() {
  const profile = app.commandLine.getSwitchValue("user-data-dir");

  if (
    !app.isPackaged ||
    !profile ||
    process.execPath !== "/Applications/Omnyo.app/Contents/MacOS/Omnyo"
  )
    throw new Error("Missing isolated worker setup profile");

  app.setPath("userData", profile);
  app.setPath("sessionData", profile);
  app.setActivationPolicy("accessory");
  await app.whenReady();

  const root = app.getAppPath();

  const finish = (result: WorkerPanelResult) => {
    writeSync(1, `omnyo-worker-panel:${result}\n`);
    app.exit(0);
  };

  const controller = createMacosPermissionGuidanceController({
    preloadPath: join(root, "dist", "macos-permission-guidance-preload.cjs"),
    iconPath: join(root, "assets", "icon.png"),
    onWorkerPanelClosed: finish,
    watchingAccess: app.commandLine.hasSwitch("omnyo-watch-full-disk-access"),
  });

  controller.openSettingsWithGuidance("fullDiskAccess");
  setTimeout(() => controller.dismiss(), 600_000).unref();
}

void openWorkerPanel().catch(() => app.exit(1));
