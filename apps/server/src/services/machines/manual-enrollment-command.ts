import type { EnrollmentBootstrap } from "./enrollments.js";

function quote(value: string): string {
  return "'" + value.replaceAll("'", "'\"'\"'") + "'";
}

export function manualEnrollmentCommand(
  bootstrap: EnrollmentBootstrap,
): string {
  const header = `X-Omnyo-Enrollment: ${bootstrap.credential}`;
  const installerUrl = new URL("/install.sh", bootstrap.serverUrl).href;

  return `curl -sS --fail-with-body -L --max-redirs 0 -H ${quote(header)} ${quote(installerUrl)} | sh`;
}

function quotePowerShell(value: string): string {
  return "'" + value.replaceAll("'", "''") + "'";
}

type WindowsStartup = "boot" | "sign-in";

function windowsSetupUrl(url: string, mode: WindowsStartup) {
  return mode === "sign-in" ? `${url}?startup=sign-in` : url;
}

export function manualEnrollmentPowerShellCommand(
  bootstrap: EnrollmentBootstrap,
  mode: WindowsStartup = "boot",
): string {
  const installerUrl = windowsSetupUrl(
    new URL("/install.ps1", bootstrap.serverUrl).href,
    mode,
  );

  return `irm -MaximumRedirection 0 -Headers @{ 'X-Omnyo-Enrollment' = ${quotePowerShell(bootstrap.credential)} } ${quotePowerShell(installerUrl)} | iex`;
}

export function windowsInstallerFailureScript(message: string): string {
  return `throw ${quotePowerShell(message)}\n`;
}

export function shellInstallerFailureScript(message: string): string {
  return `echo ${quote(message)} >&2\nexit 1\n`;
}

const TYPEABLE_URL = /^[A-Za-z0-9._~:/%-]+$/u;

export function shortEnrollmentUrl(
  serverUrl: string,
  code: string,
  platform: "posix" | "windows",
): string {
  const url = new URL(serverUrl);
  const prefix = url.pathname.replace(/\/+$/u, "");

  return `${url.origin}${prefix}/m/${code}${platform === "windows" ? ".ps1" : ""}`;
}

export function shortEnrollmentCommand(
  serverUrl: string,
  code: string,
): string {
  const url = shortEnrollmentUrl(serverUrl, code, "posix");

  return `curl -fsSL ${TYPEABLE_URL.test(url) ? url : quote(url)} | sh`;
}

export function shortEnrollmentPowerShellCommand(
  serverUrl: string,
  code: string,
  mode: WindowsStartup = "boot",
): string {
  const url = windowsSetupUrl(
    shortEnrollmentUrl(serverUrl, code, "windows"),
    mode,
  );

  return `irm ${TYPEABLE_URL.test(url) ? url : quotePowerShell(url)} | iex`;
}

