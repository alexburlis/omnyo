import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createServer } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

const installer = fileURLToPath(
  new URL(
    "../apps/server/src/assets/install-machine-windows.mjs",
    import.meta.url,
  ),
);

async function availablePort() {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  await new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );

  return address.port;
}

for (const corrupt of [false, true]) {
  test(
    `Windows update handoff ${corrupt ? "rejects a changed archive and restarts the previous runtime" : "installs the staged package and starts the new runtime"}`,
    { skip: process.platform !== "win32", timeout: 90_000 },
    async () => {
      const root = await mkdtemp(join(tmpdir(), "omnyo update "));

      try {
        const hostId = "host_update_fixture";
        const prefix = join(root, "npm");
        const previous = join(prefix, "node_modules", "omnyo-app", "dist");
        const pkg = join(root, "package");
        const starts = join(root, "starts");
        const tarball = "host-daemon-pending-install.tgz";
        const pending = "host-daemon-pending-install.json";
        const bundle = join(root, tarball);
        const version = "1.2.3";

        const profile = JSON.stringify({
          hostId,
          npmPrefix: prefix,
          hostDaemonPort: await availablePort(),
          serverUrl: "https://omnyo.example.invalid",
        });

        await writeFile(join(root, "machine-service.json"), profile);
        await mkdir(previous, { recursive: true });
        await writeFile(
          join(previous, "state-admission.mjs"),
          "export function assertInstallationStateForStart() {}",
        );

        const imports = ["node-pty", "@parcel/watcher"];

        for (const name of imports) {
          const dir = join(pkg, "node_modules", name);
          await mkdir(dir, { recursive: true });
          await writeFile(
            join(dir, "package.json"),
            JSON.stringify({ name, version }),
          );
          await writeFile(join(dir, "index.js"), "module.exports={};");
        }

        await writeFile(
          join(pkg, "package.json"),
          JSON.stringify({
            name: "omnyo-app",
            version,
            bundleDependencies: imports,
            dependencies: Object.fromEntries(
              imports.map((name) => [name, version]),
            ),
          }),
        );
        await mkdir(join(pkg, "dist"));
        await mkdir(join(pkg, "host-daemon", "dist"), { recursive: true });
        await writeFile(
          join(pkg, "host-daemon", "dist", "daemon-bundle.mjs"),
          "",
        );
        await writeFile(
          join(pkg, "dist", "omnyo-app.js"),
          `require("node:fs").appendFileSync(${JSON.stringify(starts)},"new");`,
        );
        execFileSync("tar.exe", ["-czf", tarball, "package"], {
          cwd: root,
          windowsHide: true,
        });

        const digest = createHash("sha256")
          .update(await readFile(bundle))
          .digest("hex");

        if (corrupt) await writeFile(bundle, "changed");

        const record = JSON.stringify({
          schema: 1,
          version,
          tarball,
          artifactDigest: digest,
          requestedAt: Date.now(),
          protocolVersion: 1,
        });

        await writeFile(
          join(previous, "omnyo-app.js"),
          `
          const fs=require("node:fs"), log=${JSON.stringify(starts)};
          if(fs.existsSync(log)) {fs.appendFileSync(log,"old");process.exit(0);}
          fs.writeFileSync(log,"old/");
          fs.writeFileSync(${JSON.stringify(join(root, pending))},${JSON.stringify(record)});
          process.exit(76);`,
        );

        const output = execFileSync(
          process.execPath,
          [installer, "--run", "--host-id", hostId, "--data-dir", root],
          {
            encoding: "utf8",
            windowsHide: true,
            timeout: 80000,
            env: {
              ...process.env,
              npm_config_offline: "true",
              npm_config_audit: "false",
              npm_config_cache: join(root, "cache"),
            },
          },
        );

        assert.equal(
          await readFile(starts, "utf8"),
          corrupt ? "old/old" : "old/new",
          output,
        );
        assert.equal(
          await readFile(join(root, "machine-service.json"), "utf8"),
          profile,
        );

        for (const name of [tarball, pending])
          await assert.rejects(readFile(join(root, name)), { code: "ENOENT" });
        const receipt = join(root, "host-artifact.sha256");

        if (corrupt)
          await assert.rejects(readFile(receipt), { code: "ENOENT" });
        else
          assert.equal(
            (await readFile(receipt, "utf8")).trim(),
            digest,
            output,
          );
      } finally {
        await rm(root, { recursive: true, force: true, maxRetries: 5 });
      }
    },
  );
}

