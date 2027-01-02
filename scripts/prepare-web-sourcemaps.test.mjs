import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { prepareWebSourcemaps } from "./prepare-web-sourcemaps.mjs";

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "source-maps-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const distDir = join(root, "dist");
  const sourcemapsDir = join(root, "maps");
  await mkdir(distDir);
  const script = join(distDir, "app.js");
  const map = script + ".map";
  await writeFile(script, "const app=1;");
  await writeFile(map, '{"version":3}');

  return { root, distDir, sourcemapsDir, script, map };
}

test("a repeated pass preserves prepared maps and injects one debug ID", async (t) => {
  const paths = await fixture(t);
  const target = join(paths.sourcemapsDir, "app.js.map");
  assert.equal((await prepareWebSourcemaps(paths)).injectedCount, 1);
  const original = await readFile(target, "utf8");
  const id = JSON.parse(original).debugId;
  assert.ok(id);
  assert.equal((await prepareWebSourcemaps(paths)).totalMapCount, 0);
  assert.equal(await readFile(target, "utf8"), original);
  assert.deepEqual(
    (await readFile(paths.script, "utf8")).match(/\/\/# debugId=.+/gu),
    ["//# debugId=" + id],
  );
});

test("rejects overlapping destinations through existing and missing path components", async (t) => {
  const { root, distDir, map } = await fixture(t);
  const alias = join(root, "alias");
  await symlink(distDir, alias, "junction");

  for (const sourcemapsDir of [
    root,
    distDir,
    join(distDir, "maps"),
    join(alias, "nested", "maps"),
  ]) {
    await assert.rejects(
      prepareWebSourcemaps({ distDir, sourcemapsDir }),
      /separate/u,
    );
    assert.equal(await readFile(map, "utf8"), '{"version":3}');
  }
});

test("refuses occupied output and malformed maps before appending to the source", async (t) => {
  const paths = await fixture(t);
  await mkdir(paths.sourcemapsDir);
  const unrelated = join(paths.sourcemapsDir, "unrelated");
  await writeFile(unrelated, "keep");
  await assert.rejects(prepareWebSourcemaps(paths), /empty directory/u);
  assert.equal(await readFile(unrelated, "utf8"), "keep");
  await writeFile(paths.map, '{"version":}');
  await assert.rejects(
    prepareWebSourcemaps({
      ...paths,
      sourcemapsDir: join(paths.root, "empty"),
    }),
    SyntaxError,
  );
  assert.equal(await readFile(paths.script, "utf8"), "const app=1;");
});
