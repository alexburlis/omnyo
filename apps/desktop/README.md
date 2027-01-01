# @omnyo/desktop

macOS, Linux, and Windows Electron shell for Omnyo. The desktop app loads the existing Omnyo
web UI and uses the packaged `omnyo-app` launcher for server and host-daemon
lifecycle.

## Development

From the repo root, run `pnpm dev` in one terminal for the source server and
live UI updates. In a second terminal, start the Electron shell:

```bash
pnpm exec turbo run dev --filter=@omnyo/desktop
```

The dev script builds `omnyo-app`, compiles the Electron main/preload files, and
opens Electron directly. By default it uses the same checkout-scoped
`~/.omnyo-dev/<checkout-instance>` data directory and deterministic high ports as
`pnpm dev`; it prints the resolved data dir, server URL, and
Electron user-data dir at startup. It intentionally overwrites inherited
`OMNYO_DATA_DIR`, `OMNYO_SERVER_PORT`, `OMNYO_SERVER_URL`, and `OMNYO_HOST_DAEMON_PORT` so a
desktop dev run launched from an existing Omnyo session still targets the current
checkout. Set `OMNYO_DESKTOP_USER_DATA_DIR` to override only Electron's user-data
directory.

The launcher probes the checkout's Vite app port at startup and adapts:

- **`pnpm dev` is already running** (Vite reachable): the shell loads the Vite
  dev URL, so you get live source and HMR for `@omnyo/app` changes — no rebuild
  needed. It still attaches to the same running server/daemon for all API/WS
  traffic. The launcher prints `app <url> (Vite dev server — live reload)`. This
  is the fast loop for iterating on the desktop UI.
- **`pnpm dev` is not running**: the shell starts its own `omnyo-app` runtime and
  loads the built UI it serves, so you must rebuild (re-run this task) to pick up
  source changes. The launcher prints `app (own omnyo-app runtime — …)`.

The override is plumbed via `OMNYO_DESKTOP_APP_URL`, which the launcher only sets
when Vite is confirmed reachable; it is never set in packaged builds, so
production always loads the server's own built UI.

To run the slower unpacked Electron Builder app, which more closely matches the
packaged runtime and keeps native dependencies rebuilt for Electron's bundled
Node runtime:

```bash
pnpm exec turbo run start --filter=@omnyo/desktop
```

Electron is pinned to `45.8.2`. macOS builds require macOS 13 (Ventura) or
newer. The bundled `omnyo-app` runtime uses `better-sqlite3@13.2.0`, whose N-API
binaries work with Electron without an ABI-specific rebuild. The packaging
hook opens an in-memory database with Electron before accepting the packaged
SQLite module; older ABI-specific modules still use the prebuild fallback.

macOS notifications require a signed application. Unsigned local and CI artifact
builds cannot display macOS notifications. Published releases use the existing
signing and notarization workflow.

The shipped Linux x64 SQLite prebuild requires glibc 2.34 or newer and
libstdc++ with `GLIBCXX_3.4.29` support (GCC 11 or newer).

The AppImage packaging patch exposes its bundled legacy `libnotify` only as
`libnotify.so`. Electron first tries the system's versioned library names, so
libnotify 0.7.10 or newer can supply notification activation tokens on Wayland.
If no versioned system library loads, Electron can still use the bundled
unversioned fallback for notifications. Older libraries keep their existing
notification behavior but cannot forward activation tokens.

Electron downloads its development runtime lazily; the desktop test command
installs it before starting parallel workers.

The macOS bundle declares macOS 13 as its minimum. Packaging stable and public
beta builds requires Xcode 26 or newer to compile `build/Omnyo.icon` into a
light and dark icon catalog and an ICNS for older macOS versions. macOS 26 and
newer follow the system's Icon & widget style. Choose Dark with Auto in
Appearance settings to switch with system appearance.

The release feed generator
writes the corresponding Darwin kernel minimum, 22.0.0, into both JSON and YAML
update feeds. Run it before publishing release artifacts so older Macs reject
incompatible updates.

## Validation

The built-in browser allows file downloads using Electron's native save dialog.
Files are saved on the machine running the desktop app, including downloads
initiated in desktop browser automation tabs.

```bash
pnpm exec turbo run typecheck --filter=@omnyo/desktop --filter=omnyo-app
pnpm exec turbo run build --filter=@omnyo/desktop
pnpm exec turbo run test --filter=@omnyo/desktop --filter=omnyo-app --force
pnpm exec turbo run dev --filter=@omnyo/desktop
```

The desktop tests include an Electron startup smoke that opens a real window.
On Linux it runs only when `DISPLAY` is set; on a headless host, wrap the test
command in `xvfb-run -a`, as CI does.

## Packaging

```bash
pnpm exec turbo run desktop:build --filter=@omnyo/desktop
pnpm exec turbo run smoke:packaged --filter=@omnyo/desktop
```

Artifacts are written under `apps/desktop/release/`. The macOS build is Apple
Silicon arm64-only; Intel Macs are not a target. Without signing secrets, local builds
sign with a code-signing identity auto-discovered from the keychain and skip
notarization. A valid signature matters even for local builds: macOS
provenance-tracks unsigned apps, forcing syspolicyd to evaluate every exec in
the app's process tree, which can stall process launches system-wide. On
machines with no keychain identity (or with `CSC_IDENTITY_AUTO_DISCOVERY=false`,
as CI sets for workflow-artifact-only builds), artifacts remain unsigned and
macOS shows the normal Gatekeeper warning on first launch.

`mac.signIgnore` limits per-file `codesign` calls to Mach-O code. electron-builder
would otherwise sign every file its binary heuristic flags, about 1,900 compressed
assets, locale paks, fonts and non-Apple prebuilds, one serial timestamped call each
(about 10 minutes per build). The bundle seal still hashes those files, and
notarization rejects any unsigned Mach-O, so a new Mach-O file type must never
match these patterns. The macOS target is the `.zip` only; the private updater
feed and notarization do not use a DMG.

