import { describe, expect, it } from "vitest";
import {
  commandOutcome,
  describeHttp,
  fileResult,
  httpResult,
  parseFileTarget,
  parseGitContainsTarget,
  parseHostTarget,
  parseHttpTarget,
} from "./sources.js";

describe("http targets", () => {
  it("splits the URL from the text to find at the first #", () => {
    const parsed = parseHttpTarget("https://example.com/status#ready now");

    expect(parsed.ok && parsed.value.url.href).toBe(
      "https://example.com/status",
    );
    expect(parsed.ok && parsed.value.text).toBe("ready now");
    expect(parsed.ok && describeHttp(parsed.value)).toBe(
      'example.com/status shows "ready now"',
    );
  });

  it("refuses other schemes, embedded credentials and empty text", () => {
    expect(parseHttpTarget("ftp://example.com")).toEqual({
      ok: false,
      error: "expected an http or https URL",
    });
    expect(parseHttpTarget("https://alex:pw@example.com")).toEqual({
      ok: false,
      error: "keep credentials out of the URL",
    });
    expect(parseHttpTarget("https://example.com#")).toMatchObject({
      ok: false,
    });
    expect(parseHttpTarget("not a url")).toMatchObject({ ok: false });
  });

  it("refuses private, loopback, link-local, and metadata hosts", () => {
    for (const blocked of [
      "http://127.0.0.1/health",
      "http://localhost:3334/status",
      "http://sub.localhost/status",
      "http://169.254.169.254/latest/meta-data/",
      "http://10.0.0.1/status",
      "http://172.16.0.1/status",
      "http://192.168.1.1/status",
      "http://100.64.0.1/status",
      "http://0.0.0.0/status",
      "http://[::1]/status",
      "http://[::ffff:127.0.0.1]/status",
      "http://[::ffff:169.254.169.254]/status",
      "http://[fe80::1]/status",
      "http://[fc00::1]/status",
      "http://metadata.google.internal/computeMetadata/v1/",
      "http://printer.local/status",
    ]) {
      expect(parseHttpTarget(blocked), blocked).toEqual({
        ok: false,
        error:
          "private, loopback, link-local, and metadata URLs are not allowed",
      });
    }

    expect(parseHttpTarget("https://93.184.216.34/health")).toMatchObject({
      ok: true,
    });
  });

  it("fires only on a 2xx answer that contains the text", () => {
    const parsed = parseHttpTarget("https://example.com/#v0.47");

    if (!parsed.ok) throw new Error(parsed.error);

    expect(httpResult(parsed.value, 503, "v0.47")).toBeNull();
    expect(httpResult(parsed.value, 200, "v0.46")).toBeNull();
    expect(httpResult(parsed.value, 200, "running v0.47")).toBe(
      'https://example.com/ answered 200 and contains "v0.47".',
    );
  });
});

describe("machine targets", () => {
  it("reads the machine id before the first colon", () => {
    expect(parseHostTarget("host_1:make check && echo ok", "command")).toEqual({
      ok: true,
      value: { hostId: "host_1", value: "make check && echo ok" },
    });
    expect(parseFileTarget("host_1:C:\\builds\\done.txt")).toMatchObject({
      ok: true,
      value: { hostId: "host_1", value: "C:\\builds\\done.txt" },
    });
  });

  it("refuses relative paths, missing parts and multi-line commands", () => {
    expect(parseFileTarget("host_1:build/done")).toEqual({
      ok: false,
      error: "the path must be absolute",
    });
    expect(parseHostTarget("make check", "command")).toEqual({
      ok: false,
      error: "expected <hostId>:<command>",
    });
    expect(parseHostTarget("host_1:echo a\necho b", "command")).toMatchObject({
      ok: false,
    });
  });

  it("describes an existing path with its kind, size and time", () => {
    expect(
      fileResult(
        { hostId: "host_1", value: "/tmp/out.zip" },
        {
          exists: true,
          kind: "file",
          size: 42,
          modifiedAt: Date.UTC(2026, 9, 30),
        },
      ),
    ).toBe(
      "/tmp/out.zip exists on host_1 (file, 42 bytes, modified 2026-10-30T00:00:00.000Z).",
    );
    expect(
      fileResult(
        { hostId: "host_1", value: "/tmp/out.zip" },
        { exists: false, kind: null, size: null, modifiedAt: null },
      ),
    ).toBeNull();
  });
});

describe("command outcomes", () => {
  const target = { hostId: "host_1", value: "test -f /tmp/done" };

  it("fires on exit 0 with the output and waits on other exits", () => {
    expect(
      commandOutcome(target, {
        exitCode: 0,
        stdout: "done\n",
        timedOut: false,
      }),
    ).toEqual({
      kind: "fired",
      result: "`test -f /tmp/done` succeeded on host_1.\ndone",
    });
    expect(
      commandOutcome(target, { exitCode: 1, stdout: "", timedOut: false }),
    ).toEqual({ kind: "waiting" });
  });

  it("reports a command that cannot run or times out as a problem", () => {
    expect(
      commandOutcome(target, { exitCode: 127, stdout: "", timedOut: false }),
    ).toEqual({
      kind: "problem",
      problem: "the command was not found (exit 127)",
    });
    expect(
      commandOutcome(target, { exitCode: null, stdout: "", timedOut: true }),
    ).toEqual({ kind: "problem", problem: "the command timed out" });
  });
});

describe("git-contains targets", () => {
  const sha = "a".repeat(40);

  it("parses Unix and Windows paths cleanly", () => {
    expect(
      parseGitContainsTarget(
        `host_1:${sha}@origin/main:/Users/alex/projects/omnyo`,
      ),
    ).toEqual({
      ok: true,
      value: {
        hostId: "host_1",
        commit: sha,
        ref: "origin/main",
        repoPath: "/Users/alex/projects/omnyo",
      },
    });
    expect(
      parseGitContainsTarget(`host_win:${sha}@main:C:\\repos\\omnyo`),
    ).toEqual({
      ok: true,
      value: {
        hostId: "host_win",
        commit: sha,
        ref: "main",
        repoPath: "C:\\repos\\omnyo",
      },
    });
  });

  it("rejects unsafe refs, bad SHAs, and relative repo paths", () => {
    expect(parseGitContainsTarget(`host_1:bad@${"origin/main"}:/repo`).ok).toBe(
      false,
    );
    expect(parseGitContainsTarget(`host_1:${sha}@-bad:/repo`).ok).toBe(false);
    expect(parseGitContainsTarget(`host_1:${sha}@a..b:/repo`).ok).toBe(false);
    expect(parseGitContainsTarget(`host_1:${sha}@main:relative/repo`).ok).toBe(
      false,
    );
  });
});
