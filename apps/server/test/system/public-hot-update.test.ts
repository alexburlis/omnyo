import { generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, expect, it, vi } from "vitest";
import {
  hotAssetName,
  hotDigest,
  hotMessage,
  hotPointerName,
  type PublicHotManifest,
} from "@omnyo/host-daemon-contract/public-hot-update";
import { checkPublicHotUpdate } from "../../src/services/system/public-hot-update.js";
import { WebUpdateService } from "../../src/services/system/web-update.js";

const baseCommit = "a".repeat(40);

const sourceCommit = "c".repeat(40);

const compatibilityHash = "b".repeat(64);

const { publicKey, privateKey } = generateKeyPairSync("ed25519");

const dirs: string[] = [];

afterEach(() => {
  vi.unstubAllGlobals();

  for (const path of dirs.splice(0))
    rmSync(path, { recursive: true, force: true });
});

function fixture() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "public-hot-")));
  dirs.push(dir);
  const data = new Map<string, Buffer>();

  const fetch = vi.fn(async (url: string) => {
    const bytes = data.get(url.split("/").at(-1)!);

    return bytes
      ? new Response(Uint8Array.from(bytes))
      : new Response(null, { status: 404 });
  });

  vi.stubGlobal("fetch", fetch);

  const build = (commit: string) => {
    const bytes = Buffer.from(
      '<meta name="omnyo-web-source" content="' + commit + '">',
    );

    return {
      build: {
        schema: 1,
        sourceCommit: commit,
        compatibilityHash,
        files: [
          { path: "index.html", size: bytes.length, sha256: hotDigest(bytes) },
        ],
      },
      contents: [bytes.toString("base64")],
    };
  };

  const baseline = build(baseCommit);
  writeFileSync(join(dir, "web-build.json"), JSON.stringify(baseline.build));
  writeFileSync(
    join(dir, "index.html"),
    Buffer.from(baseline.contents[0]!, "base64"),
  );

  function asset(payload: unknown) {
    const bytes = gzipSync(JSON.stringify(payload));
    const digest = hotDigest(bytes);
    data.set(hotAssetName(digest), bytes);

    return { sourceCommit, digest, size: bytes.length };
  }

  const web = asset(build(sourceCommit));

  const plugin = {
    id: "chat-topics",
    ...asset({
      files: [{ path: "package.json", sha256: "a".repeat(64), base64: "e30=" }],
    }),
  };

  const manifest: Extract<PublicHotManifest, { schema: 1 }> = {
    schema: 1,
    sequence: 2,
    slot: 0,
    baseCommit,
    sourceCommit,
    compatibilityHash,
    web,
    plugins: [],
  };

  function publish(
    changes: Partial<Extract<PublicHotManifest, { schema: 1 }>> = {},
  ) {
    const next = { ...manifest, ...changes };

    const signature = sign(null, hotMessage(next), privateKey).toString(
      "base64",
    );

    data.set(
      hotPointerName(baseCommit, next.slot),
      Buffer.from(JSON.stringify({ manifest: next, signature })),
    );
  }

  const notify = vi.fn();
  const webUpdate = new WebUpdateService(dir, dir, () => false, notify);
  const apply = vi.fn(async (): Promise<"deferred" | "updated"> => "updated");

  const deps = {
    dataDir: dir,
    webUpdate,
    pluginService: { applyPublicBuiltinUpdate: apply },
    pluginArtifact: (): string | null => "bundled",
    warn: vi.fn(),
    blocked: () => false,
  };

  const check = () =>
    checkPublicHotUpdate(deps, new AbortController().signal, [publicKey]);

  return {
    check,
    fetch,
    notify,
    webUpdate,
    publish,
    data,
    web,
    plugin,
    deps,
    apply,
  };
}

it("activates a verified shell once and rejects replay and same-sequence conflicts", async () => {
  const f = fixture();
  await f.check();
  expect(await f.webUpdate.activeSourceCommit()).toBe(baseCommit);
  f.publish();
  await f.check();
  expect(await f.webUpdate.activeSourceCommit()).toBe(sourceCommit);
  await f.check();
  expect(f.notify).toHaveBeenCalledTimes(1);
  expect(f.fetch).toHaveBeenCalledTimes(7);
  f.publish({ sequence: 1 });
  await expect(f.check()).rejects.toThrow(/Stale/u);
  f.publish({ web: null });
  await expect(f.check()).rejects.toThrow(/conflicting/u);
  expect(await f.webUpdate.activeSourceCommit()).toBe(sourceCommit);
});

it("uses the highest signed sequence and holds it through a failed publication", async () => {
  const f = fixture();
  f.publish({ sequence: 2, slot: 0, web: null });
  f.publish({ sequence: 5, slot: 1 });
  await f.check();
  expect(await f.webUpdate.activeSourceCommit()).toBe(sourceCommit);
  f.data.delete(hotPointerName(baseCommit, 0));
  await f.check();
  expect(f.notify).toHaveBeenCalledTimes(1);
  f.publish({ sequence: 5, slot: 0, web: null });
  await expect(f.check()).rejects.toThrow(/Conflicting/u);
  f.data.set(
    hotPointerName(baseCommit, 0),
    f.data.get(hotPointerName(baseCommit, 1))!,
  );
  await expect(f.check()).rejects.toThrow(/slot/u);
});

