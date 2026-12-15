import assert from "node:assert/strict";
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { copyFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import * as installer from "../apps/server/src/assets/install-machine-windows.mjs";

const service = {
  hostId: "host_fixture",
  serverUrl: "https://example.invalid",
};

const connected = {
  ...service,
  instanceId: "worker-1",
  runtimeVersion: "1.2.3",
  automaticUpdates: true,
  connected: true,
  admission: {
    held: false,
    directProbe: false,
    activation: false,
    blockers: [],
    activity: {
      commands: 0,
      runtimes: 0,
      terminals: 0,
      pluginHosts: 0,
      interactions: 0,
    },
  },
  update: { phase: "idle" },
};

test("new machines default to boot, existing owners and no-admin choice survive reconnect", () => {
  assert.equal(installer.startupMode(null, undefined), "boot");
  assert.equal(installer.startupMode(null, "sign-in"), "sign-in");
  assert.equal(installer.startupMode(service, undefined), "boot");
  assert.equal(installer.startupMode(service, "boot"), "boot");
  assert.equal(installer.startupMode(service, "sign-in"), "sign-in");
  assert.equal(installer.startupMode(service, undefined, true), "preserve");
  assert.equal(
    installer.startupMode(
      { ...service, startupPending: true },
      undefined,
      true,
    ),
    "boot",
  );
  assert.throws(() => installer.startupMode(service, "sign-in", true));
  const boot = { ...service, startupOwner: { mode: "boot" } };
  assert.equal(installer.startupMode(boot, undefined), "preserve");
  assert.throws(() => installer.startupMode(boot, "sign-in"));
  assert.throws(() => installer.startupMode(null, "unexpected"));
  assert.equal(
    installer.parseArguments([
      "--bootstrap-env",
      "OMNYO_ENROLLMENT",
      "--startup-mode",
      "boot",
    ]).startupMode,
    "boot",
  );
  assert.throws(() =>
    installer.parseArguments([
      "--run",
      "--host-id",
      "host_a",
      "--startup-mode",
      "boot",
    ]),
  );
  assert.throws(() =>
    installer.parseArguments([
      "--bootstrap-env",
      "X",
      "--startup-mode",
      "other",
    ]),
  );
  assert.equal(
    installer.parseArguments([
      "--enable-unattended",
      "--host-id",
      service.hostId,
    ]).action,
    "enable-unattended",
  );
  assert.throws(() =>
    installer.parseArguments(["--enable-unattended", "--bootstrap-env", "X"]),
  );
});

test("migration refuses unknown, busy, stale and updating workers", () => {
  installer.assertMigrationIdle(service, connected);
  installer.assertMigrationIdle(service, {
    ...connected,
    update: { phase: "current" },
  });

  for (const status of [
    null,
    { ...connected, admission: {} },
    { ...connected, admission: { ...connected.admission, activity: {} } },
    { ...connected, hostId: "another" },
    { ...connected, serverUrl: "https://another.invalid" },
    { ...connected, connected: false },
    { ...connected, automaticUpdates: false },
    { ...connected, update: { phase: "installing" } },
    { ...connected, admission: { ...connected.admission, held: true } },
    {
      ...connected,
      admission: { ...connected.admission, blockers: ["direct_probe"] },
    },
    {
      ...connected,
      admission: {
        ...connected.admission,
        activity: { ...connected.admission.activity, terminals: 1 },
      },
    },
  ])
    assert.throws(() => installer.assertMigrationIdle(service, status));
});

function fixture(failure) {
  const events = [];

  const effects = Object.fromEntries(
    [
      "checkIdle",
      "register",
      "stopPrevious",
      "startAndVerify",
      "retireSignIn",
      "removeTask",
      "restorePrevious",
    ].map((key) => [
      key,
      async () => {
        events.push(key);

        if (
          failure === key ||
          (failure === "lateWork" && key === "checkIdle" && events.length > 1)
        )
          throw new Error(failure);
      },
    ]),
  );

  return { events, effects };
}

test("UAC cancellation or activity during approval leaves the old worker running", async () => {
  for (const failure of ["register", "lateWork"]) {
    const { events, effects } = fixture(failure);
    await assert.rejects(
      installer.activateBootTask("migrate", effects),
      new RegExp(failure),
    );
    assert.deepEqual(
      events,
      failure === "register"
        ? ["checkIdle", "register"]
        : ["checkIdle", "register", "checkIdle", "removeTask"],
    );
  }
});

test("the old sign-in owner is retired only after the new worker proves readiness", async () => {
  const { events, effects } = fixture();
  await installer.activateBootTask("migrate", effects);
  assert.deepEqual(events, [
    "checkIdle",
    "register",
    "checkIdle",
    "stopPrevious",
    "startAndVerify",
    "retireSignIn",
  ]);
  const failed = fixture("startAndVerify");
  await assert.rejects(
    installer.activateBootTask("migrate", failed.effects),
    /startAndVerify/,
  );
  assert.deepEqual(failed.events.slice(-3), [
    "startAndVerify",
    "removeTask",
    "restorePrevious",
  ]);
  const fresh = fixture("startAndVerify");
  await assert.rejects(installer.activateBootTask("new", fresh.effects));
  assert.deepEqual(fresh.events, ["register", "startAndVerify", "removeTask"]);
});

const profile = String.raw`C:\Users\Test & Example\.omnyo-machines\local`;

const sid = "S-1-5-21-1234-5678-9876-1001";

test("boot registration rejects a missing or outdated profile launcher before requesting approval", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "omnyo-boot-profile-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const installed = join(root, "install-machine-windows.mjs");

  const source = new URL(
    "../apps/server/src/assets/install-machine-windows.mjs",
    import.meta.url,
  );

  const prepare = () =>
    installer.bootRegistrationScript(root, service.hostId, sid);

  assert.throws(prepare, /Reconnect/);
  await writeFile(installed, "// earlier sign-in launcher");
  assert.throws(prepare, /Reconnect/);
  await copyFile(source, installed);
  assert.match(prepare(), /RegisterTask/);
});

