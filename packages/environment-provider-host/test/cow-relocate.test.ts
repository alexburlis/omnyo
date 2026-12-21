import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import {
  auditBaseImageForSecrets,
  findNonRelocatableReferences,
  relocateWorkspaceDependencies,
} from "../src/cow-workspace/relocate.js";

const execFileAsync = promisify(execFile);

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);

  return dir;
}

afterEach(async () => {
  await Promise.all(
    tempDirs
      .splice(0)
      .map((dir) => fs.rm(dir, { recursive: true, force: true })),
  );
});

describe("relocateWorkspaceDependencies", () => {
  it("rewrites root and nested .bin shims, normalizes symlinks, removes stale caches, and runs after seed is deleted", async () => {
    const parent = await makeTempDir("omnyo-cow-reloc-");
    const seed = path.join(parent, "seed");
    const moved = path.join(parent, "moved");

    await fs.mkdir(path.join(seed, "node_modules", ".bin"), {
      recursive: true,
    });
    await fs.mkdir(
      path.join(
        seed,
        "node_modules",
        ".pnpm",
        "demo@1.0.0",
        "node_modules",
        "demo",
      ),
      {
        recursive: true,
      },
    );
    await fs.mkdir(path.join(seed, "packages", "app", "node_modules", ".bin"), {
      recursive: true,
    });
    await fs.mkdir(
      path.join(seed, "node_modules", ".experimental-vitest-cache"),
      {
        recursive: true,
      },
    );
    await fs.writeFile(
      path.join(seed, "node_modules", ".pnpm-workspace-state-v1.json"),
      JSON.stringify({ projects: { [seed]: { name: "root" } } }),
    );
    await fs.writeFile(
      path.join(seed, "node_modules", ".experimental-vitest-cache", "entry"),
      seed,
    );

    const canonicalSeed = await fs.realpath(seed);

    const demoScript = path.join(
      canonicalSeed,
      "node_modules",
      ".pnpm",
      "demo@1.0.0",
      "node_modules",
      "demo",
      "index.js",
    );

    await fs.writeFile(
      demoScript,
      "process.stdout.write(process.env.NODE_PATH || '');\n",
      "utf8",
    );

    const rootBin = path.join(seed, "node_modules", ".bin", "demo");

    const shimBody = `#!/bin/sh
basedir=$(dirname "$(echo "$0" | sed -e 's,\\\\,/,g')")

case \`uname\` in
    *CYGWIN*|*MINGW*|*MSYS*)
        if command -v cygpath > /dev/null 2>&1; then
            basedir=\`cygpath -w "$basedir"\`
        fi
    ;;
esac

if [ -z "$NODE_PATH" ]; then
  export NODE_PATH="${canonicalSeed}/node_modules/.pnpm/demo@1.0.0/node_modules:${canonicalSeed}/node_modules/.pnpm/node_modules"
else
  export NODE_PATH="${canonicalSeed}/node_modules/.pnpm/demo@1.0.0/node_modules:$NODE_PATH"
fi
exec node "$basedir/../.pnpm/demo@1.0.0/node_modules/demo/index.js" "$@"
`;

    await fs.writeFile(rootBin, shimBody, { mode: 0o755 });

    const nestedBin = path.join(
      seed,
      "packages",
      "app",
      "node_modules",
      ".bin",
      "demo",
    );

    const nestedShimBody = shimBody.replace(
      'exec node "$basedir/../.pnpm/',
      'exec node "$basedir/../../../../node_modules/.pnpm/',
    );

    await fs.writeFile(nestedBin, nestedShimBody, { mode: 0o755 });

    const absLink = path.join(
      seed,
      "packages",
      "app",
      "node_modules",
      "demo-link",
    );

    await fs.symlink(
      path.join(
        canonicalSeed,
        "node_modules",
        ".pnpm",
        "demo@1.0.0",
        "node_modules",
        "demo",
      ),
      absLink,
    );

    const summary = await relocateWorkspaceDependencies(seed);
    expect(summary.rewrittenBins).toBe(2);
    expect(summary.normalizedSymlinks).toBe(1);
    expect(summary.removedStateFiles).toBe(2);
    expect(summary.verifiedClean).toBe(true);

    const secondPass = await relocateWorkspaceDependencies(seed);
    expect(secondPass.rewrittenBins).toBe(0);
    expect(secondPass.normalizedSymlinks).toBe(0);

    await fs.rename(seed, moved);
    expect(await findNonRelocatableReferences(moved)).toEqual([]);

    const canonicalMoved = await fs.realpath(moved);

    const { stdout } = await execFileAsync(
      path.join(canonicalMoved, "node_modules", ".bin", "demo"),
      [],
      { cwd: canonicalMoved },
    );

    expect(stdout).toContain(canonicalMoved);
    expect(stdout).not.toContain(canonicalSeed);

    const { stdout: nestedOut } = await execFileAsync(
      path.join(
        canonicalMoved,
        "packages",
        "app",
        "node_modules",
        ".bin",
        "demo",
      ),
      [],
      { cwd: path.join(canonicalMoved, "packages", "app") },
    );

    expect(nestedOut).toContain(canonicalMoved);
    expect(nestedOut).not.toContain(canonicalSeed);
  });
});

describe("auditBaseImageForSecrets", () => {
  it("blocks .env, keys, and auth-bearing .npmrc while allowing templates and .1p files", async () => {
    const repo = await makeTempDir("omnyo-cow-secrets-");
    await execFileAsync("git", ["init", "--initial-branch=main"], {
      cwd: repo,
    });
    await fs.writeFile(
      path.join(repo, ".gitignore"),
      ".env\n.env.local\n.env.example\n.env.1p\nserver.key\n.npmrc\n",
    );
    await execFileAsync("git", ["add", ".gitignore"], { cwd: repo });
    await execFileAsync(
      "git",
      [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=t@example.com",
        "commit",
        "-m",
        "init",
      ],
      { cwd: repo },
    );

    await fs.writeFile(path.join(repo, ".env.example"), "API_KEY=\n");
    await fs.writeFile(
      path.join(repo, ".env.1p"),
      "API_KEY=op://Agent/item/field\n",
    );
    await fs.writeFile(path.join(repo, ".npmrc"), "save-exact=true\n");
    await expect(auditBaseImageForSecrets(repo)).resolves.toBeUndefined();

    await fs.writeFile(path.join(repo, ".env"), "SECRET=1\n");
    await expect(auditBaseImageForSecrets(repo)).rejects.toThrow(/\.env/u);
    await fs.rm(path.join(repo, ".env"));

    await fs.writeFile(path.join(repo, "server.key"), "key");
    await expect(auditBaseImageForSecrets(repo)).rejects.toThrow(
      /server\.key/u,
    );
    await fs.rm(path.join(repo, "server.key"));

    await fs.writeFile(
      path.join(repo, ".npmrc"),
      "//registry.npmjs.org/:_authToken=fake\n",
    );
    await expect(auditBaseImageForSecrets(repo)).rejects.toThrow(/\.npmrc/u);
  });
});
