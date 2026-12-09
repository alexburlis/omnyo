import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import {
  findActiveCoordinatorAgentPids,
  isPidInCoordinatorTree,
  rewriteCoordinatorPlistForOmnyoApp,
} from "./migrate-macos-coordinator-tcc.mjs";

const SAMPLE_COORDINATOR_PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
\t<key>EnvironmentVariables</key>
\t<dict/>
\t<key>KeepAlive</key>
\t<true/>
\t<key>Label</key>
\t<string>app.omnyo.private-coordinator</string>
\t<key>ProcessType</key>
\t<string>Interactive</string>
\t<key>ProgramArguments</key>
\t<array>
\t\t<string>/usr/bin/caffeinate</string>
\t\t<string>-s</string>
\t\t<string>/Users/alex/.nvm/versions/node/v24.22.1/bin/node</string>
\t\t<string>/Users/alex/.omnyo/app-versions/0.46.260+private.1/node_modules/omnyo-app/dist/omnyo-app.js</string>
\t\t<string>--data-dir</string>
\t\t<string>/Users/alex/.omnyo</string>
\t</array>
\t<key>RunAtLoad</key>
\t<true/>
</dict>
</plist>
`;

test("rewriteCoordinatorPlistForOmnyoApp wraps caffeinate + node idempotently and produces valid plist XML", () => {
  const first = rewriteCoordinatorPlistForOmnyoApp({
    plistContent: SAMPLE_COORDINATOR_PLIST,
    appExecutable: "/Applications/Omnyo.app/Contents/MacOS/Omnyo",
    supervisorPath: "/Users/alex/.omnyo/bin/launchd-supervisor.mjs",
  });

  assert.equal(first.changed, true);
  assert.equal(first.label, "app.omnyo.private-coordinator");
  assert.deepEqual(first.programArguments, [
    "/Applications/Omnyo.app/Contents/MacOS/Omnyo",
    "/Users/alex/.omnyo/bin/launchd-supervisor.mjs",
    "--caffeinate-s",
    "--",
    "/Users/alex/.nvm/versions/node/v24.22.1/bin/node",
    "/Users/alex/.omnyo/app-versions/0.46.260+private.1/node_modules/omnyo-app/dist/omnyo-app.js",
    "--data-dir",
    "/Users/alex/.omnyo",
  ]);
  assert.match(
    first.content,
    /<key>ELECTRON_RUN_AS_NODE<\/key>\s*<string>1<\/string>/u,
  );
  assert.doesNotMatch(first.content, /\/usr\/bin\/caffeinate/u);

  if (process.platform === "darwin") {
    execFileSync("plutil", ["-lint", "-s", "-"], {
      input: first.content,
      encoding: "utf8",
    });
  }

  const second = rewriteCoordinatorPlistForOmnyoApp({
    plistContent: first.content,
    appExecutable: "/Applications/Omnyo.app/Contents/MacOS/Omnyo",
    supervisorPath: "/Users/alex/.omnyo/bin/launchd-supervisor.mjs",
  });

  assert.equal(second.changed, false);
  assert.equal(second.content, first.content);
});

test("rewriteCoordinatorPlistForOmnyoApp preserves existing EnvironmentVariables keys", () => {
  const withEnv = SAMPLE_COORDINATOR_PLIST.replace(
    "\t<dict/>",
    "\t<dict>\n\t\t<key>OMNYO_DATA_DIR</key>\n\t\t<string>/Users/alex/.omnyo</string>\n\t</dict>",
  );

  const rewritten = rewriteCoordinatorPlistForOmnyoApp({
    plistContent: withEnv,
    appExecutable: "/Applications/Omnyo.app/Contents/MacOS/Omnyo",
    supervisorPath: "/Users/alex/.omnyo/bin/launchd-supervisor.mjs",
  });

  assert.match(rewritten.content, /<key>OMNYO_DATA_DIR<\/key>/u);
  assert.match(rewritten.content, /<key>ELECTRON_RUN_AS_NODE<\/key>/u);
});

test("process tree helpers detect in-tree execution and active agent children", () => {
  const psOutput = [
    "  6109     1 /Users/alex/.nvm/versions/node/v24.22.1/bin/node omnyo-app.js",
    " 19514  6109 node daemon-bundle.mjs",
    " 25108 19514 agy acp --dangerously-skip-permissions",
    " 25549 25108 zsh -c node migrate.mjs",
    " 99001     1 zsh -l",
  ].join("\n");

  assert.equal(
    isPidInCoordinatorTree({
      currentPid: 25549,
      coordinatorPid: 6109,
      psOutput,
    }),
    true,
  );
  assert.equal(
    isPidInCoordinatorTree({
      currentPid: 99001,
      coordinatorPid: 6109,
      psOutput,
    }),
    false,
  );
  assert.deepEqual(
    findActiveCoordinatorAgentPids({ coordinatorPid: 6109, psOutput }).map(
      (row) => row.pid,
    ),
    [25108],
  );
});
