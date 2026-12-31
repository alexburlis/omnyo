# Measuring source overlap with BB

Use this check to estimate how much of a committed Omnyo tree still looks like BB. It reads Git objects locally and prints JSON. It never checks out BB or executes code from the comparison revisions.

## Run

From a full Omnyo checkout with Git and the repository's Node version, fetch BB into a local tracking ref and check the queue. No package install is needed.

```sh
git fetch --no-tags https://github.com/get-bb/bb.git main:refs/remotes/bb/main
node scripts/build-queue.mjs --status
node scripts/build-queue.mjs --dev-wait --execution-timeout-ms 300000 --label bb-overlap -- node scripts/bb-overlap.mjs e9032e17fa f5af70c9c5 refs/remotes/bb/main
```

By default the denominator is `HEAD`, excluding uncommitted changes. Pass `--omnyo <ref>` to pin a different revision. Pass one or more BB commits as positional arguments. Use the full hashes printed in the output when comparing results across time.

- `e9032e17fa` is the [archived BB parent](https://github.com/alexburlis/omnyo/commit/3503d9fd80495f79d5bdd86a5ac2435f1fc1f87b) in Omnyo history. The current [BB #5412](https://github.com/get-bb/bb/pull/5412) has a different commit ID. A raw merge base misses the October snapshot.
- `f5af70c9c5` is the cutoff in the [December 2 backport ledger](upstream-credits.md#2-december-2026-sweep).
- The last ref measures similarity to current upstream. To measure only current overlap, supply just that ref.

## Read the result

Each file contributes one window per run of five consecutive nonblank, trimmed lines. Six such lines produce two overlapping windows. Comments count. Windows never cross files. Files shorter than the window contribute nothing.

The script matches content across moves within the same file extension and source or test group. It maps common BB names, package scopes and repository names to Omnyo spellings on both sides. Use `--literal` to skip this step. Whitespace at line edges and blank lines are still ignored. The source group includes scripts and migrations. The tests group includes test, spec, story and end-to-end paths. It counts benchmarks in `benchmark/` or `benchmarks/` directories and files named with `.bench.`. A script with only a `bench-` prefix stays in the source group. The extension and path filters exclude manifests, documentation, lockfiles, binary assets and common generated, vendor and fixture paths.

- `bySnapshotPct` follows the order of the BB arguments. The denominator for each entry is the Omnyo window count in that group.
- `matchedPct` combines all BB snapshots. For each distinct window, count the smaller of its Omnyo frequency and its highest frequency in any one BB snapshot. This caps duplicate matches, including across identical snapshots.
- `changedOrNewPct` is the remaining share. This includes rewritten BB code, formatting changes, independent development and code missing from the selected snapshots. Matching boilerplate can inflate overlap. The result estimates textual similarity and cannot establish authorship.
- `all` sums counts before dividing. A group with no windows reports null percentages.

Try `--window 3` and `--window 10` to see how much the result depends on block length. Short windows pick up more boilerplate. Longer windows are more sensitive to individual edits.

## Verify the tool

```sh
node scripts/verify-change.mjs -- scripts/bb-overlap.test.mjs
```

As a positive control, supply the same revision on both sides. All nonempty groups should report 100% overlap.