it("refuses incompatible, tampered, and corrupt updates before activation", async () => {
  const f = fixture();
  f.publish({ compatibilityHash: "0".repeat(64) });
  await expect(f.check()).rejects.toThrow(/Incompatible/u);
  f.publish({ baseCommit: sourceCommit });
  await expect(f.check()).rejects.toThrow(/Untrusted/u);
  f.publish();
  const name = hotPointerName(baseCommit);
  f.data.set(
    name,
    Buffer.from(
      f.data.get(name)!.toString().replace('"sequence":2', '"sequence":3'),
    ),
  );
  await expect(f.check()).rejects.toThrow(/Untrusted/u);
  f.publish();
  f.data.set(hotAssetName(f.web.digest), Buffer.from("invalid"));
  await expect(f.check()).rejects.toThrow(/Invalid public hot asset/u);
  expect(await f.webUpdate.activeSourceCommit()).toBe(baseCommit);
  expect(f.notify).not.toHaveBeenCalled();
});

it("honors holds, defers busy plugins and avoids immediate replays across generations", async () => {
  const f = fixture();
  f.publish({ web: null, plugins: [f.plugin] });
  f.deps.blocked = () => true;
  await f.check();
  expect(f.fetch).not.toHaveBeenCalled();
  f.deps.blocked = () => false;
  f.deps.pluginArtifact = () => null;
  await f.check();
  expect(f.apply).not.toHaveBeenCalled();
  f.deps.pluginArtifact = () => "packaged";
  f.apply
    .mockResolvedValueOnce("deferred")
    .mockRejectedValueOnce(new Error("rolled back"));
  await f.check();
  await f.check();
  await f.check();
  expect(f.apply).toHaveBeenCalledTimes(2);
  expect(f.deps.warn).toHaveBeenCalledTimes(1);
  f.publish({ sequence: 3, plugins: [f.plugin] });
  await f.check();
  expect(f.apply).toHaveBeenCalledTimes(2);
  expect(await f.webUpdate.activeSourceCommit()).toBe(sourceCommit);
});

it("retries a transient activation failure after the backoff without waiting for a new release", async () => {
  const f = fixture();
  const clock = vi.spyOn(Date, "now");
  const now = Date.now();

  try {
    clock.mockReturnValue(now);
    f.publish({ plugins: [f.plugin] });
    f.apply.mockRejectedValueOnce(new Error("temporarily unavailable"));
    await f.check();
    await f.check();
    expect(f.apply).toHaveBeenCalledTimes(1);
    clock.mockReturnValue(now + 5 * 60_000);
    await f.check();
    await f.check();
    expect(f.apply).toHaveBeenCalledTimes(2);
    expect(f.notify).toHaveBeenCalledTimes(1);
  } finally {
    clock.mockRestore();
  }
});

it("limits activation retries for a broken plugin and reconsiders changed bytes", async () => {
  const f = fixture();
  const clock = vi.spyOn(Date, "now");
  const now = Date.now();

  try {
    f.publish({ plugins: [f.plugin] });
    f.apply.mockRejectedValue(new Error("rolled back"));

    for (let i = 0; i < 5; i++) {
      clock.mockReturnValue(now + i * 3600000);
      await f.check();
    }

    expect(f.apply).toHaveBeenCalledTimes(3);

    const bytes = gzipSync(
      JSON.stringify({
        files: [
          { path: "package.json", sha256: "c".repeat(64), base64: "e30=" },
        ],
      }),
    );

    const digest = hotDigest(bytes);
    f.data.set(hotAssetName(digest), bytes);
    f.publish({
      sequence: 3,
      plugins: [{ ...f.plugin, digest, size: bytes.length }],
    });
    f.apply.mockResolvedValueOnce("updated");
    await f.check();
    expect(f.apply).toHaveBeenCalledTimes(4);
  } finally {
    clock.mockRestore();
  }
});

it("skips unchanged active plugin bytes while retained updates catch up", async () => {
  const f = fixture();
  f.publish({ plugins: [f.plugin] });
  await f.check();
  await f.check();
  expect(f.apply).toHaveBeenCalledTimes(1);
  expect(f.notify).toHaveBeenCalledTimes(1);
  expect(f.fetch).toHaveBeenCalledTimes(6);
});

it("continues an independent web update if one plugin download needs retry", async () => {
  const f = fixture();
  f.publish({ plugins: [f.plugin] });
  const name = hotAssetName(f.plugin.digest);
  const bytes = f.data.get(name)!;
  f.data.delete(name);
  await f.check();
  expect(f.deps.warn).toHaveBeenCalledTimes(1);
  expect(f.apply).not.toHaveBeenCalled();
  expect(await f.webUpdate.activeSourceCommit()).toBe(sourceCommit);
  f.data.set(name, bytes);
  await f.check();
  expect(f.apply).toHaveBeenCalledTimes(1);
  expect(f.notify).toHaveBeenCalledTimes(1);
});
