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
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  bootOwner,
  bootRegistrationScript,
  readBootTaskStatus,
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

const hosted = process.env.RUNNER_ENVIRONMENT === "github-hosted";

test(
  "An elevated Session 0 task is refused before loading worker code",
  {
    skip: process.platform !== "win32" || !hosted,
    timeout: 60_000,
  },
  () => exerciseBootTask("reject-elevated"),
);

test(
  "Windows retries a failed foreground service, honors an explicit stop, and reuses its task on start",
  {
    skip:
      process.platform !== "win32" ||
      (hosted && "Requires an elevated test shell on Windows with UAC enabled"),
    timeout: 330_000,
  },
  () => exerciseBootTask("limited"),
);

async function exerciseBootTask(expected) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "Omnyo user's scheduler test ")),
  );

  const startupOwner = bootOwner(root);
  const { taskName } = startupOwner;
  let registered = false;
  process.stdout.write(`Owned scheduler fixture: ${root}; task: ${taskName}\n`);
  const hostId = `host_scheduler_${randomUUID()}`;
  const prefix = join(root, "npm");
  const dist = join(prefix, "node_modules", "omnyo-app", "dist");
  const counter = join(root, "starts.jsonl");
  const installedInstaller = join(root, "install-machine-windows.mjs");
  const server = createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const port = address.port;
  await new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );

  const lifecycle = (action) =>
    exec(
      process.execPath,
      [installedInstaller, action, "--host-id", hostId, "--data-dir", root],
      { windowsHide: true, timeout: 45_000 },
    );

  const starts = async () =>
    (await readFile(counter, "utf8").catch(() => ""))
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));

  try {
    await mkdir(dist, { recursive: true });
    await writeFile(
      join(dist, "state-admission.mjs"),
      `import {writeFileSync} from "node:fs";
        import {join} from "node:path";
        export function assertInstallationStateForStart(root) {
          if (process.argv.includes("--run")) writeFileSync(join(root,"admission-called"),"yes");
        }`,
    );
    await writeFile(installedInstaller, await readFile(installer));
    await writeFile(
      join(root, "machine-service.json"),
      JSON.stringify({
        hostId,
        serverUrl: "https://omnyo.example.invalid",
        npmPrefix: prefix,
        hostDaemonPort: port,
        startupOwner,
      }),
    );
    const service = { hostId, serverUrl: "https://omnyo.example.invalid" };
    await writeFile(join(root, "host-id"), hostId);
    await writeFile(
      join(root, "auth.json"),
      JSON.stringify({ hostId, hostKey: "fixture" }),
    );
    await writeFile(join(root, "config.json"), JSON.stringify(service));
    await writeFile(
      join(dist, "omnyo-app.js"),
      `const fs=require("node:fs");
        const first=!fs.existsSync("starts.jsonl");
        fs.appendFileSync("starts.jsonl",JSON.stringify({pid:process.pid,owner:process.ppid,at:Date.now()})+"\\n");
        require("node:http").createServer((_q,r)=>{
          r.setHeader("content-type","application/json");
          r.end(JSON.stringify({...${JSON.stringify(service)}, connected:true,
            instanceId:"worker",runtimeVersion:"1.2.3",automaticUpdates:true,
            admission:{held:false,directProbe:false,activation:false},update:{phase:"idle"}}));
        }).listen(${port},"127.0.0.1");
        if(first)setTimeout(()=>process.exit(23),15000);`,
    );

    const { stdout: sid } = await powershell(
      "[Console]::Write([Security.Principal.WindowsIdentity]::GetCurrent().User.Value)",
    );

    await powershell(bootRegistrationScript(root, hostId, sid.trim()));
    registered = true;

    if (expected === "reject-elevated") {
      const { stdout: result } = await powershell(`
          $name=${quote(taskName)}
          $task=Get-ScheduledTask -TaskName $name
          if ($task.Principal.RunLevel -ne 'Limited' -or $task.Principal.LogonType -ne 'S4U' -or $task.Triggers[0].CimClass.CimClassName -ne 'MSFT_TaskBootTrigger'){throw 'Not a limited boot task'}
          Start-ScheduledTask -TaskName $name
          $deadline = (Get-Date).AddSeconds(25)
          do {
            Start-Sleep -Milliseconds 250
            $info=Get-ScheduledTaskInfo -TaskName $name
          } while ($info.LastTaskResult -ne 77 -and (Get-Date) -lt $deadline)
          [Console]::Write($info.LastTaskResult)`);

      assert.equal(
        result.trim(),
        "77",
        "Expected the unsafe Windows session exit code",
      );

      const diagnostic = await readBootTaskStatus(root, {
        hostId,
        startupOwner,
      });

      assert.match(
        diagnostic,
        /^Windows task state at timeout was (Ready|Running|Queued)\./,
      );

      if (diagnostic.includes("Ready"))
        assert.match(diagnostic, /Last recorded result 77 .*Session 0/);
      else assert.doesNotMatch(diagnostic, /Last recorded result/);
      assert.equal(
        await readBootTaskStatus(root, {
          hostId: "host_unrelated",
          startupOwner,
        }),
        null,
      );
      await assert.rejects(readFile(join(root, "admission-called")), {
        code: "ENOENT",
      });
      assert.deepEqual(await starts(), []);

      return;
    }

    await lifecycle("--start");
    const { stdout: status } = await lifecycle("--check-startup");
    assert.match(status, /Verified boot startup, Session 0/);
    process.stdout.write(
      "Limited Session 0 boot task verified. Waiting for the crash retry.\n",
    );
    const deadline = Date.now() + 90_000;

    while ((await starts()).length < 2 && Date.now() < deadline)
      await delay(1000);
    const recovered = await starts();
    assert.equal(
      recovered.length,
      2,
      "Task Scheduler did not restart the failed launcher",
    );
    assert.notEqual(recovered[0].pid, recovered[1].pid);
    assert.equal(recovered[0].owner, recovered[1].owner);
    assert.ok(recovered[1].at - recovered[0].at >= 60_000);
    await lifecycle("--check-startup");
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
    registered = false;

    const { stdout: remaining } = await powershell(
      `@(Get-ScheduledTask -TaskName ${quote(taskName)} -ErrorAction SilentlyContinue).Count`,
    );

    assert.equal(remaining.trim(), "0");
    process.stdout.write(
      "Verified failure recovery, intentional stop, task-owned start and uninstall.\n",
    );
  } catch (error) {
    if (registered) {
      const { stdout: result } = await powershell(
        `Get-ScheduledTaskInfo -TaskName ${quote(taskName)} | Select-Object LastTaskResult,NumberOfMissedRuns | ConvertTo-Json -Compress`,
      );

      const details = await Promise.all(
        ["admission-called", "starts.jsonl", "logs/machine-service.log"].map(
          async (name) => {
            try {
              return [
                name,
                (await readFile(join(root, name), "utf8")).slice(-400),
              ];
            } catch (readError) {
              return [name, readError.code];
            }
          },
        ),
      );

      process.stdout.write(
        "Scheduler evidence " + JSON.stringify({ result, details }) + "\n",
      );
    }

    throw error;
  } finally {
    if (registered)
      await powershell(
        `$task=Get-ScheduledTask -TaskName ${quote(taskName)} -ErrorAction SilentlyContinue; if($task -and $task.Actions[0].WorkingDirectory -eq ${quote(root)}){Stop-ScheduledTask -TaskName ${quote(taskName)}; Unregister-ScheduledTask -TaskName ${quote(taskName)} -Confirm:$false}`,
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
}