test("reboot uses one limited worker without a logon trigger, battery cutoff or time limit", () => {
  const task = installer.bootTaskXml(profile, service.hostId, sid);
  assert.match(task, /<BootTrigger><Enabled>true/);
  assert.match(task, /<LogonType>S4U<\/LogonType><RunLevel>LeastPrivilege/);
  assert.doesNotMatch(
    task,
    /LogonTrigger|HighestAvailable|Password|OMNYO_ENROLLMENT/,
  );
  assert.match(task, /<MultipleInstancesPolicy>IgnoreNew/);
  assert.match(task, /<ExecutionTimeLimit>PT0S/);
  assert.match(task, /<StopIfGoingOnBatteries>false/);
  assert.match(task, /<RestartOnFailure><Interval>PT1M<\/Interval><Count>999/);
  assert.match(task, /Test &amp; Example/);
  assert.match(task, /"--run" "--host-id" "host_fixture"/);
  assert.throws(() =>
    installer.bootTaskXml(profile, service.hostId, "S-1-5-18"),
  );
  assert.throws(() => installer.bootTaskXml(profile, 'a" --uninstall', sid));
});

function powershell(script, variables = {}) {
  return execFileSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `$ErrorActionPreference='Stop'; ${script}`,
    ],
    {
      encoding: "utf8",
      windowsHide: true,
      env: { ...process.env, ...variables },
    },
  ).trim();
}

