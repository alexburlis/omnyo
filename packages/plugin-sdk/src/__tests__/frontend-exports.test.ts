import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import * as frontendRuntime from "../app.js";

function declarationValueExports(declarations: string): string[] {
  const match = declarations.match(/^export \{ ([^}]+) \};$/mu);
  expect(match, "frontend declaration value exports").not.toBeNull();

  return (match?.[1].split(", ") ?? []).sort();
}

describe("frontend plugin SDK export parity", () => {
  it("declares every public runtime value", async () => {
    const declarations = await readFile(
      new URL("../../bundled-types/omnyo-plugin-sdk-app.d.ts", import.meta.url),
      "utf8",
    );

    const declared = declarationValueExports(declarations);
    const runtime = Object.keys(frontendRuntime).sort();

    expect(declared).toEqual(runtime);
    expect(runtime).not.toContain("useComposerView");
    expect(runtime).not.toContain("experimental_useSidebarThreadActions");
  });
});
