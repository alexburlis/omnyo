import { spawn, spawnSync } from "node:child_process";
import { type Server, createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  chmodSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { expect, it } from "vitest";
import {
  enrolledInstallerScript,
  enrolledWindowsInstallerScript,
  manualEnrollmentCommand,
  manualEnrollmentPowerShellCommand,
  shellInstallerFailureScript,
  shortEnrollmentCommand,
  shortEnrollmentPowerShellCommand,
  windowsInstallerFailureScript,
} from "./manual-enrollment-command.js";
import type { EnrollmentBootstrap } from "./enrollments.js";

const bootstrap: EnrollmentBootstrap = {
  hostId: "host_test",
  credential: "short-lived-code",
  serverUrl: "https://omnyo.example",
  expiresAt: Date.now() + 60_000,
  headers: { "x-access": "private'$value" },
};

it("passes the exact bootstrap and arguments to the installer without shell expansion", ({
  skip,
}) => {
  skip(
    process.platform === "win32",
    "the enrollment command is a POSIX sh pipeline",
  );

  const script = enrolledInstallerScript(
    'printf "%s\\n%s\\n%s" "$1" "$2" "$OMNYO_ENROLLMENT"',
    bootstrap,
  );

  const result = spawnSync("sh", ["-c", script], { encoding: "utf8" });
  expect(result.status).toBe(0);
  expect(result.stdout).toBe(
    `--bootstrap-env\nOMNYO_ENROLLMENT\n${JSON.stringify(bootstrap)}`,
  );
});

it("builds the transient curl command from the enrollment bootstrap", () => {
  expect(manualEnrollmentCommand(bootstrap)).toBe(
    "curl -sS --fail-with-body -L --max-redirs 0 -H 'X-Omnyo-Enrollment: short-lived-code' 'https://omnyo.example/install.sh' | sh",
  );
});

function listen(server: Server): Promise<void> {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
}

function port(server: Server): number {
  return (server.address() as AddressInfo).port;
}

function runShell(
  command: string,
  env: Record<string, string>,
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn("sh", ["-c", command], {
      env: { PATH: process.env.PATH ?? "", ...env },
    });

    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    child.on("error", reject);
    child.on("close", () => resolve({ stdout, stderr }));
  });
}

it("does not follow redirects while carrying the enrollment credential, even when .curlrc enables them", async ({
  skip,
}) => {
  skip(
    process.platform === "win32",
    "the enrollment command is a POSIX sh pipeline",
  );
  const sinkRequests: string[] = [];

  const sink = createServer((request, response) => {
    sinkRequests.push(String(request.headers["x-omnyo-enrollment"] ?? ""));
    response.end("echo leaked\n");
  });

  const origin = createServer((_request, response) => {
    response.writeHead(302, { location: `${sinkUrl}/install.sh` });
    response.end();
  });

  let sinkUrl = "";

  await listen(sink);
  await listen(origin);
  sinkUrl = `http://127.0.0.1:${port(sink)}`;

  const command = manualEnrollmentCommand({
    ...bootstrap,
    serverUrl: `http://127.0.0.1:${port(origin)}`,
  });

  const directory = mkdtempSync(join(tmpdir(), "omnyo-enrollment-command-"));

  try {
    const plain = await runShell(command, {
      HOME: directory,
      CURL_HOME: directory,
    });

    writeFileSync(join(directory, ".curlrc"), "location\n");

    const withCurlrc = await runShell(command, {
      HOME: directory,
      CURL_HOME: directory,
    });

    expect(sinkRequests).toEqual([]);
    expect(plain.stderr).toContain("Maximum (0) redirects followed");
    expect(withCurlrc.stderr).toContain("Maximum (0) redirects followed");
    expect(plain.stdout + withCurlrc.stdout).not.toContain("leaked");
  } finally {
    rmSync(directory, { recursive: true, force: true });
    sink.close();
    origin.close();
  }
});

it("builds the transient PowerShell command from the enrollment bootstrap", () => {
  expect(manualEnrollmentPowerShellCommand(bootstrap)).toBe(
    "irm -MaximumRedirection 0 -Headers @{ 'X-Omnyo-Enrollment' = 'short-lived-code' } 'https://omnyo.example/install.ps1' | iex",
  );
  expect(
    manualEnrollmentPowerShellCommand({ ...bootstrap, credential: "it's" }),
  ).toContain("'X-Omnyo-Enrollment' = 'it''s'");
});

