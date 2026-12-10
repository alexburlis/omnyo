# Real-app chat reading proof

This harness serves the production app against an isolated Hono/SQLite/WebSocket
fixture. It seeds two synthetic chats and a 640×360 PNG, then reads the PNG through
the normal attachment thumbnail route at 160×90. It does not invoke a model or use
production chats.

## Prepare

Use one immutable app build directory per candidate. Each directory must contain
`index.html`, its assets and precompressed assets, and the matching
`bundle-stats.json`, or use the matching external file with
`OMNYO_FRONTEND_BUNDLE_STATS`. Verify every named chunk exists in the immutable
build before using an external stats file. The composer hold is selected by actual bundle membership of
`FollowUpPromptBox.tsx`, not by an assumed chunk name.

Install the locked builtin plugin dependencies, run the repository's native-module
check, and generate the official marketplace before starting the fixture. The
fixture starts the actual `chat-topics` sidebar plugin; other builtin services are
held. The standalone scripts require the installed Playwright module path.

Set these environment variables:

- `OMNYO_FRONTEND_PLAYWRIGHT_MODULE`: absolute Playwright `index.mjs` path.
- `OMNYO_FRONTEND_APP_DIST`: immutable baseline build directory.
- `OMNYO_FRONTEND_MEASUREMENT_OUTPUT`: fixture summary JSON path.
- `OMNYO_CHAT_READ_PROOF`: proof JSON path.
- `OMNYO_CHAT_READ_READY_FILE`: a new, generation-specific ready JSON path.
- `OMNYO_CHAT_READ_STOP_FILE`: a new stop-marker path.
- `OMNYO_CHAT_READ_BIND_HOST`: the verified local interface address.
- `OMNYO_PHONE_IP_FILE`: a file containing the verified phone address.
- `OMNYO_CHAT_READ_EXTERNAL=1`: keep the fixture available for separate callers.

Start the fixture from the repository root:

```sh
RAYON_NUM_THREADS=2 GOMAXPROCS=2 pnpm --filter @omnyo/server exec vitest run \
  --config ../../tests/qa/immediate-chat-read/vitest.config.mts \
  test/performance/frontend-loading.test.ts
```

External mode has a finite 30-minute lifetime after readiness. The ready file
contains the actual origin, chat path, generation and timestamp. Verify a live
HTTP read before using it; an old file is not readiness.

## Serve and measure both builds

Write the diagnostic phone script to the path selected by
`OMNYO_CHAT_READ_PHONE_SCRIPT_FILE`, using the exported `diagnosticPhoneScript`
from `proof.mjs`. Then start the paired proxies:

```sh
node --import tsx tests/qa/immediate-chat-read/proxy.mjs \
  "$OMNYO_CHAT_READ_READY_FILE" "$QA_BASELINE_DIST" "$QA_CANDIDATE_DIST" \
  "$QA_PROXY_PROOF_DIR"
```

The default ports are 42000 and 42001. A fifth positional argument selects a port;
a sixth argument, `candidate-only`, serves only the candidate there. This allows a
new build on a third port without disturbing an existing comparison. The proxy
uses the ready file's interface and the phone address file. It preserves the
backend's read restrictions, handles only the fixture chat's tab state in memory,
and forwards only the authorized subscribe-only WebSocket. It never exposes the
fixture's local token.

For each origin, set `OMNYO_CHAT_READ_ORIGIN`, `OMNYO_CHAT_READ_THREAD_PATH`,
`OMNYO_FRONTEND_APP_DIST`, and `OMNYO_CHAT_READ_PROOF`, then run:

```sh
node tests/qa/immediate-chat-read/run.mjs --normal
node tests/qa/immediate-chat-read/run.mjs --holds
```

`--cases=composer` runs one named timed case for a targeted recovery. The hold
matrix covers plugin assets, composer assets, sidebar data, and CDP networking
with 180 ms latency and 100 Mbps throughput. Separate structural trials keep the
selected dependency pending until the required content is observed or the bound
expires. They copy intercepted requests before releasing the gate and verify
post-release typing.

On the phone, append `qa_phone_hold=plugin-assets`, `composer`, or `sidebar` to the
chat URL for a five-second proxy hold. `qa_layout=1` adds bounded geometry samples
every 100 ms for 30 seconds without scrolling. Normal runs do not collect those
layout samples.

## Interpret and close

The observer checks exact synthetic text, decoded image pixels, geometry and
occlusion. It records the first visible seeded sidebar row, realtime state, and
resource start/end times. Revisit dispatch and epoch reset occur inside one page
callback; `sameDocument` must be true. Requested screenshot time is not capture
time: use its recorded browser-time bounds and the visibility timestamps.

