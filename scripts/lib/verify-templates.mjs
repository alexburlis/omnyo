import { readFileSync, readdirSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { atomicWriteFile, sha256Hex } from "./build-cache.mjs";
import { fingerprint } from "./verification-inputs.mjs";

export const templateTask = "@omnyo/templates#generate:templates";

export const templateCommand = [
  process.execPath,
  "node_modules/turbo/bin/turbo",
  "run",
  templateTask,
  "--env-mode=strict",
  "--no-update-notifier",
  "--output-logs=hash-only",
];

const generated = "packages/templates/src/generated/templates.generated.ts";

const digest = (file) => sha256Hex(readFileSync(file));

/** The generator imports Node builtins, write-generated.mjs and gray-matter.
 * Include the installed parser tree as well as the dependency versions Turbo hashes. */
function parserInputs(manifest, name, seen = new Map()) {
  const pkg = createRequire(manifest).resolve(name + "/package.json");

  if (seen.has(pkg)) return;
  const dir = dirname(pkg);

  const files = readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .sort();

  seen.set(
    pkg,
    files.map((path) => [path, digest(path)]),
  );
  const dependencies = JSON.parse(readFileSync(pkg, "utf8")).dependencies ?? {};

  for (const dep of Object.keys(dependencies)) parserInputs(pkg, dep, seen);

  return [...seen];
}

function templateInputs(root, pnpm, args) {
  const dir = join(root, "packages/templates");
  const source = join(dir, "src/templates");

  const files = readdirSync(source)
    .filter((name) => name.endsWith(".md"))
    .sort();

  const inputs = [
    "package.json",
    "pnpm-lock.yaml",
    "pnpm-workspace.yaml",
    "turbo.json",
    "node_modules/turbo/package.json",
    "node_modules/turbo/bin/turbo",
    "packages/templates/package.json",
    "packages/templates/scripts/generate-templates.mjs",
    "packages/templates/scripts/write-generated.mjs",
  ];

  return fingerprint(
    root,
    args,
    pnpm,
    process.execPath,
    process.version,
    process.platform,
    process.arch,
    process.env.NODE_OPTIONS,
    process.env.NODE_ENV,
    process.env.PATH,
    inputs.map((path) => digest(join(root, path))),
    files.map((name) => [name, digest(join(source, name))]),
    parserInputs(join(dir, "package.json"), "gray-matter"),
  );
}

function outputDigest(file) {
  if (realpathSync(file) !== file)
    throw new Error("Unexpected template output location.");
  const output = readFileSync(file);

  if (!output.length) throw new Error("Template output is empty.");

  return sha256Hex(output);
}

/** Keep only a worktree-local digest for the last complete generation.
 * Turbo owns the sole artifact cache, its task keys and restoration. */
export async function prepareTemplates(root, run, task) {
  const args = templateCommand;
  const file = join(root, generated);
  const receipt = join(root, ".turbo/verify-change/templates.json");
  const pnpm = (await run(["pnpm", "--version"])).trim();

  const inputs = () => templateInputs(root, pnpm, args);

  const key = inputs();
  let prior;
  let reason;

  try {
    prior = JSON.parse(readFileSync(receipt, "utf8"));

    if (prior?.key !== key) reason = "inputs changed";
    else if (prior.output !== outputDigest(file)) reason = "output changed";
  } catch (error) {
    if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
    reason = "missing output or incomplete evidence";
  }

  if (task && (!task.hash || task.resolvedTaskDefinition?.cache !== true))
    reason = "missing or disabled Turbo cache key";

  const verified = !reason && task && prior.hash === task.hash;

  function prepared(reuse, output) {
    return {
      reuse,
      validate() {
        if (inputs() !== key || outputDigest(file) !== output)
          throw new Error(
            "Template inputs or output changed before consumption.",
          );
      },
    };
  }

  if (verified) return prepared("hit", prior.output);

  const stdout = await run([
    ...args,
    reason ? "--cache=local:w" : "--cache=local:rw",
  ]);

  if (inputs() !== key)
    throw new Error("Template inputs changed during generation.");
  const output = outputDigest(file);

  if (!reason && prior.output !== output)
    throw new Error("Templates changed during verification.");

  if (reason || task)
    await atomicWriteFile(
      receipt,
      JSON.stringify({ key, output, hash: task?.hash }),
    );

  return prepared(
    reason ?? (/\bcache hit\b/u.test(stdout) ? "hit" : "Turbo recomputed"),
    output,
  );
}
