# Omnyo operations

## Machines, environments and settings

- Spawn onto a plugin-provisioned environment with
  `omnyo thread spawn --environment-provider <id>` (list them with
  `omnyo environment providers`).
  Read the provider's `requires` (`projectCheckout`, `gitCheckout`, `gitRemote`,
  `projectless`): these facts decide where
  the provider is offered. A provider whose `inputs` schema does not accept an
  empty object needs `--environment-inputs <json>` matching that JSON Schema;
  providers that accept `{}` use it when the flag is omitted
  (`omnyo environment providers --json` prints both facts). `--base-branch`
  belongs to `--new-environment worktree` only.
- Enroll an existing machine with `omnyo machine create --provider manual`; run
  the printed command on the target. `--no-wait` returns its host ID.
  Cancel with `omnyo machine remove <host-id>`. Removal revokes access; use the
  original `install-machine.sh --uninstall --host-id <host-id>` on that box.
- Create a standalone machine with `omnyo machine create --provider <id>`; use
  `--inputs <JSON>` for non-secret provider inputs and `--key` for retry identity.
- List plugin-provisioned machine choices with `omnyo machine providers`. Create a
  machine and an explicit environment with
  `omnyo thread spawn --new-machine <provider-id> --environment-provider <id>`; add
  `--machine-inputs <json>` when its schema requires inputs. Machine inputs are
  persisted and non-secret; credentials belong in plugin settings. Composed
  environments choose their own machine: use `--environment-provider modal-sandbox`
  without machine selectors and pass `--machine-inputs <json>` when configuring
  the composition's machine provider.
- Use `omnyo machine enroll` for a private core-prepared bundle. Local lifecycle is
  handled by `install-machine.sh --start|--stop|--uninstall --host-id <id>`;
  see thread-creation.md for ownership checks.
- Moving the omnyo server to another machine is experimental (the `serverMove`
  experiment). Never move a server, abandon a move, or unlock an old copy
  without the user's explicit confirmation in this conversation: run
  `omnyo server move --to <machine> --check`, show them the checklist, and run
  the same command without `--check` only after they confirm. A move stops
  all running work. `omnyo server export --out <file>` backs
  up a running server. `omnyo server import`, `unlock`, `allow-connect`, and
  `delete-old-copy` act on this computer's data directory without calling a
  server. An imported server keeps its connect tunnel and Omnyo account off
  until `omnyo server allow-connect`. On the computer a server moved away from,
  `omnyo server install-machine-service` installs the persistent, self-updating
  machine service (macOS and Linux only; needs Node.js 22.19+ on the PATH).
- Use `omnyo machine away <id-or-name>` to stop Omnyo's work on a machine and hold
  its new turns, for example while someone games on it; `omnyo machine available`
  releases them. Marking the machine your own thread runs on stops your thread.
- Use `omnyo machine suspend|resume <id-or-name>` only for providers that expose
  suspend and resume. Resume waits for pending suspension and is a no-op
  when already active. Use `omnyo machine retry-cleanup <id-or-name>` to retry a
  failed provider teardown immediately.
- Use `omnyo machine reconnect <id-or-name>` when a disconnected machine's
  server access or host key is rejected but its Omnyo host ID must remain.
  Run the printed short-lived command on that machine as is; it reuses the
  machine's recorded data directory, refreshes access, and re-enrolls under
  the same host ID. Connected machines are refused, and
  `--json` returns without waiting.
- `omnyo environment providers` lists Project checkout, Worktree, then other
  installed providers by display name. With `--project <id> --machine <id>`
  it also prints that machine's availability (`available`, `setup-required`,
  `unavailable`, or `unknown` until the background probe answers). Read or set `managedBranchPrefix`
  through `omnyo settings show` and `omnyo settings general <key> <value>`.
  `autoUpdateProviderClisOnStartup` defaults to true and updates installed CLIs
  before chats resume after startup or a worker restart, including Omnyo updates.
  Set it to false to disable automatic checks. Explicit CLI Update now still
  pauses chats on the selected machine and resumes after confirmed completion.
