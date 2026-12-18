import { mkdtemp, writeFile, readdir, rm } from "node:fs/promises";
import { availableParallelism, tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { execPortableFile } from "../src/exec-portable-file.js";
import { localProcessCapacities } from "../src/vcs-process-scheduler.js";

it("admits only the background share of git children while a foreground status can still start", async () => {
  const background = localProcessCapacities(availableParallelism())[2]!;
  const directory = await mkdtemp(path.join(tmpdir(), "omnyo-vcs-admission-"));
  const script = path.join(directory, "hold.cjs");
  const finished = path.join(directory, "release");
  await writeFile(
    script,
    [
      'const fs = require("node:fs");',
      'const path = require("node:path");',
      'fs.writeFileSync(path.join(__dirname, "started-" + process.argv[2]), "");',
      "const timer = setInterval(() => {",
      '  if (fs.existsSync(path.join(__dirname, "release"))) clearInterval(timer);',
      "}, 10);",
      "setTimeout(() => process.exit(0), 10000).unref();",
    ].join("\n"),
  );
  const alias = '!"$OMNYO_VCS_ADMISSION_NODE" "$OMNYO_VCS_ADMISSION_SCRIPT"';

  const tasks = Array.from({ length: 12 }, (_, i) =>
    execPortableFile(
      "git",
      ["-c", `alias.omnyo-admission=${alias}`, "omnyo-admission", String(i)],
      {
        cwd: directory,
        env: {
          ...process.env,
          OMNYO_VCS_ADMISSION_NODE: process.execPath.replaceAll("\\", "/"),
          OMNYO_VCS_ADMISSION_SCRIPT: script.replaceAll("\\", "/"),
        },
        maxBuffer: 1024,
        timeout: 15000,
        priority: "background",
      },
    ),
  );

  try {
    await expect
      .poll(
        async () =>
          (await readdir(directory)).filter((name) =>
            name.startsWith("started-"),
          ).length,
      )
      .toBeGreaterThanOrEqual(background);

    const foreground = await execPortableFile("git", ["--version"], {
      cwd: directory,
      env: process.env,
      maxBuffer: 1024,
      timeout: 5000,
      priority: "interactive",
    });

    expect(foreground.stdout).toContain("git version");
    expect(
      (await readdir(directory)).filter((name) => name.startsWith("started-"))
        .length,
    ).toBe(background);
  } finally {
    await writeFile(finished, "");
    await Promise.allSettled(tasks);
    await rm(directory, { recursive: true, force: true });
  }
}, 20000);

it("releases admission after real git exit, spawn, and timeout failures", async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), "omnyo-vcs-failure-"));
  const options = { cwd, env: process.env, maxBuffer: 1024, timeout: 100 };
  const alias = `!"${process.execPath.replaceAll("\\", "/")}" -e "setTimeout(() => {}, 30000)"`;

  try {
    const results = await Promise.allSettled([
      execPortableFile("git", ["omnyo-no-such-command"], options),
      execPortableFile(path.join(cwd, "git"), ["--version"], options),
      ...Array.from({ length: 6 }, () =>
        execPortableFile(
          "git",
          ["-c", `alias.omnyo-delay=${alias}`, "omnyo-delay"],
          options,
        ),
      ),
    ]);

    expect(results.every((result) => result.status === "rejected")).toBe(true);

    for (const result of results.slice(2)) {
      expect(result).toMatchObject({
        status: "rejected",
        reason: { killed: true, signal: "SIGTERM" },
      });
    }

    const recovered = await Promise.all(
      Array.from({ length: 6 }, () =>
        execPortableFile("git", ["--version"], { ...options, timeout: 5000 }),
      ),
    );

    expect(
      recovered.every((result) => result.stdout.startsWith("git version")),
    ).toBe(true);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}, 20000);
