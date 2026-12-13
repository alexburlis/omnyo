import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  mkdtemp,
  mkdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  prepareStartup,
  serviceName,
} from "../apps/server/src/assets/install-machine-windows.mjs";

const exec = promisify(execFile);

const installer = fileURLToPath(
  new URL(
    "../apps/server/src/assets/install-machine-windows.mjs",
    import.meta.url,
  ),
);

const quote = (value) => `'${String(value).replaceAll("'", "''")}'`;

async function powershell(script) {
  return exec(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-EncodedCommand",
      Buffer.from(
        `$ErrorActionPreference='Stop'; ${script}; exit 0`,
        "utf16le",
      ).toString("base64"),
    ],
    { windowsHide: true },
  );
}

/** Serve the real installer with a cached fixture package and isolated coordinator. */
async function installFixture(root, hostId) {
  const { enrolledWindowsInstallerScript, shortEnrollmentPowerShellCommand } =
    await import("../apps/server/src/services/machines/manual-enrollment-command.ts");

  const source = await readFile(installer, "utf8");
  const digest = "a".repeat(64);
  const pkg = join(root, "npm", "node_modules", "omnyo-app");
  const dist = join(pkg, "dist");
  const bundle = join(pkg, "host-daemon", "dist");
  await mkdir(bundle, { recursive: true });
  await mkdir(dist, { recursive: true });
  await writeFile(join(bundle, "daemon-bundle.mjs"), "");
  await writeFile(join(root, "host-artifact.sha256"), digest);

  for (const name of ["node-pty", "@parcel/watcher"]) {
    const dir = join(pkg, "node_modules", name);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "index.js"), "");
  }

  await writeFile(
    join(dist, "state-admission.mjs"),
    "export function assertInstallationState() {} export function assertInstallationStateForStart() {}",
  );
  await writeFile(
    join(dist, "omnyo.js"),
    `const fs = require("node:fs");
    const {hostId,serverUrl} = JSON.parse(process.env.OMNYO_ENROLLMENT);
    process.chdir(process.env.OMNYO_DATA_DIR);
    fs.writeFileSync("host-id", hostId);
    fs.writeFileSync("auth.json", JSON.stringify({hostId,hostKey:"fixture"}));
    fs.writeFileSync("config.json", JSON.stringify({serverUrl}));`,
  );
  await writeFile(
    join(dist, "omnyo-app.js"),
    `const fs = require("node:fs");
    const hostId = fs.readFileSync("host-id", "utf8");
    const {serverUrl} = JSON.parse(fs.readFileSync("config.json", "utf8"));
    const port = Number(process.argv[process.argv.indexOf("--host-daemon-port")+1]);
    async function run() {
      const connected = (await fetch(serverUrl + "/connect")).ok;
      if (!connected) throw Error("No connection");
      const first = !fs.existsSync("starts.jsonl");
      if (first && ${process.env.GITHUB_ACTIONS === "true"}) {
        const response = await fetch("https://github.com/", {method:"HEAD",signal:AbortSignal.timeout(15000)});
        if (!response.ok) throw Error("Session 0 could not reach GitHub over HTTPS");
      }
      fs.appendFileSync("starts.jsonl", JSON.stringify({pid:process.pid,owner:process.ppid,at:Date.now()})+"\\n");
      require("node:http").createServer((_q,r) => {
        r.setHeader("content-type","application/json");
        r.end(JSON.stringify({hostId,serverUrl,connected}));
      }).listen(port,"127.0.0.1");
      if (first) setTimeout(()=>process.exit(23),15000);
    }
    run();`,
  );

  const server = createServer((req, res) => {
    if (req.url === "/m/AB12-CD34.ps1") {
      res.setHeader("content-type", "text/plain; charset=utf-8");
      res.end(
        enrolledWindowsInstallerScript(source, {
          hostId,
          serverUrl,
          dataDir: root,
        }),
      );
    } else if (
      req.url === "/install/omnyo-app.tgz" &&
      req.headers["if-none-match"] === '"sha256-' + digest + '"'
    ) {
      res.writeHead(304).end();
    } else if (req.url === "/connect") {
      res.end("connected");
    } else {
      res.writeHead(404).end();
    }
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const serverUrl = `http://127.0.0.1:${server.address().port}`;

  return {
    server,
    serverUrl,
    install: () =>
      powershell(
        `$env:OMNYO_DATA_DIR=${quote(root)}; ${shortEnrollmentPowerShellCommand(serverUrl, "AB12-CD34")}`,
      ),
  };
}

test(
  "The Windows setup command retries a failed foreground service, honors an explicit stop, and reuses its task on start",
  { skip: process.platform !== "win32", timeout: 270_000 },
  async () => {
    const root = await realpath(
      await mkdtemp(join(tmpdir(), "Omnyo worker's test ")),
    );

    const hostId = `host_fixture_${randomUUID()}`;
    const { server, serverUrl, install } = await installFixture(root, hostId);
    const taskName = serviceName(serverUrl, hostId);
    process.stdout.write(
      `Owned scheduler fixture: ${root}; task: ${taskName}\n`,
    );
    const counter = join(root, "starts.jsonl");
    const installedInstaller = join(root, "install-machine-windows.mjs");

    const argumentsLine = [
      installedInstaller,
      "--run",
      "--host-id",
      hostId,
      "--data-dir",
      root,
    ]
      .map((part) => `"${part}"`)
      .join(" ");

    const lifecycle = (action) =>
      exec(
        process.execPath,
        [installedInstaller, action, "--host-id", hostId, "--data-dir", root],
        { windowsHide: true },
      );

    const starts = async () =>
      (await readFile(counter, "utf8").catch(() => ""))
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line));

    try {
      const { stdout } = await install();
      assert.match(stdout, /Scheduled host daemon connected/);

      const scheduled = JSON.parse(
        await readFile(join(root, "machine-service.json"), "utf8"),
      );

      const { startupOwner } = scheduled;
      assert.deepEqual(startupOwner, {
        version: 1,
        nodePath: process.execPath,
        taskName,
        taskPath: "\\",
      });

      const { stdout: contract } = await powershell(
        `$task=Get-ScheduledTask -TaskName ${quote(taskName)}; if ($task.State -ne 'Running' -or $task.Principal.RunLevel -ne 'Limited' -or $task.Principal.LogonType -ne 'S4U' -or $task.Triggers.Count -ne 1 -or $task.Triggers[0].CimClass.CimClassName -ne 'MSFT_TaskBootTrigger' -or $task.Settings.RestartCount -ne 5 -or $task.Settings.MultipleInstances -ne 'IgnoreNew') { throw 'Incorrect startup task' }; [Console]::Write($task.Actions[0].Arguments)`,
      );

      assert.equal(contract, argumentsLine);
      process.stdout.write(
        "Waiting at most 90 seconds for the one-minute launcher retry.\n",
      );
      const deadline = Date.now() + 90_000;

      while ((await starts()).length < 2 && Date.now() < deadline)
        await delay(1000);
      const recovered = await starts();
      assert.equal(
        recovered.length,
        2,
        "The boot task did not restart the failed launcher",
      );
      assert.notEqual(recovered[0].pid, recovered[1].pid);
      assert.equal(recovered[0].owner, recovered[1].owner);
      assert.ok(recovered[1].at - recovered[0].at >= 60_000);
      assert.match(
        await readFile(join(root, "logs", "machine-service.log"), "utf8"),
        /Launcher exited with code 23.*\(1\/5\)/,
      );

      const { stdout: session } = await powershell(
        `(Get-Process -Id ${recovered[1].pid}).SessionId`,
      );

      assert.equal(session.trim(), "0");
      assert.deepEqual(await prepareStartup(root, scheduled), {
        created: false,
        startupOwner,
      });
      await assert.rejects(
        prepareStartup(root, { ...scheduled, hostId: "wrong_host" }),
        /startup owner changed/,
      );

      await lifecycle("--stop");

      const { stdout: stopped } = await powershell(
        `(Get-ScheduledTask -TaskName ${quote(taskName)}).State.ToString()`,
      );

      assert.equal(stopped.trim(), "Disabled");
      process.stdout.write(
        "Intentional stop disabled the task; observing one full recovery interval.\n",
      );
      await delay(65_000);
      assert.equal(
        (await starts()).length,
        2,
        "An explicitly stopped worker was restarted",
      );
      await lifecycle("--start");
      assert.equal((await starts()).length, 3);

      const { stdout: running } = await powershell(
        `(Get-ScheduledTask -TaskName ${quote(taskName)}).State.ToString()`,
      );

      assert.equal(running.trim(), "Running");
      await lifecycle("--uninstall");

      const { stdout: remaining } = await powershell(
        `@(Get-ScheduledTask -TaskName ${quote(taskName)} -ErrorAction SilentlyContinue).Count`,
      );

      assert.equal(remaining.trim(), "0");
      process.stdout.write(
        "Verified failure recovery, intentional stop, task-owned start and uninstall.\n",
      );
    } finally {
      server.close();
      await powershell(
        `$task=Get-ScheduledTask -TaskName ${quote(taskName)} -ErrorAction SilentlyContinue; if($task){Stop-ScheduledTask -TaskName ${quote(taskName)}; Unregister-ScheduledTask -TaskName ${quote(taskName)} -Confirm:$false}`,
      );

      const { stdout: survivors } = await powershell(
        `@(Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine.Contains(${quote(root)}) }).Count`,
      );

      assert.equal(
        survivors.trim(),
        "0",
        `Fixture processes remain under ${root}`,
      );
      await rm(root, { recursive: true, force: true });
      process.stdout.write(`Fixture removed: ${root}\n`);
    }
  },
);
