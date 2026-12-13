import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { beforeEach, afterEach, describe, it, expect } from "vitest";
import { runGit } from "../workspace/git.js";
import {
  searchContents,
  cancelSessionSearches,
} from "./content-search-client.js";
import { ContentIndex } from "./content-search.js";
import type { ContentSearchOptions } from "@omnyo/host-daemon-contract";

const options: ContentSearchOptions = {
  kind: "start",
  query: "a.b",
  folder: "",
  matchCase: false,
  include: "",
  exclude: "",
};

let root: string;

let sessionId: string;

const command = () => ({
  type: "host.content_search_v1" as const,
  path: root,
  excludeNames: ["node_modules"],
  sessionId,
  searchId: randomUUID(),
  operation: options,
});

const file = (name: string) => path.join(root, name);

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "omnyo-content-search-"));
  sessionId = randomUUID();
});

afterEach(async () => {
  cancelSessionSearches(sessionId);
  await fs.rm(root, { recursive: true, force: true });
});

describe("workspace contents", () => {
  it("binds ordered CRLF, emoji and literal hits to the original file and session", async () => {
    await runGit(["init", "-b", "main"], { cwd: root });
    await fs.mkdir(file("tests"));
    await fs.writeFile(file("tests/file.ts"), "axb\r\n😀A.B and a.b\r\n");
    await fs.writeFile(file("file.ts"), "a.b");
    await fs.writeFile(file(".gitignore"), "ignored*\n*.private\n");
    await fs.writeFile(file("ignored.ts"), "a.b");
    await fs.mkdir(file(".git/info"), { recursive: true });
    await fs.writeFile(file(".git/info/exclude"), "local.ts\n");
    await fs.writeFile(file("local.ts"), "a.b");
    await fs.writeFile(file("tests/.gitignore"), "tmp*\n!known.private\n");
    await fs.writeFile(file("tests/known.private"), "a.b");
    await fs.writeFile(file("tests/tmp.ts"), "a.b");
    const job = command();
    const page = await searchContents(job);
    expect(page).toMatchObject({
      kind: "page",
      reason: "complete",
      total: 4,
      matches: [
        { path: "file.ts", column: 1, line: 1 },
        {
          path: "tests/file.ts",
          column: 3,
          length: 3,
          line: 2,
          matchOffset: 2,
        },
        { path: "tests/file.ts", column: 11, length: 3, line: 2 },
        { path: "tests/known.private", column: 1, line: 1 },
      ],
    });
    const open = { ...job, operation: { kind: "open" as const, index: 1 } };
    expect(await searchContents({ ...open, sessionId: "other" })).toEqual({
      kind: "expired",
    });
    expect(await searchContents(open)).toMatchObject({
      kind: "match",
      match: { column: 3, line: 2 },
    });
    await fs.writeFile(file("tests/.gitignore"), "file.ts\n");
    expect(await searchContents(open)).toEqual({ kind: "changed" });
    await fs.writeFile(file("tests/.gitignore"), "");
    await fs.writeFile(file("tests/file.ts"), "edited");
    expect(await searchContents(open)).toEqual({ kind: "changed" });
    cancelSessionSearches(sessionId);
    expect(await searchContents(open)).toEqual({ kind: "expired" });
  });
  it("filters by folder and case and applies exclusion last", async () => {
    await fs.mkdir(file("tests"));

    for (const name of [
      "one.ts",
      "tests/one.ts",
      "tests/two.ts",
      "tests/three.js",
    ])
      await fs.writeFile(file(name), "A.B a.b");

    const result = await searchContents({
      ...command(),
      operation: {
        ...options,
        folder: "tests",
        include: "**/*.ts",
        exclude: "tests/two.*",
        matchCase: true,
      },
    });

    expect(result).toMatchObject({
      kind: "page",
      reason: "complete",
      total: 1,
      matches: [{ path: "tests/one.ts", column: 5 }],
    });
  });
  it("never traverses symlinks or returns unsupported content as an empty complete search", async () => {
    const sibling = await fs.mkdtemp(
      path.join(os.tmpdir(), "omnyo-other-root-"),
    );

    try {
      await fs.writeFile(path.join(sibling, "secret.ts"), "a.b");
      await fs.symlink(sibling, file("link"), "junction");
      expect(
        await searchContents({ ...command(), path: file("link") }),
      ).toEqual({ kind: "failed" });
      await fs.writeFile(file("binary"), Buffer.from([0, 97, 46, 98]));
      await fs.writeFile(file("encoding"), Buffer.from([0xff, 97, 46, 98]));
      await fs.writeFile(file("oversized"), Buffer.alloc(1024 * 1024 + 1, 65));
      expect(await searchContents(command())).toMatchObject({
        kind: "page",
        reason: "skipped",
        total: 0,
        skipped: { binary: 1, encoding: 1, oversized: 1, symlink: 1 },
      });
    } finally {
      await fs.rm(sibling, { recursive: true, force: true });
    }
  });
  it("rejects a root reached through a symlink and expires pages after a checkout replacement", async () => {
    await fs.mkdir(file("private/nested"), { recursive: true });
    await fs.writeFile(file("private/nested/secret.ts"), "a.b");
    await fs.symlink(file("private"), file("alias"), "junction");
    expect(
      await searchContents({ ...command(), path: file("alias/nested") }),
    ).toEqual({ kind: "failed" });

    const selected = file("checkout");
    await fs.mkdir(selected);
    await fs.writeFile(file("checkout/main.ts"), "a.b");
    const job = { ...command(), path: selected };
    expect(await searchContents(job)).toMatchObject({ kind: "page", total: 1 });
    await fs.rename(selected, file("retained"));
    await fs.mkdir(selected);

    for (const operation of [
      { kind: "page", offset: 0 },
      { kind: "open", index: 0 },
    ] as const)
      expect(await searchContents({ ...job, operation })).toEqual({
        kind: "changed",
      });
  });
  it("caps excerpts and returns a stable page without another scan", async () => {
    await fs.writeFile(file("many"), "😀".repeat(300) + "a.b".repeat(520));
    const job = command();
    const hits = await searchContents(job);
    expect(hits).toMatchObject({ kind: "page", reason: "matches", total: 500 });

    if (hits.kind !== "page") throw new Error("Missing search results");
    expect(hits.matches).toHaveLength(50);
    expect(Array.from(hits.matches[0]!.excerpt)).toHaveLength(240);
    await fs.writeFile(file("many"), "");

    const next = await searchContents({
      ...job,
      operation: { kind: "page", offset: 50 },
    });

    expect(next.kind === "page" && next.matches[0]?.column).toEqual(751);
  });
  it("keeps the whole match visible at the maximum query length", async () => {
    const query = "x".repeat(240);
    await fs.writeFile(file("long"), "not part of the match " + query);
    const scan = new ContentIndex(root, [], { ...options, query });
    expect(await scan.start(Date.now() + 5000)).toMatchObject({
      matches: [{ excerpt: query, matchOffset: 0, length: 240 }],
    });
  });
  it("distinguishes exhaustive empty, byte cap and expired time before scan", async () => {
    const scan = () => new ContentIndex(root, [], options);
    expect(await scan().start(Date.now() + 5000)).toMatchObject({
      total: 0,
      reason: "complete",
    });
    expect(await scan().start(0)).toMatchObject({ total: 0, reason: "time" });
    const data = Buffer.alloc(1024 * 1024, 65);

    for (let i = 0; i < 33; i++) await fs.writeFile(file(String(i)), data);
    expect(await scan().start(Date.now() + 5000)).toMatchObject({
      total: 0,
      reason: "bytes",
      scanned: 32,
    });
  });
  it("terminates a real worker on cancellation or disconnect without evicting replacement results", async () => {
    const job = command();
    const pending = searchContents(job);
    const cancel = { ...job, operation: { kind: "cancel" as const } };
    expect(await searchContents(cancel)).toEqual({ kind: "cancelled" });
    expect(await searchContents(cancel)).toEqual({ kind: "cancelled" });
    expect(await pending).toEqual({ kind: "cancelled" });
    const disconnected = searchContents(command());
    cancelSessionSearches(sessionId);
    expect(await disconnected).toEqual({ kind: "cancelled" });
    expect(await searchContents(command())).toMatchObject({
      kind: "page",
      total: 0,
      reason: "complete",
    });
  });
});
