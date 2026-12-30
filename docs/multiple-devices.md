# Using Omnyo on multiple devices

There are two separate ways to use more than one device with Omnyo:

- A browser device is a control surface for one Omnyo server. It can view projects,
  send prompts, and manage threads, but it does not execute them.
- An execution machine runs a host daemon. One Omnyo server can dispatch project
  sources and thread environments across several enrolled machines.

You can use either story independently or combine them.

In both stories one computer runs the Omnyo server. It stores your threads, the
database, and settings, and every browser and execution machine connects to it.
Pick a computer that stays on, such as a desktop, home server, or VM: while the
server machine is asleep or off, nothing can reach Omnyo and running threads may
stop. Settings → Machines badges it `server` once several machines are
connected, `omnyo machine list` shows `server` in its Role column, and the server
machine cannot be removed.

## Open a running server on this Mac

Open the server address in your browser. You can leave Omnyo Desktop closed.
If this browser needs permission, choose **Continue on this Mac**. In Terminal,
run `omnyo auth approve` as the user who started the server. Check that the
address and code match the tab you opened before you approve. Approval grants
access to chats and permission to run commands. Press Return to decline.

Requests expire after two minutes. Your browser remembers approval until you
sign out, clear its cookies or the server credentials change. If a local
bookmark would move you away from drafts or waiting messages, Omnyo keeps
you at that address. Review waiting messages before choosing **Resume sending**.

On another device, choose **Sign in with Omnyo Connect** to open the account
dashboard and select a linked server. Local browser approval stays on the Mac
running the server.

## Open Omnyo from another browser

The simplest managed route is **Omnyo connect**, which runs through the
self-hosted Omnyo relay at `omnyo.link`. Sign the server in to your Omnyo account from Settings →
Omnyo connect (or `omnyo account login`, or `omnyo connect --code ...` with a
code from the account dashboard at `https://omnyo.link`), then open its
`https://<label>.omnyo.link` URL. The server owns the tunnel and reconnects
after restart.

The relay terminates TLS, so its operator can technically read the traffic
between a browser and your server. It stores no request bodies and does not
log the paths of requests to your server. Use the Tailscale Serve route below when traffic must not pass through
the relay.

For a private tailnet route, keep Omnyo on its loopback default and publish it
through Tailscale Serve:

```bash
tailscale serve --bg --https=443 http://127.0.0.1:38886
omnyo-app config set OMNYO_APP_URL https://<machine>.<tailnet>.ts.net
```

Start Omnyo with `omnyo-app` and open the HTTPS URL. Tailscale ACLs are the access
boundary for this route; do not expose the server through Funnel or the public
internet. Omnyo connect URLs require the paired account owner's session.

Existing remote host daemons that target a direct tailnet IP or
`http://<machine>.<tailnet>.ts.net:38886` must migrate before restarting an
upgraded server. Prefer pairing Omnyo connect and re-adding the machine from
Settings → Machines so its installer records the account-gated route. The
private alternative is to open Omnyo through the Tailscale Serve URL and re-run
the Add machine installer from there.

For compatibility only, `omnyo-app --server-bind-host 0.0.0.0` restores direct
IPv4 network access. The public API is unauthenticated and permits command
execution and file reads, so use wildcard binding only behind a trusted network
boundary and never through Funnel or the public internet.

Inside a container, `0.0.0.0` listens on the container's IPv4 interfaces; the
container runtime must still publish that port to the host (for example,
`docker run -p 3000:3000 ...`). Host firewall and upstream network rules also
remain separate from Omnyo's bind setting.

### Use editors installed on the browser device

Local editor integration is optional. It connects the remote Omnyo page to the
loopback-only helper started by the Omnyo desktop app or `omnyo-app` on the
computer running the browser. The helper discovers installed editors and opens
paths without exposing its API to the network.

If that browser should open work-host files in its local editor, first make
sure Omnyo is running on the browser device. Verify `ssh <work-host>` succeeds
there, then map the server/work-host to that SSH target:

