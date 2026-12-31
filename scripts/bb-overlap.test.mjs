import assert from "node:assert/strict";
import test from "node:test";
import { compare } from "./bb-overlap.mjs";

function file(content, path = "src/a.ts") {
  return { path, content };
}

const sample = file("one\ntwo\nthree\nfour\nfive\nsix");

test("an identical snapshot scores 100% and unrelated code scores zero", () => {
  const { all, tests } = compare([sample], [[sample], [file("a\nb\nc\nd\ne")]]);
  assert.equal(all.total, 2);
  assert.deepEqual(all.bySnapshotPct, [100, 0]);
  assert.equal(all.changedOrNewPct, 0);
  assert.equal(tests.matchedPct, null);
});

test("paths, indentation, blank lines and product renames can change", () => {
  const old = file("@get-bb/sdk\nBB_ROOT\nBbPlugin\nbb-tool\nbbVersion");

  const moved = file(
    " @omnyo/sdk \r\n\nOMNYO_ROOT\nOmnyoPlugin\nomnyo-tool\nomnyoVersion",
    "new/b.ts",
  );

  assert.equal(compare([moved], [[old]]).all.matched, 1);
  assert.equal(compare([moved], [[old]], 5, true).all.matched, 0);
  assert.equal(
    compare([file("rabbit\nBBEdit")], [[file("raomnyoit\nOMNYOEdit")]], 1).all
      .matched,
    0,
  );
});

test("a repeated BB snapshot cannot pay for extra Omnyo copies", () => {
  const other = file("alpha\nbeta\ngamma\ndelta\nepsilon");
  const row = compare([sample, sample, other], [[sample], [sample, other]]).all;
  assert.deepEqual(row.bySnapshot, [2, 3]);
  assert.equal(row.total, 5);
  assert.equal(row.matchedPct, 60);
  assert.equal(row.changedOrNewPct, 40);
});

test("distinct snapshots contribute different blocks but never cross file boundaries", () => {
  const left = file("one\ntwo\nthree");
  const right = file("four\nfive\nsix");
  const row = compare([sample], [[left], [right], [left, right]], 3).all;
  assert.deepEqual(row.bySnapshot, [1, 1, 2]);
  assert.equal(row.matchedPct, 50);
});

test("tests and extensions stay separate and generated files do not count", () => {
  const paths = [
    "a.ts",
    "a.test.ts",
    "test/a.ts",
    "a.swift",
    "a.gen.ts",
    "a.min.js",
    "vendor/a.ts",
    "x/generated/a.ts",
    "fixtures/a.ts",
    "a.json",
    "README.md",
  ];

  const { source, tests, all } = compare(
    paths.map((path) => file(sample.content, path)),
    [[sample, sample]],
  );

  assert.equal(source.total, 4);
  assert.equal(tests.total, 4);
  assert.equal(tests.matched, 0);
  assert.equal(all.matchedPct, 25);
});

test("empty or invalid comparisons cannot silently report a percentage", () => {
  assert.throws(() => compare([sample], [], 5), /revision/u);
  assert.throws(() => compare([sample], [[sample]], 0), /positive/u);
  assert.throws(() => compare([sample], [[]]), /No BB windows/u);
  assert.throws(
    () => compare([file("short")], [[sample]]),
    /No Omnyo windows/u,
  );
});
