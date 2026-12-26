import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";
import { fileURLToPath } from "node:url";

test("verified declaration hits restore identical bytes without loading the compiler or bundler", (t) => {
  const root = mkdtempSync(join(tmpdir(), "omnyo-sdk-types-"));
  t.onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const project = fileURLToPath(new URL("../../../", import.meta.url));
  const pkg = "packages/plugin-sdk";
  const sdk = join(root, pkg);

  for (const dir of [".git", "scripts/lib", pkg + "/scripts"])
    mkdirSync(join(root, dir), { recursive: true });

  for (const file of [
    "scripts/lib/build-cache.mjs",
    ...[
      "build-bundled-dts.mjs",
      "shared-declaration-emit.mjs",
      "normalize-bundled-dts.mjs",
      "public-api-stub.d.ts",
      "api-client-stub.d.ts",
    ].map((file) => pkg + "/scripts/" + file),
  ])
    copyFileSync(join(project, file), join(root, file));
  symlinkSync(
    join(project, pkg, "node_modules"),
    join(sdk, "node_modules"),
    "junction",
  );
  writeFileSync(
    join(sdk, "package.json"),
    JSON.stringify({
      name: "@omnyo/plugin-sdk",
      exports: {
        ".": { source: "./index.ts", types: "./bundled-types/index.d.ts" },
      },
    }),
  );
  writeFileSync(
    join(sdk, "tsconfig.json"),
    JSON.stringify({ compilerOptions: { strict: true, types: [] } }),
  );
  const entry = join(sdk, "index.ts");
  const output = join(sdk, "bundled-types/index.d.ts");
  const observer = join(root, "imports.mjs");
  writeFileSync(
    observer,
    `
    import {registerHooks} from "node:module";
    registerHooks({ load(url, context, next) {
      for (const name of ["typescript", "@typescript/typescript6", "rollup", "rollup-plugin-dts"]) {
        if (url.includes("/node_modules/" + name + "/") && !url.endsWith(".json"))
          console.log("loaded " + name);
      }
      return next(url, context);
    } });
  `,
  );

  const run = () =>
    execFileSync(
      process.execPath,
      [
        "--import",
        observer,
        join(sdk, "scripts/build-bundled-dts.mjs"),
        "--group",
        "backend",
      ],
      {
        cwd: root,
        timeout: 30000,
        encoding: "utf8",
        env: { ...process.env, OMNYO_DTS_CACHE: "1" },
      },
    );

  writeFileSync(entry, "export const example = 42 as const;");
  const cold = run();
  assert.match(cold, /loaded (?:@typescript\/)?typescript/u);
  assert.match(cold, /loaded rollup/u);
  const expected = readFileSync(output, "utf8");
  assert.match(expected, /42/u);
  rmSync(output);
  assert.doesNotMatch(run(), /loaded /u);
  assert.equal(readFileSync(output, "utf8"), expected);

  writeFileSync(entry, "export const example = 100 as const;");
  assert.match(run(), /loaded (?:@typescript\/)?typescript/u);
  assert.match(readFileSync(output, "utf8"), /100/u);
}, 45000);