`assess.mjs` accepts one or more same-build reports; later rows replace earlier
rows for a targeted retry. It fails missing observations, unexercised holds,
blocked required paint and failed recovery. The 200 ms outcome is reported
separately for every surface and case. Baseline structural failures remain
failures. A fresh browser context does not clear OS or server caches, and loaded
machine timings do not establish an idle-machine guarantee.

The optional `trace.mjs` records first-text visibility, renderer CPU counters and
sampled functions. Non-CPU elapsed time alone does not distinguish network waits
from operating-system scheduling.

Touch the exact stop marker to stop the fixture. Send SIGTERM only to the proxy
processes started for this run; they flush hold timestamps and WebSocket receipts.
Keep the small JSON/screenshots, verify all owned processes stopped, and remove
only the run's disposable state. Never repoint this harness at production.

## Native enrolled first opens

`run-native-first-open.mjs` bundles the production desktop preload and uses the
production local-owner scope verifier and native read-grant issuer. The grant is
bound to the authenticated synthetic coordinator and stored through Electron
`safeStorage`; the harness does not inject a renderer grant. It requires an explicit existing Electron
binary; it never installs Electron. The fixture ready file supplies the exact
loopback origin and protected local-token directory. Its disposable profile is
removed after the process stops. The ordinary-browser negative control is
`browser-refusal.mjs` and does not inject native authority.

```sh
node tests/qa/immediate-chat-read/run-native-first-open.mjs \
  "$QA_CANDIDATE_DIST" "$QA_NATIVE_OUTPUT" "$QA_ELECTRON_BINARY" \
  --fixture="$OMNYO_CHAT_READ_READY_FILE"
```

The run first verifies that production synchronization stored the selected,
never-opened chat with its scoped assistant rows and thumbnail blob. It measures
a same-document first tap, a revisit through the other seeded chat, then a
separate-document first open in a separately synced session and an unsynced
session. The pixel observer records dimensions and two raster samples. The selected-title and sidebar-link times are separate: a title may be visible
in the saved reader heading while its navigation link is below the viewport. An
already-visible title or link records zero.
No message content, private identifiers, or screenshots are saved.

`--remaining` skips the already-measured first tap. `--profile-only` captures one
synced first tap and an in-memory V8 self/total sample summary. Independent
`--condition=plugin-assets-delay`, `composer-delay`, and `sidebar-delay` runs hold
the actual dependencies for five seconds after sync, while the corresponding
`-loss` conditions return 503. Each condition uses a separate document. A missing
observation or unexercised gate is a failure, even if another surface succeeds.

The fixture can use `OMNYO_FRONTEND_BUNDLE_STATS` when its matching stats file is
outside the immutable dist. The LAN proxy can bind the verified local interface
through `OMNYO_CHAT_READ_PROXY_BIND_HOST`; the backend stays loopback-only and the
proxy still requires the exact paired phone address file.

`--cold-only` runs synced and empty separate-document cases. `--empty-only`
runs only the empty control after native ownership verification. A cold document is a
new renderer document; it does not mean cold OS caches or a restarted machine.
`--tap-only` and `--navigation-only` bound same-document work. The observer records
whether content came from the canonical app or the saved-read iframe, verifies
clipping and occlusion in both coordinate spaces, and records the later live
handoff separately. Image mount, decoded pixels and visible pixels are separate
milestones. The first visible authorized sidebar title is also recorded separately
from the selected title and the selected sidebar link. First-paint observers stop after the required surfaces appear.

`--condition=foreground-delay` holds selected-chat reads after synchronization.
`--condition=api-offline` prevents API access while allowing app assets;
`--condition=full-offline` also blocks network asset access and enables Electron's
offline emulation. The last case requires an already-synced app shell and a real
native grant. A failed control request records the network denial; do not infer
it from `navigator.onLine`. Offline cases need no live handoff to pass saved-read
visibility. `--control` measures ten idle animation-frame intervals and a temporary
local text paint opportunity outside the navigation sample, then removes the node.

Keep index hashes, observer revision, fixture generation, pre-tap scope/blob
counts and concurrency conditions with every comparison. Historical baseline
receipts are not a fresh before/after pair for a later build. Alternating builds
on one fixture with one observer gives a paired comparison; otherwise report
samples separately. Samples marked nonexclusive may overlap an independent physical-phone
local-reader proof.
Their observed offline pixels and exercised network denials remain functional
evidence; they do not establish exclusive-machine latency or a speedup.

Set `OMNYO_CHAT_READ_COVERAGE=1` before starting a new fixture to seed 53 tiny
visible decoys and the original image target. The target must rank 54 by actual
sidebar catalog activity. The native runner validates all 54 unique titles,
the exact target title and rank, and the target's nonempty scoped saved content
and image before navigating. The fixture ready receipt records this expectation;
it does not change an already-running fixture.

