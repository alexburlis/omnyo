import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { z } from "zod";

const execFileAsync = promisify(execFile);

const desktopPackageRoot = process.cwd();

const printedConfigSchema = z
  .object({
    appId: z.string(),
    artifactName: z.string(),
    extraMetadata: z.object({ name: z.string() }).optional(),
    nsis: z.object({
      guid: z.string().optional(),
      oneClick: z.boolean(),
      perMachine: z.boolean(),
    }),
    win: z.object({
      icon: z.string(),
      target: z.array(
        z.object({ arch: z.array(z.string()), target: z.string() }),
      ),
    }),
  })
  .passthrough();

async function printConfig(args: string[], channel: string) {
  const { stdout } = await execFileAsync(
    process.execPath,
    ["scripts/run-electron-builder.mjs", ...args, "--print-config"],
    {
      cwd: desktopPackageRoot,
      env: {
        OMNYO_DESKTOP_RELEASE_CHANNEL: channel,
        PATH: process.env.PATH,
      },
    },
  );

  return printedConfigSchema.parse(JSON.parse(stdout));
}

describe("electron-builder Windows config", () => {
  it("builds a per-user x64 NSIS installer named after the product", async () => {
    const config = await printConfig(["--win", "--x64"], "latest");

    expect(config.win.target).toEqual([{ arch: ["x64"], target: "nsis" }]);
    expect(config.win.icon).toBe("assets/icon.png");
    expect(config.nsis).toEqual({
      guid: "11c43a4e-5f09-59c3-a447-6f25f5982512",
      oneClick: true,
      perMachine: false,
    });
    expect(config.appId).toBe("dev.omnyo.private");
    expect(config.artifactName).toMatch(/^omnyo-private-/);
    expect(config.extraMetadata).toEqual({ name: "omnyo-private" });
  });

  it("keeps the nightly install apart from the stable one", async () => {
    const config = await printConfig(["--win", "--x64"], "nightly");

    expect(config.win.icon).toBe("assets/icon-nightly.png");
    expect(config.appId).toBe("dev.omnyo.private.nightly");
    expect(config.artifactName).toMatch(/^omnyo-private-nightly-/);
    expect(config.extraMetadata).toEqual({ name: "omnyo-private-nightly" });
    expect(config.nsis).not.toHaveProperty("guid");
  });

  it("leaves the package name alone for other platforms", async () => {
    const config = await printConfig(["--linux", "--x64"], "latest");

    expect(config.appId).toBe("dev.omnyo.private");
    expect(config.artifactName).toMatch(/^omnyo-private-/);
    expect(config.extraMetadata).toBeUndefined();
  });

  it("supports public-beta Windows x64, Windows arm64, Linux x64, and Linux arm64 configs", async () => {
    const winX64 = await printConfig(["--win", "--x64"], "public-beta");
    expect(winX64.appId).toBe("dev.omnyo.beta");
    expect(winX64.win.target).toEqual([{ arch: ["x64"], target: "nsis" }]);
    expect(winX64.extraMetadata).toEqual({ name: "omnyo" });
    expect(winX64.nsis.guid).toBe("d8d4a6e2-6d3c-4f2b-9c8a-4e1a8f5e3b10");
    expect(winX64.artifactName).toMatch(
      /^omnyo-\d+\.\d+\.\d+-\$\{arch\}\.\$\{ext\}$/,
    );

    const winArm64 = await printConfig(["--win", "--arm64"], "public-beta");
    expect(winArm64.win.target).toEqual([{ arch: ["arm64"], target: "nsis" }]);
    expect(winArm64.appId).toBe("dev.omnyo.beta");

    const linuxArm64 = await printConfig(["--linux", "--arm64"], "public-beta");
    expect(linuxArm64.appId).toBe("dev.omnyo.beta");
    expect(
      (linuxArm64 as { linux?: { executableName?: string; target?: unknown } })
        .linux,
    ).toMatchObject({
      executableName: "omnyo",
      target: [{ arch: ["arm64"], target: "AppImage" }],
    });
  });
});
