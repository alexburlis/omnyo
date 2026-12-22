import { describe, expect, it, vi } from "vitest";
import {
  loggedJson,
  runCliCase,
  runCommand,
  setupCommandOutputTestEnvironment,
  stubServerApi,
  type CommandRegistrar,
} from "../helpers/command-output-harness.js";
import { registerFileCommands } from "../../commands/file.js";

describe("file read context controls", () => {
  setupCommandOutputTestEnvironment();

  const register: CommandRegistrar = (program) =>
    registerFileCommands(program, () => "http://server");

  const file = {
    path: "a.txt",
    content: "start\r\n🚀\r\n\nend",
    contentEncoding: "utf8",
    sizeBytes: 16,
    sha256: "a".repeat(64),
  };

  const api = { "v1.files.read.$post": file };
  it("overlaps scoped reads and retains input order, content and omission counts", async () => {
    let release!: () => void;

    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });

    const read = vi.fn(async ({ json }: { json: { path: string } }) => {
      if (json.path === file.path) await pending;
      else release();

      return { ...file, path: json.path };
    });

    const response = await runCliCase({
      register,
      args: [
        "file",
        "read",
        file.path,
        "b.txt",
        "--host",
        "host-1",
        "--root",
        "/src",
        "--lines",
        "1:1,4:4",
        "--json",
      ],
      api: { "v1.files.read.$post": read },
    });

    expect(read).toHaveBeenCalledTimes(2);
    expect(read).toHaveBeenCalledWith({
      json: { hostId: "host-1", rootPath: "/src", path: "b.txt" },
      query: { lines: "4:4" },
    });
    expect(response.json()).toMatchObject({
      elapsedMs: expect.any(Number),
      results: [
        {
          path: file.path,
          content: "start\r\n",
          sha256: file.sha256,
          linePage: { omittedAfter: 3 },
        },
        {
          path: "b.txt",
          content: "end",
          sha256: file.sha256,
          linePage: { omittedBefore: 3 },
        },
      ],
    });
  });
  it.each([
    { args: ["a", "b"] },
    { args: ["a", "b", "--lines", "1:2,3:1"] },
    { args: ["a", "b", "--lines", "1:1,2:2,3:3"] },
    { args: ["a", "b", "--lines", "1:2", "--if-changed", file.sha256] },
    { args: [...Array<string>(9).fill("a"), "--lines", "1:2"] },
  ])("rejects invalid batches before starting any read", async ({ args }) => {
    const read = vi.fn();
    stubServerApi({ "v1.files.read.$post": read });
    await expect(
      runCommand(["file", "read", ...args], register),
    ).rejects.toThrow("process.exit");
    expect(read).not.toHaveBeenCalled();
  });
  it("never presents a failed batch as complete", async () => {
    const read = vi
      .fn()
      .mockResolvedValueOnce(file)
      .mockResolvedValueOnce(new Response("denied", { status: 403 }));

    stubServerApi({ "v1.files.read.$post": read });
    await expect(
      runCommand(
        ["file", "read", "a", "b", "--lines", "1:1", "--json"],
        register,
      ),
    ).rejects.toThrow("process.exit");
    expect(console.log).toHaveBeenCalledTimes(1);
    expect(loggedJson()).toEqual({
      ok: false,
      error: { code: "http_403", message: "HTTP 403: denied" },
    });
  });
  it.each([
    ["1:1", "start\r\n", 0, 3],
    ["2:3", "🚀\r\n\n", 1, 1],
    ["4:7", "end", 3, 0],
    ["5:6", "", 4, 0],
  ])(
    "returns exactly the requested lines %s and omission counts",
    async (lines, content, omittedBefore, omittedAfter) => {
      const result = await runCliCase({
        register,
        args: ["file", "read", file.path, "--lines", lines, "--json"],
        api,
      });

      expect(result.spies["v1.files.read.$post"]).toHaveBeenCalledWith({
        json: { path: file.path },
        query: { lines },
      });
      expect(result.json()).toEqual({
        ...file,
        content,
        totalLines: 4,
        omittedBefore,
        omittedAfter,
      });
    },
  );
  it("rechecks file access in the selected scope before omitting unchanged content", async () => {
    const result = await runCliCase({
      register,
      args: [
        "file",
        "read",
        file.path,
        "--if-changed",
        file.sha256,
        "--host",
        "host-1",
        "--root",
        "/src",
        "--json",
      ],
      api,
    });

    expect(result.spies["v1.files.read.$post"]).toHaveBeenCalledWith({
      json: { hostId: "host-1", rootPath: "/src", path: file.path },
      query: { ifChanged: file.sha256 },
    });
    expect(result.json()).toEqual({
      path: file.path,
      sizeBytes: file.sizeBytes,
      sha256: file.sha256,
      unchanged: true,
    });
  });
  it("recovers every diagnostic across pages and bounds a repeated long read", async () => {
    const content = Array.from({ length: 3000 }, (_, i) =>
      [0, 999, 1000, 1999, 2000, 2999].includes(i)
        ? "failure on line " + i + "\n"
        : "regular output " + i + "\n",
    ).join("");

    const read = async (...flags: string[]) => {
      vi.mocked(console.log).mockClear();

      return runCliCase({
        register,
        args: ["file", "read", file.path, ...flags, "--json"],
        api: {
          "v1.files.read.$post": {
            ...file,
            content,
            sizeBytes: Buffer.byteLength(content),
          },
        },
      });
    };

    const fullSize = Buffer.byteLength((await read()).payloads().join(""));
    const repeated = await read("--if-changed", file.sha256);
    expect(repeated.json()).toMatchObject({ unchanged: true });
    expect(Buffer.byteLength(repeated.payloads().join("")) * 100).toBeLessThan(
      fullSize,
    );
    const pages = [];

    for (const range of ["1:1000", "1001:2000", "2001:3000"]) {
      const page = (await read("--lines", range)).json() as { content: string };
      pages.push(page.content);
    }

    expect(pages.join("")).toBe(content);
  });
  it("propagates a denied read even for a known digest", async () => {
    stubServerApi({
      "v1.files.read.$post": vi.fn(
        async () => new Response("denied", { status: 403 }),
      ),
    });
    await expect(
      runCommand(
        ["file", "read", file.path, "--if-changed", file.sha256],
        register,
      ),
    ).rejects.toThrow("process.exit");
  });
  it.each([{ flags: [] }, { flags: ["--if-changed", "b".repeat(64)] }])(
    "keeps the complete original response by default and on change",
    async ({ flags }) => {
      expect(
        (
          await runCliCase({
            register,
            args: ["file", "read", file.path, ...flags, "--json"],
            api,
          })
        ).json(),
      ).toEqual(file);
    },
  );
  it.each([
    ["--if-changed", "bad"],
    ["--lines", "0:2"],
    ["--lines", "7:4"],
    ["--lines", "3:4x"],
    ["--lines", "1:9007199254740992"],
  ])("rejects malformed option %s %s before reading", async (flag, value) => {
    const read = vi.fn();
    stubServerApi({ "v1.files.read.$post": read });
    await expect(
      runCommand(["file", "read", file.path, flag, value], register),
    ).rejects.toThrow("process.exit");
    expect(read).not.toHaveBeenCalled();
  });
  it("prints a server-selected range without slicing it again", async () => {
    const write = vi
      .spyOn(process.stdout, "write")
      .mockImplementation(() => true);

    const result = await runCliCase({
      register,
      args: ["file", "read", file.path, "--lines", "2:2"],
      api: {
        "v1.files.read.$post": {
          ...file,
          content: "🚀\r\n",
          linePage: { omittedBefore: 1, omittedAfter: 2, totalLines: 4 },
        },
      },
    });

    expect(write).toHaveBeenCalledWith("🚀\r\n");
    expect(result.errors().join(" ")).toContain(
      "Omitted 1 earlier and 2 later lines of 4",
    );
  });
  it("does not slice encoded binary files", async () => {
    stubServerApi({
      "v1.files.read.$post": vi.fn(async () => ({
        ...file,
        contentEncoding: "base64",
      })),
    });
    await expect(
      runCommand(["file", "read", file.path, "--lines", "1:3"], register),
    ).rejects.toThrow("process.exit");
  });
});