`--live-binding=/absolute/private/binding.json` selects an already registered local
coordinator. This owner-only temporary input contains `origin`, `dataDir`, `threadId`, `mediaPath` and
`mediaRowIds`; it must never be committed or retained with public proof. The runner
verifies the production registered-local-owner path, uses the production custom
read-grant issuer and preload, and denies mutations. It opens only the selected
chat plus a visible home/settings link for the same-document revisit. It records
visible text/title hashes and length, decoded image dimensions and pixel/source
byte hashes; it saves no conversation text, identifiers or images. The temporary
input and renderer profile must be removed after the run. This is an instrumented
native candidate, separate from the installed desktop app. Live optional holds
are limited to public plugin or composer assets.

For a matched existing-coordinator web baseline, add `--live-installed-web` with
that same private binding. HTML/assets are read from the existing coordinator;
the candidate run uses the frozen local dist. Both use the same instrumented
Electron and production preload. The receipt identifies the source, hashes the
served HTML and checks baseline HTML stability afterward. This is distinct from
an observed installed application window or historical user-reported duration.

`--live-synced-only` warms the selected chat and requires an exact-target scoped
snapshot with nonempty text before opening a new document; a blob is not required for this text-only control.
Normal private candidate runs perform this same additional check after revisit.
The receipt identifies shell control and snapshot coverage. Native handler
measurements record call counts and elapsed binding, encrypted-store and issuer
work; these are main-process handler times, not renderer IPC round-trip times.

Private media is selected from authentic timeline rows by the production thumbnail
planner and passed through the temporary binding as `mediaPath` and `mediaRowIds`.
The observer accepts only that media identity, records encoded and decoded hashes,
and separates current text paint from an explicit scroll to an older image.
The selected thread's tab persistence remains in memory. The two documented
chat-topics read RPCs and file metadata lists scoped to the selected host/workspace
may pass through; other mutations and host I/O remain blocked and counted by
public endpoint template. Diagnostic runs are never accepted timing samples.

`--live-saved-image-offline` is the targeted viewed-image regression. It opens the
bound chat, scrolls to the bound historical media, verifies its actual encoded
variant, then requires that same row and blob digest in the real snapshot store.
Only then does it disable networking for its own Electron session and reopen a
new document. A missing blob fails before offline measurement; it is never
replaced with a test-provided image. Blocked private request paths are hashed.
A matched synced pair can retain a common visible row identifier only in the
owner-only temporary input; proof contains its row/text hashes and elapsed time.

For setup outside a hardware timing slot, add `--park-before-offline` to the
saved-image run. After genuine row/blob verification the renderer freezes and
writes `receipt.json.ready.json`. Write its nonce to the indicated release path
as JSON to resume; a ten-minute bound also resumes with a distinct recorded
reason. The measured fresh document begins after the pause. Post-paint digest
verification has a separate 60-second bound and numeric stage diagnostics; its
work is excluded from the already recorded visible-content timestamp.

For a busy real app, `--isolated-snapshot-read` keeps the app and its actual
pending writes alive, stops its QA observer, and performs read-only verification
from a hidden same-origin document in the same session. Readiness uses the
native grant's exact primary key and every saved-reader eligibility predicate.
`--final-revisit` adds a real UI navigation and Back before the offline document;
hashed record/scope/runtime status is recorded around both transitions.

Private pixel comparison uses the explicitly bound raster dimensions while
retaining the image's observed intrinsic dimensions separately. This avoids
comparing a density-adjusted display size with a different-size canvas crop.
Encoded bytes must still match the intended media. `--live-untimed` retains
functional evidence and phase ordering without accepting performance samples.
The rendered public shell's source meta is retained when it is a source hash.

`--live-early-diagnostic` opens the bound real chat once without the per-frame
visibility observer. It records cloned initial response statuses and text lengths,
reader eligibility flags, same-path route events, and early iframe insertion and
removal times. It retains no response bodies or private identifiers. This mode
is diagnostic only; iframe insertion does not establish visible content paint.

Private image verification begins in the frame where clipping and hit-testing
confirm the exact row image is visible. The runner retains only numeric geometry
and hashes from that capture. Later handoff or scrolling cannot substitute a
different image. Encoded-byte decoding and normalized pixel comparison run after
the visible timestamp; the HTML image canvas hash remains a separate observation.
`--skip-initial-history` isolates Back and synced checks from an already-covered
initial historical-image jump. Failed operations remain failing cases.

For an API-backed visible image, the runner hashes a bounded clone of the actual
renderer response and joins it to the frame by the exact source URI in memory.
It does not issue a second image request. `--live-back-only` stops after the Back
case, preserving a failure or censored image result without starting another
synced-document trial.
