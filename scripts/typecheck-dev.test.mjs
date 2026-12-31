import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  selectedPackages,
  typecheckDev,
  typecheckQueueArgs,
} from "./typecheck-dev.mjs";

const turbo = fileURLToPath(
  new URL("../node_modules/turbo/bin/turbo", import.meta.url),
);

test("planning the queue entry leaves TypeScript to the admitted process", () => {
  const script = new URL("typecheck-dev.mjs", import.meta.url);
  execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
    import assert from "node:assert/strict";
    import { createRequire } from "node:module";
    import { typecheckQueueArgs } from "${script.href}";
    const require = createRequire("${script.href}");
    const args = typecheckQueueArgs(["--dry-run"]);
    assert.ok(args.includes("--dry-run"));
    const { needsOverlayChecks } = require("./lib/overlay-inputs.mjs");
    assert.equal(needsOverlayChecks({files:["apps/app/src/Test.tsx"]}), true);
    assert.equal(needsOverlayChecks({files:["README.md"]}), false);
    assert.ok(!require.cache[require.resolve("typescript")]);
  `,
    ],
    { timeout: 10000 },
  );
});

function fixture(t) {
  const root = realpathSync(
    mkdtempSync(join(tmpdir(), "omnyo-typecheck-dev-")),
  );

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

  function run(program, args, { capture, allowed = [0], env } = {}) {
    calls.push([program, ...args]);

    if (program === "pnpm") {
      if (args[0] === "--version") return "10.34.5\n";

      assert.equal(args[0], "run");

      return "";
    }

    if (program === process.execPath) {
      const checkout = realpathSync(root);
      assert.equal(args[0], join(checkout, "node_modules/turbo/bin/turbo"));
      assert.equal(args[1], "run");
      assert.deepEqual(env.PATH.split(delimiter), [
        join(checkout, "node_modules/.bin"),
        ...(process.env.PATH ? process.env.PATH.split(delimiter) : []),
      ]);

      args = [turbo, ...args.slice(1)];
    }

    try {
      const result = execFileSync(program, args, {
        cwd: root,
        encoding: "utf8",
        env: { ...process.env, ...env, TURBO_TELEMETRY_DISABLED: "1" },
        stdio: "pipe",
      });

      if (!capture) output.push(result);

      return result;
    } catch (error) {
      if (!allowed.includes(error.status)) throw error;

      return error.stdout ?? "";
    }
  }

  const samples = [];

  const check = (args = []) =>
    typecheckDev(
      ["--base", "HEAD", ...args],
      root,
      run,
      (_dir, _root, sample) => samples.push(sample),
    );

  const lastTypecheck = () => calls.findLast((call) => call[3] === "typecheck");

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
  commit("Base fixture");
  calls.length = 0;
  output.length = 0;

  function commit(message) {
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
      message,
      "--no-gpg-sign",
    ]);
  }

  return {
    root,
    calls,
    output,
    write,
    check,
    lastTypecheck,
    run,
    commit,
    samples,
  };
}

test("scoped typecheck runs dependents fresh and restores matching generated output", async (t) => {
  const f = fixture(t);
  f.write("packages/library/src/index.ts", "export const value = 2;\n");
  await f.check();
  assert.match(f.output.join("\n"), /checked consumer/u);
  assert.match(f.output.join("\n"), /checked library/u);
  assert.doesNotMatch(f.output.join("\n"), /checked unrelated/u);
  assert.ok(f.lastTypecheck().includes("--only"));
  assert.equal(
    f.calls.filter(([program]) => program === process.execPath).length,
    3,
  );
  assert.ok(
    f.lastTypecheck().some((arg) => /^--concurrency=[1-6]$/u.test(arg)),
  );
  const cache = f.calls.flat().find((arg) => arg.startsWith("--cache-dir="));
  assert.ok(cache?.includes(join(".git", "omnyo-cache", "dev-typecheck")));
  assert.equal(f.samples[0].mode, "scoped");
  assert.deepEqual(f.samples[0].packages, [
    "@fixture/consumer",
    "@fixture/library",
  ]);
  assert.equal(f.samples[0].cache.hits, 0);
  assert.equal(f.samples[0].outcome, "passed");

  f.output.length = 0;
  rmSync(join(f.root, "packages/library/generated.txt"));
  await f.check();
  assert.match(f.output.join("\n"), /@fixture\/library:generate: cache hit/u);
  assert.ok(f.samples[1].cache.hits > 0);
  assert.match(
    f.output.join("\n"),
    /@fixture\/consumer:typecheck: cache bypass/u,
  );

  f.output.length = 0;
  f.write(
    "packages/library/src/index.ts",
    'export const value = "incompatible";\n',
  );
  await assert.rejects(f.check, (error) => {
    assert.match(
      error.stdout + error.stderr,
      /Dependent rejected changed contract/u,
    );

    return true;
  });
  assert.match(f.output.join("\n"), /@fixture\/library:generate: cache miss/u);
  assert.equal(f.samples.length, 3);
  assert.equal(f.samples[2].outcome, "failed");
  assert.throws(
    () =>
      execFileSync(
        process.execPath,
        [turbo, "run", "typecheck", "--cache=local:,remote:"],
        {
          cwd: f.root,
          encoding: "utf8",
          env: { ...process.env, TURBO_TELEMETRY_DISABLED: "1" },
          stdio: "pipe",
        },
      ),
    (error) => {
      assert.match(
        error.stdout + error.stderr,
        /Dependent rejected changed contract/u,
      );

      return true;
    },
  );
});

test("global inputs and unknown files broaden the check", async (t) => {
  const cases = [
    ["pnpm-lock.yaml", false],
    ["packages/library/src/generated/schema.ts", false],
    ["apps/app/src/Dialog.tsx", true],
    ["plugins/tasks/shell/data.ts", true],
    ["packages/plugin-sdk/src/testing/stable-transition.ts", true],
    ["plugins/agent-annotations/page-script.ts", true],
    ["unowned.mjs", false],
  ];

  for (const [file, overlays] of cases) {
    const f = fixture(t);

    const content =
      file === "pnpm-lock.yaml"
        ? readFileSync(join(f.root, file), "utf8") + "\n# changed\n"
        : file.endsWith("page-script.ts")
          ? 'host.style.cssText = "position: fixed; z-index: 2147483647";'
          : "export {};\n";

    f.write(file, content);
    await f.check();
    assert.ok(!f.lastTypecheck().includes("--only"), file);
    assert.equal(f.samples[0].mode, "full");
    assert.equal(f.samples[0].packages, null);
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

test("a committed implicit import includes its consumer even with a redundant dot segment", async (t) => {
  const f = fixture(t);
  f.write(
    "packages/unrelated/src/index.ts",
    'export { value } from "../.././library/src/index";',
  );
  f.write(
    "packages/consumer/src/index.ts",
    'export { value } from "../../unrelated/src/index";',
  );
  f.commit("Implicit import");
  f.write("packages/library/src/index.ts", "export const value = 2;\n");
  await f.check();
  assert.ok(f.lastTypecheck().includes("--filter=...{./packages/unrelated}"));
  assert.ok(f.lastTypecheck().includes("--filter=...{./packages/consumer}"));
  assert.match(f.output.join("\n"), /checked unrelated/u);
});

test("known typecheck inputs include their consumer without selecting unrelated packages", async (t) => {
  const f = fixture(t);
  const config = JSON.parse(readFileSync(join(f.root, "turbo.json"), "utf8"));
  config.tasks["@fixture/consumer#typecheck"] = {
    dependsOn: ["topo"],
    inputs: ["$TURBO_DEFAULT$", "$TURBO_ROOT$/packages/library/src/**"],
  };
  f.write("turbo.json", config);
  f.commit("Known consumer");
  f.write("packages/library/src/index.ts", "export const value = 2;\n");
  await f.check();
  assert.ok(f.lastTypecheck().includes("--only"));
  assert.match(f.output.join("\n"), /checked consumer/u);
  assert.doesNotMatch(f.output.join("\n"), /checked unrelated/u);
});

test("plugin task declarations keep the owner and its Turbo consumer scoped", (t) => {
  const f = fixture(t);
  const generator = "scripts/sync-turbo-plugin-tasks.mjs";
  const owner = "standalone-plugins/sentry";
  const file = owner + "/src/state-machine.ts";
  const config = JSON.parse(readFileSync(join(f.root, "turbo.json"), "utf8"));

  config.tasks["@fixture/consumer#typecheck"] = {
    inputs: ["$TURBO_DEFAULT$", "$TURBO_ROOT$/" + file],
  };
  f.write("turbo.json", config);
  f.write(file, "export {};");
  f.write(
    generator,
    readFileSync(new URL("../" + generator, import.meta.url), "utf8"),
  );
  f.commit("Plugin task declarations");
  assert.deepEqual(selectedPackages([file], f.root, f.run), [
    owner,
    "packages/consumer",
  ]);

  f.write(
    generator,
    'import { readFileSync } from "node:fs"; readFileSync("../' + file + '");',
  );
  assert.equal(selectedPackages([file], f.root, f.run), null);
});

test("scope inspection cannot supersede active validation", () => {
  for (const arg of ["--help", "-h", "--dry-run"]) {
    const queue = typecheckQueueArgs(["--base", "HEAD", arg]);
    assert.ok(queue.includes("--no-supersede"));
    assert.ok(!queue.includes("--supersede"));
  }

  const opts = typecheckQueueArgs(["--base", "HEAD"]);
  assert.ok(opts.includes("--dev-wait"));
  assert.equal(opts[opts.indexOf("--task-class") + 1], "typecheck");
  assert.ok(opts.includes("--supersede"));
  assert.ok(
    typecheckQueueArgs(["--base", "invalid-verification-ref"]).includes(
      "--no-supersede",
    ),
  );

  for (const invalid of [["--dryrun"], ["--base"], ["--base", "--dry-run"]])
    assert.throws(() => typecheckQueueArgs(invalid));
});

test("data fixtures, test inputs and same-named folders do not broaden typechecks", async (t) => {
  const f = fixture(t);
  const config = JSON.parse(readFileSync(join(f.root, "turbo.json"), "utf8"));
  config.tasks.test = { inputs: ["$TURBO_ROOT$/packages/library/src/**"] };
  config.tasks["@fixture/unrelated#build"] = {
    inputs: ["$TURBO_ROOT$/packages/library/src/**"],
  };
  f.write("turbo.json", config);
  f.write(
    "packages/unrelated/src/index.ts",
    'import { value } from "../library/index"; const binary = new URL("../../library/dist/lib.js", import.meta.url);',
  );
  f.write(
    "packages/unrelated/test/fixture.test.ts",
    'readFileSync(new URL("../../library/src/fixture.json", import.meta.url));',
  );
  f.commit("Data inputs");
  f.write("packages/library/src/index.ts", "export const value = 2;\n");
  await f.check();
  assert.ok(f.lastTypecheck().includes("--only"));
  assert.doesNotMatch(f.output.join("\n"), /checked unrelated/u);
});

test("a cross-package input of a reachable generator still broadens the check", async (t) => {
  const f = fixture(t);
  const config = JSON.parse(readFileSync(join(f.root, "turbo.json"), "utf8"));
  config.tasks.generate.inputs = [
    "$TURBO_DEFAULT$",
    "$TURBO_ROOT$/packages/library/src/**",
  ];
  f.write("turbo.json", config);
  f.commit("Global generator input");
  f.write("packages/library/src/index.ts", "export const value = 2;\n");
  await f.check();
  assert.ok(!f.lastTypecheck().includes("--only"));
  assert.match(f.output.join("\n"), /checked unrelated/u);
});

test("package-relative file reads by nested scripts broaden the check", async (t) => {
  const f = fixture(t);
  f.write(
    "packages/unrelated/scripts/check.mjs",
    'import { readFileSync } from "node:fs"; readFileSync("../library/src/index.ts");',
  );
  f.write(
    "packages/unrelated/check.mjs",
    'import "./scripts/check.mjs"; console.log("checked unrelated");',
  );
  f.commit("Indirect inputs");
  f.write("packages/library/src/index.ts", "export const value = 2;\n");
  await f.check();
  assert.ok(!f.lastTypecheck().includes("--only"));
  assert.match(f.output.join("\n"), /checked unrelated/u);
});

test("removing a plain TypeScript overlay still checks the inventory", async (t) => {
  const f = fixture(t);
  const file = "plugins/agent-annotations/page-script.ts";
  f.write(file, 'host.style.cssText = "z-index: 2147483647";');
  f.commit("Overlay");
  f.write(file, "export {};");
  await f.check();
  assert.deepEqual(
    f.calls.filter((call) => call[1] === "run").map((call) => call[2]),
    ["check:overlays", "check:overlays:native"],
  );
});

test("invalid graph runs full checks without stale prerequisites", async (t) => {
  const f = fixture(t);
  f.write("packages/library/src/index.ts", "export const value = 2;\n");
  await typecheckDev(["--base", "HEAD"], f.root, (cmd, args, opts) =>
    args.includes("--dry=json") ? "{malformed" : f.run(cmd, args, opts),
  );
  assert.ok(!f.lastTypecheck().includes("--only"));
  assert.match(f.output.join("\n"), /checked unrelated/u);
});

test("typecheck supersession separates base filters, checkout and changed inputs", (t) => {
  const first = fixture(t);
  const second = fixture(t);

  function scope(root, base = "HEAD") {
    const flags = typecheckQueueArgs(["--base", base], root);
    assert.ok(flags.includes("--supersede"));

    return flags[flags.indexOf("--supersede") + 1];
  }

  const initial = scope(first.root);
  assert.equal(initial, scope(first.root));
  assert.notEqual(initial, scope(second.root));
  assert.notEqual(initial, scope(first.root, "HEAD~0"));
  first.write("packages/library/src/index.ts", "export const value = 99;");
  assert.notEqual(initial, scope(first.root));
});

test("workspace test edits check their owner and dependents without unrelated packages", async (t) => {
  const f = fixture(t);
  f.write("packages/library/test/nested/module.test.ts", "export {};");
  f.write("packages/library/tests/view.spec.tsx", "export {};");
  await f.check();
  assert.ok(f.lastTypecheck().includes("--only"));
  assert.match(f.output.join("\n"), /checked library/u);
  assert.match(f.output.join("\n"), /checked consumer/u);
  assert.doesNotMatch(f.output.join("\n"), /checked unrelated/u);
  assert.deepEqual(
    f.calls.filter((call) => call[1] === "run").map((call) => call[2]),
    ["check:overlays", "check:overlays:native"],
  );
  f.write("packages/library/test/setup.ts", "export {};");
  assert.equal(
    selectedPackages(["packages/library/test/setup.ts"], f.root, f.run),
    null,
  );
});

test("a JavaScript import of another package's test keeps that consumer", async (t) => {
  const f = fixture(t);
  f.write(
    "packages/unrelated/check.mjs",
    'import "../../packages/library/test/helper.test.js";',
  );
  f.commit("Test import");
  f.write("packages/library/test/helper.test.ts", "export {};");
  await f.check(["--dry-run"]);
  assert.equal(f.samples.length, 0);
  assert.ok(f.lastTypecheck().includes("--filter=...{./packages/unrelated}"));
});

test("plugin app entrypoints are scoped but unrelated root scripts stay broad", (t) => {
  const f = fixture(t);

  f.write(
    "pnpm-workspace.yaml",
    'packages: ["packages/*", "plugins/*", "standalone-plugins/*"]\n',
  );
  const directories = ["plugins/panel", "standalone-plugins/notes"];

  for (const dir of directories) {
    f.write(dir + "/package.json", {
      name: "@fixture/" + dir.split("/")[1],
      scripts: { typecheck: "node check.mjs" },
    });
    f.write(dir + "/check.mjs", 'console.log("checked plugin");');
    f.write(dir + "/app.tsx", "export {};");
    f.write(dir + "/app.test.tsx", "export {};");
  }

  f.commit("Plugin workspaces");

  for (const dir of directories) {
    const files = [dir + "/app.tsx", dir + "/app.test.tsx"];

    for (const file of files) {
      f.write(file, "export const changed = true;");
      assert.deepEqual(selectedPackages([file], f.root, f.run), [dir], file);
    }

    assert.deepEqual(selectedPackages(files, f.root, f.run), [dir]);
    f.write(dir + "/server.ts", "export {};");
    assert.equal(selectedPackages([dir + "/server.ts"], f.root, f.run), null);
  }

  assert.equal(
    selectedPackages(["packages/library/test/missing.test.ts"], f.root, f.run),
    null,
  );
});

const projectBoard = "plugins/tasks/views/board/index.tsx";

const ladleConfig = "apps/app/.ladle/config.mjs";

function boardFixture(t) {
  const f = fixture(t);

  const config = readFileSync(
    new URL("../" + ladleConfig, import.meta.url),
    "utf8",
  );

  f.write(ladleConfig, config);
  f.write(projectBoard, "export const column = 1;");

  return { ...f, config };
}

test("a computed Tasks story path forces full scope before consumer discovery", (t) => {
  const f = boardFixture(t);

  const computed = f.config.replace(
    '"../../plugins/tasks/*.stories.tsx"',
    '["..", "..", "plugins", "tasks", "*.stories.tsx"].join("/")',
  );

  assert.notEqual(computed, f.config);
  f.write(ladleConfig, computed);
  f.commit("Compute the story path before the board edit");
  f.write(projectBoard, "export const column = 2;");

  assert.equal(selectedPackages([projectBoard], f.root, f.run), null);
  assert.ok(!f.calls.some(([cmd, arg]) => cmd === "git" && arg === "grep"));
});

test("board edits retain Ladle and cross-workspace Tasks consumers", (t) => {
  const f = boardFixture(t);

  const files = [
    projectBoard,
    "plugins/tasks/views/board/board-drag.test.tsx",
    "plugins/tasks/views/board/drop-position.ts",
    "plugins/tasks/views/board/drop-position.test.ts",
    "plugins/tasks/views/work/board.tsx",
    "plugins/tasks/tests/board-stability.test.tsx",
    "plugins/tasks/tests/board-stability.ts",
    "plugins/tasks/tests/project-board.tsx",
    "plugins/tasks/tests/work-board.tsx",
  ];

  for (const file of files) f.write(file, "export {};");
  f.write(
    "standalone-plugins/linear-bot/tests/adapter.test.ts",
    'import("../../../plugins/tasks/views/work/linear-review.js");',
  );
  f.write(
    "tests/qa/test/connector.test.ts",
    'import "../../../plugins/tasks/shared/publication.js";',
  );
  f.commit("Board and Tasks consumers");

  const expected = [
    "apps/app",
    "plugins/tasks",
    "standalone-plugins/linear-bot",
    "tests/qa",
  ];

  for (const change of [...files.map((file) => [file]), files]) {
    assert.deepEqual(
      selectedPackages(change, f.root, f.run)?.sort(),
      expected,
      change.join(", "),
    );
  }

  for (const other of [
    "packages/plugin-sdk/src/index.ts",
    "plugins/tasks/views/board/new.tsx",
    "plugins/tasks/app.tsx",
  ]) {
    f.write(other, "export {};");
    assert.equal(
      selectedPackages([projectBoard, other], f.root, f.run),
      null,
      other,
    );
  }

  rmSync(join(f.root, projectBoard));
  assert.equal(selectedPackages([projectBoard], f.root, f.run), null);
});

test("only the reviewed Ladle config qualifies and unrelated readers still broaden scope", (t) => {
  const f = boardFixture(t);
  f.commit("Reviewed story config");
  const select = () => selectedPackages([projectBoard], f.root, f.run);
  assert.deepEqual(select()?.sort(), ["apps/app", "plugins/tasks"]);

  const withoutMentions = (cmd, args, options) =>
    args[0] === "grep" ? "" : f.run(cmd, args, options);

  assert.deepEqual(
    selectedPackages([projectBoard], f.root, withoutMentions)?.sort(),
    ["apps/app", "plugins/tasks"],
  );
  f.write(ladleConfig, f.config + "\n// changed\n");
  assert.equal(select(), null);
  rmSync(join(f.root, ladleConfig));
  assert.equal(select(), null);

  f.write(ladleConfig, f.config);
  f.write(
    "scripts/read-board.mjs",
    'readFileSync("../plugins/tasks/views/board/index.tsx");',
  );
  f.commit("Unowned script reads the board");
  assert.equal(select(), null);
});

test("scoped board checks keep overlays and catch the same downstream type error as full checks", async (t) => {
  const f = boardFixture(t);
  f.write(
    "pnpm-workspace.yaml",
    'packages: ["packages/*", "plugins/*", "apps/*"]\n',
  );

  for (const name of ["apps/app", "plugins/tasks"]) {
    f.write(name + "/package.json", {
      name: "@fixture/" + name.split("/")[1],
      scripts: { typecheck: "node check.mjs" },
    });
    f.write(name + "/check.mjs", 'console.log("checked ' + name + '");');
  }

  // INVARIANT: The library imports the board by path. Its dependent is reached only via Turbo.
  f.write(
    "packages/library/src/index.ts",
    'import { column } from "../../../plugins/tasks/views/board/index.js";\nconst position: number = column;\n',
  );
  f.write("packages/library/tsconfig.json", {
    compilerOptions: {
      noEmit: true,
      pretty: false,
      skipLibCheck: true,
      rootDir: "../..",
      types: [],
      jsx: "preserve",
    },
    files: ["src/index.ts"],
  });
  const tsc = import.meta.resolve("typescript/lib/tsc.js");
  f.write("packages/library/check.mjs", "import " + JSON.stringify(tsc) + ";");
  f.commit("TypeScript board consumer");

  f.write(projectBoard, "export const column = 2;");
  await f.check();
  assert.equal(f.samples[0].mode, "scoped");
  assert.deepEqual(f.samples[0].packages, [
    "@fixture/app",
    "@fixture/consumer",
    "@fixture/library",
    "@fixture/tasks",
  ]);
  assert.deepEqual(
    f.calls
      .filter(([cmd, arg]) => cmd === "pnpm" && arg === "run")
      .map((call) => call[2]),
    ["check:overlays", "check:overlays:native"],
  );

  f.write(projectBoard, 'export const column = "wrong";');

  for (const mode of ["scoped", "full"]) {
    if (mode === "full") f.write("unowned.mjs", "export {};");
    await assert.rejects(f.check, (error) => {
      assert.match(
        error.stdout + error.stderr,
        /index\.ts\(2,\d+\): error TS2322/u,
      );

      return true;
    });
    assert.equal(f.samples.at(-1).mode, mode);
  }
});
