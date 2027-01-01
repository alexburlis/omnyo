export const HOST_DAEMON_CHILD_BUNDLE_ENTRIES = Object.freeze([
  Object.freeze({
    file: "omnyo-provider-bridge-worker.mjs",
    label: "provider bridge worker",
  }),
  Object.freeze({
    file: "omnyo-plugin-host-worker.mjs",
    label: "plugin host worker",
  }),
  Object.freeze({
    file: "omnyo-file-search-worker.mjs",
    label: "file search worker",
  }),
  Object.freeze({
    file: "omnyo-preview-analysis-worker.mjs",
    label: "preview analysis worker",
  }),
  Object.freeze({
    file: "omnyo-process-launcher-worker.mjs",
    label: "process launcher worker",
  }),
  Object.freeze({
    file: "omnyo-workspace-observer-child.mjs",
    label: "workspace observer child",
  }),
  Object.freeze({
    file: "omnyo-workspace-read-child.mjs",
    label: "workspace read child",
  }),
  Object.freeze({
    file: "omnyo-machine-monitor-child.mjs",
    label: "machine monitor child",
  }),
]);

export const HOST_DAEMON_CHILD_BUNDLE_FILES = Object.freeze(
  HOST_DAEMON_CHILD_BUNDLE_ENTRIES.map((entry) => entry.file),
);

export const HOST_DAEMON_RUNTIME_FILES = Object.freeze([
  ...HOST_DAEMON_CHILD_BUNDLE_FILES,
  "daemon-bundle.mjs",
]);

export const HOST_DAEMON_CLI_FILES = Object.freeze(["omnyo", "omnyo.cmd"]);

export const HOST_DAEMON_ARTIFACT_FILES = Object.freeze([
  ...HOST_DAEMON_CLI_FILES,
  ...HOST_DAEMON_RUNTIME_FILES,
]);

export const HOST_DAEMON_PACKAGE_FILES = Object.freeze([
  "host-daemon/dist/omnyo",
  "host-daemon/dist/omnyo.cmd",
  "host-daemon/dist/omnyo-chunks",
  ...HOST_DAEMON_RUNTIME_FILES.map((file) => `host-daemon/dist/${file}`),
]);