it("wraps the Windows installer and its bootstrap in literal PowerShell strings", () => {
  const script = enrolledWindowsInstallerScript(
    "console.log('$env:USERNAME `n');\n",
    bootstrap,
  );

  const lines = script.split("\n");
  const start = lines.indexOf("[IO.File]::WriteAllText($omnyoInstaller, @'");
  expect(lines[start + 1]).toBe("console.log('$env:USERNAME `n');");
  expect(lines[start + 2]).toBe("'@, (New-Object Text.UTF8Encoding $false))");
  expect(lines[start + 3]).toBe(
    `$env:OMNYO_ENROLLMENT = '${JSON.stringify(bootstrap).replaceAll("'", "''")}'`,
  );
  expect(script).toContain(
    "& $omnyoNode $omnyoInstaller --bootstrap-env OMNYO_ENROLLMENT",
  );
  expect(script).toContain("Remove-Item Env:OMNYO_ENROLLMENT");
});

it("checks the Node archive before extraction and before setting enrollment credentials", () => {
  const script = enrolledWindowsInstallerScript("", bootstrap);

  const steps = [
    "IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)",
    "Open PowerShell as administrator",
    "Invoke-WebRequest -UseBasicParsing",
    "Get-FileHash -LiteralPath $archive -Algorithm SHA256",
    "[IO.Compression.ZipFile]::ExtractToDirectory",
    "[IO.Directory]::Move($source, $target)",
    "$env:OMNYO_ENROLLMENT = ",
  ].map((step) => script.indexOf(step));

  expect(steps.every((index) => index >= 0)).toBe(true);
  expect(steps).toEqual([...steps].sort((a, b) => a - b));
});

it.runIf(process.platform === "win32")(
  "requires administrator PowerShell before starting Node on Windows",
  () => {
    const script = enrolledWindowsInstallerScript(
      "console.log(JSON.parse(process.env.OMNYO_ENROLLMENT).hostId);",
      bootstrap,
    );

    const result = spawnSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `function Invoke-WebRequest { throw 'Unexpected download' }
if (-not ([Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { Write-Output 'unelevated' }
${script}`,
      ],
      { encoding: "utf8" },
    );

    if (result.stdout.includes("unelevated")) {
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("Open PowerShell as administrator");
      expect(result.stdout).not.toContain(bootstrap.hostId);

      return;
    }

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain(bootstrap.hostId);
  },
);

