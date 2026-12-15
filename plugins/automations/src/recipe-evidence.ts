import type { Assignment, Evidence, Fact, Source } from "./recipe-source.js";

export type {
  Assignment,
  Evidence,
  Source,
  RecipeWindow,
} from "./recipe-source.js";

export const sourceLabels = {
  "github.diff.read": "Selected diff and head",
  "github.checks.read": "Check attempts on the selected head",
  reviews: "Review evidence",
  activity: "Agent activity",
  manifests: "Host manifests",
  locks: "Lockfiles",
  updates: "Approved updates",
  retention: "Storage candidates and ownership",
  audit: "Existing check results",
  "sentry.issues.summary": "Sentry observations",
  work: "Linked Work",
  waits: "Native waits",
  questions: "Open questions",
  deployments: "Environment deployment proofs",
  page: "Docs page revision",
  changes: "Changed source",
  requirements: "Reviewed chat excerpts or Work requirements",
  range: "Revision range and required checks",
  merges: "Merge evidence",
  pulls: "Linked pull requests",
  conversations: "Selected conversations",
  reports: "Selected report",
  reproduction: "Reproduction evidence",
  issues: "GitHub issues and labels",
} satisfies Record<Source, string>;

export type Citation = Pick<
  Evidence,
  "source" | "id" | "revision" | "at" | "link"
>;

export type Claim = { text: string; citations: number[] };

export type Section = { title: string; claims: Claim[] };

export function material(rows: Evidence[], scope: Assignment, through: number) {
  function get<S extends Source>(source: S) {
    return rows.filter((item): item is Fact<S> => item.source === source);
  }

  function cite(text: string, first: Evidence, ...rest: Evidence[]): Claim {
    const citations = [
      ...new Set([first, ...rest].map((item) => rows.indexOf(item))),
    ];

    if (citations.includes(-1))
      throw new Error("Review the unsupported claim.");

    return { text, citations };
  }

  return { get, cite, scope, through };
}

export type Material = ReturnType<typeof material>;

export function group<T>(rows: T[], key: (item: T) => string) {
  const groups = new Map<string, T[]>();

  for (const row of rows) {
    const value = key(row);
    const group = groups.get(value);

    if (group) group.push(row);
    else groups.set(value, [row]);
  }

  return [...groups.entries()];
}

export function dated(item: Evidence) {
  return new Date(item.at).toISOString();
}