- The server keeps a registry of UI preferences (sidebar organization mode,
  section order, collapsed rows, navigation entries, and model picker
  favorites, hidden models, and the favorites switch): `omnyo settings ui list`,
  `get`, `set`, and `reset`. See `app-settings.md`.

## Machine inventory, thread context and provider controls

`omnyo machine show <id-or-name> --json` includes provider-owned inventory and
estimates in `providerDetails` when available. Provider inventory failures are
reported; this is not billing/invoice data. Suspension requires idle live threads
and no open terminals; empty machines can use an opted-in provider idle policy.

The same `machine show --json` / SDK `hosts.get` response includes `directAccess`
for owner-authorized inspection: coordinator admission and actual worker probe
ownership, with instance/session linkage and SHA-256 owner fingerprints.
An available worker with `probe: null` is absent; an unavailable worker is
unobserved. Inspection never clears a hold. Machine credentials retain the host
response with direct-access inspection marked unavailable.

`omnyo thread context` reads recorded context usage without sending a model request. A breakdown is optional; absent usage is returned as `null`. When the provider reports the session's cumulative cost, `usage.cost` is `{ amount, currency }`. Its `autoCompaction` field reports the automatic compaction before the prompt cache expires (`scheduled`, `skipped`, `disabled`, `done`, `failed` or `stopped`, with `at`, `reason` and `cacheReadShare`); `omnyo thread auto-compaction <id> --on|--off` opts one chat in or out.

`omnyo thread commands [id] [--self] [--json]` lists the slash commands the thread's agent has advertised for its current session (ACP agents report these live; the list is empty until the agent sends one). `omnyo thread options [id] [--self] [--json]` lists the session options the agent reports, such as a mode, with each option's current value and allowed values. `--set <option=value>` (repeatable) chooses a value that is applied on the thread's next turn; `--clear <option>` drops a choice that has not been applied yet. Use `true` or `false` for an on/off option. To choose before the first message, pass `--option <option=value>` to `omnyo thread spawn`; `omnyo provider models <provider>` lists the options a provider's models declare.

`omnyo machine reconcile <id-or-name> [--json]` asks core to enforce its recorded
suspended state through the provider and waits for completion. It leaves active
machines and in-progress lifecycle operations alone. Use `machine suspend` to
request a new pause. Core does not schedule reconciliation polling.

Provider management lives in Settings → Providers. Use `omnyo provider list --all`
for the global catalog, `omnyo provider disable ID` to hide one provider and prevent
new turns, and `omnyo provider enable ID` to restore it (enabling its plugin if
needed). These preserve the CLI and thread history. Individual opt-outs survive
plugin off/on. Install provider plugins in Settings → Plugins; configure custom
ACP agents in the ACP providers plugin settings.

## Native mobile builds

For Android mobile builds and distribution, see `apps/mobile/README.md`.
When a thread is asked for a development APK, run `pnpm mobile:apk:dev` from the
source checkout root, wait for success, and link `apps/mobile/build-output/omnyo-dev.apk`.
Copy it into `$OMNYO_THREAD_STORAGE` for a durable per-thread artifact. The app is
named **Omnyo dev**, has orange icons, and installs separately as `app.getbb.mobile.dev`.
Append `-- x86_64` for an Intel emulator; the default is ARM64. It runs without
Metro or production credentials. The command sets `OMNYO_MOBILE_VARIANT=dev`;
direct Expo commands default to `production` and reject other variant values.
`GOOGLE_SERVICES_JSON` points to the optional Firebase Android config file;
local builds fall back to `apps/mobile/google-services.json`. EAS uses a file
environment variable. See `omnyo guide customization` for push controls.

## Built-in browser control