test(
  "both Add Machine PowerShell commands select boot by default and honor the explicit sign-in option",
  { skip: process.platform !== "win32", timeout: 90_000 },
  async (context) => {
    const {
      enrolledWindowsInstallerScript,
      manualEnrollmentPowerShellCommand,
      shortEnrollmentPowerShellCommand,
    } =
      await import("../apps/server/src/services/machines/manual-enrollment-command.ts");

    const entry = new URL(
      "../apps/server/src/assets/install-machine-windows.mjs",
      import.meta.url,
    );

    const probe = `import { parseArguments, parseBootstrap, startupMode } from ${JSON.stringify(entry.href)};
const options = parseArguments(process.argv.slice(2));
const bootstrap = parseBootstrap(process.env[options.bootstrapEnv]);
console.log(startupMode({hostId: "old"}, options.startupMode, bootstrap.reconnect));`;

    const code = "AB12-CD34";
    const requests = [];

    const server = createServer((request, response) => {
      const url = new URL(request.url, serverUrl);
      const header = request.headers["x-omnyo-enrollment"];
      requests.push([request.url, header]);

      const bootstrap = {
        ...service,
        serverUrl,
        reconnect: header === "fixture-reconnect",
      };

      response.setHeader("Content-Type", "text/plain; charset=utf-8");
      response.end(
        enrolledWindowsInstallerScript(
          probe,
          bootstrap,
          url.searchParams.get("startup") ?? undefined,
        ),
      );
    });

    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    context.after(() => new Promise((resolve) => server.close(resolve)));
    const serverUrl = `http://127.0.0.1:${server.address().port}`;
    const run = promisify(execFile);

    async function check(command, path, header, expected) {
      const { stdout } = await run(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          `$ErrorActionPreference='Stop'
function Invoke-WebRequest { throw 'Unexpected download' }
$env:Path = (Split-Path -Parent $env:TEST_NODE) + ';' + $env:Path
${command}
if (Test-Path Env:OMNYO_ENROLLMENT) { throw 'Enrollment was not cleared' }`,
        ],
        {
          windowsHide: true,
          timeout: 15_000,
          env: {
            ...process.env,
            TEST_NODE: process.execPath,
            OMNYO_WINDOWS_STARTUP: "sign-in",
          },
        },
      );

      assert.deepEqual(requests.splice(0), [[path, header]]);
      assert.equal(stdout.trim(), expected);
    }

    for (const mode of [undefined, "sign-in"]) {
      const suffix = mode ? "?startup=sign-in" : "";
      const expected = mode ?? "boot";

      await check(
        shortEnrollmentPowerShellCommand(serverUrl, code, mode),
        `/m/${code}.ps1${suffix}`,
        undefined,
        expected,
      );
      await check(
        manualEnrollmentPowerShellCommand(
          { ...service, serverUrl, credential: "fixture" },
          mode,
        ),
        `/install.ps1${suffix}`,
        "fixture",
        expected,
      );
    }

    await check(
      manualEnrollmentPowerShellCommand({
        ...service,
        serverUrl,
        credential: "fixture-reconnect",
        reconnect: true,
      }),
      "/install.ps1",
      "fixture-reconnect",
      "preserve",
    );
  },
);

test(
  "Windows parses the actual boot definition without registering a task",
  { skip: process.platform !== "win32" },
  () => {
    const xml = installer.bootTaskXml(
      profile,
      service.hostId,
      powershell(
        "[Security.Principal.WindowsIdentity]::GetCurrent().User.Value",
      ),
    );

    const actual = JSON.parse(
      powershell(
        `
    $scheduler=New-Object -ComObject Schedule.Service
    $scheduler.Connect()
    $task=$scheduler.NewTask(0)
    $task.XmlText=$env:WORKER_XML
    @{trigger=$task.Triggers.Item(1).Type;restart=$task.Settings.RestartCount;account=$task.Principal.LogonType;level=$task.Principal.RunLevel;dir=$task.Actions.Item(1).WorkingDirectory} | ConvertTo-Json -Compress`,
        { WORKER_XML: xml },
      ),
    );

    assert.deepEqual(actual, {
      trigger: 8,
      restart: 999,
      account: 2,
      level: 0,
      dir: profile,
    });
  },
);

test(
  "the same enrolled worker reconnected after a real Windows reboot",
  {
    skip: process.platform !== "win32" || !process.env.OMNYO_REBOOT_PROFILE,
  },
  (context) => {
    const root = process.env.OMNYO_REBOOT_PROFILE;

    const current = JSON.parse(
      readFileSync(join(root, "machine-service.json"), "utf8"),
    );

    assert.equal(current.startupOwner?.mode, "boot");

    const boot = Number(
      powershell(
        "(Get-CimInstance Win32_OperatingSystem).LastBootUpTime.ToUniversalTime().Ticks.ToString()",
      ),
    );

    assert.ok(Number.isFinite(boot) && boot > 0);
    const key = `${current.hostId}/${current.startupOwner.taskName}/`;
    const prior = process.env.OMNYO_PRIOR_BOOT;
    execFileSync(
      process.execPath,
      [
        fileURLToPath(
          new URL(
            "../apps/server/src/assets/install-machine-windows.mjs",
            import.meta.url,
          ),
        ),
        "--check-startup",
        "--host-id",
        current.hostId,
        "--data-dir",
        root,
      ],
      { stdio: "inherit" },
    );

    if (!prior) {
      console.log(`Before restarting, record OMNYO_PRIOR_BOOT=${key}${boot}`);

      return context.skip(
        "Recorded the baseline. Verification needs a later boot.",
      );
    }

    assert.ok(
      prior.startsWith(key),
      "The machine or task changed during reboot",
    );
    const previous = Number(prior.slice(key.length));
    assert.ok(previous > 0 && boot > previous, "No new Windows boot observed");

    const elapsed = Number(
      powershell(
        `$os=Get-CimInstance Win32_OperatingSystem; ((Get-ScheduledTaskInfo -TaskPath '\\' -TaskName $env:WORKER_TASK).LastRunTime - $os.LastBootUpTime).TotalSeconds.ToString([Globalization.CultureInfo]::InvariantCulture)`,
        { WORKER_TASK: current.startupOwner.taskName },
      ),
    );

    assert.ok(
      elapsed >= 0 && elapsed < 300,
      "The worker did not launch during boot",
    );
  },
);