```bash
omnyo-app client ssh-target set <omnyo-server-origin> <ssh-target> --host-id <work-host-id>
```

Copy the work-host ID from `omnyo machine list`. `--host-id` may be omitted when
the server has exactly one machine. A browser running on an enrolled execution
machine needs no SSH mapping for that same machine: connected daemons report
their helper ports to the server, and the browser discovers the matching local
helper after you enable integration.

Then open Settings → Files in that browser and enable **Local editor
integration**. The browser may ask once for permission to connect to software
on the computer. Omnyo does not request that permission during normal remote page
loads; it is only needed for discovering and launching local editors.

If Settings reports that it cannot connect to the helper:

1. Confirm the Omnyo desktop app or `omnyo-app` is running on the browser device.
2. Confirm the browser allows local network access for the Omnyo page.
3. A helper enrolled with this exact server trusts its origin automatically.
   For a separate local Omnyo helper serving a custom HTTPS or Tailscale browser,
   configure that exact origin with
   `omnyo-app config set OMNYO_APP_URL <origin>` and restart Omnyo.
4. Return to Settings → Files and choose **Retry**.

Phones and tablets need no helper; editor-launch actions are simply unavailable.

## Use the Omnyo mobile app

The Omnyo mobile app is a client for an Omnyo server; it runs nothing itself. Over
Omnyo connect it pairs the same way the desktop app does: the phone enrolls as a
connect machine with its own credential, which the account dashboard at
`https://omnyo.link` lists and can revoke.

1. Sign the Omnyo server in to your Omnyo account first (Settings → Omnyo account, `omnyo account login`, or `omnyo connect --code …`).
2. Mint a pairing code for the phone: Settings → Mobile → **Add mobile device** (QR code plus the code as text, with a countdown), or run
   `omnyo connect machine-code` (`--json` prints
   `{code, serverUrl, apex, expiresAt}`).
3. In the mobile app, add a server over Omnyo connect and scan the QR code or type
   the code. Codes last 10 minutes and work once.

The phone keeps its credential in the device keychain and mints sessions from
it; it never holds the server's pairing secret. A session lasts seven days and
renews while the phone is in use. To cut a phone off, revoke it in the
account dashboard's machine list: its next request fails at once, and open
connections close within about 20 seconds. Every phone takes one of
the account's machine slots, so a machine-limit error means an unused device
should be revoked first. On a trusted network the app can also use a direct
server URL (Tailscale Serve or `--server-bind-host 0.0.0.0`) with the same
caveats as a browser. Platforms (iOS first) and what the phone cannot do are
listed in [platform-support.md](platform-support.md).

### Push notifications on a self-hosted server

The built-in Push notifications plugin sends messages through Expo. A
self-hosted server must reach `https://exp.host`. The server needs no Apple or
Google key.

An Expo push token lets its holder send a notification to one app installation.
The token cannot read notifications. It cannot access the phone or authenticate
to the Omnyo server. Treat the token as private because a leak can cause unwanted
notifications.

The server sends a thread title and a short plain-text preview. Use these commands to
manage device registrations and inspect the sender:

```bash
omnyo push-notifications list
omnyo push-notifications add --token <expo-push-token> --platform ios --label <device-name>
omnyo push-notifications remove <id>
omnyo push-notifications status
omnyo push-notifications thread <thread> [--level inherit|all|input-only|muted]
```

`thread` prints a thread's resolved notification level and where it comes from;
with `--level` it sets the thread's own level. A thread uses its own level,
else the `childLevel` setting if it has a parent (default `input-only`), else
`defaultLevel` (default `all`). A thread's level also limits its child
threads: every ancestor's own level caps the result.

Expo accepting a message does not prove delivery. Fifteen minutes after a send,
the server asks Expo for the delivery receipts. A device that Apple or Google
no longer knows is removed. Any other receipt error sets the last send in
`status` to `delivery failed: <code>`, for example `InvalidCredentials` when
the Expo project's Apple push key stops working. Receipt checks still waiting
at a server restart are dropped.

