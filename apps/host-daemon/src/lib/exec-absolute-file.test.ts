import { describe, expect, it } from "vitest";
import { execAbsoluteFileWithQos } from "./exec-absolute-file.js";

describe("absolute host utilities", () => {
  it("rejects a name or relative path before spawning", () => {
    for (const command of ["missing-host-utility", "./missing-host-utility"]) {
      expect(() => execAbsoluteFileWithQos(command, [])).toThrow(
        /absolute path/u,
      );
    }
  });

  it("returns the child handle and preserves argument boundaries", async () => {
    const value = "value with spaces and 'quotes'";

    const task = execAbsoluteFileWithQos(
      process.execPath,
      ["-e", "process.stdout.write(process.argv[1])", "--", value],
      { timeout: 5000 },
    );

    expect(task.child.pid).toBeGreaterThan(0);
    await expect(task).resolves.toMatchObject({ stdout: value, stderr: "" });
  });
});
