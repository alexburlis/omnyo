import { describe, expect, it } from "vitest";
import { parseRunShelfEnvelope, resolveRunShelfBinary } from "../host.ts";

describe("RunShelf host helpers", () => {
  it("parses ok and error JSON envelopes even on nonzero exit codes", () => {
    const ok = parseRunShelfEnvelope(
      JSON.stringify({ ok: true, data: { sessionID: "abc" } }),
      "",
      0,
    );

    expect(ok).toEqual({
      exitCode: 0,
      ok: true,
      data: { sessionID: "abc" },
      errorCode: null,
      errorMessage: null,
    });

    const err = parseRunShelfEnvelope(
      JSON.stringify({
        ok: false,
        error: { code: "control-conflict", message: "Wrong task" },
      }),
      "",
      5,
    );

    expect(err).toEqual({
      exitCode: 5,
      ok: false,
      data: null,
      errorCode: "control-conflict",
      errorMessage: "Wrong task",
    });
  });

  it("prefers RUNSHELF_BIN then app helper then PATH", () => {
    const env = { RUNSHELF_BIN: "/custom/runshelf", PATH: "/usr/local/bin" };
    expect(resolveRunShelfBinary(env, (p) => p === "/custom/runshelf")).toBe("/custom/runshelf");
    expect(
      resolveRunShelfBinary({ PATH: "/opt/bin:/usr/bin" }, (p) => p === "/usr/bin/runshelf"),
    ).toBe("/usr/bin/runshelf");
    expect(resolveRunShelfBinary({ PATH: "" }, () => false)).toBeNull();
  });
});