Failed sends, rejected tickets and failed receipts are reported to Omnyo's
error reporting (Sentry) with the tags `plugin:push-notifications`,
`operation` (`expo.send`, `expo.ticket`, `expo.receipts` or `expo.receipt`)
and `code`, at most once an hour for each operation and code. Reports follow
the crash reports setting. Server logs and the plugin log keep a line for each
failure.

Turn delivery off with `omnyo plugin disable push-notifications`. The plugin keeps
registrations in its private storage. Enable the plugin to resume delivery.

The `expoPushUrl` plugin setting changes the Expo endpoint. Use it only for a
controlled test service or a compatible relay:

```bash
omnyo plugin config push-notifications set expoPushUrl <url>
```

The Expo request supports `HTTPS_PROXY` and `NO_PROXY`.

## Point the desktop app at another Omnyo

The desktop app's Server menu lists "This Mac", every Omnyo connect server on the
account, and a custom URL. When you select a remote server, the app stops
starting an Omnyo server on this Mac. It starts one again only when you select
"This Mac".

To reach Omnyo connect without a local server, the app enrolls itself once as a
connect machine. That step needs the local server, so the first switch to a
remote server still starts it. The app keeps its own credential, encrypted with
the OS keychain, and never holds the server's pairing secret. The app appears in
the account dashboard's machine list, where you can revoke it. After a revoke,
the app drops the credential and asks the local server again.

A remote server has no realtime link for keybindings and theme. The app re-reads
them when it starts, when it becomes active, and every five minutes.

## Add an execution machine

Open Settings → Machines and choose Add a machine. Run the generated one-line
installer on the computer that should execute work. On Windows, install Git for
Windows and paste the Windows command into regular PowerShell 5.1 or later.
Use the account that will run Omnyo. Leave **Start before sign-in** selected
to start the worker whenever Windows boots. Approve Windows PowerShell once
with the same account to register the task. For setup without administrator
approval, clear **Start before sign-in** and copy the updated command. That
worker starts only when you sign in.
Setup reuses Node.js 22.19 or newer with npm. If needed, it downloads and
verifies a private copy under `%LOCALAPPDATA%\Omnyo` on x64 and ARM64.
Your system Node.js and PATH stay unchanged.

Windows Task Scheduler runs the boot worker in Session 0 as the enrolling
user with limited privileges. It uses S4U, which stores no Windows password
and cannot use Windows credentials for network shares or access encrypted
files. Account policy must permit batch logon. Keep User Account Control
(UAC) enabled.

