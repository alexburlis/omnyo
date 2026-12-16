import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createContext, runInContext } from "node:vm";
import { transpileModule, ModuleKind, ScriptTarget } from "typescript";
import { expect, it } from "vitest";

const startup = transpileModule(
  readFileSync(join(__dirname, "../src/startup.ts"), "utf8"),
  {
    compilerOptions: {
      module: ModuleKind.CommonJS,
      target: ScriptTarget.ES2022,
    },
  },
).outputText;

async function boot(argv: string[]) {
  const ordinary: string[] = [];
  const exits: number[] = [];

  const context = createContext({
    exports: {},
    process: {
      argv: ["fixture", ...argv],
      env: {},
      platform: "darwin",
      exit: (code: number) => exits.push(code),
    },
    require: (name: string) => {
      if (name === "node:fs" || name === "node:path") return {};

      if (
        name === "./desktop-main.cjs" ||
        name === "./macos-worker-panel.cjs"
      ) {
        ordinary.push(name);

        return {};
      }

      throw new Error(`Unexpected bootstrap module: ${name}`);
    },
  });

  runInContext(startup, context);

  return { ordinary, exits };
}

it.each([[], ["--another-user-argument"]])(
  "preserves ordinary desktop startup for non-reserved arguments: %j",
  async (...argv) => {
    const result = await boot(argv);
    expect(result.ordinary).toEqual(["./desktop-main.cjs"]);
    expect(result.exits).toEqual([]);
  },
);

it("starts only the paired Mac panel without desktop or server startup", async () => {
  const result = await boot([
    "--omnyo-worker-full-disk-access",
    "--user-data-dir=/tmp/isolated",
  ]);

  expect(result.ordinary).toEqual(["./macos-worker-panel.cjs"]);
  expect(result.exits).toEqual([]);
});

it("starts only the native Spotlight panel without desktop or server startup", async () => {
  const result = await boot([
    "--omnyo-worker-spotlight",
    "--user-data-dir=/tmp/isolated",
    "--omnyo-spotlight-input=/tmp/isolated/input.json",
  ]);

  expect(result.ordinary).toEqual(["./macos-worker-panel.cjs"]);
  expect(result.exits).toEqual([]);
});

it("retains the exact trust-probe argument refusal", async () => {
  await expect(boot(["--omnyo-electron-trust-probe=bad"])).rejects.toThrow(
    "Invalid internal Electron trust probe arguments",
  );
});
