import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  formatAppUpdateVersionsDir,
  formatPublicServerUpdateConfigPath,
} from "@omnyo/config/app-update";
import {
  formatNpmRevisionPackageRoot,
  NPM_REVISION_REQUIRED_FILES,
} from "../src/app-update/npm-revision.js";
import {
  checkPublicMacRelease,
  isPublicServerUpdateEnabled,
  parsePublicMacFeedYaml,
  PUBLIC_MAC_APP_ID,
  PUBLIC_MAC_TEAM_ID,
  stagePublicMacRevision,
  type PublicAppUpdateTarget,
} from "../src/app-update/public-revision.js";

const scratchDirs: string[] = [];

afterEach(() => {
  for (const dir of scratchDirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

function scratchDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "omnyo-public-revision-"));
  scratchDirs.push(dir);

  return dir;
}

const VALID_SHA512 = createHash("sha512")
  .update(Buffer.from("mock-zip-bytes"))
  .digest("base64");

function makeFeedYaml(overrides: Record<string, string> = {}): string {
  const values = {
    version: "1.0.346",
    releaseDate: '"2026-12-12T10:00:00.000Z"',
    url: "omnyo-1.0.346-arm64.zip",
    sha512: VALID_SHA512,
    size: "14",
    appId: PUBLIC_MAC_APP_ID,
    teamId: PUBLIC_MAC_TEAM_ID,
    runtimeVersion: "1.0.346",
    protocolVersion: "271",
    ...overrides,
  };

  return [
    `version: ${values.version}`,
    `releaseDate: ${values.releaseDate}`,
    "files:",
    `  - url: ${values.url}`,
    `    sha512: ${values.sha512}`,
    `    size: ${values.size}`,
    "omnyoPrivate:",
    `  appId: ${values.appId}`,
    `  teamId: ${values.teamId}`,
    `  runtimeVersion: ${values.runtimeVersion}`,
    `  protocolVersion: ${values.protocolVersion}`,
    "",
  ].join("\n");
}

function writeUnpackedOmnyoApp(
  extractedDir: string,
  version: string,
  sourceCommit?: string,
): void {
  const packageRoot = join(
    extractedDir,
    "Omnyo.app",
    "Contents",
    "Resources",
    "app.asar.unpacked",
    "node_modules",
    "omnyo-app",
  );

  for (const file of NPM_REVISION_REQUIRED_FILES) {
    mkdirSync(dirname(join(packageRoot, file)), { recursive: true });
    writeFileSync(join(packageRoot, file), "");
  }

  writeFileSync(
    join(packageRoot, "package.json"),
    JSON.stringify({ name: "omnyo-app", version }),
  );

  if (sourceCommit !== undefined) {
    writeFileSync(
      join(packageRoot, "app", "dist", "web-build.json"),
      JSON.stringify({ sourceCommit }),
    );
  }
}

describe("isPublicServerUpdateEnabled", () => {
  it("returns true only on darwin/arm64 with a valid enabled config", () => {
    const dataDir = scratchDir();
    expect(
      isPublicServerUpdateEnabled({
        arch: "arm64",
        dataDir,
        platform: "darwin",
      }),
    ).toBe(false);

    writeFileSync(
      formatPublicServerUpdateConfigPath(dataDir),
      JSON.stringify({ schema: 1, enabled: true, channel: "public-beta" }),
    );

    expect(
      isPublicServerUpdateEnabled({
        arch: "arm64",
        dataDir,
        platform: "darwin",
      }),
    ).toBe(true);
    expect(
      isPublicServerUpdateEnabled({
        arch: "x64",
        dataDir,
        platform: "darwin",
      }),
    ).toBe(false);
    expect(
      isPublicServerUpdateEnabled({
        arch: "arm64",
        dataDir,
        platform: "linux",
      }),
    ).toBe(false);

    writeFileSync(
      formatPublicServerUpdateConfigPath(dataDir),
      JSON.stringify({ schema: 1, enabled: false, channel: "public-beta" }),
    );
    expect(
      isPublicServerUpdateEnabled({
        arch: "arm64",
        dataDir,
        platform: "darwin",
      }),
    ).toBe(false);

    writeFileSync(formatPublicServerUpdateConfigPath(dataDir), "{bad json");
    expect(
      isPublicServerUpdateEnabled({
        arch: "arm64",
        dataDir,
        platform: "darwin",
      }),
    ).toBe(false);
  });
});

describe("parsePublicMacFeedYaml", () => {
  it("parses a valid public-beta-mac.yml feed", () => {
    expect(parsePublicMacFeedYaml(makeFeedYaml())).toEqual({
      appId: PUBLIC_MAC_APP_ID,
      protocolVersion: 271,
      releaseDate: "2026-12-12T10:00:00.000Z",
      runtimeVersion: "1.0.346",
      sha512: VALID_SHA512,
      size: 14,
      teamId: PUBLIC_MAC_TEAM_ID,
      url: "omnyo-1.0.346-arm64.zip",
      version: "1.0.346",
    });
  });

  it.each([
    ["untrusted appId", { appId: "dev.omnyo.private" }],
    ["untrusted teamId", { teamId: "WRONGTEAM1" }],
    ["runtimeVersion mismatch", { runtimeVersion: "1.0.345" }],
    ["path traversal url", { url: "../evil.zip" }],
    ["invalid sha512", { sha512: "not-a-sha512" }],
    ["invalid size", { size: "0" }],
  ])("rejects a feed with %s", (_label, overrides) => {
    expect(() => parsePublicMacFeedYaml(makeFeedYaml(overrides))).toThrow();
  });
});

