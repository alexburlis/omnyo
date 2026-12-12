import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createPackage } from "@electron/asar";
import { describe, expect, it } from "vitest";
import {
  inspectDownloadedPrivateLinuxUpdate,
  inspectInstalledPrivateLinuxUpdate,
  verifyAppImageContainer,
} from "../src/private-linux-update-artifact.js";

const sha256 = (bytes: Buffer | string) =>
  createHash("sha256").update(bytes).digest("hex");

function createSyntheticAppImage(options?: {
  strippedElf?: boolean;
  badMagic?: boolean;
  badSquashfs?: boolean;
}): Buffer {
  const elfStubSize = 256;
  const elf = Buffer.alloc(elfStubSize);

  if (!options?.badMagic) {
    elf[0] = 0x7f;
    elf[1] = 0x45;
    elf[2] = 0x4c;
    elf[3] = 0x46;
    elf[4] = 2;
    elf[5] = 1;

    if (!options?.strippedElf) {
      elf.writeBigUInt64LE(128n, 40);
      elf.writeUInt16LE(64, 58);
      elf.writeUInt16LE(2, 60);
    }
  }

  const squash = Buffer.alloc(128);

  if (!options?.badSquashfs) {
    squash.write("hsqs", 0, "ascii");
    squash.writeUInt16LE(4, 28);
    squash.writeUInt16LE(0, 30);
  }

  return Buffer.concat([elf, squash]);
}

async function createInstalledLinuxFixture(
  root: string,
  options?: {
    version?: string;
    appId?: "dev.omnyo.beta" | "dev.omnyo.private";
    desktopName?: string;
    tamper?: "binary" | "asar" | "runtime" | "protocol";
  },
) {
  const version = options?.version ?? "1.0.351";
  const appId = options?.appId ?? "dev.omnyo.beta";

  const desktopName = options?.desktopName ?? "@omnyo/desktop";

  const protocolVersion = options?.tamper === "protocol" ? 200 : 270;

  const appRoot = join(root, "linux-arm64-unpacked");
  const resources = join(appRoot, "resources");

  const runtimeRoot = join(
    resources,
    "app.asar.unpacked",
    "node_modules",
    "omnyo-app",
  );

  const asarSource = join(root, "asar-src");

  await mkdir(asarSource, { recursive: true });
  await mkdir(resources, { recursive: true });
  await writeFile(
    join(asarSource, "package.json"),
    JSON.stringify({ name: desktopName, version }),
  );
  const asarPath = join(resources, "app.asar");
  await createPackage(asarSource, asarPath);

  const payloads = [
    {
      path: "package.json",
      bytes: Buffer.from(JSON.stringify({ name: "omnyo-app", version })),
    },
    {
      path: "dist/omnyo-app.js",
      bytes: Buffer.from("export const inert = true;\n"),
    },
    {
      path: "server/dist/index.js",
      bytes: Buffer.from("export const inert = true;\n"),
    },
    {
      path: "host-daemon/dist/index.js",
      bytes: Buffer.from("export const inert = true;\n"),
    },
    {
      path: "app/dist/index.html",
      bytes: Buffer.from("<title>Inert</title>"),
    },
  ];

  for (const payload of payloads) {
    const target = join(runtimeRoot, ...payload.path.split("/"));
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, payload.bytes);
  }

  const files = payloads
    .map(({ path, bytes }) => ({ path, sha256: sha256(bytes) }))
    .sort((a, b) => a.path.localeCompare(b.path, "en"));

  const runtimeSha256 = sha256(JSON.stringify(files));

  await writeFile(
    join(runtimeRoot, "dist", "runtime-identity.json"),
    JSON.stringify({
      schemaVersion: 1,
      runtimeVersion: version,
      hostDaemonProtocolVersion: protocolVersion,
      runtimeSha256,
      files,
    }),
  );

  const executableBytes = Buffer.from("\x7fELF inert linux fixture");
  const executablePath = join(appRoot, "omnyo");
  await writeFile(executablePath, executableBytes);

  const desktopSha256 = sha256(await readFile(asarPath));
  const executableSha256 = sha256(executableBytes);

  await writeFile(
    join(resources, "private-update-identity.json"),
    JSON.stringify({
      schema: 1,
      appId,
      version: version.split("+")[0],
      runtimeVersion: version,
      protocolVersion,
      runtimeSha256,
      executable: "omnyo",
      executableSha256,
      desktopSha256,
    }),
  );

  if (options?.tamper === "binary") {
    await writeFile(executablePath, Buffer.from("\x7fELF tampered"));
  } else if (options?.tamper === "asar") {
    await writeFile(
      asarPath,
      Buffer.concat([await readFile(asarPath), Buffer.from("x")]),
    );
  } else if (options?.tamper === "runtime") {
    await writeFile(
      join(runtimeRoot, "dist", "omnyo-app.js"),
      "export const tampered = true;\n",
    );
  }

  return {
    appRoot,
    version: version.split("+")[0]!,
    runtimeVersion: version,
    protocolVersion,
    appId,
    runtimeSha256,
    desktopSha256,
    executableSha256,
  };
}

