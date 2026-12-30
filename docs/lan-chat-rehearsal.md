# LAN attachment rehearsal

Run only with the device owner's approval. This opt-in test uses an isolated SQLite coordinator, production LAN file handlers and staging code, and a stub provider. It does not update a running app, move a real chat, change Wi-Fi or sleep a Mac.

## Before running

Use an enrolled, execution-enabled Mac as coordinator and first chat host. Run in a native chat on that Mac from a separate worktree with the server test dependencies installed and built. Verify the current machine IDs, Node binaries, free space and managed scratch ownership on each Mac. Check for an existing run and its results before starting another. Use only the development build queue.

| Mode             | Sender and destination                                          | File    | Minimum available space                               |
| ---------------- | --------------------------------------------------------------- | ------- | ----------------------------------------------------- |
| `smoke`          | Child processes on loopback                                     | 320 MiB | 12 GiB plus five copies                               |
| `terminal-smoke` | Two standalone terminals using the coordinator's own private IP | 320 MiB | 12 GiB plus five copies                               |
| `physical`       | Two other Macs on the same LAN                                  | 10 GiB  | 22 GiB sender, 32 GiB coordinator, 32 GiB destination |

These are lower bounds. Budget additional space for filesystem overhead, the build, the database and logs. Check each scratch budget separately. Keep at least 12 GiB free on each volume. Keep the peers awake. No checkout or app upgrade is needed on either peer. The coordinator must have the verified CLI available in the invoking chat.

On macOS the physical sender checks all 10 GiB plus the 12 GiB reserve against the macOS capacity available for user-requested work, just as Managed Scratch does. It writes one random marker per 8 MiB of a sparse file and checks immediate free space before each 64 MiB of logical growth. Even a volume without sparse support must retain the reserve. Hashing and upload read the full logical file. The coordinator and destination still require immediately free space for both copies.

## Prepare and launch

Set `OMNYO_LAN_SCRATCH` to an absolute, allocated verification directory on the coordinator. Set `OMNYO_LAN_REHEARSAL` to the chosen mode. Use Node 22 or newer and the repository's pinned pnpm. From the worktree root, run the formatting, lint, diff and package checks and inspect the queue before submitting each job.

```sh
export TMPDIR="$OMNYO_LAN_SCRATCH"
export OMNYO_LAN_BUNDLE="$OMNYO_LAN_SCRATCH/rehearsal-peer.mjs"
export OMNYO_LAN_CLI_PROFILE="${OMNYO_DATA_DIR-}"
node scripts/build-queue.mjs --status
node scripts/build-queue.mjs --label lan-peer --build --dev-wait --execution-timeout-ms 120000 -- \
  node_modules/.bin/esbuild scripts/lan-chat-rehearsal-peer.mjs --platform=node --conditions=source --bundle --format=esm --outfile="$OMNYO_LAN_BUNDLE"
shasum -a 256 "$OMNYO_LAN_BUNDLE"
```

For `physical`, stage only the resulting bundle under each peer's approved managed scratch directory. Check its digest. Set `OMNYO_LAN_SENDER` and `OMNYO_LAN_TARGET` to independent JSON objects with the verified `machine` host ID and absolute `node`, `bundle` and `scratch` paths on the respective Mac. For `terminal-smoke`, use the same local machine and paths for both roles. Plain `smoke` needs neither variable. The terminal client checks host and bundle identity before supplying isolated test grants through echo-disabled stdin. Never put grants in arguments or logs.

```sh
node scripts/build-queue.mjs --status
node scripts/build-queue.mjs --label lan-chat-rehearsal --dev-wait --execution-timeout-ms 5700000 -- \
  pnpm --filter @omnyo/server exec vitest run --maxWorkers=1 --no-color --reporter=default --silent=false test/threads/lan-chat-rehearsal.test.ts
```

For long jobs use the repository's queue-yield wrapper and follow its single completion signal.

## Read the result

Require a passing test **and** successful queue exit. Save the `LAN_REHEARSAL` record. Physical runs require three distinct machines. Neither smoke mode demonstrates traffic between Macs.

- A deliberately truncated PUT ends 4 MiB beyond the halfway checkpoint. HEAD and the second PUT must resume at halfway. The source, durable original and all three GETs must agree by SHA-256.
- The donor process exits before the move. An unavailable LAN must leave placement unchanged. The successful move must stay idle with no free slots. Reopen the database and listener, refuse a stale send, preserve a locally edited copy and rehydrate a clean sibling. Releasing capacity must start the queued stub once.
- Compare counted payload bytes and observed HTTP methods with the authenticated listener. The isolated peers fail on unexpected HTTP destinations or Fetch requests. The control terminal carries only commands and receipts. These checks cover the rehearsal processes only. They do not measure other apps or the live relay.
- File bytes on disk are sampled from allocated blocks, excluding the build and database. RSS includes the coordinator test harness. Times include processing and verification. Do not treat them as link throughput.
- Require explicit cleanup receipts and zero exit codes. On failure inspect the named terminals and scratch contents before retrying. Retain the report before releasing allocations.
