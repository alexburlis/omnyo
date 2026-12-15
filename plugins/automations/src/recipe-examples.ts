import { recipeFor, renderRecipe } from "./bot-recipes.js";
import type { Assignment, Evidence, RecipeWindow } from "./recipe-evidence.js";

export const exampleScope: Assignment = {
  workspaceId: "example",
  ownerId: "Alex",
  projectId: "web",
  profileId: "example",
  assignmentId: "local",
  generation: 1,
  assignmentRevision: 1,
  roleRevision: 1,
  audience: "private",
};

export const exampleTime = Date.UTC(2026, 1, 16);

const observed = exampleTime - 3_600_000;

const head = "a64b";

function base(id: string, at = observed) {
  return {
    id,
    revision: "r4",
    subject: "import",
    at,
    link: "/examples/" + id,
    projectId: exampleScope.projectId,
    assignmentId: exampleScope.assignmentId,
    generation: 1,
  };
}

const work = {
  ...base("work"),
  source: "work",
  key: "WEB-8",
  title: "Handle an empty file",
  status: "merged",
  owner: "Ada",
  head,
  dependencies: [],
} satisfies Evidence;

const check = {
  ...base("check"),
  source: "github.checks.read",
  name: "parser-test",
  head,
  attempt: 1,
  status: "failed",
  detail: "Empty input",
} satisfies Evidence;

export const exampleEvidence: Evidence[] = [
  {
    ...base("parser"),
    source: "github.diff.read",
    head,
    file: "parser.ts",
    line: 18,
    finding: "Empty input returns an invalid row",
    excerpt: "return rows[0]",
  },
  {
    ...base("format"),
    source: "github.diff.read",
    head,
    file: "format.ts",
    line: 3,
    finding: null,
    excerpt: "format(rows)",
  },
  check,
  {
    ...check,
    ...base("build"),
    name: "build",
    status: "passed",
    detail: "Bundle built",
  },
  { ...check, ...base("lint"), name: "lint" },
  {
    ...check,
    ...base("rerun"),
    name: "parser-test",
    attempt: 2,
    status: "pending",
    detail: "Rerun queued",
  },
  {
    ...base("request"),
    source: "reviews",
    head,
    status: "requested",
    notification: "visible",
  },
  { ...base("activity"), source: "activity", head, owner: "Ada" },
  { ...base("manifest"), source: "manifests", name: "ledger", range: "^2" },
  { ...base("second"), source: "manifests", name: "reader", range: "^3" },
  { ...base("lock"), source: "locks", name: "ledger", version: "2.1" },
  {
    ...base("candidate"),
    source: "updates",
    name: "ledger",
    version: "2.2",
    group: "Minor",
  },
  {
    ...base("cache"),
    source: "retention",
    path: "cache-a",
    bytes: 4096,
    holds: ["active reader"],
    owner: "Ada",
  },
  {
    ...base("audit"),
    source: "audit",
    name: "Audit",
    scope: "Web",
    status: "passed",
  },
  {
    ...base("incident"),
    source: "sentry.issues.summary",
    open: true,
    observation: "Timeout during import",
    hypothesis: "Large file",
  },
  work,
  {
    ...work,
    ...base("old", Date.UTC(2026, 0, 1)),
    status: "open",
    key: "WEB-9",
    dependencies: ["WEB-8"],
  },
  { ...work, ...base("active"), status: "active", key: "WEB-10" },
  { ...work, ...base("blocked"), status: "blocked", key: "WEB-11" },
  {
    ...base("wait"),
    source: "waits",
    owedBy: "Alex",
    state: "open",
    question: "Approve rollback",
  },
  {
    ...base("question"),
    source: "questions",
    owedBy: "Alex",
    state: "open",
    question: "Confirm rollout",
  },
  {
    ...base("deployment"),
    source: "deployments",
    merge: head,
    environment: "production",
    proof: "descendant",
    detail: "Included in b1ee",
  },
  { ...base("guide"), source: "page", path: "guide.md", anchor: "Import" },
  {
    ...base("changes"),
    source: "changes",
    revisionRange: "30ac…a64b",
    summary: "Empty input now shows a warning.",
  },
  {
    ...base("request-text"),
    source: "requirements",
    origin: "excerpt",
    requirement: "Warn on an empty file",
    decision: "Choose the warning text",
    acceptance: "An empty file imports zero rows.",
  },
  {
    ...base("range"),
    source: "range",
    base: "30ac",
    head,
    requiredChecks: ["build", "lint", "preview"],
  },
  { ...base("merge"), source: "merges", head, merge: head },
  {
    ...base("pull"),
    source: "pulls",
    number: 23,
    category: "Import",
    effect: "Warn on an empty file",
  },
  {
    ...base("support"),
    source: "conversations",
    theme: "Import",
    excerpt: "I selected an empty file",
    blocking: true,
  },
  {
    ...base("feedback"),
    source: "conversations",
    theme: "import",
    excerpt: "No rows imported",
    blocking: false,
  },
  {
    ...base("report"),
    source: "reports",
    reporter: "Sam",
    symptom: "Crash on empty file",
    missing: ["browser"],
  },
  {
    ...base("test"),
    source: "reproduction",
    observation: "Observed on desktop",
  },
  {
    ...base("bug"),
    source: "issues",
    number: 26,
    title: "Import failed",
    labels: ["bug"],
  },
  {
    ...base("duplicate"),
    source: "issues",
    number: 31,
    title: "Import failed",
    labels: ["import"],
  },
];

export function tryExample(id: number) {
  const entry = recipeFor(id, 1);

  if (entry.unavailable)
    return { kind: "unavailable", reason: entry.unavailable } as const;

  const window: RecipeWindow =
    entry.window === "selection"
      ? { kind: "selection", subjects: ["import"] }
      : { kind: "period", from: Date.UTC(2025, 11, 31), through: exampleTime };

  const rows = exampleEvidence.filter(
    (row) =>
      entry.required.includes(row.source) ||
      entry.optional.includes(row.source),
  );

  return {
    kind: "example",
    artifact: renderRecipe(id, exampleScope, window, rows, []),
  } as const;
}