for (const adopted of [false, true]) {
  for (const exitCode of [0, 23, 76]) {
    const update = exitCode === 76;
    test(
      `Windows task owner ${adopted ? "adopts" : "starts"} its launcher and ${update ? "relaunches once after the update handoff" : `preserves exit ${exitCode}`}`,
      { skip: process.platform !== "win32", timeout: 15_000 },
      async () => {
        const root = await mkdtemp(join(tmpdir(), "omnyo-startup-contract-"));
        let child;
        let existing;

        try {
          const prefix = join(root, "npm");
          const dist = join(prefix, "node_modules", "omnyo-app", "dist");
          await mkdir(dist, { recursive: true });
          await writeFile(
            join(dist, "state-admission.mjs"),
            "export function assertInstallationStateForStart() {}",
          );
          const port = await availablePort();
          await writeFile(
            join(root, "machine-service.json"),
            JSON.stringify({
              hostId: "host_startup_fixture",
              serverUrl: "https://omnyo.example.invalid",
              npmPrefix: prefix,
              hostDaemonPort: port,
            }),
          );
          const ready = join(root, "ready");
          await writeFile(
            join(dist, "omnyo-app.js"),
            `const fs=require('node:fs'), ready=${JSON.stringify(ready)};
            const restarted=fs.existsSync(ready);
            fs.appendFileSync(ready, 'ready\\n');
            setTimeout(() => process.exit(restarted ? 0 : ${exitCode}), restarted ? 50 : ${adopted ? 5000 : 1200});`,
          );

          if (adopted) {
            existing = spawn(
              process.execPath,
              [
                join(dist, "omnyo-app.js"),
                "host-daemon",
                "--host-daemon-port",
                String(port),
              ],
              { stdio: "ignore", windowsHide: true },
            );
            assert.ok(existing.pid);
            await writeFile(
              join(root, "install-daemon.pid"),
              `${existing.pid}\n`,
            );
            const deadline = Date.now() + 2000;

            while (
              !(await readFile(ready, "utf8").catch(() => "")) &&
              Date.now() < deadline
            )
              await delay(20);
            assert.equal(await readFile(ready, "utf8"), "ready\n");
          }

          const started = Date.now();
          child = spawn(
            process.execPath,
            [
              installer,
              "--run",
              "--host-id",
              "host_startup_fixture",
              "--data-dir",
              root,
            ],
            { stdio: "pipe", windowsHide: true },
          );
          let diagnostics = "";
          child.stderr.on("data", (chunk) => {
            diagnostics += chunk.toString();
          });

          const result = await new Promise((resolve, reject) => {
            child.once("error", reject);
            child.once("exit", (code) => resolve(code));
          });

          assert.equal(result, update ? 0 : exitCode, diagnostics);
          assert.ok(
            Date.now() - started >= 1100,
            "Task owner exited while its launcher was still alive",
          );
          assert.equal(
            await readFile(ready, "utf8"),
            update ? "ready\nready\n" : "ready\n",
            "The supervisor launched the wrong number of workers",
          );
        } finally {
          if (child?.exitCode === null) child.kill();

          if (existing?.exitCode === null) existing.kill();

          const pidText = await readFile(
            join(root, "install-daemon.pid"),
            "utf8",
          ).catch(() => "");

          const launcherPid = Number(pidText.trim());

          if (Number.isInteger(launcherPid) && launcherPid > 1) {
            const deadline = Date.now() + 5_000;

            while (Date.now() < deadline) {
              try {
                process.kill(launcherPid, 0);
              } catch {
                break;
              }

              await delay(50);
            }
          }

          await rm(root, { recursive: true, force: true });
        }
      },
    );
  }
}