it("runs the PowerShell bootstrap with missing, old, cached and compatible Node", ({
  skip,
}) => {
  skip(process.platform === "win32", "fixture executables use POSIX sh");
  const shell = spawnSync("pwsh", ["-NoProfile", "-Command", "exit 0"]);
  skip(
    shell.error?.message.includes("ENOENT") === true,
    "PowerShell Core is not installed",
  );
  skip(
    spawnSync("zip", ["-v"]).error?.message.includes("ENOENT") === true,
    "zip is not installed",
  );
  const root = mkdtempSync(join(tmpdir(), "omnyo node-"));
  const release = "node-v24.24.0-win-x64";
  const bin = join(root, "bin");

  function runtime(folder: string, version: string) {
    mkdirSync(join(folder, "node_modules/npm/bin"), { recursive: true });
    writeFileSync(join(folder, "node_modules/npm/bin/npm-cli.js"), "");
    writeFileSync(
      join(folder, "node.exe"),
      `#!/bin/sh
if [ "$1" = --version ]; then echo v${version}; exit; fi
echo "selected ${version}"
exec "$TEST_NODE" "$@"
`,
      { mode: 0o755 },
    );
  }

  try {
    runtime(join(root, release), "24.24.0");
    const archive = join(root, "fixture.zip");
    expect(
      spawnSync("zip", ["-qr", archive, release], { cwd: root }).status,
    ).toBe(0);

    const digest = createHash("sha256")
      .update(readFileSync(archive))
      .digest("hex");

    const script = enrolledWindowsInstallerScript(
      "console.log(JSON.parse(process.env.OMNYO_ENROLLMENT).hostId);",
      bootstrap,
    );

    function run(profile: string, valid = true) {
      const fixture = valid
        ? script.replace(/\$sha256 = '[a-f0-9]{64}'/u, `$sha256 = '${digest}'`)
        : script;

      return spawnSync(
        "pwsh",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          `
        function Invoke-WebRequest($Uri, $OutFile, [switch]$UseBasicParsing, $TimeoutSec) {
          if ($env:OMNYO_ENROLLMENT) { throw 'early enrollment' }
          Write-Host "download $Uri"
          [IO.File]::Copy($env:ARCHIVE, $OutFile)
        }
        ${fixture}
        if ($env:OMNYO_ENROLLMENT) { throw 'stale enrollment' }
      `,
        ],
        {
          encoding: "utf8",
          env: {
            PATH: bin + delimiter + process.env.PATH,
            TEST_NODE: process.execPath,
            LOCALAPPDATA: join(root, profile),
            PROCESSOR_ARCHITECTURE: "AMD64",
            ARCHIVE: archive,
            HOME: root,
          },
        },
      );
    }

    const invalid = run("missing", false);
    expect(invalid.status).not.toBe(0);
    expect(invalid.stderr).toContain("SHA-256 verification");
    expect(readdirSync(join(root, "missing", "Omnyo"))).toEqual([]);
    const missing = run("missing");
    expect(missing.status, missing.stderr).toBe(0);
    expect(missing.stdout).toContain(
      `download https://nodejs.org/dist/v24.24.0/${release}.zip`,
    );
    expect(missing.stdout).toContain("host_test");
    runtime(bin, "22.18.9");
    const old = run("old");
    expect(old.stdout, old.stderr).toContain("selected 24.24.0");
    const cached = run("old");
    expect(cached.stdout, cached.stderr).toContain("host_test");
    expect(cached.stdout).not.toContain("download");
    runtime(bin, "22.19.0");
    const compatible = run("old");
    expect(compatible.stdout, compatible.stderr).toContain("selected 22.19.0");
    expect(compatible.stdout).not.toContain("download");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);

it("refuses a Windows installer that would end the PowerShell here-string early", () => {
  expect(() =>
    enrolledWindowsInstallerScript("first\n'@ + injected\n", bootstrap),
  ).toThrow("cannot contain a line that starts with '@");
});

it("reports a Windows enrollment failure as a PowerShell error", () => {
  expect(windowsInstallerFailureScript("can't enroll")).toBe(
    "throw 'can''t enroll'\n",
  );
});

it("prints the server's enrollment error and stops before running the installer", ({
  skip,
}) => {
  skip(
    process.platform === "win32",
    "the enrollment command is a POSIX sh pipeline",
  );
  const directory = mkdtempSync(join(tmpdir(), "omnyo-enrollment-command-"));

  try {
    const curl = join(directory, "curl");
    writeFileSync(
      curl,
      "#!/bin/sh\nprintf '%s\\n' \"echo 'This enrollment command has already been used.' >&2\" 'exit 1'\nexit 22\n",
    );
    chmodSync(curl, 0o755);

    const result = spawnSync("sh", ["-c", manualEnrollmentCommand(bootstrap)], {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: [directory, process.env.PATH].join(delimiter),
      },
    });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("already been used");
    expect(result.stderr).not.toContain("Syntax error");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it("builds typeable short commands that keep the scheme and any path prefix", () => {
  expect(shortEnrollmentCommand("https://omnyo.example", "AB12-CD34")).toBe(
    "curl -fsSL https://omnyo.example/m/AB12-CD34 | sh",
  );
  expect(
    shortEnrollmentPowerShellCommand("https://omnyo.example", "AB12-CD34"),
  ).toBe("irm https://omnyo.example/m/AB12-CD34.ps1 | iex");
  expect(
    shortEnrollmentCommand("https://omnyo.example/base/", "AB12-CD34"),
  ).toBe("curl -fsSL https://omnyo.example/base/m/AB12-CD34 | sh");
  expect(shortEnrollmentCommand("https://omnyo.example/a$b", "AB12-CD34")).toBe(
    "curl -fsSL 'https://omnyo.example/a$b/m/AB12-CD34' | sh",
  );
  expect(
    shortEnrollmentPowerShellCommand("https://omnyo.example/a$b", "AB12-CD34"),
  ).toBe("irm 'https://omnyo.example/a$b/m/AB12-CD34.ps1' | iex");
});

it("shows a short-code refusal and exits 1 when piped through curl -fsSL", async ({
  skip,
}) => {
  skip(
    process.platform === "win32",
    "the short command is a POSIX sh pipeline",
  );

  const server = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/x-shellscript" });
    response.end(shellInstallerFailureScript("This setup code can't be used."));
  });

  await listen(server);

  try {
    const result = await runShell(
      `${shortEnrollmentCommand(`http://127.0.0.1:${port(server)}`, "AB12-CD34")}; echo "status=$?"`,
      {},
    );

    expect(result.stderr).toContain("This setup code can't be used.");
    expect(result.stdout).toContain("status=1");
  } finally {
    server.close();
  }
});