On Windows 11 with **Administrator Protection** enabled
(`TypeOfAdminApprovalMode = 2`), use Omnyo 1.0.367 or later to set up
**Start before sign-in**. Setup installs a read-only Session 0 gate
under `%ProgramFiles%\Omnyo\Workers\` and asks once for the worker account's
local Windows password (verified once for S4U and never saved) so the worker
drops to a Medium non-admin token with a valid `TokenDefaultDacl` for the
worker account. If Windows grants the task administrator rights, Omnyo refuses
to start the worker. Setup checks the task, worker
process, server connection, command admission and automatic updates. A refused
prompt or failed check stops setup and prints a retry command.

The worker reconnects when the network returns. If the launcher crashes,
the supervisor retries once a minute up to five times. Task Scheduler handles
supervisor failures. Stopping the worker through `--stop` disables the task
until `--start`. The launcher applies automatic runtime updates without
re-registering the task. For visible browser work, open Omnyo Desktop in
your signed-in session. Session 0 has no visible desktop. GPU availability
still depends on the driver and the project's admission checks.

Reconnecting keeps an existing startup method. To migrate a sign-in worker,
run the command that setup prints for switching to boot startup. If your
installer predates this option, reconnect the machine first to get the
current installer. Use local, regular PowerShell while Omnyo is idle.
A terminal hosted by the worker counts as active work.

```powershell
& $node $installer --enable-unattended --host-id $machineId
& $node $installer --check-startup --host-id $machineId
```

Use the paths from setup for `$node` and `$installer` and the ID from Machines
for `$machineId`. Migration keeps the enrollment, local
port and runtime. It removes the sign-in entry only after the new worker
connects. It refuses to replace an existing scheduled task.

When Omnyo connect is paired, setup also configures the machine credential used to reach the server
through the account gate. Without Omnyo connect, open the server through a
Tailscale Serve URL before generating the installer; the loopback listener is
not directly reachable from another machine. When Omnyo connect is not paired and
the server URL is a loopback or unspecified address, the dialog does not show an
installer. It asks you to set up machine access first by choosing the address
machines should use. Once access is ready, the dialog also names the server
machine the new machine will depend on.

The installer always installs the exact host-only `omnyo-app` package exposed by
that server at `/install/omnyo-app.tgz`. The package contains the host daemon,
provider/plugin workers, native host dependencies, and bundled `omnyo` CLI, but no
web app or server. When the server provides no package, the installer stops; it
never reuses an `omnyo-app` on PATH or consults the npm registry. Version strings cannot
distinguish unpublished builds, so the route also publishes a SHA-256 digest.
The installer verifies that digest and uses a conditional request on later runs
to skip an identical installed artifact. On Windows, initial installation also
verifies the artifact's Ed25519 release signature against the pinned Omnyo
release keys before extracting or installing the package (set
`OMNYO_ALLOW_UNSIGNED_HOST_ARTIFACT=1` only when enrolling against an unsigned
local development server). The package route is public like
`/install.sh`: `omnyo-app` is public software, and exposing an unpublished build
slightly early through a paired tunnel is an accepted tradeoff. npm installs
the package into the machine's Omnyo data directory, not its system-wide global
prefix, so enrollment needs neither `sudo` nor a PATH change.

Enrolled execution machines and thread callers are scoped to their own host by
default for file, terminal, environment, preview, and host RPC routes, and
remote machine credentials cannot start chats on other machines without
separate authorization. Interactive
owner sessions and paired mobile/desktop UI clients remain unrestricted, and
cross-thread messaging (`omnyo thread tell`) continues to work across hosts.

### Manage machines

**Settings → Machines** groups the server and its linked machines. Each row
shows the last reported OS, installed agents, workload and permission limit.
A generic icon means the machine hasn't reported its OS. The dot on the OS
icon is green when online, orange when something needs attention and red
when offline or unreachable. Hover over the icon or focus it for details.

Hover over an agent logo for its version or open the shield menu to change
the permission limit. Open the resource charts to inspect the last 15 minutes.
A dash means no reading. Stale charts show the last sample.

Owners can turn on **Auto access for all machines** at the top of **Settings →
Machines**. It starts off. When enabled, your visible interactive chats in any
project can inspect tools, manage files and run any command as the destination
account. This covers your current and future eligible machines and approves
matching requests still waiting for review. Expired requests stay expired.

For a single destination, use **Auto access** in its row or under **Availability**
on its detail page. Turning off global access keeps individual machine settings
and saved rules. Revoking any permission leaves running commands alone.

Both machines must be available, allow execution and permit Full Access.
Automatic access excludes unattended jobs, machine credentials, sandboxed
workers and child chat launches. Review permissions and history under **Saved
rules**, **Automation access** and **Recent decisions**.

### Commands from a temporary Git copy

An active owner chat on a worker can run `omnyo temporary-copy run "$OMNYO_THREAD_ID" -- git status` with existing command access to its original machine. A saved command grant for this chat is enough. The same check applies to manual `pull` and `sync`. These commands never request broader access. Automatic commit return runs independently.

Omnyo checks the worker, project, Git copy and original machine at dispatch and again before launch. The command starts in a separate checkout with the original account’s OS permissions. It can access files outside that directory. Revoking the grant stops further launches and access to output. An already running command continues.

### Cross-project commands

In **Settings → Machines**, the signed-in owner can turn on **Allow cross-project
commands by default** for current and future persistent machines. It starts off.
Under **Machine exceptions**, choose **Allow**, **Block** or **Default** for each
destination. An exception survives a change to the default.
Selecting another project’s checkout with `omnyo run` requires this permission
even when **Auto access for all machines** is on.

From a visible interactive chat on the coordinator, select a ready checkout
in another project you own with `omnyo run --machine laptop --environment
<id> -- git status --short`. Without an environment ID, the command stays in
the current project. Both machines must be available and allow full execution.

A command runs as the destination account and can read or change files outside
the checkout. Only the requesting chat can read its result. Blocking the
destination withdraws that access and leaves running commands alone. This
setting grants no interactive shell, file API, unattended job or child chat
access. Other machine permissions remain independent.

### Run a project command on another machine

From a project chat, run a short command in the project's checkout.

```sh
omnyo run --machine laptop -- git branch -vv
```

Use the exact machine name or ID. If several checkouts are ready, choose
one with `--environment <id>` before `--`. Omnyo prints the output and returns
the command's exit code.

Use `omnyo run --no-request-access --machine <id> --source <source-id> -- <argv...>`
to run in the current project's registered folder using existing access.
If permission is missing, the command fails without opening an approval prompt.
A chat that overflows from a non-Git project folder receives this command
with the original machine and source selected.

The 30-second wait starts after the command launches. If the wait times out,
the command can still be running. Set `TERMINAL_ID` to the reported ID in the same
chat to wait for completion and read its output without launching it again.

```sh
omnyo terminal wait "$TERMINAL_ID" --exit
omnyo terminal output "$TERMINAL_ID"
```

### Approve access from a chat

When a chat on the coordinator uses the Omnyo CLI to reach another machine
you own, the app notifies you. Review the request in the chat or in **Settings →
Machines → Pending requests**. Review the source and destination, the
operation, and the working directory or file path. The original request waits
up to 60 minutes while the caller stays connected. Denial, timeout or a
lost connection ends the request without replaying it.

- **Allow once** continues the waiting operation. For commands, the chat can
  still read the resulting terminal, wait for its exit and close it.
- **Allow this chat** saves that type of access until revocation or archive.
- **Always allow** saves that type of access for all your chats in the
  displayed project from the same source to the same destination. It takes
  effect in one click. Revoke it under **Saved rules**.

Single commands in a checkout of the same project use the same review as
commands addressed to the machine. Only the requesting chat can use that
approval to read the result, wait for exit or close the command.

Saved permissions cover the whole destination machine. Read access includes
directory listings. Write access includes creating directories, moving files
and deleting files. Inspection covers housekeeping, RTK and provider CLI
status and detection. Command access lets a chat run arbitrary commands as the
worker account, including programs that read and modify files. The working
directory does not limit those programs. Interactive terminals and other
machine operations stay separate.

Only the signed-in owner can decide. An agent, plugin or machine credential
cannot approve a request. Both hosts must be active, available, owned by that
owner and permit full execution. Machine credentials do not inherit chat
permissions. Existing administrator-configured access still applies separately.

### Start a child chat from a worker

An active, visible chat on an enrolled machine can ask the signed-in owner to
approve **one child chat** on another machine they own. For example, from
the parent chat, use an explicit destination and a plain text prompt.

```sh
omnyo thread spawn --parent-self --project proj_personal \
  --new-environment personal --machine HOST_ID \
  --prompt 'Check this machine’s available development tools.'
