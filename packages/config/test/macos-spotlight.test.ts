import { afterEach, expect, it, vi } from "vitest";
import {
  verifySpotlightWithAdmin,
  isPathExcludedByList,
} from "../src/macos-spotlight.js";

const run = vi.hoisted(() => vi.fn());

vi.mock("node:child_process", async () => {
  const { promisify } = await import("node:util");

  return { execFile: Object.assign(vi.fn(), { [promisify.custom]: run }) };
});

afterEach(() => run.mockReset());

it("matches data volume aliases and exact path components", () => {
  expect(
    isPathExcludedByList("/Users/test/.omnyo/db", [
      "/System/Volumes/Data/Users/test/.omnyo/",
    ]),
  ).toBe(true);
  expect(
    isPathExcludedByList("/Users/test/.omnyo-other", ["/Users/test/.omnyo"]),
  ).toBe(false);
  expect(isPathExcludedByList("/Users/test/.omnyo", [""])).toBe(false);
});

it("trims only trailing slashes and ignores volume roots", () => {
  const slashes = "/".repeat(10_000);
  const folder = "/Users/test/.omnyo";

  expect(isPathExcludedByList(folder + slashes, [folder + "/"])).toBe(true);
  expect(isPathExcludedByList(folder, [folder + slashes + "db"])).toBe(false);
  expect(isPathExcludedByList(folder, [slashes, "/System/Volumes/Data/"])).toBe(
    false,
  );
});

it.skipIf(process.platform !== "darwin")(
  "checks every folder with one fixed read and no interpolated paths",
  async () => {
    const folders = [
      "/Users/test/.omnyo",
      "/Users/test/Library/Application Support/Omnyo Private",
    ];

    run
      .mockResolvedValueOnce({ stdout: JSON.stringify(folders) })
      .mockResolvedValueOnce({ stdout: JSON.stringify(folders.slice(0, 1)) });
    expect(await verifySpotlightWithAdmin(folders)).toBe("verified");
    expect(await verifySpotlightWithAdmin(folders)).toBe("missing");
    expect(run).toHaveBeenCalledTimes(2);
    expect(run.mock.calls[0]).toEqual(run.mock.calls[1]);
    const [file, args] = run.mock.calls[0]!;
    expect(file).toBe("/usr/bin/osascript");
    expect(args[1]).toContain(
      'do shell script "/usr/bin/mdutil -P /System/Volumes/Data | /usr/bin/plutil -extract Exclusions json -o - -"',
    );
    expect(args[1]).not.toContain("/Users");
  },
);

it.skipIf(process.platform !== "darwin")(
  "fails closed on cancellation, invalid lists, and simultaneous requests",
  async () => {
    const folders = ["/Users/test/.omnyo"];
    run
      .mockRejectedValueOnce(new Error("User canceled. (-128)"))
      .mockResolvedValueOnce({ stdout: "invalid" })
      .mockResolvedValueOnce({ stdout: '["/Users/test",1]' });
    const check = verifySpotlightWithAdmin(folders);
    expect(await verifySpotlightWithAdmin(folders)).toBe("unavailable");
    expect(await check).toBe("cancelled");
    expect(await verifySpotlightWithAdmin(folders)).toBe("unavailable");
    expect(await verifySpotlightWithAdmin(folders)).toBe("unavailable");
    expect(await verifySpotlightWithAdmin([])).toBe("unavailable");
    expect(run).toHaveBeenCalledTimes(3);
  },
);