test("launcher crashes retry five times, with updates and clean exits handled separately", async () => {
  const events = [];
  const codes = [23, 76, 23, 0];

  const result = await installer.superviseLauncher({
    launch: () => codes.shift(),
    install: () => events.push("update"),
    retry: (event) => events.push(event),
  });

  assert.equal(result, 0);
  assert.deepEqual(events, [
    { attempt: 1, code: 23, delayMs: 60000 },
    "update",
    { attempt: 2, code: 23, delayMs: 60000 },
  ]);

  let launches = 0;

  const repeated = await installer.superviseLauncher({
    launch: () => {
      launches++;

      return 23;
    },
    install: assert.fail,
    retry: ({ attempt }) => assert.equal(attempt, launches),
  });

  assert.equal(launches, 6);
  assert.equal(repeated, 23);
  await assert.rejects(
    installer.superviseLauncher({
      launch: () => 23,
      retry: () => {
        throw Error("admission refused");
      },
      install: assert.fail,
    }),
    /admission refused/,
  );
});

test("the supervisor replaces a failed child once and retires after a clean exit", async () => {
  const starts = [];
  const retries = [];

  const result = await installer.superviseLauncher({
    launch() {
      const child = spawnSync(
        process.execPath,
        ["-e", starts.length === 0 ? "process.exit(23)" : "process.exit(0)"],
        { windowsHide: true },
      );

      assert.ifError(child.error);
      starts.push(child.status);

      return child.status;
    },
    install: assert.fail,
    retry: (event) => retries.push(event),
  });

  assert.equal(result, 0);
  assert.deepEqual(starts, [23, 0]);
  assert.deepEqual(retries, [{ attempt: 1, code: 23, delayMs: 60000 }]);
});

test("startup timeout distinguishes a recorded session rejection from an active task", () => {
  const time = "2026-01-02T03:04:05Z";
  const report = installer.describeTaskTimeout;
  assert.match(report(`Ready|77|${time}`), /Ready.*77.*03:04:05Z.*Session 0/);
  assert.match(report(`Disabled|0|${time}`), /Disabled.*0 for the run/);

  for (const state of ["Running", "Queued"]) {
    assert.equal(
      report(`${state}|77|${time}`),
      `Windows task state at timeout was ${state}.`,
    );
  }

  for (const value of [
    "false",
    "unknown",
    `Unknown|1|${time}`,
    `Ready|9999999999|${time}`,
    `Ready|1|${time}\nprivate`,
    "Ready|1|2026-88-88T00:00:00Z",
    "Ready|1|2026-02-30T00:00:00Z",
  ]) {
    assert.equal(report(value), null);
  }
});

test("timeout diagnostics decline missing and mismatched task ownership", async () => {
  assert.equal(await installer.readBootTaskStatus("unused", service), null);
  const owner = installer.bootOwner("other");
  assert.equal(
    await installer.readBootTaskStatus("unused", {
      ...service,
      startupOwner: owner,
    }),
    null,
  );
  assert.match(
    installer.describeTaskTimeout("Ready|3221225794|2026-01-02T03:04:05Z"),
    /0xC0000142.*TokenDefaultDacl/,
  );
});

test("Administrator Protection policy parser requires both EnableLUA=1 and TypeOfAdminApprovalMode=2", () => {
  const luaOn =
    "HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\System\r\n    EnableLUA    REG_DWORD    0x1\r\n";

  const luaOff = luaOn.replace("0x1", "0x0");

  const modeAdminProtection =
    "HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\System\r\n    TypeOfAdminApprovalMode    REG_DWORD    0x2\r\n";

  const modeClassic = modeAdminProtection.replace("0x2", "0x1");

  assert.equal(
    installer.parseAdminProtectionPolicy(luaOn, modeAdminProtection),
    true,
  );
  assert.equal(installer.parseAdminProtectionPolicy(luaOn, modeClassic), false);
  assert.equal(
    installer.parseAdminProtectionPolicy(luaOff, modeAdminProtection),
    false,
  );
  assert.equal(installer.parseAdminProtectionPolicy(luaOn, ""), false);
  assert.equal(installer.parseAdminProtectionPolicy("", ""), false);
});