```

For an existing ready project workspace, use its project ID and
`--environment ENVIRONMENT_ID` in place of the Personal project, workspace
and machine options. Review the destination, execution settings and prompt
in the app. **Allow once** starts only the requested child. It runs with the
destination's permissions and may change files there. The parent receives
no file or terminal access. Each new launch requires its own approval.

The 60-minute review ends if the request disconnects. A denied or expired
launch is never replayed automatically. For a retry after a lost response,
use the original `--submission-id` and identical arguments to retrieve an
accepted receipt. Hidden chats, scheduled prompts, automations, forks,
attachments and machine provisioning cannot use this approval.

### Schedule unattended work

In **Settings → Machines → Automation access**, select an agent automation,
its destination and the access it needs. Each run uses the approved automation
definition and source, even when it sends a prompt to an existing chat.
Project and chat approvals do not authorize a scheduled run. Changing the
prompt, execution settings, schedule or target invalidates the approval.
An unapproved operation stops immediately. Grant access for future runs
from the request or the automation selector. Omnyo never replays that operation
on approval.

For a stored script, review its contents and choose the execution machine in
**Automations**. Scripts without an individual selection keep the configured
default. Once assigned, a script skips a run if its machine is unavailable or
its approval is no longer valid. It never switches machines automatically.

Saved permissions and decision history survive coordinator restarts. Revoke a
chat, project or agent permission in **Machines**, or a script approval in
**Automations**. Revoking prevents future use. It does not kill a command
already running.

### Configure terminal access at startup

**Allow one chat to run commands on one other machine.** A connected machine
with execution enabled can still return `cross_host_access_forbidden` because
the caller needs separate permission. The coordinator owner can set
`OMNYO_CROSS_HOST_TERMINAL_GRANTS` in the coordinator's startup environment.
Use a JSON array with the exact chat ID, the host of its current environment,
and the destination host ID. Replace all three example IDs.

```sh
omnyo-app env set OMNYO_CROSS_HOST_TERMINAL_GRANTS '[{"threadId":"thr_build","sourceHostId":"host_local","targetHostId":"host_worker"}]'
```

Run this in the coordinator owner's shell. The command replaces the entire
list, which defaults to empty. To revoke one grant, replace the list without
that entry. To clear all managed grants, run
`omnyo-app env unset OMNYO_CROSS_HOST_TERMINAL_GRANTS`. Changes take effect
at the next coordinator startup. Leave the source out of
`OMNYO_CROSS_HOST_ALLOWED_CALLER_HOSTS` for this use case. That broader setting
allows the host's threads and machine credentials to access other machines
across file, terminal, workspace and host RPC routes.

Only grant access to a trusted chat. **Commands run with the destination
worker's OS permissions** and can access files and launch other programs.
`--cwd` selects a starting directory. It does not confine commands to that path.
The grant uses the local owner's authenticated CLI and its chat identity.
Both machines must belong to that owner. Machine credentials, automation
callers and other chats do not inherit the grant.

In the authorized chat, use `omnyo terminal create --host host_worker --cwd /home/worker --command id`
or pass the program and arguments after `--`. Use the returned ID with
`omnyo terminal wait <id> --exit`, `omnyo terminal output <id>`, `show` or
`close`. The chat can list its running commands with
`omnyo terminal list --thread thr_build` and register a `terminal-exit:<id>`
wait. The grant excludes other sessions, interactive shell creation, attach,
input, restart, and other host APIs.

The relay gate consumes platform authentication cookies without forwarding
them to tunnels, including public installer requests and port shares. Tenant
responses may set host-only cookies outside the `__Host-omnyo*`,
`__Secure-omnyo*`, `better-auth.*`, `omnyo-connect.*` and `bb-connect.*`
namespaces (including their `__Secure-` and `__Host-` variants); cookies with a
`Domain` attribute are dropped. The relay writes its device session cookie as
`__Secure-omnyo-connect.desktop_session`. It still accepts the earlier
`__Secure-bb-connect.desktop_session` name and replaces it with the new one on
the next request. New server and machine credentials start with `omnyocred_`
and `omnyocm_`; credentials issued earlier as `bbcred_` and `bbcm_` stay valid
until revoked. The desktop and phone apps and the host daemon take the
cookie name from the relay's answer and treat credentials as opaque strings, so
these renames need no app or daemon change and no new app build. Only the gate can renew platform
cookies. Public installer responses are served as sandboxed plain text, or
as an attachment for `/install/omnyo-app.tgz`, with content sniffing disabled.

Each joined server gets its own daemon instance, data directory
(`~/.omnyo-machines/<server-host>`, override with `OMNYO_DATA_DIR` when running the
installer), local API port, and platform-specific startup entry. The installer persists
the selected port in that data directory. Subsequent runs reuse it; pass
`--host-daemon-port <port>` to the installer to override the selection. One machine can therefore
serve several Omnyo servers at once, and joining never touches a full local Omnyo
install's `~/.omnyo`. Each instance keeps its own `omnyo-app` under that data
directory and self-updates against its own server, so servers running different
Omnyo versions on one machine remain isolated.

On Linux, the installer uses the current user's systemd manager (or a system
unit when run as root on a non-container systemd host). If the user bus is not
reachable from the installer's environment, it retries using the current
user's runtime path reported by `loginctl`. If the bus remains unavailable on
a systemd host, installation fails before enrolling or creating a unit; rerun
it from a systemd user session. In containers and on machines without systemd
as init, the installer runs a detached daemon instead. Set
`OMNYO_INSTALL_SKIP_SERVICE=1` only when a detached daemon is acceptable: no
service starts it after a reboot. The temporary daemon used
for a first join is not supervised. When the installer starts a previously
joined daemon without a service, its launcher restarts it after crashes and
self-updates while the launcher remains running.

The installed launchd/systemd service enables `--auto-update`. If session open
reports a newer server protocol, the daemon downloads the server artifact,
verifies its SHA-256 digest, updates its private install, then exits so the
service manager restarts it. If the identical artifact is already installed,
the server returns `304` and the daemon restarts without downloading or running
npm again.
Failed attempts fall back to normal reconnect behavior with a persisted
exponential retry backoff from 5 seconds to 5 minutes. Settings → Machines and
`omnyo machine retry-update <id-or-name>` can bypass the current backoff. A daemon
never downgrades itself to an older server protocol. To opt out, remove
`--auto-update` from
`~/Library/LaunchAgents/app.omnyo.host-daemon.<server>-<host-id>.plist` or
`~/.config/systemd/user/omnyo-host-daemon-<server>-<host-id>.service`, then reload the
service.

After it connects:

1. To create a project from that machine, choose New project, select the
   machine, and browse to its folder. To map an existing project there instead,
   add its path or clone source in project settings.
2. Select the machine when creating a thread, or use `omnyo thread spawn --machine
<id-or-name> ...`.
3. Inspect enrolled machines with `omnyo machine list`.

Machine names are conveniences and may be duplicated; CLI targeting by name
requires an unambiguous match. IDs are always accepted. Removing a machine from
Settings stops Omnyo from dispatching new work to it; revoke a lost machine's Omnyo
connect access from the account dashboard at `https://omnyo.link` as well.

