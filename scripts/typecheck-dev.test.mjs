import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { typecheckDev } from "./typecheck-dev.mjs";

const turbo = fileURLToPath(
  new URL("../node_modules/turbo/bin/turbo", import.meta.url),
);

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "omnyo-typecheck-dev-"));
  t.after(() => rmSync(root, { force: true, recursive: true }));

  const calls = [];
  const output = [];

  function write(path, content) {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(
      file,
      typeof content === "string" ? content : JSON.stringify(content),
    );
  }

  function run(program, args, { capture, allowed = [0] } = {}) {
    calls.push([program, ...args]);

    if (program === "pnpm") {
      if (args[0] === "--version") return "10.34.5\n";

      if (args[0] === "run") return "";
      assert.deepEqual(args.slice(0, 2), ["exec", "turbo"]);
      program = process.execPath;
      args = [turbo, ...args.slice(2)];
    }

    try {
      const result = execFileSync(program, args, {
        cwd: root,
        encoding: "utf8",
        env: { ...process.env, TURBO_TELEMETRY_DISABLED: "1" },
        stdio: "pipe",
      });

      if (!capture) output.push(result);

      return result;
    } catch (error) {
      if (!allowed.includes(error.status)) throw error;

      return error.stdout ?? "";
    }
  }

  const check = (args = []) =>
    typecheckDev(["--base", "HEAD", ...args], root, run);

  const lastTypecheck = () => calls.findLast((call) => call[4] === "typecheck");

  write("package.json", { name: "fixture", packageManager: "pnpm@10.34.5" });
  write(".gitignore", ".turbo/\ngenerated.txt\n");
  write("pnpm-workspace.yaml", 'packages: ["packages/*"]\n');
  write(
    "pnpm-lock.yaml",
    `lockfileVersion: '9.0'
importers:
  .: {}
  packages/library: {}
  packages/unrelated: {}
  packages/consumer:
    dependencies:
      '@fixture/library':
        specifier: workspace:*
        version: link:../library
`,
  );
  write("turbo.json", {
    tasks: {
      typecheck: { dependsOn: ["topo"] },
      topo: { dependsOn: ["^topo"] },
      "@fixture/library#topo": { dependsOn: ["generate"] },
      generate: { outputs: ["generated.txt"] },
    },
  });

  for (const name of ["library", "consumer", "unrelated"]) {
    write(`packages/${name}/package.json`, {
      name: "@fixture/" + name,
      scripts: {
        typecheck: "node check.mjs",
        ...(name === "library" && { generate: "node generate.mjs" }),
      },
      ...(name === "consumer" && {
        dependencies: { "@fixture/library": "workspace:*" },
      }),
    });
    write(`packages/${name}/src/index.ts`, "export const value = 1;\n");
    write(`packages/${name}/check.mjs`, `console.log("checked ${name}");\n`);
  }

  write(
    "packages/library/generate.mjs",
    `import { writeFileSync } from "node:fs";
writeFileSync("generated.txt", "ready");
console.log("generated library");
`,
  );
  write(
    "packages/consumer/check.mjs",
    `import { readFileSync } from "node:fs";
const libraryRoot = ["..", "library"].join("/");
if (!readFileSync(libraryRoot + "/generated.txt", "utf8")) process.exit(1);
if (readFileSync(libraryRoot + "/src/index.ts", "utf8").includes("incompatible")) {
  console.error("Dependent rejected changed contract");
  process.exit(1);
}
console.log("checked consumer");
`,
  );

  run("git", ["init", "-q"]);
  run("git", ["add", "."]);
  run("git", [
    "-c",
    "core.hooksPath=.no-hooks",
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "commit",
    "-qm",
    "Base fixture",
    "--no-gpg-sign",
  ]);
  calls.length = 0;
  output.length = 0;

  return { root, calls, output, write, check, lastTypecheck, run };
}

test("scoped typecheck runs dependents fresh and restores matching generated output", (t) => {
  const f = fixture(t);
  f.write("packages/library/src/index.ts", "export const value = 2;\n");
  f.check();
  assert.match(f.output.join("\n"), /checked consumer/u);
  assert.match(f.output.join("\n"), /checked library/u);
  assert.doesNotMatch(f.output.join("\n"), /checked unrelated/u);
  assert.ok(f.lastTypecheck().includes("--only"));
  const cache = f.calls.flat().find((arg) => arg.startsWith("--cache-dir="));
  assert.ok(cache?.includes(join(".git", "omnyo-cache", "dev-typecheck")));

  f.output.length = 0;
  rmSync(join(f.root, "packages/library/generated.txt"));
  f.check();
  assert.match(f.output.join("\n"), /@fixture\/library:generate: cache hit/u);
  assert.match(
    f.output.join("\n"),
    /@fixture\/consumer:typecheck: cache bypass/u,
  );

  f.output.length = 0;
  f.write(
    "packages/library/src/index.ts",
    'export const value = "incompatible";\n',
  );
  assert.throws(f.check, (error) => {
    assert.match(
      error.stdout + error.stderr,
      /Dependent rejected changed contract/u,
    );

    return true;
  });
  assert.match(f.output.join("\n"), /@fixture\/library:generate: cache miss/u);
  assert.throws(
    () =>
      f.run("pnpm", [
        "exec",
        "turbo",
        "run",
        "typecheck",
        "--cache=local:,remote:",
      ]),
    (error) => {
      assert.match(
        error.stdout + error.stderr,
        /Dependent rejected changed contract/u,
      );

      return true;
    },
  );
});

test("global inputs and unknown files broaden the check", (t) => {
  const cases = [
    ["pnpm-lock.yaml", false],
    ["packages/library/src/generated/schema.ts", false],
    ["apps/app/src/Dialog.tsx", true],
    ["unowned.mjs", false],
  ];

  for (const [file, overlays] of cases) {
    const f = fixture(t);

    const content =
      file === "pnpm-lock.yaml"
        ? readFileSync(join(f.root, file), "utf8") + "\n# changed\n"
        : "export {};\n";

    f.write(file, content);
    f.check();
    assert.ok(!f.lastTypecheck().includes("--only"), file);
    assert.deepEqual(
      f.calls.filter((call) => call[1] === "run"),
      overlays
        ? [
            ["pnpm", "run", "check:overlays"],
            ["pnpm", "run", "check:overlays:native"],
          ]
        : [],
    );
  }
});

test("an implicit cross-package import broadens the check", (t) => {
  const f = fixture(t);
  f.write(
    "packages/unrelated/src/index.ts",
    'export { value } from "../../library/src/index";\n',
  );
  f.write("packages/library/src/index.ts", "export const value = 2;\n");
  f.check();
  assert.ok(!f.lastTypecheck().includes("--only"));
  assert.match(f.output.join("\n"), /checked unrelated/u);
});