test("Administrator Protection gate path, XML, C# source, and registration script stay protected and within Windows command limits", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "omnyo-admin-protection-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const installed = join(root, "install-machine-windows.mjs");

  const source = new URL(
    "../apps/server/src/assets/install-machine-windows.mjs",
    import.meta.url,
  );

  await copyFile(source, installed);
  const baseOwner = installer.bootOwner(root);

  const gatePath = installer.bootGatePath(
    baseOwner.taskName,
    "C:\\Program Files",
  );

  assert.equal(
    gatePath,
    `C:\\Program Files\\Omnyo\\Workers\\${baseOwner.taskName}\\OmnyoWorkerGate.exe`,
  );
  assert.throws(() => installer.bootGatePath("../bad", "C:\\Program Files"));
  assert.throws(() => installer.bootGatePath(baseOwner.taskName, "relative"));

  const digest = "a".repeat(64);

  const gatedOwner = installer.bootOwner(root, {
    path: gatePath,
    sha256: digest,
  });

  assert.equal(gatedOwner.gatePath, gatePath);
  assert.equal(gatedOwner.gateSha256, digest);
  assert.equal(baseOwner.gatePath, undefined);

  const gatedXml = installer.bootTaskXml(profile, service.hostId, sid, {
    gatePath,
  });

  assert.match(gatedXml, /<LogonType>S4U<\/LogonType><RunLevel>LeastPrivilege/);
  assert.match(gatedXml, /OmnyoWorkerGate\.exe<\/Command>/);
  assert.doesNotMatch(gatedXml, /<Arguments>/);
  assert.throws(() =>
    installer.bootTaskXml(profile, service.hostId, sid, {
      gatePath: "relative\\OmnyoWorkerGate.exe",
    }),
  );

  const gateCs = installer.bootGateSource({
    sid,
    nodePath: "C:\\Program Files\\nodejs\\node.exe",
    dataDir: profile,
    hostId: service.hostId,
  });

  assert.match(gateCs, /CreateRestrictedToken/);
  assert.match(gateCs, /TokenDefaultDacl/);
  assert.match(gateCs, /S-1-16-8192/);
  assert.match(gateCs, /S-1-5-32-544/);
  assert.match(gateCs, /S-1-5-114/);
  assert.match(gateCs, /DETACHED_PROCESS/);
  assert.match(gateCs, /JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE/);
  assert.match(gateCs, /CreateProcessW/);
  assert.match(gateCs, /--limited/);
  assert.match(gateCs, /--self-test/);
  assert.match(gateCs, /--attest/);
  assert.match(gateCs, /\(ushort\)Marshal\.ReadInt16/);
  assert.ok(gateCs.includes(Buffer.from(sid, "utf8").toString("base64")));

  const registration = installer.bootRegistrationScript(
    root,
    service.hostId,
    sid,
    {
      adminProtection: true,
      gatePath,
      gateSourcePath: join(root, "OmnyoWorkerGate.cs"),
      gateSourceSha256: digest,
    },
  );

  assert.match(registration, /TypeOfAdminApprovalMode/);
  assert.match(registration, /ADMIN_\*/);
  assert.match(registration, /PromptForCredential/);
  assert.match(registration, /RegisterTask\(\$name,\$xml,18,\$owner/);
  assert.match(registration, /GRGXSD/);
  assert.match(registration, /csc\.exe/);
  assert.match(registration, /SetSecurityDescriptorSddlForm\(\$sddl,\$part\)/);
  assert.match(registration, /AreAccessRulesProtected/);
  assert.match(registration, /\$workerSid\|1179817/);
  assert.throws(() =>
    installer.bootRegistrationScript(root, service.hostId, sid, {
      adminProtection: true,
      gatePath,
      gateSourcePath: join(root, "OmnyoWorkerGate.cs"),
      gateSourceSha256: "not-a-sha",
    }),
  );

  const encodedLength = Buffer.from(registration, "utf16le").toString(
    "base64",
  ).length;

  assert.ok(
    encodedLength < 20_000,
    `Encoded registration script (${encodedLength} chars) must stay well below Windows 32,767-char command limit`,
  );
});