Browser access and execution remain independent: opening Omnyo on a laptop does
not enroll that laptop, and enrolling it as a machine does not expose the Omnyo UI.

### Offloading heavy work to idle workers

Keep the primary Mac Pro free for macOS builds, signing, Electron packaging, and
Xcode/iOS Simulator work. When the Mac Pro build queue or memory pressure is
busy (live measurements hit `p95 wait = 21.1 min` and `55` memory retries in ~3h
while remote workers sat mostly idle), dispatch heavy non-Mac workloads to idle
enrolled workers such as **`3090 Fedora`**, **`5080`**, or **`Shilu`**:

- Heavy Playwright and Next.js dev servers (e.g., `gameslike`)
- `fleet` evals and parallel benchmark runs
- Long Linux/Node test suites that do not need macOS APIs, Keychain, or Xcode

Check connected machines and current load first, then dispatch directly:

```sh
omnyo machine list
omnyo run --machine "3090 Fedora" -- <command>
omnyo thread spawn --machine "5080" --prompt "Run the Playwright suite and report results."
```

Keep the exact machine name or ID returned by `omnyo machine list`, and reserve
macOS-only tasks for the Mac Pro. See [Development checks and build queue rules](build-queue.md#offloading-heavy-non-mac-work-to-idle-remote-workers)
for queue pressure details.
