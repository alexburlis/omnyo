# LAN attachment rehearsal

Run only with the device owner's approval. This opt-in test uses an isolated SQLite coordinator, production LAN file handlers and staging code, and a stub provider. It does not update a running app, move a real chat, change Wi-Fi or sleep a Mac.

## Before running

Use an enrolled, execution-enabled Mac as coordinator and first chat host. Run in a native chat on that Mac from a separate worktree with the server test dependencies installed and built. Verify the current machine IDs, Node binaries, free space and managed scratch ownership on each Mac. Check for an existing run and its results before starting another. Use only the development build queue.

| Mode           | Sender and destination                                      | File    | Minimum available space                               |
| -------------- | ----------------------------------------------------------- | ------- | ----------------------------------------------------- |
| `smoke`        | Child processes on loopback                                 | 320 MiB | 12 GiB plus five copies                               |
| `native-smoke` | Two local test processes using the coordinator’s private IP | 320 MiB | 12 GiB plus five copies                               |
| `physical`     | Two other Macs on the same LAN                              | 10 GiB  | 22 GiB sender, 32 GiB coordinator, 32 GiB destination |

These are lower bounds. Budget additional space for filesystem overhead, the build, the database and logs. Check each scratch budget separately. Keep at least 12 GiB free on each volume. Keep the peers awake. No checkout or app upgrade is needed on either peer. Run each participant locally on its own Mac. The test needs no cross-machine terminal input.

On macOS the physical sender checks all 10 GiB plus the 12 GiB reserve against the macOS capacity available for user-requested work, just as Managed Scratch does. It writes one random marker per 8 MiB of a sparse file and checks immediate free space before each 64 MiB of logical growth. Even a volume without sparse support must retain the reserve. Hashing and upload read the full logical file. The coordinator and destination still require immediately free space for both copies.

## Prepare and launch

Set `OMNYO_LAN_SCRATCH` to an absolute, allocated verification directory on the coordinator. Set `OMNYO_LAN_REHEARSAL` to the chosen mode. Use Node 22 or newer and the repository's pinned pnpm. From the worktree root, run the formatting, lint, diff and package checks and inspect the queue before submitting each job.

```sh
export TMPDIR="$OMNYO_LAN_SCRATCH"
export OMNYO_LAN_BUNDLE="$OMNYO_LAN_SCRATCH/rehearsal-peer.mjs"
node scripts/build-queue.mjs --status
node scripts/build-queue.mjs --label lan-peer --build --dev-wait --execution-timeout-ms 120000 -- \
  node_modules/.bin/esbuild scripts/lan-chat-rehearsal-peer.mjs --platform=node --conditions=source --bundle --format=esm --outfile="$OMNYO_LAN_BUNDLE"
shasum -a 256 "$OMNYO_LAN_BUNDLE"
```

For `physical` only, have each Mac's owner verify the same standalone bundle digest and the correct local scratch folder. In the two native workspaces, set `PEER` to the verified bundle path, `FOLDER` to the approved managed folder and `ROLE` to `sender` or `target`. Pair locally in each workspace.

```sh
node "$PEER" "$FOLDER" "$ROLE" pair
```

Pairing creates a single-use certificate and private key under that folder. Share only the public SHA-256 fingerprint on the `LAN_PUBLIC_PIN` line. Set `OMNYO_LAN_SENDER_PIN` and `OMNYO_LAN_TARGET_PIN` on the coordinator from the respective Macs. Set `OMNYO_LAN_ADDRESS` if multiple private interfaces are available. The two smoke modes pair automatically.

Start the coordinator with the selected mode. Run all repository commands through the queue.

```sh
node scripts/build-queue.mjs --status
node scripts/build-queue.mjs --label lan-chat-rehearsal --dev-wait --execution-timeout-ms 5700000 -- \
  pnpm --filter @omnyo/server exec vitest run --maxWorkers=1 --no-color --reporter=default --silent=false test/threads/lan-chat-rehearsal.test.ts
```

For long jobs use the repository's queue-yield wrapper and follow its single completion signal. In physical mode, relay only the public `LAN_WAITING` tuple from this job (also in `lan-control-*/pairing.json`) to each native peer. Both peers have 15 minutes to join. Set `HOST`, `PORT` and `PIN` to the announced address, port and coordinator fingerprint on each peer and start each role locally.

```sh
node "$PEER" "$FOLDER" "$ROLE" physical "$HOST" "$PORT" "$PIN"
```

Both sides verify exact certificate fingerprints before exchanging test metadata. Both peers initiate outbound connections to one LAN interface. The metadata channel only accepts the fixed test sequence and is closed to new participants after pairing. File bodies travel through the production LAN transport. Never share private keys or file grants. On an interrupted pairing, inspect the existing job and clean up only its own unused identity before a new pairing.

## Read the result

Require a passing test **and** successful queue exit. Save the `LAN_REHEARSAL` record. Physical runs require three distinct machines. Neither smoke mode demonstrates traffic between Macs.

- A deliberately truncated PUT ends 4 MiB beyond the halfway checkpoint. HEAD and the second PUT must resume at halfway. The source, durable original and all three GETs must agree by SHA-256.
- The donor process exits before the move. An unavailable LAN must leave placement unchanged. The successful move must stay idle with no free slots. Reopen the database and listener, refuse a stale send, preserve a locally edited copy and rehydrate a clean sibling. Releasing capacity must start the queued stub once.
- Compare counted payload bytes and observed HTTP methods with the authenticated listener. The isolated peers fail on unexpected HTTP destinations or Fetch requests. The pinned metadata session carries only bounded test metadata and receipts. These checks cover the rehearsal processes only. They do not measure other apps or the live relay.
- File bytes on disk are sampled from allocated blocks, excluding the build and database. RSS includes the coordinator test harness. Times include processing and verification. Do not treat them as link throughput.
- Require explicit cleanup receipts and zero exit codes. On failure inspect the three native processes and scratch contents before retrying. Retain the report before releasing allocations.
