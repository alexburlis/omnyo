import assert from "node:assert/strict";
import test from "node:test";
import { verifyPublicDownload } from "./public-mac-download.mjs";

const name = "Omnyo-macOS.zip";

const url = `https://github.com/owner/repo/releases/download/macos/${name}`;

const sha256 = "a".repeat(64);

const previousSha256 = "b".repeat(64);

function fixture(...downloads) {
  const requests = [];
  const waits = [];

  const effects = {
    downloadSha256: async (target, options) => {
      const outcome =
        downloads[Math.min(requests.length, downloads.length - 1)];

      requests.push({ target, ...options });

      if (outcome instanceof Error) throw outcome;

      return outcome;
    },
    sleep: async (ms) => waits.push(ms),
  };

  return {
    requests,
    waits,
    verify: () => verifyPublicDownload({ effects, url, name, sha256 }),
  };
}

test("succeeds on the first matching public digest without waiting", async () => {
  const { requests, waits, verify } = fixture(sha256);

  await verify();

  assert.equal(requests.length, 1);
  assert.equal(requests[0].target, url);
  assert.equal(requests[0].allowMissing, true);
  assert.equal(requests[0].signal.aborted, false);
  assert.deepEqual(waits, []);
});

test("waits through 404, stale public bytes, and transient transport errors", async () => {
  const unavailable = Object.assign(new Error("unavailable"), { status: 503 });

  const { requests, waits, verify } = fixture(
    null,
    previousSha256,
    new TypeError("fetch failed"),
    unavailable,
    sha256,
  );

  await verify();

  assert.equal(requests.length, 5);
  assert.deepEqual(waits, [2_000, 4_000, 8_000, 10_000]);
});

test("rejects persistently stale or missing public bytes within the visibility window", async () => {
  for (const digest of [previousSha256, null]) {
    const { requests, waits, verify } = fixture(digest);

    await assert.rejects(verify, {
      message: `Published ${name} differs from the local file`,
    });

    assert.ok(requests.length > 1 && requests.length <= 20);
    assert.ok(waits.reduce((total, ms) => total + ms, 0) <= 180_000);
  }
});

test("fails immediately on a permanent HTTP error", async () => {
  const forbidden = Object.assign(new Error("forbidden"), { status: 403 });
  const { requests, waits, verify } = fixture(forbidden);

  await assert.rejects(verify, (error) => error === forbidden);

  assert.equal(requests.length, 1);
  assert.deepEqual(waits, []);
});