`omnyo browser profile-renderer [--duration 2s] [--json]` captures bounded JavaScript CPU samples from the selected app window, using `--host`, `--instance` and `--generation` without a thread. Duration is 200ms..5s. The result contains sanitized app asset coordinates and sample counts; it preserves focus and throttling and refuses an occupied debugger. Older desktop clients report unsupported; the command does not reload or install anything.

Use `omnyo browser instances --host <host-id> --json` to discover a desktop. Commands `tabs`, `create`, `acquire`, `connection`, `release`, `reveal`, `capture`, `close`, and `watch` take `--host`, `--instance`, `--generation`, and `--thread`; `--thread` defaults to `OMNYO_THREAD_ID`, and omitting `--instance`/`--generation` selects the only connected desktop window or fails listing the candidates. `omnyo browser create --url <http-url> --reveal` shows a served page in the thread's side panel. See `omnyo guide browser` and `omnyo browser --help` for flags. All tabs, including agent-created ones, share the Omnyo browser profile and its signed-in cookies. Revealing tabs or acquiring control opens the side panel and selects the tab only in the already focused thread, without switching threads or activating the desktop window. Connection credentials are written with `connection --output <new-file>` and work only on the browser host; keep them out of chat and public port shares. `import-sources` and `import-cookies --from <source> --profile <dir>` combine known-browser entries (including Helium and Dia) with schema-detected Chromium/Firefox profiles matched to registered web browsers and copy a selected profile into Omnyo; use the returned source ID, including opaque `storage-…` IDs, rather than assuming a fixed browser list, and on macOS prefer its `recommended` default-browser profile; they take the same desktop-window flags without `--thread`; Firefox, Safari, and Linux Chromium sources must be quit first, while macOS Chromium browsers can stay open. `omnyo browser cookie-sync enable --from <source> --profile <dir>` keeps Omnyo signed in from that profile every 15 minutes and removes synced cookies the source dropped; `status`, `run`, and `disable` (keeps imported cookies) use the same flags. Cookie data stays on the desktop host; results carry only counts and failure reasons.

## Web-only updates

Use `omnyo updates web status --json` to inspect support and compatibility.
`omnyo updates web apply --directory PATH --json` uploads a prepared app build with
its `web-build.json`, verifies all bytes and atomically activates it without a
server restart. `omnyo updates web rollback --json` restores the previous interface.
While a generation is active, both commands need `--replace-active ID` with its exact
id from status; with none active the flag is optional and takes `packaged`. Name a
generation only when you activated it or were explicitly told to replace it.
Pages change on owner reload. An incompatible build needs the normal full
release; never patch packaged runtime files or force reloads. Private producers
use `pnpm private:web --prepare`.

## Usage privacy

`omnyo settings usage status --json` shows separate weekly-count and client analytics choices, effective restrictions and erasure status. `count on|off` changes the installation-wide count. `analytics on|off` explicitly changes this CLI client's consent; only interactive use contributes. `preview --json` shows safe synthetic fields without collecting an event. `erase` withdraws and asks the configured first-party collector to erase this client's subjects; retry if the result is pending. Keep local proofs until erasure completes. `OMNYO_TELEMETRY=false` disables both purposes before startup. See `docs/usage-privacy.md` for scope, regional notice and retention limits.

## Environment retirement

Use `omnyo environment show <id>` to check the lifecycle, deadline and teardown
attempts. Archiving or deleting the last live thread starts the provider's
grace period. Unarchiving cancels a pending retirement. An explicit
`omnyo environment delete <id>` requests immediate cleanup even under a
never-retire policy. Cleanup waits for running or stopping runtimes and retries
on failure. A provider can remove the last source during project deletion.

Once cleanup succeeds, the environment is destroyed and sends fail.
`omnyo thread restore-environment <id>` asks the provider to restore and
reattach an unarchived thread without starting a turn. Some providers cannot
restore. A worktree returns on its former branch but cannot recover uncommitted changes.
