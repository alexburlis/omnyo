import { it, expect, vi } from "vitest";
import { guardedStop, appleTarget, androidTarget, hasViewer } from "../device-runtime";

it.each(["changed", "client", "viewer", "uncertain", "gone", "pair", "foreign", "booting"])(
  "refuses %s without a shutdown call",
  async (reason) => {
    const issue = vi.fn();
    expect(
      await guardedStop(
        async () => reason,
        issue,
        async () => true,
      ),
    ).toBe("uncertain");
    expect(issue).not.toHaveBeenCalled();
  },
);

it("dispatches exactly once and requires fresh confirmation", async () => {
  const issue = vi.fn();
  expect(
    await guardedStop(
      async () => null,
      issue,
      async () => false,
    ),
  ).toBe("uncertain");
  expect(issue).toHaveBeenCalledTimes(1);
});

it("requires a complete managed simulator identity", () => {
  expect(
    appleTarget(
      "launchd_sim /Users/test/Library/Developer/CoreSimulator/Devices/07C55E9A-9ECE-49F6-9D98-5495FBF003A6/data/var/run/launchd_bootstrap.plist",
    ),
  ).toBe("07C55E9A-9ECE-49F6-9D98-5495FBF003A6");
  expect(appleTarget("launchd_sim /tmp/other")).toBeNull();
  expect(androidTarget("qemu -avd medium_phone -port 5556")).toBe("medium_phone");
  expect(androidTarget("qemu -avd ../other")).toBeNull();
});

it("distinguishes a viewer from the idle Xcode Service", () => {
  expect(
    hasViewer(
      "/Applications/Xcode.app/Contents/Developer/Library/Xcode/Agents/Xcode Service.app/Contents/MacOS/Xcode Service",
      "apple",
    ),
  ).toBe(false);
  expect(
    hasViewer("/Applications/Xcode.app/Contents/Developer/usr/bin/xcodebuild test", "apple"),
  ).toBe(true);
  expect(
    hasViewer("/Applications/Xcode.app/Contents/Developer/usr/bin/xcodebuild test", "android"),
  ).toBe(false);
  expect(
    hasViewer(
      "/Applications/Xcode.app/Contents/Applications/DeviceHub.app/Contents/MacOS/DeviceHub",
      "apple",
    ),
  ).toBe(true);
});
