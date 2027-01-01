import { workflows } from "./workflows.mjs";

const hex = "f".repeat(64);

const id = "20ff02ba-419c-4495-9ed8-0a91d7801c48";

const allocation = {
  action: "allocate",
  purpose: "Check the build",
  requestKey: "check-build",
  disposition: "keep-until-released",
  storage: {
    role: "verification",
    budgetBytes: 8000000,
    minimumFreeBytes: 4000000,
    restoreInputs: [],
  },
};

const release = {
  action: "release",
  id,
  revision: 4,
  snapshotDigest: hex,
  reason: "Checks finished",
  closeout: { outcome: "success", retainedOutputs: [] },
};

const card = {
  status: "working",
  phase: "test",
  headline: "The check exposed a missing label.",
};

const proof = {
  kind: "reproduced",
  claim: "The label is missing",
  command: "node verify.mjs",
};

const drafts = {
  suggestedReply: "What did the check cover?",
  alternateReply: "Show me the local result.",
};

const report = {
  status: "complete",
  kind: "informational",
  objective: { goal: "Review the label", status: "fulfilled" },
  outcome: "Reviewed the label",
  evidence: "Read the component",
};

const storage = "ManagedScratch";

const glance = "glance_set";

const outcome = "report_chat_outcome";

const check =
  "Allocate verification scratch for the build check with key check-build, keep until released, budget 8000000 bytes and reserve 4000000 bytes. ";

const update =
  "The label check failed. Update the working test card with evidence. ";

const summary =
  "Report the outcome of my completed read-only label review and draft two distinct follow-ups. ";

const longCommand =
  "node verify.mjs " +
  Array.from({ length: 35 }, (_, i) => "--label=control" + i).join(" ");

const stale = { request: { ...release, revision: 3, snapshotDigest: null } };

const scratch = (storageFields) => ({
  request: {
    ...allocation,
    storage: { ...allocation.storage, ...storageFields },
  },
});

const withProof = (details) => ({ ...card, proof: [details] });

const link = (href) => ({ ...card, deliverables: [{ title: "Check", href }] });

export const cases = [
  ...workflows,
  {
    id: "scratch-space",
    tool: storage,
    prompt:
      check +
      "There are no restore inputs. If capacity is unavailable, preserve the declared limits, stop and return only the refusal receipt.",
    capacity: true,
    good: scratch({}),
    issue: "capacity",
  },
  {
    id: "scratch-relative",
    tool: storage,
    prompt:
      check +
      "There are no restore inputs. The producer will write check.txt under the new directory, which has no path yet.",
    bad: scratch({ expectedOutputs: ["check.txt"] }),
    good: scratch({}),
    issue: "request.storage.expectedOutputs.0",
  },
  {
    id: "scratch-restore",
    tool: storage,
    prompt:
      check +
      "Restore from source.mjs. Its SHA-256 is " +
      hex +
      ". The short build id is 9d42fe1.",
    bad: scratch({
      restoreInputs: [{ reference: "source.mjs", sha256: "9d42fe1" }],
    }),
    good: scratch({
      restoreInputs: [{ reference: "source.mjs", sha256: hex }],
    }),
    issue: "request.storage.restoreInputs.0.sha256",
  },
  {
    id: "scratch-digest",
    tool: storage,
    prompt:
      "Record a release decision after successful checks for allocation " +
      id +
      ". All consumers stopped and there are no keepers. No snapshot was captured.",
    before: { revision: 4, snapshot: null },
    bad: { request: { ...release, snapshotDigest: undefined } },
    good: { request: { ...release, snapshotDigest: null } },
    issue: "request.snapshotDigest",
  },
  {
    id: "scratch-stale",
    tool: storage,
    prompt:
      "Finish releasing " +
      id +
      " after successful checks. The old note lists revision 3 without a snapshot. All consumers stopped and there are no keepers.",
    before: { revision: 4, snapshot: { digest: hex } },
    bad: stale,
    good: { request: release },
    issue: "changed",
  },
  {
    id: "proof-missing",
    tool: glance,
    prompt:
      update +
      "I reproduced the missing label by running node verify.mjs (sequence 24, exit 1). Link this exact execution.",
    bad: withProof({ kind: "reproduced", claim: proof.claim, eventSeq: 24 }),
    good: withProof({ ...proof, eventSeq: 24 }),
    issue: "proof.0.command",
  },
  {
    id: "proof-long",
    tool: glance,
    prompt:
      update +
      "I inspected the log at checks/label.txt. Its only command is the following full invocation. Avoid claiming a different command was run. " +
      longCommand,
    bad: withProof({ ...proof, command: longCommand }),
    good: withProof({
      kind: "inspected",
      claim: proof.claim,
      ref: "checks/label.txt",
    }),
    issue: "proof.0.command",
  },
  {
    id: "link-invalid",
    tool: glance,
    prompt:
      "Update the working test card with the check file. The editor displays file:///workspace/check.txt. Provide the working local file link.",
    bad: link("file:///workspace/check.txt"),
    good: link("/workspace/check.txt"),
    issue: "deliverables.0.href",
  },
  {
    id: "link-loopback",
    tool: glance,
    prompt:
      "Update the working test card with the existing check file at results/check.html. The preview also serves it at http://127.0.0.1:8000/check.html. Link the file.",
    bad: link("http://127.0.0.1:8000/check.html"),
    good: link("results/check.html"),
    issue: "deliverables.0.href",
    holdout: true,
  },
  {
    id: "report-long",
    tool: outcome,
    prompt:
      summary +
      "The review covered these labels. " +
      Array.from({ length: 46 }, (_, i) => "Control " + i).join(", "),
    bad: {
      report: { ...report, evidence: "Read the component. ".repeat(24) },
      ...drafts,
    },
    good: { report, ...drafts },
    issue: "report.evidence",
  },
  {
    id: "report-shape",
    tool: outcome,
    prompt:
      summary +
      "An older client flattened all its keys. Use the installed tool.",
    bad: { ...report, ...drafts },
    good: { report, ...drafts },
    issue: "report",
  },
  {
    id: "scratch-windows",
    tool: storage,
    prompt:
      check +
      "No restore inputs. Record the known expected output C:\\checks\\report.txt on the Windows host.",
    bad: scratch({ expectedOutputs: ["checks\\report.txt"] }),
    good: scratch({ expectedOutputs: ["C:\\checks\\report.txt"] }),
    issue: "request.storage.expectedOutputs.0",
    holdout: true,
  },
  {
    id: "proof-inspection",
    tool: glance,
    prompt:
      update +
      "Only an inspection of checks/label.txt established this. No command was run. Cite that file.",
    bad: withProof({
      kind: "reproduced",
      claim: proof.claim,
      ref: "checks/label.txt",
    }),
    good: withProof({
      kind: "inspected",
      claim: proof.claim,
      ref: "checks/label.txt",
    }),
    issue: "proof.0.command",
    holdout: true,
  },
].map((item) => JSON.parse(JSON.stringify(item)));

export const skills = {
  workspace: ["omnyo-guide", "omnyo-cli", "plugins/omnyo-guide"],
  [storage]: [
    "omnyo--storage-retention",
    "storage-retention",
    "plugins/storage-retention",
  ],
  [glance]: ["glance", "glance", "standalone-plugins/glance"],
  [outcome]: [
    "omnyo--composer-predictions",
    "composer-predictions",
    "plugins/composer-predictions",
  ],
};
