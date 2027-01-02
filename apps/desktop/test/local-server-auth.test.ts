import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  deriveLocalSessionCookieValue,
  LOCAL_AUTH_COOKIE_NAME,
  LOCAL_AUTH_TOKEN_FILE_NAME,
  LOCAL_AUTH_TOKEN_HEADER,
} from "@omnyo/config/local-auth";
import {
  installLocalServerSessionCookie,
  readDesktopLocalAuthHeaders,
  resolveLocalAuthDataDirForServer,
  type DesktopCookieStore,
} from "../src/local-server-auth.js";

const scratchDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    scratchDirs
      .splice(0)
      .map((dir) => rm(dir, { force: true, recursive: true })),
  );
});

describe("resolveLocalAuthDataDirForServer", () => {
  const builtinServerUrl = "http://127.0.0.1:47431";
  const homeDir = "/Users/example";

  const builtinDataDir = join(
    homeDir,
    "Library",
    "Application Support",
    "Omnyo",
    "local-instance",
  );

  it("uses builtinDataDir when targeting the built-in loopback server", () => {
    expect(
      resolveLocalAuthDataDirForServer({
        builtinDataDir,
        builtinServerUrl,
        homeDir,
        serverUrl: "http://127.0.0.1:47431",
      }),
    ).toBe(builtinDataDir);
  });

  it("uses ~/.omnyo when public desktop targets a custom standalone loopback coordinator", () => {
    expect(
      resolveLocalAuthDataDirForServer({
        builtinDataDir,
        builtinServerUrl,
        homeDir,
        serverUrl: "http://127.0.0.1:38886",
      }),
    ).toBe(join(homeDir, ".omnyo"));
  });

  it("keeps builtinDataDir for non-loopback remote origins", () => {
    expect(
      resolveLocalAuthDataDirForServer({
        builtinDataDir,
        builtinServerUrl,
        homeDir,
        serverUrl: "https://app.omnyo.link",
      }),
    ).toBe(builtinDataDir);
  });
});

describe("standalone loopback desktop local auth", () => {
  it("installs the ~/.omnyo session cookie and reads headers for a custom loopback coordinator without mixing builtin tokens", async () => {
    const homeDir = await mkdtemp(join(tmpdir(), "omnyo-desktop-auth-"));
    scratchDirs.push(homeDir);

    const builtinDataDir = join(homeDir, "local-instance");
    const standaloneDataDir = join(homeDir, ".omnyo");
    const builtinToken = "omnyolt_builtin_token_123";
    const standaloneToken = "omnyolt_standalone_token_456";

    await mkdir(builtinDataDir, { recursive: true, mode: 0o700 });
    await mkdir(standaloneDataDir, { recursive: true, mode: 0o700 });
    await writeFile(
      join(builtinDataDir, LOCAL_AUTH_TOKEN_FILE_NAME),
      `${builtinToken}\n`,
      { mode: 0o600 },
    );
    await writeFile(
      join(standaloneDataDir, LOCAL_AUTH_TOKEN_FILE_NAME),
      `${standaloneToken}\n`,
      { mode: 0o600 },
    );

    const customDataDir = resolveLocalAuthDataDirForServer({
      builtinDataDir,
      builtinServerUrl: "http://127.0.0.1:47431",
      homeDir,
      serverUrl: "http://127.0.0.1:38886",
    });

    const installed: Array<{ name: string; url: string; value: string }> = [];

    const cookies: DesktopCookieStore = {
      async set(details) {
        installed.push({
          name: details.name,
          url: details.url,
          value: details.value,
        });
      },
    };

    for (const target of [
      { dataDir: customDataDir, serverUrl: "https://example.test" },
      {
        dataDir: join(homeDir, "missing"),
        serverUrl: "http://127.0.0.1:38886",
      },
    ]) {
      expect(
        await installLocalServerSessionCookie({ cookies, ...target }),
      ).toBe(false);
    }

    expect(installed).toEqual([]);

    const ok = await installLocalServerSessionCookie({
      cookies,
      dataDir: customDataDir,
      serverUrl: "http://127.0.0.1:38886",
      windowUrl: "https://example.test",
    });

    expect(ok).toBe(true);
    expect(installed).toEqual([
      {
        name: LOCAL_AUTH_COOKIE_NAME,
        url: "http://127.0.0.1:38886",
        value: deriveLocalSessionCookieValue(standaloneToken),
      },
    ]);

    expect(
      readDesktopLocalAuthHeaders({
        dataDir: customDataDir,
        serverUrl: "http://127.0.0.1:38886",
      }),
    ).toEqual({
      [LOCAL_AUTH_TOKEN_HEADER]: standaloneToken,
    });

    expect(
      readDesktopLocalAuthHeaders({
        dataDir: resolveLocalAuthDataDirForServer({
          builtinDataDir,
          builtinServerUrl: "http://127.0.0.1:47431",
          homeDir,
          serverUrl: "http://127.0.0.1:47431",
        }),
        serverUrl: "http://127.0.0.1:47431",
      }),
    ).toEqual({
      [LOCAL_AUTH_TOKEN_HEADER]: builtinToken,
    });
  });
});