For local verification without publishing, use
`pnpm exec turbo run package --filter=@omnyo/desktop` on macOS, or
`pnpm exec turbo run package:linux --filter=@omnyo/desktop` on Linux.

npm's bundled dependencies are copied through an explicit `files` entry into
`node_modules/npm/node_modules`, including nested dependency versions. pnpm's
dependency listing omits this bundled tree, and electron-builder's dependency
copier excludes nested `node_modules`. `asarUnpack` alone cannot preserve files
that the collector never selected. The explicit file set enters both ASAR's
file index and its unpacked resources before signing.

Packaging runs an offline npm smoke check in `afterPack`, before signing or
publishing. This requires a native target host (macOS arm64 or Linux x64).
`smoke:packaged` repeats it against the resulting artifact. To run only npm
verification without opening a desktop window:

```bash
pnpm exec turbo run smoke:packaged-npm --filter=@omnyo/desktop
pnpm exec turbo run smoke:packaged-npm --filter=@omnyo/desktop -- /absolute/path/to/Omnyo.app/Contents/MacOS/Omnyo
```

On Linux, the optional argument is the executable inside `linux-unpacked/` or
an extracted AppImage. The check resolves npm from packaged `omnyo-app`, audits
required dependency edges and version ranges in npm's entire bundled tree using
both CJS and ESM resolution, rejects paths outside packaged resources, imports npm's ESM display
dependencies, and verifies its version. It then uses bundled Electron and npm
to pack, install, and update a disposable plugin's dependency from 1.0.0 to
2.0.0, verifying the lockfile and importing the plugin's ESM entry after each
install. It uses the plugin install flags, an empty PATH, offline mode, a fresh
HOME/cache/config, and disabled lifecycle scripts. No system Node/npm or user
store is used by the child processes. It also hashes ASAR and unpacked resources
before and after to reject bundle mutations. Fixtures are removed afterward.

The omnyo-app tarball smoke covers a different packaging pipeline and cannot
detect Electron artifact omissions. A source build or `npm --version` alone
does not verify a desktop plugin dependency install.

### Windows (NSIS, x64)

Windows packaging needs a Windows x64 host; `afterPack` refuses to cross-build
because it verifies the packaged native modules by loading them. From the repo
root, install with `pnpm install --frozen-lockfile --ignore-scripts`, then build
an unpacked app, an installer, or smoke test the current packaged output with:

```powershell
pnpm exec turbo run package:win --filter=@omnyo/desktop
pnpm exec turbo run desktop:build:win --filter=@omnyo/desktop
pnpm exec turbo run smoke:packaged --filter=@omnyo/desktop
```

`desktop:build:win` writes the channel's configured `<artifactName>` NSIS installer under
`release/`, a one-click per-user installer that installs to
`%LOCALAPPDATA%\Programs\<windowsInstallName>` (the release bootstrap installs to
`Programs\Omnyo`) without elevation, plus `latest.yml` for electron-updater.
Without a signing certificate the installer is unsigned, so Windows SmartScreen
warns before running it. electron-builder signs it when `WIN_CSC_LINK` (a
base64 `.pfx`) and `WIN_CSC_KEY_PASSWORD` are set; the release workflows pass
them from the `WINDOWS_CERTIFICATE_PFX` and `WINDOWS_CERTIFICATE_PASSWORD`
secrets.

`afterPack` copies `@parcel/watcher-win32-x64` into the package when
electron-builder leaves it out and loads it with the packaged Electron; without
it the file watcher cannot start.

Windows builds check `desktop-version-windows.json` for new versions and
install them with electron-updater from `latest.yml` (`nightly.yml` on the
nightly channel). The update downloads in the background and the installer runs
silently when the app quits or when the user chooses Relaunch.

### Linux (AppImage, x64)

Linux packaging targets x64 glibc-based distributions. Install `python3`,
`make`, and `g++` so node-gyp can build node-pty during dependency installation.

From the repo root, build an unpacked app, an AppImage distribution, or smoke
test the current packaged output with:

```bash
pnpm exec turbo run package:linux --filter=@omnyo/desktop
pnpm exec turbo run desktop:build:linux --filter=@omnyo/desktop
pnpm exec turbo run smoke:packaged --filter=@omnyo/desktop
```

Running an AppImage normally requires FUSE and, on some distributions, the
`libfuse2` compatibility package. If FUSE is unavailable, launch it with
`--appimage-extract-and-run` instead.

Linux users whose window manager supplies all window controls can remove the
native Electron title bar with `--no-window-frame`:

```bash
./<appimage-file> --no-window-frame
```

The native frame remains the default. Changing this startup option requires a
full desktop app restart.

Linux users can opt into a transparent Electron window with
`--transparent-window`:

```bash
./<appimage-file> --transparent-window
```

The window remains opaque by default. Transparency also requires a compositor
that supports it, and Electron documents limitations including unsupported
window shaping and unreliable resize behavior on some platforms. The flag can
be combined with `--no-window-frame`, and changing it requires a full desktop
app restart.

CI builds Linux artifacts on the pinned `ubuntu-22.04` runner. The AppImage
links against the build machine's glibc, so that pin sets the oldest
distribution that can run a published build. Raise it deliberately.

Linux gets both update paths, but they are not equivalent:

- The JSON version feed (`desktop-version-linux.json`) is polled on every Linux
  install and reports that a newer release exists.
- Self-installing auto-update runs only inside an AppImage whose directory the
  app can write to. electron-updater detects the AppImage through the `APPIMAGE`
  environment variable, and its install step unlinks the running file _before_
  moving the replacement in — so a read-only directory would delete the app and
  leave nothing behind. Both the startup check and the install handler verify
  write and search access on the parent directory first.
- Everything else — an extracted directory, a distribution package, or an
  AppImage in a read-only location — reports new versions without installing
  them.