const windowsNodeBootstrap = String.raw`
function Test-OmnyoNode($node) {
  if (-not $node -or -not [IO.File]::Exists($node)) { return $false }
  $version = & $node --version
  if ($LASTEXITCODE -ne 0 -or $version -notmatch '^v(\d+\.\d+\.\d+)$') { return $false }
  if ([version]$Matches[1] -lt [version]'22.19.0') { return $false }
  $npm = Join-Path ([IO.Path]::GetDirectoryName($node)) 'node_modules/npm/bin/npm-cli.js'
  return [IO.File]::Exists($npm)
}

function Get-OmnyoNode {
  $existing = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($existing -and (Test-OmnyoNode $existing.Source)) { return $existing.Source }

  $cpu = $env:PROCESSOR_ARCHITEW6432
  if (-not $cpu) { $cpu = $env:PROCESSOR_ARCHITECTURE }
  switch ($cpu) {
    'AMD64' {
      $arch = 'x64'
      $sha256 = '97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc'
    }
    'ARM64' {
      $arch = 'arm64'
      $sha256 = 'e182bd1026a6811c5ef22d8380dcc0bbb78006f752ee911f830f9b418e0da22f'
    }
    default { throw "Omnyo needs Node.js 22.19 or newer with npm. Automatic setup supports x64 and ARM64 Windows." }
  }

  $release = 'v24.24.0'
  $name = "node-$release-win-$arch"
  $root = Join-Path $env:LOCALAPPDATA 'Omnyo'
  $target = Join-Path $root $name
  $node = Join-Path $target 'node.exe'
  if (Test-OmnyoNode $node) { return $node }
  if ([IO.Directory]::Exists($target)) { throw "The Node.js installation in $target is incomplete. Move it aside and run setup again." }

  Write-Host "Omnyo needs Node.js 22.19 or newer with npm. Installing Node.js $release for this user..."
  $stage = Join-Path $root ([guid]::NewGuid().ToString('N'))
  $archive = Join-Path $stage 'node.zip'
  $null = [IO.Directory]::CreateDirectory($stage)
  try {
    $ProgressPreference = 'SilentlyContinue'
    Invoke-WebRequest -UseBasicParsing -Uri "https://nodejs.org/dist/$release/$name.zip" -OutFile $archive -TimeoutSec 180
    if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne $sha256) {
      throw 'The Node.js download failed SHA-256 verification. Run setup again.'
    }
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [IO.Compression.ZipFile]::ExtractToDirectory($archive, $stage)
    $source = Join-Path $stage $name
    if (-not (Test-OmnyoNode (Join-Path $source 'node.exe'))) { throw 'The downloaded Node.js runtime or npm is unusable.' }
    [IO.Directory]::Move($source, $target)
  } finally {
    [IO.Directory]::Delete($stage, $true)
  }
  return $node
}
`;

export function enrolledWindowsInstallerScript(
  installer: string,
  bootstrap: EnrollmentBootstrap,
  startup?: string,
): string {
  if (startup !== undefined && (startup !== "sign-in" || bootstrap.reconnect))
    return windowsInstallerFailureScript(
      "Invalid startup option. Copy a new Windows command from Omnyo.",
    );

  const startupArgs = bootstrap.reconnect
    ? ""
    : ` --startup-mode ${startup ?? "boot"}`;

  if (/^'@/mu.test(installer)) {
    throw new Error(
      "The Windows machine installer cannot contain a line that starts with '@",
    );
  }

  return [
    "& {",
    "$ErrorActionPreference = 'Stop'",
    windowsNodeBootstrap,
    "$omnyoNode = Get-OmnyoNode",
    "$omnyoInstaller = Join-Path ([IO.Path]::GetTempPath()) ('omnyo-install-machine-' + [guid]::NewGuid().ToString('N') + '.mjs')",
    "try {",
    "[IO.File]::WriteAllText($omnyoInstaller, @'",
    installer.replace(/\r?\n$/u, ""),
    "'@, (New-Object Text.UTF8Encoding $false))",
    `$env:OMNYO_ENROLLMENT = ${quotePowerShell(JSON.stringify(bootstrap))}`,
    `  & $omnyoNode $omnyoInstaller --bootstrap-env OMNYO_ENROLLMENT${startupArgs}`,
    '  if ($LASTEXITCODE -ne 0) { throw "Omnyo machine setup failed with exit code $LASTEXITCODE." }',
    "} finally {",
    "  Remove-Item Env:OMNYO_ENROLLMENT -ErrorAction SilentlyContinue",
    "  Remove-Item -LiteralPath $omnyoInstaller -Force -ErrorAction SilentlyContinue",
    "}",
    "}",
    "",
  ].join("\n");
}

export function enrolledInstallerScript(
  script: string,
  bootstrap: EnrollmentBootstrap,
): string {
  return `export OMNYO_ENROLLMENT=${quote(JSON.stringify(bootstrap))}\nset -- --bootstrap-env OMNYO_ENROLLMENT\n${script}`;
}