describe("checkPublicMacRelease", () => {
  it("returns incoming metadata when the public feed is newer", async () => {
    const fetchImpl = vi.fn<typeof fetch>(
      async () => new Response(makeFeedYaml(), { status: 200 }),
    );

    const check = await checkPublicMacRelease({
      currentVersion: "1.0.345",
      fetchImpl,
      minProtocolVersion: 271,
    });

    expect(check).toEqual({
      blocked: null,
      currentVersion: "1.0.345",
      incoming: {
        protocolVersion: 271,
        releaseDate: "2026-12-12T10:00:00.000Z",
        sha512: VALID_SHA512,
        size: 14,
        url: "omnyo-1.0.346-arm64.zip",
        version: "1.0.346",
      },
    });
  });

  it("returns no incoming update when already current", async () => {
    const fetchImpl = vi.fn<typeof fetch>(
      async () => new Response(makeFeedYaml(), { status: 200 }),
    );

    const check = await checkPublicMacRelease({
      currentVersion: "1.0.346",
      fetchImpl,
      minProtocolVersion: 271,
    });

    expect(check).toEqual({
      blocked: null,
      currentVersion: "1.0.346",
      incoming: null,
    });
  });

  it("blocks protocol downgrades and HTTP errors", async () => {
    const olderProtocol = await checkPublicMacRelease({
      currentVersion: "1.0.345",
      fetchImpl: async () =>
        new Response(makeFeedYaml({ protocolVersion: "270" }), { status: 200 }),
      minProtocolVersion: 271,
    });

    expect(olderProtocol.blocked?.reason).toBe("update-unreadable");
    expect(olderProtocol.incoming).toBeNull();

    const httpError = await checkPublicMacRelease({
      currentVersion: "1.0.345",
      fetchImpl: async () => new Response("nope", { status: 503 }),
      minProtocolVersion: 271,
      retryDelayMs: 0,
    });

    expect(httpError.blocked?.reason).toBe("fetch-failed");
    expect(httpError.incoming).toBeNull();
  });

  it("retries once after a transient fetch failure and succeeds", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError("fetch failed"))
      .mockResolvedValueOnce(new Response(makeFeedYaml(), { status: 200 }));

    const check = await checkPublicMacRelease({
      currentVersion: "1.0.345",
      fetchImpl,
      minProtocolVersion: 271,
      retryDelayMs: 0,
    });

    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(check.blocked).toBeNull();
    expect(check.incoming?.version).toBe("1.0.346");
  });

  it("aborts a hung public feed fetch after the per-attempt timeout", async () => {
    const fetchImpl = vi.fn<typeof fetch>(
      (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(init.signal?.reason ?? new Error("aborted"));
          });
        }),
    );

    const check = await checkPublicMacRelease({
      currentVersion: "1.0.345",
      fetchImpl,
      minProtocolVersion: 271,
      retryDelayMs: 0,
      timeoutMs: 15,
    });

    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(check.blocked?.reason).toBe("fetch-failed");
    expect(check.incoming).toBeNull();
  });
});

describe("stagePublicMacRevision", () => {
  const payload = Buffer.from("mock-zip-bytes");
  const commit = "c".repeat(40);

  const target: PublicAppUpdateTarget = {
    kind: "public",
    protocolVersion: 271,
    sha512: VALID_SHA512,
    size: payload.byteLength,
    url: "omnyo-1.0.346-arm64.zip",
    version: "1.0.346",
  };

  it("downloads, verifies, extracts, installs, and reuses cached public runtimes", async () => {
    const dataDir = scratchDir();
    const steps: string[] = [];

    const fetchImpl = vi.fn<typeof fetch>(
      async () => new Response(payload, { status: 200 }),
    );

    const verifyApp = vi.fn(async () => undefined);

    const extractZip = vi.fn(async (_zipPath: string, dest: string) => {
      writeUnpackedOmnyoApp(dest, "1.0.346", commit);
    });

    const first = await stagePublicMacRevision({
      dataDir,
      extractZip,
      fetchImpl,
      minProtocolVersion: 271,
      setStep: (step) => steps.push(step),
      target,
      verifyApp,
    });

    expect(first).toEqual({
      commit,
      kind: "npm",
      packageRoot: formatNpmRevisionPackageRoot(dataDir, "1.0.346"),
      version: "1.0.346",
    });
    expect(verifyApp).toHaveBeenCalledTimes(1);
    expect(steps).toEqual([
      "Downloading public release",
      "Verifying public release",
      "Installing public runtime",
    ]);
    expect(
      existsSync(
        join(formatNpmRevisionPackageRoot(dataDir, "1.0.346"), "package.json"),
      ),
    ).toBe(true);
    expect(readdirSync(formatAppUpdateVersionsDir(dataDir))).toEqual([
      "1.0.346",
    ]);

    const second = await stagePublicMacRevision({
      dataDir,
      extractZip,
      fetchImpl,
      minProtocolVersion: 271,
      target,
      verifyApp,
    });

    expect(second).toEqual(first);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(extractZip).toHaveBeenCalledTimes(1);
  });

  it("rejects digest mismatches and removes temporary staging files", async () => {
    const dataDir = scratchDir();

    await expect(
      stagePublicMacRevision({
        dataDir,
        extractZip: vi.fn(async () => undefined),
        fetchImpl: async () =>
          new Response(Buffer.from("tampered-bytes"), { status: 200 }),
        minProtocolVersion: 271,
        target,
        verifyApp: vi.fn(async () => undefined),
      }),
    ).rejects.toThrow("SHA-512 does not match");

    expect(readdirSync(formatAppUpdateVersionsDir(dataDir))).toEqual([]);
  });
});