The Linux AppImage is unsigned, and electron-updater performs no signature
check on Linux: it verifies only the SHA-512 recorded in the update metadata
that ships beside it. macOS installs through Squirrel, which additionally
requires the replacement to satisfy the running app's code-signing
requirement. Write access to the release assets is therefore sufficient to
push code to Linux clients. Treat the release token accordingly.

## Releasing

`omnyo-app` and `@omnyo/desktop` versions are LOCKED in lockstep. The desktop package
depends on `omnyo-app: workspace:*`, and the displayed release version string must
match `packages/omnyo-app/package.json`.

For the `public-beta` channel, follow [Preparing a public Mac release](#preparing-a-public-mac-release).
Prepare the candidate before the request to publish.
The `latest` and `nightly` channels build Omnyo Private; its release tooling
(`pnpm private:ship`) is not part of this repository. The bump script, `sawyer-next` flow and
`build-desktop.yml` steps below are upstream get-bb/bb's public release
process.

To bump for a release:

```bash
node scripts/bump-version.mjs <new-version>
```

Then commit and ship through the normal `sawyer-next` → `main` flow. You can also
use `--patch`, `--minor`, or `--major` instead of an explicit version.

CI enforces this lockstep. Direct edits that leave
`packages/omnyo-app/package.json` and `apps/desktop/package.json` with different
versions fail the build. Never edit either package version directly for a
release; use `scripts/bump-version.mjs` so both files move together.

Public desktop installers use independent GitHub releases. Mac uses
`macos` and `public-beta-mac.yml`. Windows and Linux each publish x64
and arm64 artifacts together under `windows` and `linux` respectively.
See [independent releases](#independent-releases).

## Nightly channel

Upstream get-bb/bb publishes this channel: `publish-bb-app.yml` runs only in
that repository, and the npm package, installation identities and downloads
below are upstream's. The coexistence rules and build variable at the end of
this section also apply to this repository's desktop builds.

The scheduled `publish-bb-app.yml` workflow runs from `main` every day at
3:00 AM Pacific (`America/Los_Angeles`, including daylight-saving changes). It
derives a unique version such as `0.34.1-nightly.<run-id>.<attempt>` without
committing that version, publishes `bb-app` with the npm `nightly` dist-tag,
and builds the desktop app from that same lockstep version.

To publish or dry-run the channel manually from `main`, dispatch the same
workflow with `npm_tag=nightly`. A non-dry run publishes both npm and desktop;
a dry run validates only the npm package path.

A stable release also refreshes the channel. A non-dry `npm_tag=latest` run
publishes the release, then derives the next nightly version from the release
commit and publishes npm and desktop nightly again. Without this step the
nightly channel stays below `latest` until the next scheduled run.

The nightly desktop is a separate installation:

- product name: `Omnyo Nightly`
- bundle identifier: `dev.omnyo.private.nightly`
- Linux binary name: a nightly `linuxExecutableName`, so it never shadows the stable
  binary on PATH
- app/update release: `desktop-nightly`
- Windows install directory: `%LOCALAPPDATA%\Programs\<windowsInstallName>` (distinct from stable)
- update metadata: `nightly-mac.yml`, `nightly-linux.yml`, and `nightly.yml`
  (Windows)
- icon: `assets/icon-nightly.icns` and `assets/icon-nightly.png`

Download it from
[`desktop-nightly`](https://github.com/get-bb/bb/releases/tag/desktop-nightly)
or run the CLI build with:

```bash
npx bb-app@nightly
```

Stable and nightly desktop bundles can coexist. Electron-owned preferences,
window state, and process supervision use separate application data
directories; the embedded Omnyo runtime still uses the normal `~/.omnyo` data and
default server port unless the corresponding environment variables are
overridden.

Nightly builds set `OMNYO_DESKTOP_RELEASE_CHANNEL=nightly` at build time. The value
is baked into the Electron main/preload bundles and selects the nightly product
identity, yellow icon, and update URLs. Omit the variable (or set it to
`latest`) for stable and local builds.

## Dock attention dot

On macOS the Dock shows a badge while any Omnyo window has an unread chat or
a chat waiting for your answer. Each window reports that state through
`window.omnyoDesktop.setAttention`. A window that reloads, crashes or closes
drops its report. The red dot in the app artwork is always visible.

## About panel

The app menu's About item opens a message box listing the facts a bug report
needs: version, build type, commit, build date and how old that build is
("3 days old"), plugin SDK version, Electron version, and OS. Its **Copy**
button puts that whole block on the clipboard. The age is computed when the
dialog opens, so a long-running session still reports it correctly.

The native About panel is populated too, minus the age, since Electron takes
those options once at startup. `scripts/build.mjs` bakes the build-time half of
the facts into the bundles:

| Variable                   | Default when unset                                    |
| -------------------------- | ----------------------------------------------------- |
| `OMNYO_DESKTOP_COMMIT`     | `GITHUB_SHA`, else `git rev-parse HEAD`, else unknown |
| `OMNYO_DESKTOP_BUILD_DATE` | The build's own timestamp, ISO 8601                   |

The plugin SDK version is read from `packages/plugin-sdk/package.json` at build
time. A checkout with no git metadata reports `Commit: unknown` rather than
failing the build.

## macOS signing + notarization

The desktop package is ready for Developer ID signing and Apple notarization.
Local builds with no secrets sign via keychain auto-discovery and skip
notarization. To activate signed and notarized release artifacts, add these
GitHub Actions secrets:

| Secret                       | Value                                                                                                                                                                                  |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MACOS_CERTIFICATE_P12`      | Base64-encoded `.p12` exported from Keychain Access for a `Developer ID Application` certificate and its private key. On macOS: `base64 -i DeveloperID.p12 -o certificate.base64.txt`. |
| `MACOS_CERTIFICATE_PASSWORD` | Password used when exporting the `.p12`.                                                                                                                                               |
| `MACOS_CERTIFICATE_NAME`     | Optional certificate common name, without the `Developer ID Application:` prefix. Leave unset when the `.p12` contains a single usable identity and electron-builder can derive it.    |
| `APPLE_ID`                   | Apple ID email for the Developer Program account.                                                                                                                                      |
| `APPLE_APP_PASSWORD`         | App-specific password from `appleid.apple.com` under Sign-In and Security.                                                                                                             |
| `APPLE_TEAM_ID`              | Developer Team ID from `developer.apple.com/account` membership details.                                                                                                               |

Once those secrets are present, the next `Build Desktop` workflow run with
`publish=true` and `release_channel=stable` signs the `.app`, notarizes it, and
publishes the signed `.dmg` / `.zip` assets to `desktop-latest`. If no required
signing secrets are configured, the workflow still builds unsigned artifacts,
withholding unsigned binaries from `desktop-latest`. If only some required signing secrets are set,
the workflow fails before packaging so a misconfigured release cannot silently
produce unsigned or signed-but-not-notarized artifacts.

## Auto-update

The installer path uses `electron-updater` against the configured update feed
(`public-beta-mac.yml` for public macOS builds, or `latest-mac.yml` / `latest.yml`
for private builds). Checks run on launch and on the configured interval while
enabled. App activation also checks when the previous attempt was at least one
minute earlier. The toast flips to "ready to install" after a verified update
has downloaded. Local dev builds skip Electron auto-update unless
`OMNYO_DESKTOP_AUTO_UPDATE=1` is set.

Upstream `bb Nightly` follows the equivalent isolated `desktop-nightly` release and
`nightly-mac.yml`; it never reads or moves the stable feed. The scheduled
workflow requires the complete signing/notarization secret set before
publishing nightly desktop assets.

To verify a downloaded or unpacked build:

```bash
spctl --assess --verbose /path/to/Omnyo.app
codesign --verify --deep --strict --verbose=2 /path/to/Omnyo.app
```

## Debugging

Use the View menu to toggle DevTools. To open them automatically on launch, set
`OMNYO_DESKTOP_OPEN_DEVTOOLS=1`:

```bash
OMNYO_DESKTOP_OPEN_DEVTOOLS=1 apps/desktop/release/mac-arm64/Omnyo.app/Contents/MacOS/Omnyo
```

When the desktop app spawns `omnyo-app`, server and daemon logs land under
`~/.omnyo/logs/` or `$OMNYO_DATA_DIR/logs/` when `OMNYO_DATA_DIR` is set.

To verify attach-if-found manually, start a compatible Omnyo first, then launch the
desktop app:

```bash
omnyo-app
pnpm exec turbo run dev --filter=@omnyo/desktop
```

The desktop supervisor handles normal quits plus `SIGINT` and `SIGTERM`, and it
writes a PID file so the next launch can reap a stale Electron-owned `omnyo-app`
launcher. Hard crashes such as process aborts, segfaults, or kernel-level kills
cannot run cleanup in the crashing process; the startup PID-file reap is the
recovery path for those cases.

### Saved servers

Use **Omnyo → Desktop Settings → Server → Add Server…** to save and switch to
another machine's HTTP(S) Omnyo server URL. **Window → Server** opens the same
menu. Saved URLs remain in the menu across restarts; adding an existing URL
selects it without creating a duplicate. **This Mac** on macOS or **This
Computer** on Linux switches back to the built-in server without removing
saved entries.

**Set Server URL…** edits the last selected custom server. Clearing its URL removes
that entry and switches an active custom target to the built-in server. Other
saved servers and Connect discovery remain available. Existing single-server preferences are
loaded automatically into the saved list in `<userData>/server-target.json`.

The app command palette lists **Switch to <server>** for each inactive choice
from this same Server menu, including Connect discovery. Palette list requests
use the menu's discovery refresh policy (at most once per minute, with the
existing ten-minute background refresh). The optional `window.omnyoDesktop`
`getServerChoices`, `onServerChoicesChange`, and `selectServer` methods expose
only `{id, name, active}`; custom server IDs are opaque hashes. Selection is
validated against native choices and runs the menu's existing authentication,
window navigation, and runtime lifecycle. Older desktop shells omit these actions.

### Server moves

After `omnyo server move`, the old computer's data dir (`~/.omnyo` or
`$OMNYO_DATA_DIR`) contains `server-moved.json`. The desktop app reads it at
startup, whenever the built-in server target loads, and while that target is active.
While the target is active, the app watches the data dir. If `fs.watch` fails,
for example with `ENOSPC`, the app checks the file every 2 seconds instead
(`src/server-moved.ts`). The server writes the lock before the new machine
takes over and removes it if the move is rolled back, so the app acts only on a
committed move. A move is committed when the local server address answers
`/health` with 410 `code: "server_moved"`, or when nothing listens there and no
launcher process is alive. The app checks once when it starts or loads the
built-in server. When a move finishes while the app is open, the app checks every
second for up to 120 seconds. It stops if the lock disappears. The first time the app
sees a committed lock for a `moveId`, it switches the server target once:

- `mode: "connect"` selects `connectHandle` with `serverUrl`.
- `mode: "direct"` sets the custom server URL. When a move finishes while
  the app is open, the app waits up to 60 seconds for the new `/health`
  endpoint before it switches the window.

The app shows "Your Omnyo server moved to <toHostName>" once for each `moveId`
(`<userData>/server-move-notice.json`). It still starts its own `omnyo-app`
launcher unless another Omnyo process answers the local server port. The launcher
runs this computer as a regular machine, and quitting the app stops it. If the
app has no stored Omnyo connect credential, it signs in to a connect target with
the `x-omnyo-connect-machine` header that the move wrote to the data dir's
`config.json`. The app logs a warning and ignores an invalid lock.

On startup, a saved built-in server choice also switches to the moved server;
it never starts the old copy automatically. A different saved remote server
choice remains selected. Explicitly picking the built-in server while the move
lock exists shows "Omnyo moved to <toHostName>" with **Open <toHostName>** and
**Choose server…**. The screen explains whether the old copy is locked or was
deleted. Selecting the built-in server does not unlock the old copy or remove
its background machine service.

Startup error screens list their actions as buttons. Any screen where
retrying can help shows **Try again**. **Choose server…** opens the Server menu,
where the user can select the built-in server if needed. An Omnyo connect
`unauthorized` error has no **Try again**, because the same credential fails
the same way. **Reconnect** opens account sign-in in a desktop
window. The app clears its old account sign-in, waits for a new session, then
retries the selected server. A valid account session can mint and renew the
desktop session when a machine credential is rejected. Closing the sign-in
window leaves the error screen available. Fatal errors have no buttons. The renderer sends the chosen
action on `omnyo-desktop:startup-action`. The main process accepts only actions
from the error page that is currently loaded in an app window's main frame.

## Public macOS app

The macOS-only `public-beta` build selection uses bundle ID `dev.omnyo.beta`,
application/profile `Omnyo`, artifact `omnyo-${version}-${arch}.${ext}` and the
selected source package version unchanged. The channel ID and bundle ID are internal
names; nothing a user sees says beta.
Set `OMNYO_DESKTOP_RELEASE_CHANNEL=public-beta` for desktop compilation and packaging.
This is a build-time input, not a user setting or secret overlay.
Private latest/nightly package versions and feeds remain unchanged.

Inspect the local packaging contract without signing or publishing:

    OMNYO_DESKTOP_RELEASE_CHANNEL=public-beta node apps/desktop/scripts/run-electron-builder.mjs --mac --arm64 --print-config

The public profile owns `local-instance` data beneath its desktop profile and binds
only to `127.0.0.1:47431`. It refuses an occupied local address and explicit profile
reuse. Inherited private data paths, ports and custom diagnostics destinations are
replaced before child launch: packaged public builds default to opt-out weekly
counts (`https://omnyo.link`), opt-in Extended analytics, and opt-out Sentry EU
crash reports (honoring `OMNYO_TELEMETRY=false`, `OMNYO_USAGE_COLLECTOR_URL=""`,
or `OMNYO_SENTRY_DSN=""` pre-start overrides, and in-app Settings → General
controls). Existing coding-provider connections can send task data to
the selected provider; optional integrations have their own network behavior.
No Omnyo account is required to complete setup or use the local server.

The public app bypasses private update configuration and uses only the pinned macOS feed
`https://github.com/alexburlis/omnyo/releases/download/macos/`
with `public-beta-mac.yml`. Apps pinned to the deleted release repository need
a fresh download to move to the new feed. The first public build, 0.46.317,
used a separate `Omnyo Beta` profile. The fixed `macos` tag must
remain mutable; retain uniquely named old ZIPs and upload metadata last. The pin
covers requested URLs; the existing executor follows CDN redirects. Existing digest,
signature, team, exact runtime/inventory, idle and ownership checks still admit the
artifact. Private GitHub rejection remains. The website may link the versioned ZIP or the
stable `Omnyo-macOS.zip` alias. Verify the rendered links against the approved
release. The stable alias must contain the same bytes as the versioned ZIP.

### Public installation and local exceptions

Keep `/Applications/Omnyo.app` on `dev.omnyo.beta` and `~/.omnyo` in public
mode using `~/.omnyo/public-server-update.json`. Both consume only
`public-beta-mac.yml` for compiled releases. Use packaged UI and plugins or
signed public updates verified for that build. Keep official plugins on
`builtin:<name>`.

Only an explicit request for the task can authorize a local exception.
Private coordinator changes require an explicit request in this turn.
Examples of local exceptions include `dev.omnyo.private`, `~/.omnyo/private-server-update/`,
private offers, `private-ship.mjs`, `pnpm private:web`, `install-runtime.mjs`,
private-only builds against the live stack, `omnyo plugin install path:...`
for bundled plugins and `omnyo plugin update --directory ...`.
For strictly read-only visibility use `pnpm release:coordinator status --json`.
`tick` writes only local SQLite observations, leaving Git, GitHub and release services unchanged. `pnpm release:coordinator hint --pr <N> --note "<one line>"`
writes untrusted display context only. Neither grants authority.

### Independent releases

Run `pnpm release:plan --summary` before changing versions. By default the
planner checks Mac, internal iOS, signed UI and plugin updates, website,
demo and relay. Use `--platforms mac`, `--platforms ios` or `--platforms none`
to narrow native work. Use `--platforms all` for the full inventory.
The same native selection works on `release:batch preview`.

Ship each ready channel separately with its own approvals. A compiled
coordinator change still uses the signed Mac runtime. Compatible web and
plugin changes use the signed update for that coordinator. Deploy relay code
or sync assets as indicated by the relay row. No daily build is a prerequisite.
For an independent candidate, give each destination its own output directory
and set `independent: true`, `platforms` and the exact `destinations` in its
private inputs. For example, use `"platforms":"ios"` and
`"destinations":["internal-testflight-ios"]` with a protected iOS job.
Keep the full reviewed plan for automatic preparation at batch merge.

#### Automatic non-native releases on Mac Pro

`pnpm release:auto` watches `origin/main` for the four non-native channels
(`public-hot`, `omnyo-landing`, `omnyo-demo`, `omnyo-relay`), leaving all
native desktop, Android, TestFlight, and App Store builds manual:

```bash
pnpm release:auto dry-run          # read-only CI/CodeQL + channel plan check
pnpm release:auto status           # daemon PID, phase, and recent history
pnpm release:auto pause --reason "Investigating deploy"
pnpm release:auto resume
pnpm release:auto install-launchd  # install/start app.omnyo.auto-release (run from clean main)
pnpm release:auto uninstall-launchd
```

The daemon applies a **60 s debounce**, checks reported GitHub statuses and
requires a successful exact scan or a fresh green `main` CodeQL baseline
(`<=36h`). Node CI only runs on qualifying external PRs. Automatic public hot
preparation uses `--use-codeql-baseline` to recheck the same conditions without
dispatching another scan. The daemon prepares and runs each
channel's own build/test checks (including `@omnyo/relay` tests for relay deploys)
in the dedicated `~/worktrees/omnyo/auto-release-lane` worktree, and **immediately
interrupts an in-flight prepare** (process-group `SIGTERM`/`SIGKILL`) when a
newer commit lands on `origin/main`. An already-started publish finishes safely
before the daemon skips any remaining stale channels and debounces the new SHA.
After 3 consecutive prepare/publish failures the daemon pauses until resumed.
Signing and relay upload secrets stay in protected `.1p` overlays loaded only
by `/Users/alex/bin/op run` with `OP_SHIM_FORCE_AGENT=1`.

#### Daily native builds

On the designated release Mac, review the latest main commit against the
platform's own live feed. For Windows or Linux, first build and sign the
runtime for that commit and version in the same clean checkout. Use a fresh,
owner-only absolute directory outside the checkout for `COMPANIONS_DIR`.

```bash
pnpm release:plan --platforms linux --summary
LINUX_RECEIPT="$COMPANIONS_DIR/linux.json"
node scripts/daily-native.mjs --platform linux --commit "$SHA" --receipt "$LINUX_RECEIPT" -- \
  pnpm release:companions --platforms linux --commit "$SHA" --version "$VERSION" --out "$COMPANIONS_DIR"
```

For Windows, use `windows` in both platform flags and `windows.json` for the
receipt. The builder checks the daily claim and queue ticket before building
both architectures. Each invocation accepts exactly one desktop platform.

For Android, supply the public environment from the plan and pin the signing
certificate. Use the approved builder to produce one signed APK. Include
`sourceCommit` with the full main SHA in both `latest.json` and the receipt.
Write the receipt last.

```bash
node scripts/daily-native.mjs --platform android --commit "$SHA" --receipt "$ANDROID_RECEIPT" -- "$BUILDER" "${BUILDER_ARGS[@]}"
```

The wrapper checks main and the version before launching. The release
Mac keeps an exclusive claim per platform and Europe/Berlin calendar day in
`~/Library/Application Support/omnyo-private-releases/daily-native`.
Keep these records across releases and worktrees. A failed launch consumes
the day. Reuse verified artifacts for publication retries. Leave later changes
for the next day and compare against the last published feed again.
An unchanged platform consumes no claim. This command installs no scheduler.

### Batch PRs and reuse a candidate

At the start of a release, check the candidate before reserving builders.
Use one owner-only absolute directory outside the repository for `RC_DIR`
and keep it between releases. Run the drivers from a trusted checkout.

```bash
pnpm -s release:candidate status --out "$RC_DIR" --commit "$SHA" --json
```

Only `ready` with `reusable: true` and the requested destinations permits
reuse. Status rechecks main, the channel plan, checks and artifact bytes.
For a match, use the returned `directory` and `generation`. The Mac publisher
uses `$directory/mac` as `OUTPUT`. Skip preparation and continue at readiness
below. When checks are pending, repeat status after they finish. Preserve
the original request timestamp. A new PR matters only if included in scope.

For a new batch, review all source diffs, authors, dependencies and test
evidence. The test summary is public. Use `--prs all` for the whole queue
or pass comma-separated numbers. Optional `--dependencies '{"12":[10]}'`
places PR 10 before 12. A compiled release defaults to the next patch.
Use `--version X.Y.Z` for a different unused version.

```bash
pnpm release:batch preview --prs "$PRS" --out "$RC_DIR" --tests "$SUMMARY"
git diff "$BASE" "$HEAD" --
# After review of the preview (or directly during an explicit end-to-end release request), use its manifest and expect digest.
pnpm release:batch open --manifest "$PREVIEW" --expect "$PREVIEW_DIGEST" --approve-open
# Only with explicit merge authorization (including an explicit end-to-end release request) and acceptance of the base race.
pnpm release:batch merge --manifest "$OPEN" --expect "$OPEN_DIGEST" --approve-merge --accept-base-race
```

Preview writes only local integration objects, a ref and private records.
Review the combined diff and test overlapping edits together. Resolve blocked
sources on reviewed branches before retrying. Open publishes one integration
PR. Merge checks the published head and main again. GitHub binds the head
atomically, but main can advance between the last check and the squash.
A parent or tree mismatch stops preparation. The coverage history accounts
for unchanged source PRs even if they stay open. Review advanced heads
manually. Keep the history and integration refs.

For an approved preparation, use the exact resulting main SHA. This can
dispatch CodeQL, sign builds and submit to Apple for notarization.
It never distributes a build. To start immediately at merge, append
`--inputs "$INPUTS" --approve-prepare` to the merge command with a linked
checkout on the reviewed integration head and all required inputs available.
Otherwise run the following command after the merge.

```bash
pnpm release:candidate refresh --commit "$SHA" --inputs "$INPUTS" --out "$RC_DIR" --approve-prepare
```

`INPUTS` is a private JSON file with absolute paths. Include only selected
channels and their inputs. Keep secrets in the protected overlays.

- Set `checkout` to a clean linked checkout with frozen dependencies,
  `version` to the exact version and `destinations` to the array of all
  required channel IDs from the plan.
- Include `credentialOverlay` and `hostSigningOverlay` for Mac or a pre-issued
  internal `iosJob` for iOS.
- For each selected daily platform include its `windowsReceipt`, `linuxReceipt`
  or `androidReceipt`. Put receipts, feeds and binaries directly in a private
  `companionsDir`. Pin each receipt in `receiptSha256` by `windows`, `linux` or
  `android`. The publisher checks the daily build record against these bytes.
- For relay asset sync supply `relayBaseline` and the corresponding trusted
  `relayManifest` with its sibling `assets/`. Hosted results prove local
  preflight only. For a hot release use the returned `hotDigest` and the
  candidate directory with the existing hot publisher.

### Verify companions and hosted deployments

Use `7zz` for desktop checks. For Android provide `aapt`, `apksigner` and
the independently pinned `OMNYO_ANDROID_CERT_SHA256`. Select only verified platforms. For example:

```bash
COMPANIONS=(--commit "$SHA" --version "$VERSION" --companions-dir "$COMPANIONS_DIR"
  --linux-receipt "$LINUX_RECEIPT")
node scripts/publish-companions.mjs "${COMPANIONS[@]}" --dry-run
# Once release publication is authorized (including an explicit end-to-end release request), pass the verified dry-run digest.
node scripts/publish-companions.mjs "${COMPANIONS[@]}" --publish --expect "$DIGEST"
# Independent readback, also performed automatically after publication.
node scripts/publish-companions.mjs "${COMPANIONS[@]}" --verify-only
```

Use the release Mac's `coolify-api` and `kuma-maintenance` wrappers.
Set `OMNYO_RELAY_APP_UUID`, numeric `OMNYO_RELAY_KUMA_GROUP` and
`OMNYO_CHIBISTACK_MCP_URL` privately for the chosen services. Select
`--landing` or `--demo` for one app, `--chibistack` for both. Use
`--relay` only for full relay deployments. Asset sync uses the existing
asset publisher. Select only approved deployment targets.

```bash
HOSTED=(--commit "$SHA" --version "$VERSION" --chibistack)
node scripts/deploy-hosted-release.mjs "${HOSTED[@]}" --prepare --out "$OUTPUT"
# Once authorized for the targets (including an explicit end-to-end release request), pass the verified returned digest.
node scripts/deploy-hosted-release.mjs "${HOSTED[@]}" --deploy --out "$OUTPUT" --expect "$DIGEST" --host-signing-overlay "$HOST_OVERLAY"
node scripts/deploy-hosted-release.mjs "${HOSTED[@]}" --verify-only
```

Prepare on the release Mac in a clean checkout. Use a private absolute output
directory. The command builds and tests each app and reuses matching candidate
stages. Deployment signs the approved files and verifies public downloads from
the `hosted-assets` GitHub prerelease before pushing. The host checks the
signature against the app, source revision and payload before assembling the
runtime image. Keep the existing image tests, scans and rollback checkpoint.
Relay-only deployments use `--relay --deploy` without these bundle flags.

Verification is the default. Deployment checks main and CodeQL, pushes
fast-forward release refs and waits for exact healthy service revisions
and live content. The relay window closes after healthy readback. On
failure inspect the reported deployment and maintenance ID before retrying.
Reconcile an ambiguous pin or upload with provider state first. Reuse
matching artifacts and deployments. Never infer permission to roll back.

### Preparing a public Mac release

Use one designated publishing Mac and one clean linked worktree. The goal is
**under 120 seconds** from the request to ship through the last required live
verification, excluding only time waiting for Apple notarization. Record the
original request time in Unix milliseconds and keep it across retries. Count
PR intake, checks, queueing, preparation, approval, submission, stapling,
publishing and readbacks. Missing the target never cancels a write or relaxes
verification.

1. Run `pnpm -s release:plan --summary --json` once. The Markdown table goes
   to stderr and JSON goes to stdout. Confirm the channel decisions and
   resolve unknown baselines. If the exact candidate has already been
   prepared, reuse its output directory and channel inputs at step 3.
   Otherwise, prepare ahead of the ship request when authorized. Keep the two
   package versions equal in the reviewed release PR. Its merge subject must
   be `Release Omnyo <version>` (pass `--subject "Release Omnyo <version>"` to
   `gh pr merge --squash` so GitHub does not append `(#<pr>)`). Install locked dependencies through the
   build queue. Choose a new absolute, owner-only output directory outside
   the worktree and an external credential overlay.
2. With authorization to prepare and submit to Apple, start the first command
   below on the merged commit. To arm it in advance, add `--after-pr NUMBER`
   and pass the reviewed PR head as `--commit`. It waits at most 30 minutes,
   checks the merged tree matches and detaches the linked checkout at the
   exact public main commit. Use that **merged SHA** for subsequent commands.
3. Run the read-only readiness check. Verify the exact version, commit,
   signed archive, channels and any additional release-specific evidence.
   When the owner explicitly requested an end-to-end release/ship for these
   changes and channels, proceed straight to `release:publish` without stopping
   for a second version/SHA/digest sign-off (stop only if a check fails,
   `origin/main` drifted, or scope changed). Otherwise obtain approval for this
   version and its destinations before publication.

```bash
CHANNELS=()
# Add only for an explicitly combined preparation.
# CHANNELS+=(--ios-job "$IOS_JOB")
# CHANNELS+=(--relay-assets)
COMMON=(--commit "$SHA" --version "$VERSION" --output-dir "$OUTPUT" "${CHANNELS[@]}")
pnpm release:prepare "${COMMON[@]}" --credential-overlay "$NOTARY_OVERLAY" --host-signing-overlay "$HOST_OVERLAY"
pnpm release:ready "${COMMON[@]}"
# Only with release authorization (including an explicit end-to-end ship request). Use the timestamp from the original release request.
pnpm release:publish "${COMMON[@]}" --requested-at-ms "$REQUESTED_AT_MS"
```

For a Mac-only preparation with a reusable release checkout, use
`pnpm release:preprepare` with the same commit, version and signing overlays.
Pass `--out` with the parent directory in place of `--output-dir`. Use the
returned `laneDir` and `publicDir` for readiness and publication. This command
prepares the Mac build without launching daily builds or waiting for their
receipts. The same Apple submission approval applies.

Use the same channel options throughout. For `--after-pr`, rebuild `COMMON`
with the merged SHA before readiness and publication. Supply the relay upload
credential through the protected environment at publication. Use a pre-issued
internal iOS job for mobile delivery. Preparation can build that job and checks
the IPA, symbols and launch smoke evidence. TestFlight upload, Apple processing
and hosted deployments remain separate operations under their existing approvals.

The queue serializes builds and publication across linked worktrees on this
Mac. The signed ZIP and Apple submission ID survive interruptions. During
Apple's online review, the queue runs selected iOS work first, followed by
lint, typechecks, the CLI build and script tests. Waiting for companion
receipts leaves the queue available. The runtime build already builds the web
app, server and host daemon. After Apple's acceptance, the publisher verifies
the signing team and staples the app. It extracts the final ZIP, then runs
Gatekeeper, ticket validation, host signature verification and feed generation
together. All must pass before it saves the feed and prepared receipt. Keep the
output directory private.

#### Automatic Mac workers

During `release:prepare`, the release Mac can send the unsigned CLI build,
typechecks, lint and selected package tests to one or two trusted Macs.
Script tests and native overlay checks stay on the release Mac, along with
runtime packaging, iOS, hosted bundles, signing and publication. Workers
return check results only. The publisher builds the files it distributes.
When configured, the candidate and preprepare commands allow an extra
45 minutes for worker startup, checks and cleanup.

On the release Mac, create an owner-only file (mode `0600`) at
`~/Library/Application Support/omnyo-private-releases/release-workers.json`.
Use the IDs from `omnyo status --json` and `omnyo machine list --json`.
Keep this file outside Git.

```json
{
  "projectId": "proj_example",
  "releaseHostId": "host_release",
  "workerHostIds": ["host_first", "host_second"]
}
```

Run preparation from an Omnyo chat on the release Mac. Each worker needs
a single matching project source and ready Git checkout, Node, pnpm and
[command access](../../docs/multiple-devices.md#approve-access-from-a-chat).
A project grant covers future eligible chats and permits arbitrary commands
as the worker account. Only the owner can grant it. Automations require
separate approval.

The first two available workers in the list split the work. A single
available worker takes both groups. Each uses its own build queue and a
detached worktree at the exact public main commit. A busy queue, elevated
memory pressure, insufficient storage or one-minute load at least half the
available CPU count leaves that work on the release Mac. Without settings,
eligible workers or command access, the checks run locally.

If a job fails or its result is uncertain, preparation stops. Inspect
`worker-plan.json` and the matching `worker-<group>.json` in the private
output directory. Resume with the same inputs to rejoin a recorded terminal
or reuse its verified result. If creation was interrupted before the terminal
ID was recorded, match the nonce in the terminal title and reconcile that
command before retrying. Never treat missing output as a pass.

### CodeQL for release candidates

The advanced workflow in `.github/workflows/codeql.yml` scans `main` daily at
04:17 Europe/Berlin and accepts manual dispatches on `main`. Pull requests and
pushes do not start CodeQL scans.
Keep GitHub default setup off while this workflow is active. Preparation needs
GitHub Actions write access to dispatch a missing run.

Manual `pnpm release:prepare` and `pnpm release:hot --prepare` reuse an active or
successful scan of the same commit, or start one asynchronously while building.
For a release without either preparation step, dispatch once on the final main
commit with `gh workflow run codeql.yml --ref main --repo alexburlis/omnyo` if no
run exists for that commit. Check the actual run SHA. By default, readiness and
publication (`release:ready`, `release:publish`, `release:hot --publish`,
`publish-companions.mjs`, and `deploy-hosted-release.mjs`) accept either all
four green analyses from the exact commit's run OR a fresh (`<=36h`) green
completed `main` CodeQL baseline (all four jobs green, with no failed latest
baseline, no failed check on the release commit, and no pending non-CodeQL
check). Pass `--require-exact-codeql` to `release:ready`, `release:publish`, or
`release:hot --publish` to block until the exact commit's scan completes. If a
scan fails, inspect it before rerunning. Publication never dispatches a scan.

Readiness and publication check the exact main commit, GitHub statuses and
CodeQL results, local checks, notarization, file hashes, release assets and
the existing feed. Resolve pending or failed checks before promotion. The
publisher verifies each actual download in order, first the immutable ZIP,
then `Omnyo-macOS.zip`, then `public-beta-mac.yml`. It refuses to overwrite a
conflicting versioned ZIP. It allows up to three minutes per asset for stale
or missing public bytes to converge. The result reports `elapsedMs` for the
publish command and `requestElapsedMs` from the supplied request time.
The publisher records `requestedAtMs` and `verifiedAtMs`. It subtracts only
the part of the accepted `notarytool wait` interval inside that window. A
prepared candidate whose Apple wait ended earlier gets zero credit. No
recorded wait also means zero credit. Missing request time leaves the
verdict unknown. `nonAppleMs` is the duration after subtracting `appleWaitMs`.
`macMet` covers the Mac feed and any selected relay assets. A late Mac proves
a miss. A fast Mac with companion builds leaves `met` null until the operator
checks the other destinations. Use the last verified time across every
required destination minus `requestedAtMs` and `appleWaitMs` for the overall
result. Exactly 120,000 ms misses the target.

After an interruption, repeat the same command with the merged SHA and
directory. Preparation resumes a known Apple submission. If only submission
intent survives, reconcile with Apple before any resubmission. Publication
rechecks existing assets and skips matching uploads. Never reuse this
directory for a different source or set of channels. The low-level
`pnpm public:mac-release` command still supports `--plan`, `--resume` and
`--ready` for inspection and recovery of older jobs. For new releases use
`release:prepare` and `release:publish`. Calling the low-level command without
a mode, with `--prepare` or with `--promote` stops before signing or uploading.

The public app uses the exact same internal desktop and bundled runtime version. Runtime inventory/signature checks
are preserved. Public compilation uses `dist-public-beta`; packaging maps that output to `dist` and
excludes private migration helpers, entrypoints and qualification receipts. The public channel refuses
private build-job and migration modes. Latest/nightly retain their qualification unchanged.
Do not use private:ship. Ordinary macOS app signing still requires Apple timestamps. Notarization-enabled signing environments are refused during
local public preparation. No installed private profile or human installation is used.
MIT attribution remains required in distributed artifacts; this preparation does not
make the private repository public.
