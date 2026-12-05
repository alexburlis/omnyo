import {
  chmodSync,
  mkdtempSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  deriveLocalSessionCookieValue,
  deriveLocalCliAuthToken,
  isLoopbackServerUrl,
  LOCAL_AUTH_TOKEN_FILE_NAME,
  LOCAL_AUTH_TOKEN_PREFIX,
  readLocalAuthTokenSync,
  readOrCreateLocalAuthToken,
  rotateLocalAuthToken,
} from "../src/local-auth.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "omnyo-local-auth-test-"));
  tempDirs.push(dir);

  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("local-auth primitive", () => {
  it("separates API credentials from the browser session issuer", () => {
    const issuer = "omnyolt_unit_test_issuer";
    const cli = deriveLocalCliAuthToken(issuer);
    expect(cli).not.toBe(issuer);
    expect(cli).toBe(deriveLocalCliAuthToken(issuer));
    expect(deriveLocalSessionCookieValue(cli)).not.toBe(
      deriveLocalSessionCookieValue(issuer),
    );
  });
  it("creates and reuses a 0600 random local auth token in dataDir", async () => {
    const dataDir = join(makeTempDir(), "state");
    const first = await readOrCreateLocalAuthToken({ dataDir, env: {} });
    expect(first.startsWith(LOCAL_AUTH_TOKEN_PREFIX)).toBe(true);
    expect(first.length).toBe(LOCAL_AUTH_TOKEN_PREFIX.length + 64);

    if (process.platform !== "win32") {
      expect(
        statSync(join(dataDir, LOCAL_AUTH_TOKEN_FILE_NAME)).mode & 0o777,
      ).toBe(0o600);
    }

    const second = await readOrCreateLocalAuthToken({ dataDir, env: {} });
    expect(second).toBe(first);
    expect(readLocalAuthTokenSync({ dataDir, env: {} })).toBe(first);
  });

  it("derives a stable HMAC session cookie value and changes on rotation", async () => {
    const dataDir = makeTempDir();
    const initial = await readOrCreateLocalAuthToken({ dataDir, env: {} });
    const cookieA = deriveLocalSessionCookieValue(initial);
    const cookieB = deriveLocalSessionCookieValue(initial);
    expect(cookieA).toBe(cookieB);
    expect(cookieA.startsWith("v1.")).toBe(true);

    const rotated = await rotateLocalAuthToken({ dataDir });
    expect(rotated).not.toBe(initial);
    expect(deriveLocalSessionCookieValue(rotated)).not.toBe(cookieA);
    expect(readLocalAuthTokenSync({ dataDir, env: {} })).toBe(rotated);
  });

  it("refuses to read symlinks or group/world-readable token files", async () => {
    const dataDir = makeTempDir();
    const target = join(makeTempDir(), "secret");
    writeFileSync(target, "omnyolt_secret\n", { mode: 0o600 });
    symlinkSync(target, join(dataDir, LOCAL_AUTH_TOKEN_FILE_NAME));
    expect(readLocalAuthTokenSync({ dataDir, env: {} })).toBeNull();

    const openDir = makeTempDir();
    const openFile = join(openDir, LOCAL_AUTH_TOKEN_FILE_NAME);
    writeFileSync(openFile, "omnyolt_open\n", { mode: 0o644 });
    chmodSync(openFile, 0o644);
    expect(readLocalAuthTokenSync({ dataDir: openDir, env: {} })).toBeNull();
  });

  it("never returns local auth tokens for non-loopback server URLs", async () => {
    const dataDir = makeTempDir();
    await readOrCreateLocalAuthToken({ dataDir, env: {} });
    expect(
      readLocalAuthTokenSync({
        dataDir,
        env: {},
        serverUrl: "http://127.0.0.1:38886",
      }),
    ).not.toBeNull();
    expect(
      readLocalAuthTokenSync({
        dataDir,
        env: {},
        serverUrl: "http://localhost:38886",
      }),
    ).not.toBeNull();
    expect(
      readLocalAuthTokenSync({
        dataDir,
        env: {},
        serverUrl: "https://alexb.omnyo.link",
      }),
    ).toBeNull();
    expect(
      readLocalAuthTokenSync({
        dataDir,
        env: { OMNYO_LOCAL_AUTH_TOKEN: "omnyolt_override" },
        serverUrl: "https://example.com",
      }),
    ).toBeNull();
    expect(isLoopbackServerUrl("http://[::1]:38886")).toBe(true);
    expect(isLoopbackServerUrl("https://100.120.211.82:38886")).toBe(false);
  });
});
