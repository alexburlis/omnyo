import { execFileSync } from "node:child_process";

const UNRELATED_PREFIXES = [
  "docs/",
  "standalone-plugins/",
  "examples/",
  "tests/",
  "assets/",
  "apps/web/",
  "apps/landing/",
  "apps/demo-server/",
  "apps/desktop/",
  "apps/mobile/",
  "apps/relay/",
  "apps/server/",
  "apps/host-daemon/",
];

const UNRELATED_ROOT_FILES = new Set([
  "README.md",
  "CONTRIBUTING.md",
  "DESIGN.md",
  "LICENSE",
  "NOTICE",
]);

export function isUnrelatedToPluginForks(path, forkable) {
  if (UNRELATED_ROOT_FILES.has(path)) return true;

  if (UNRELATED_PREFIXES.some((prefix) => path.startsWith(prefix))) {
    return true;
  }

  if (path.startsWith("apps/app/") && path !== "apps/app/package.json") {
    return true;
  }

  if (path.startsWith("plugins/")) {
    return !forkable.some((dir) => path.startsWith(`${dir}/`));
  }

  return false;
}

export function affectedPluginForks(root, base, forkable) {
  if (!base) return forkable;

  try {
    if (!/^[a-f0-9]{40,64}$/u.test(base)) throw new Error("Invalid base SHA");

    const paths = execFileSync(
      "git",
      ["diff", "--name-only", "--no-renames", "-z", base, "HEAD", "--"],
      {
        cwd: root,
        encoding: "utf8",
        stdio: "pipe",
        timeout: 30_000,
        maxBuffer: 16 * 1024 * 1024,
      },
    )
      .split("\0")
      .filter(Boolean);

    const selected = new Set();

    for (const path of paths) {
      const plugin = forkable.find((dir) => path.startsWith(`${dir}/`));

      if (plugin) selected.add(plugin);
      else if (isUnrelatedToPluginForks(path, forkable)) continue;
      else return forkable;
    }

    return forkable.filter((dir) => selected.has(dir));
  } catch {
    console.error(
      "Could not determine changed plugins; checking all forkable plugins.",
    );

    return forkable;
  }
}
