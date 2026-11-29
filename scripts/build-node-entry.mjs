import path from "node:path";
import { buildNodeEsmEntry, copyDirectory } from "./build-utils.mjs";

const packageRoot = process.cwd();

const [entryPointArg, outfileArg, ...flags] = process.argv.slice(2);

if (!entryPointArg || !outfileArg) {
  throw new Error(
    "Usage: node scripts/build-node-entry.mjs <entrypoint> <outfile> [--clean-dist] [--split] [--external <pattern>] [--copy-dir <from> <to>]",
  );
}

function parseFlagValues(args, flag) {
  const values = [];

  for (let index = 0; index < args.length; index += 1) {
    if (args[index] !== flag) {
      continue;
    }

    const value = args[index + 1];

    if (!value) {
      throw new Error(`${flag} requires an argument`);
    }

    values.push(value);
    index += 1;
  }

  return values;
}

function parseCopyDirectories(args) {
  const copyDirectories = [];

  for (let index = 0; index < args.length; index += 1) {
    if (args[index] !== "--copy-dir") {
      continue;
    }

    const from = args[index + 1];
    const to = args[index + 2];

    if (!from || !to) {
      throw new Error("--copy-dir requires <from> and <to> arguments");
    }

    copyDirectories.push({
      from: path.resolve(packageRoot, from),
      to: path.resolve(packageRoot, to),
    });
    index += 2;
  }

  return copyDirectories;
}

await buildNodeEsmEntry({
  cleanDist: flags.includes("--clean-dist"),
  entryPoint: path.resolve(packageRoot, entryPointArg),
  external: parseFlagValues(flags, "--external"),
  outfile: path.resolve(packageRoot, outfileArg),
  packageRoot,
  splitting: flags.includes("--split"),
});

const excludeSuffixes = parseFlagValues(flags, "--exclude-suffix");

for (const copyArgs of parseCopyDirectories(flags)) {
  await copyDirectory({ ...copyArgs, excludeSuffixes });
}