describe("private Linux AppImage update artifact verification", () => {
  it("accepts a valid ELF+SquashFS AppImage and verifies exact SHA-512 and metadata", async () => {
    const root = await mkdtemp(join(tmpdir(), "omnyo-linux-artifact-test-"));

    try {
      const bytes = createSyntheticAppImage();
      const file = join(root, "omnyo-1.0.351-arm64.AppImage");
      await writeFile(file, bytes);
      const sha512 = createHash("sha512").update(bytes).digest("base64");

      const release = {
        version: "1.0.351",
        releaseDate: "2026-12-12T00:00:00.000Z",
        files: [
          {
            url: "omnyo-1.0.351-arm64.AppImage",
            sha512,
            size: bytes.length,
          },
        ],
        omnyoPrivate: {
          appId: "dev.omnyo.beta",
          teamId: "",
          platform: "linux" as const,
          runtimeSha256: "a".repeat(64),
          desktopSha256: "b".repeat(64),
          executableSha256: "c".repeat(64),
          runtimeVersion: "1.0.351",
          protocolVersion: 270,
        },
      };

      const artifact = await inspectDownloadedPrivateLinuxUpdate({
        file,
        release,
        currentVersion: "1.0.350",
        expectedAppId: "dev.omnyo.beta",
        expectedProtocolVersion: 270,
      });

      expect(artifact).toEqual({
        version: "1.0.351",
        runtimeVersion: "1.0.351",
        protocolVersion: 270,
        appId: "dev.omnyo.beta",
        teamId: "",
        sha512,
        runtimeSha256: "a".repeat(64),
        desktopSha256: "b".repeat(64),
        executableSha256: "c".repeat(64),
      });

      const stripped = join(root, "stripped.AppImage");
      await writeFile(stripped, createSyntheticAppImage({ strippedElf: true }));
      await expect(verifyAppImageContainer(stripped)).resolves.toBeUndefined();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rejects non-ELF files, missing SquashFS superblocks, digest mismatches, and downgrades", async () => {
    const root = await mkdtemp(join(tmpdir(), "omnyo-linux-artifact-bad-"));

    try {
      const badMagic = join(root, "bad-magic.AppImage");
      await writeFile(badMagic, createSyntheticAppImage({ badMagic: true }));
      await expect(verifyAppImageContainer(badMagic)).rejects.toThrow();

      const badSquashfs = join(root, "bad-squash.AppImage");
      await writeFile(
        badSquashfs,
        createSyntheticAppImage({ badSquashfs: true }),
      );
      await expect(verifyAppImageContainer(badSquashfs)).rejects.toThrow();

      const validBytes = createSyntheticAppImage();
      const validFile = join(root, "valid.AppImage");
      await writeFile(validFile, validBytes);

      const validSha512 = createHash("sha512")
        .update(validBytes)
        .digest("base64");

      const baseRelease = {
        version: "1.0.351",
        releaseDate: "2026-12-12T00:00:00.000Z",
        files: [
          {
            url: "omnyo-1.0.351-arm64.AppImage",
            sha512: validSha512,
            size: validBytes.length,
          },
        ],
        omnyoPrivate: {
          appId: "dev.omnyo.beta",
          teamId: "",
          platform: "linux" as const,
          runtimeSha256: "a".repeat(64),
          desktopSha256: "b".repeat(64),
          executableSha256: "c".repeat(64),
          runtimeVersion: "1.0.351",
          protocolVersion: 270,
        },
      };

      await expect(
        inspectDownloadedPrivateLinuxUpdate({
          file: validFile,
          release: baseRelease,
          currentVersion: "1.0.351",
          expectedAppId: "dev.omnyo.beta",
          expectedProtocolVersion: 270,
        }),
      ).rejects.toThrow("Private Linux update artifact is invalid");

      await expect(
        inspectDownloadedPrivateLinuxUpdate({
          file: validFile,
          release: {
            ...baseRelease,
            files: [
              {
                ...baseRelease.files[0]!,
                sha512: "A".repeat(86) + "==",
              },
            ],
          },
          currentVersion: "1.0.350",
          expectedAppId: "dev.omnyo.beta",
          expectedProtocolVersion: 270,
        }),
      ).rejects.toThrow("Private Linux update artifact is invalid");

      await expect(
        inspectDownloadedPrivateLinuxUpdate({
          file: validFile,
          release: baseRelease,
          currentVersion: "1.0.350",
          expectedAppId: "dev.omnyo.beta",
          expectedProtocolVersion: 271,
        }),
      ).rejects.toThrow("Private Linux update artifact is invalid");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("verifies an installed Linux bundle and rejects tampered binary, asar, or runtime files", async () => {
    const root = await mkdtemp(join(tmpdir(), "omnyo-linux-installed-test-"));

    try {
      const valid = await createInstalledLinuxFixture(join(root, "valid"));
      const inspected = await inspectInstalledPrivateLinuxUpdate(valid.appRoot);

      expect(inspected).toEqual({
        version: valid.version,
        runtimeVersion: valid.runtimeVersion,
        protocolVersion: valid.protocolVersion,
        appId: valid.appId,
        teamId: "",
        sha512: "",
        runtimeSha256: valid.runtimeSha256,
        desktopSha256: valid.desktopSha256,
        executableSha256: valid.executableSha256,
      });

      for (const tamper of ["binary", "asar", "runtime"] as const) {
        const tampered = await createInstalledLinuxFixture(join(root, tamper), {
          tamper,
        });

        await expect(
          inspectInstalledPrivateLinuxUpdate(tampered.appRoot),
        ).rejects.toThrow("Private Linux installed identity is invalid");
      }

      const wrongName = await createInstalledLinuxFixture(
        join(root, "wrong-name"),
        { desktopName: "omnyo-private" },
      );

      await expect(
        inspectInstalledPrivateLinuxUpdate(wrongName.appRoot),
      ).rejects.toThrow("Private Linux installed identity is invalid");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