test(
  "Windows compiles the Administrator Protection Session 0 gate with built-in csc.exe and passes self-test",
  { skip: process.platform !== "win32", timeout: 60_000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), "omnyo-gate-compile-"));
    t.after(() => rm(root, { recursive: true, force: true }));

    const currentSid = powershell(
      "[Security.Principal.WindowsIdentity]::GetCurrent().User.Value",
    );

    const csPath = join(root, "OmnyoWorkerGate.cs");
    const exePath = join(root, "OmnyoWorkerGate.exe");

    const source = installer.bootGateSource({
      sid: currentSid,
      nodePath: process.execPath,
      dataDir: root,
      hostId: service.hostId,
    });

    await writeFile(csPath, source, "utf8");

    const cscPath = powershell(
      "$fw=if([Environment]::Is64BitOperatingSystem){'Framework64'}else{'Framework'}; Join-Path ([Environment]::GetFolderPath('Windows')) \"Microsoft.NET\\$fw\\v4.0.30319\\csc.exe\"",
    );

    execFileSync(
      cscPath,
      [
        "/nologo",
        "/optimize+",
        "/target:exe",
        "/platform:anycpu",
        `/out:${exePath}`,
        csPath,
      ],
      { windowsHide: true },
    );

    const selfTestOut = execFileSync(exePath, ["--self-test"], {
      encoding: "utf8",
      windowsHide: true,
    }).trim();

    assert.equal(selfTestOut, "self-test ok");

    const sessionId = Number(
      powershell("[Diagnostics.Process]::GetCurrentProcess().SessionId"),
    );

    if (sessionId !== 0) {
      const limitedRun = spawnSync(exePath, ["--limited"], {
        windowsHide: true,
      });

      assert.equal(limitedRun.status, 77);
    }

    const aclProbe = powershell(
      `
    $dir=Join-Path $env:TEST_ROOT 'acl-check'
    $null=[IO.Directory]::CreateDirectory($dir)
    $aces="(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;0x1200a9;;;$env:TEST_SID)"
    $part=[Security.AccessControl.AccessControlSections]::Access
    $acl=New-Object Security.AccessControl.DirectorySecurity
    $acl.SetSecurityDescriptorSddlForm("D:P$aces",$part)
    [IO.Directory]::SetAccessControl($dir,$acl)
    $got=[IO.Directory]::GetAccessControl($dir)
    $rules=@($got.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]))
    $expected=@("S-1-5-18|2032127","S-1-5-32-544|2032127","$env:TEST_SID|1179817") | Sort-Object
    $actual=@($rules | Where-Object { !$_.IsInherited -and $_.AccessControlType -eq 'Allow' -and $_.InheritanceFlags -eq 'ContainerInherit, ObjectInherit' -and $_.PropagationFlags -eq 'None' } | ForEach-Object { "$($_.IdentityReference.Value)|$([int]$_.FileSystemRights)" }) | Sort-Object
    $reset=New-Object Security.AccessControl.DirectorySecurity
    $reset.SetSecurityDescriptorSddlForm("D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;$env:TEST_SID)",$part)
    [IO.Directory]::SetAccessControl($dir,$reset)
    if(!$got.AreAccessRulesProtected -or $rules.Count -ne 3 -or ($actual -join ',') -ne ($expected -join ',')){throw "Unexpected ACL: $($actual -join ',')"}
    Write-Output 'ok'`,
      { TEST_ROOT: root, TEST_SID: currentSid },
    );

    assert.equal(aclProbe, "ok");

    const gatePath = installer.bootGatePath(
      installer.bootOwner(root).taskName,
      "C:\\Program Files",
    );

    const xml = installer.bootTaskXml(root, service.hostId, currentSid, {
      gatePath,
    });

    const parsed = JSON.parse(
      powershell(
        `
    $scheduler=New-Object -ComObject Schedule.Service
    $scheduler.Connect()
    $task=$scheduler.NewTask(0)
    $task.XmlText=$env:WORKER_XML
    @{trigger=$task.Triggers.Item(1).Type;restart=$task.Settings.RestartCount;account=$task.Principal.LogonType;level=$task.Principal.RunLevel;path=$task.Actions.Item(1).Path;args=[string]$task.Actions.Item(1).Arguments;dir=$task.Actions.Item(1).WorkingDirectory} | ConvertTo-Json -Compress`,
        { WORKER_XML: xml },
      ),
    );

    assert.deepEqual(parsed, {
      trigger: 8,
      restart: 999,
      account: 2,
      level: 0,
      path: gatePath,
      args: "",
      dir: `C:\\Program Files\\Omnyo\\Workers\\${installer.bootOwner(root).taskName}`,
    });
  },
);
