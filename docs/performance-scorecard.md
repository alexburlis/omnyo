# Omnyo performance checks

Run the browser checks from a clean linked checkout on macOS with frozen dependencies, the repository's Playwright module and Google Chrome installed. Use a fresh output name for each run. Run each command under the build queue.

## Check 100 common actions

```sh
pnpm run queue:status
node scripts/build-queue.mjs --label actions-prepare -- timeout 600 node --import tsx scripts/performance.mjs prepare
pnpm run queue:status
node scripts/build-queue.mjs --label actions-check -- timeout 1800 env CI=1 node --import tsx scripts/performance.mjs run \
  --playwright "$PWD/node_modules/.pnpm/playwright@1.64.0/node_modules/playwright/index.mjs" \
  --diagnostic user-actions --samples 5 --output "$PWD/.turbo/actions-01.json"
```

The example runs five rounds. Check the installed Playwright version if the lockfile changes. Preparation binds the source, suite and compiled app to the run. Prepare again after a source, suite or build change. If any of these change during a run, the command exits nonzero and records an error in the result. Discard that run even if every action met its budget.

The [action scripts](../scripts/performance-actions/) define 25 navigation, 30 chat and composer, 25 settings, 15 Plugins and five message lifecycle actions. This selection covers recurring workflows. It has no production frequency ranking.

The fixture uses 1,000 sidebar threads, 40 indexed turns, 525 commands, a local catalog and a synthetic host. Browser requests stay on the loopback origin. Each round sends only to its own seeded idle chat and verifies both dispatch and stop at the host. The fixture measures local interface and server work. Live model, relay and remote file-transfer latency are outside its scope.

Each row starts at browser input. `readyMs` ends at the first successful outcome check. `ms` includes the following animation frame and requires the outcome to remain true when rechecked. This includes browser scheduling and polling overhead. A frame callback cannot confirm physical display scanout. `inputDelayMs` measures the time from the browser input timestamp until the page receives it. `wallMs` also includes automation and control readiness. When present, `hostDispatchWallMs` uses that same wall clock and ends when the synthetic host receives the submission. Keep the display state and load comparable across runs.

Opening a chat requires the target route, the exact answer above the sticky footer and the composer in the same active chat. The check runs again in the confirmation frame. It checks clipping and opacity and samples the center and corners for obstructions. These checks cannot detect every overlay.

The command fails if **any** `ms` value reaches 300, coverage is incomplete or a check fails. Inspect `errors`, `failed` and individual `rows` in the JSON file even after a nonzero exit. The `background` section counts recognized unavailable Glance and Omnyo Account fixture RPCs. These services receive no latency credit.

The full catalog check pins the ordered button labels for 58 cards on 15 shelves. After an intentional catalog change, verify the displayed names and order against the updated fixture before updating the SHA-256 of their JSON array in `plugins.mjs`.

## Compare full scorecards

Omit `--diagnostic` to run the full performance suite. Use `report --candidate <file>` to read a full scorecard or `compare --baseline <file> --candidate <file>` to compare compatible runs with the same suite. The three diagnostics (`user-actions`, `browser-actions` and `history-navigation`) cannot serve as baselines.
