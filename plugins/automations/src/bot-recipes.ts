import {
  dated,
  group,
  material,
  type Assignment,
  type Claim,
  type Evidence,
  type Material,
  type RecipeWindow,
  type Source,
  type Section,
  type Citation,
} from "./recipe-evidence.js";

export const starterIds = {
  Reviewer: 116,
  "Project brief": 128,
  Triage: 138,
} as const;

export type Capability = Source | "simple-notes";

type Mode = RecipeWindow["kind"];

type Render = (data: Material) => Record<string, Claim[]>;

function recipe(
  id: number,
  title: string,
  output: string,
  window: Mode,
  required: Source[],
  optional: Source[],
  render: Render,
  destination: "Docs" | "Work" | "private" = "private",
) {
  const capabilities: Capability[] =
    destination === "Docs" ? [...required, "simple-notes"] : required;

  return {
    id,
    title,
    output,
    window,
    required: capabilities,
    optional,
    render,
    destination,
    unavailable: null,
    version: 1,
    mode: "manual",
    schedule: null,
    sourceLinks: "cited",
    forbidden: [
      "send",
      "approve",
      "edit",
      "scan",
      "delete",
      "release",
      "schedule",
      "publish",
    ],
  } as const;
}

function unavailable(id: number, title: string, source: string) {
  return {
    ...recipe(id, title, "Unavailable", "selection", [], [], () => {
      throw new Error("Source unavailable.");
    }),
    unavailable: "An account-bound " + source + " source is unavailable.",
  };
}

function reviewChanges({ get, cite }: Material) {
  const diff = get("github.diff.read");

  return {
    Findings: diff
      .filter((d) => d.finding)
      .map((d) =>
        cite(
          `${d.head} · ${d.file}:${d.line} · ${d.finding} · ${d.excerpt}`,
          d,
        ),
      ),
    "Uncovered paths": diff
      .filter((d) => !d.finding)
      .map((d) => cite(d.file, d)),
    Checks: get("github.checks.read")
      .filter((c) =>
        diff.some((d) => d.subject === c.subject && d.head === c.head),
      )
      .map((c) => cite(`${c.head} · ${c.name} #${c.attempt} · ${c.status}`, c)),
    Review: group(diff, (d) => JSON.stringify([d.subject, d.head])).flatMap(
      ([, files]) => {
        const d = files[0]!;

        const reviews = get("reviews").filter(
          (r) => r.subject === d.subject && r.head === d.head,
        );

        return [
          cite(
            `${d.head} · ${reviews.map((r) => r.status).join(", ") || "review unknown"}`,
            d,
            ...reviews,
          ),
        ];
      },
    ),
    Work: get("work")
      .filter((w) =>
        diff.some((d) => d.subject === w.subject && d.head === w.head),
      )
      .map((w) => cite(w.key + " · " + w.title, w)),
  };
}

function dependencies({ get, cite }: Material) {
  const current: Claim[] = [],
    changes: Claim[] = [];

  for (const manifest of get("manifests")) {
    const matches = (x: { name: string; subject: string }) =>
      x.name === manifest.name && x.subject === manifest.subject;

    const locks = get("locks").filter(matches);
    const updates = get("updates").filter(matches);
    current.push(
      cite(
        `${manifest.name} ${manifest.range} · locked ${locks.map((l) => l.version).join(", ") || "unknown"} · target ${updates.map((u) => u.version).join(", ") || "unknown"}`,
        manifest,
        ...locks,
        ...updates,
      ),
    );
  }

  for (const [name, items] of group(
    get("updates").filter((u) =>
      get("manifests").some(
        (m) => m.subject === u.subject && m.name === u.name,
      ),
    ),
    (u) => u.group,
  )) {
    changes.push(
      cite(
        name + " · " + items.map((u) => u.name + " " + u.version).join(", "),
        items[0]!,
        ...items.slice(1),
      ),
    );
  }

  return { "Current versions": current, "Candidate changes": changes };
}

function briefing({ get, cite }: Material) {
  const merged: Claim[] = [],
    confirmed: Claim[] = [],
    unknown: Claim[] = [];

  for (const item of get("work")) {
    const label = item.key + " · " + item.title;

    if (item.status !== "merged" || !item.head) {
      unknown.push(cite(label + " · no verified merge", item));
      continue;
    }

    merged.push(cite(label + " · " + item.head, item));

    const proofs = get("deployments").filter(
      (d) => d.subject === item.subject && d.merge === item.head,
    );

    if (!proofs.length)
      unknown.push(cite(label + " · deployment unknown", item));

    for (const d of proofs) {
      (d.proof === "unknown" ? unknown : confirmed).push(
        cite(
          `${label} · ${d.environment} · ${d.proof} · ${dated(d)} · ${d.detail}`,
          item,
          d,
        ),
      );
    }
  }

  return {
    Merged: merged,
    "Deployment confirmed": confirmed,
    Waiting: get("waits")
      .filter((w) => w.state === "open")
      .map((w) => cite(w.question + " · " + dated(w), w)),
    Unknown: unknown,
  };
}

function readiness({ get, cite }: Material) {
  const confirmed: Claim[] = [],
    missing: Claim[] = [],
    failed: Claim[] = [];

  for (const range of get("range")) {
    const matches = (x: { subject: string; head: string | null }) =>
      x.subject === range.subject && x.head === range.head;

    const merge = get("merges").find(matches);

    if (merge) confirmed.push(cite("Merged · " + merge.merge, merge, range));
    else missing.push(cite("Merge evidence · " + range.head, range));

    for (const name of range.requiredChecks) {
      const check = get("github.checks.read")
        .filter((c) => matches(c) && c.name === name)
        .sort((a, b) => b.attempt - a.attempt)[0];

      if (!check) missing.push(cite(name + " · no evidence", range));
      else
        (check.status === "passed"
          ? confirmed
          : check.status === "failed"
            ? failed
            : missing
        ).push(cite(name + " · " + check.status, range, check));
    }
  }

  return { Confirmed: confirmed, Missing: missing, Failed: failed };
}

function failures({ get, cite }: Material) {
  const failed: Claim[] = [],
    superseded: Claim[] = [],
    pending: Claim[] = [];

  for (const [, checks] of group(get("github.checks.read"), (c) =>
    JSON.stringify([c.subject, c.head, c.name]),
  )) {
    const latest = Math.max(...checks.map((c) => c.attempt));

    for (const c of checks) {
      const bucket =
        c.attempt < latest
          ? superseded
          : c.status === "failed"
            ? failed
            : c.status === "passed"
              ? null
              : pending;

      bucket?.push(
        cite(
          `${c.head} · ${c.name} #${c.attempt} · ${c.status} · ${c.detail}`,
          c,
        ),
      );
    }
  }

  return { Failures: failed, Superseded: superseded, Pending: pending };
}

const normalize = (value: string) =>
  value.toLowerCase().replace(/\s+/gu, " ").trim();

const day = 86_400_000;

function themeLabel(items: { theme: string }[]) {
  return items.map((item) => item.theme).sort()[0]!;
}

export const recipeCatalog = [
  recipe(
    116,
    "PR review",
    "Findings by file and line, check results and uncovered paths",
    "selection",
    ["github.diff.read", "github.checks.read"],
    ["reviews", "work"],
    reviewChanges,
  ),
  recipe(
    117,
    "Investigation",
    "Reproduction plan and uncertainties for a failed attempt",
    "selection",
    ["github.checks.read"],
    ["work"],
    ({ get, cite }) => ({
      "Reproduction proposal": get("github.checks.read")
        .filter((c) => c.status === "failed")
        .map((c) =>
          cite(
            `Reproduce ${c.name} #${c.attempt} at ${c.head} in isolation. Compare with “${c.detail}”. Cause and reproducibility remain unknown.`,
            c,
          ),
        ),
      "Investigate separately": get("github.checks.read")
        .filter((c) => c.status === "failed")
        .map((c) => cite("Review Investigate for " + c.name, c)),
      Work: get("work").map((w) => cite(w.key, w)),
    }),
  ),
  recipe(
    118,
    "Dependency inventory",
    "Locked versions and grouped candidate changes",
    "selection",
    ["manifests", "locks"],
    ["updates"],
    dependencies,
  ),
  recipe(
    119,
    "Unreviewed changes",
    "Outstanding reviews by head and owner",
    "selection",
    ["activity", "github.diff.read", "reviews"],
    [],
    ({ get, cite }) => ({
      Outstanding: get("activity").flatMap((a) => {
        const matches = (item: { head: string; subject: string }) =>
          item.subject === a.subject && item.head === a.head;

        const reviews = get("reviews").filter(matches);

        if (reviews.length && reviews.every((r) => r.status === "approved"))
          return [];
        const diff = get("github.diff.read").filter(matches);

        return [
          cite(
            `${a.head} · ${a.owner ?? "owner unknown"} · ${diff.map((d) => d.file).join(", ") || "diff unknown"} · ${reviews.map((r) => r.status).join(", ") || "review unknown"}`,
            a,
            ...diff,
            ...reviews,
          ),
        ];
      }),
    }),
  ),
  recipe(
    120,
    "Workspace cleanup",
    "Candidates, observed bytes and holds. Nothing removed.",
    "selection",
    ["retention"],
    [],
    ({ get, cite }) => ({
      Candidates: get("retention").map((r) =>
        cite(
          `${r.path} · ${r.bytes} bytes · ${r.owner ?? "owner unknown"} · ${r.holds.join(", ") || "no recorded holds"}`,
          r,
        ),
      ),
    }),
  ),
  recipe(
    121,
    "Security check",
    "Recorded results by scope and date. No new scan.",
    "selection",
    ["audit", "work"],
    [],
    ({ get, cite }) => ({
      Results: get("audit").flatMap((a) =>
        get("work")
          .filter((w) => w.subject === a.subject)
          .map((w) =>
            cite(
              `${w.key} · ${a.name} · ${a.status} · ${a.scope} · ${dated(a)}`,
              a,
              w,
            ),
          ),
      ),
    }),
  ),
  recipe(
    122,
    "Incident notes",
    "Dated observations and hypotheses",
    "period",
    ["sentry.issues.summary", "work"],
    [],
    ({ get, cite }) => ({
      Timeline: get("sentry.issues.summary").map((i) => {
        const work = get("work").filter((w) => w.subject === i.subject);

        return cite(
          [dated(i), i.observation, ...work.map((w) => w.key)].join(" · "),
          i,
          ...work,
        );
      }),
      Hypotheses: get("sentry.issues.summary")
        .filter((i) => i.hypothesis)
        .map((i) => cite("Hypothesis · " + i.hypothesis, i)),
    }),
  ),
  recipe(
    123,
    "On-call handoff",
    "Outstanding decisions, recent state and next owner",
    "selection",
    ["sentry.issues.summary", "work", "waits"],
    [],
    ({ get, cite }) => ({
      "Open incidents": get("sentry.issues.summary")
        .filter((i) => i.open)
        .map((i) => {
          const work = get("work").filter((w) => w.subject === i.subject);

          return cite(
            [
              dated(i),
              i.observation,
              work
                .map((w) =>
                  [w.key, w.status, w.owner ?? "owner unknown"].join(" · "),
                )
                .join(", ") || "state and owner unknown",
            ].join(" · "),
            i,
            ...work,
          );
        }),
      Decisions: get("waits")
        .filter((w) => w.state === "open")
        .map((w) => cite(w.question + " · " + w.owedBy, w)),
    }),
  ),
  recipe(
    124,
    "Replies due",
    "Requests you still owe, with dates",
    "period",
    ["questions", "waits"],
    [],
    ({ get, cite, scope }) => ({
      Due: [...get("questions"), ...get("waits")]
        .filter((w) => w.state === "open" && w.owedBy === scope.ownerId)
        .map((w) => cite(dated(w) + " · " + w.question, w)),
    }),
  ),
  recipe(
    125,
    "Standup",
    "Completed, active and blocked Work with links",
    "period",
    ["work"],
    [],
    ({ get, cite }) => {
      const items = (...states: string[]) =>
        get("work")
          .filter((w) => states.includes(w.status))
          .map((w) => cite(w.key + " · " + w.title, w));

      return {
        Completed: items("merged", "completed"),
        "In progress": items("active", "open"),
        Blocked: items("blocked"),
      };
    },
  ),
  unavailable(126, "Email digest", "mailbox"),
  unavailable(127, "Meeting preparation", "calendar"),
  recipe(
    128,
    "Project briefing",
    "Merged work, confirmed deployments, waits and unknowns",
    "period",
    ["work", "waits"],
    ["deployments"],
    briefing,
  ),
  recipe(
    129,
    "Docs upkeep",
    "Proposed edits anchored to the page and changed revision",
    "selection",
    ["page", "changes"],
    [],
    ({ get, cite }) => ({
      "Proposed edits": get("page").flatMap((p) =>
        get("changes")
          .filter((c) => c.subject === p.subject)
          .map((c) =>
            cite(
              `${p.path} @ ${p.revision} · ${p.anchor} · ${c.summary} (${c.revisionRange})`,
              p,
              c,
            ),
          ),
      ),
    }),
    "Docs",
  ),
  recipe(
    130,
    "Specification",
    "Proposed scope, open decisions and acceptance cases",
    "selection",
    ["requirements"],
    [],
    ({ get, cite }) => ({
      Scope: get("requirements").map((r) => cite(r.requirement, r)),
      "Open decisions": get("requirements")
        .filter((r) => r.decision)
        .map((r) => cite(String(r.decision), r)),
      Acceptance: get("requirements").map((r) =>
        cite(
          r.acceptance ??
            "Needs review · define an observable acceptance case.",
          r,
        ),
      ),
    }),
    "Docs",
  ),
  recipe(
    131,
    "Backlog cleanup",
    "Inactive or overlapping tasks and dependency state",
    "period",
    ["work"],
    [],
    ({ get, cite, through }) => {
      const open = get("work").filter(
        (w) => !["completed", "merged"].includes(w.status),
      );

      return {
        Candidates: open.flatMap((w) => {
          const matches = open.filter(
            (other) =>
              other.key !== w.key &&
              normalize(other.title) === normalize(w.title),
          );

          const days = Math.floor((through - w.at) / day);

          if (days < 30 && !matches.length) return [];

          return [
            cite(
              [
                w.key,
                days >= 30 ? "inactive for " + days + " days" : "",
                ...matches.map((m) => "overlaps " + m.key),
                ...w.dependencies.map((dep) => "needs " + dep),
              ]
                .filter(Boolean)
                .join(" · "),
              w,
              ...matches,
            ),
          ];
        }),
      };
    },
  ),
  recipe(
    132,
    "Release readiness",
    "Confirmed, missing and failed checks and merge evidence",
    "selection",
    ["range", "github.checks.read", "merges"],
    [],
    readiness,
  ),
  recipe(
    133,
    "Release notes",
    "Draft changes grouped by user-visible effect",
    "selection",
    ["range", "pulls"],
    [],
    ({ get, cite }) => ({
      Draft: get("range").flatMap((r) =>
        group(
          get("pulls").filter((p) => p.subject === r.subject),
          (p) => p.category,
        ).map(([category, prs]) =>
          cite(
            category +
              " · " +
              prs.map((p) => p.effect + " #" + p.number).join(", ") +
              " · " +
              r.base +
              "…" +
              r.head,
            r,
            ...prs,
          ),
        ),
      ),
    }),
    "Docs",
  ),
  recipe(
    134,
    "CI failures",
    "Independent failures, superseded attempts and pending reruns",
    "selection",
    ["github.checks.read"],
    [],
    failures,
  ),
  recipe(
    135,
    "Deployment watch",
    "Dated deployment evidence or a reason it remains unknown",
    "selection",
    ["merges", "deployments"],
    [],
    ({ get, cite }) => ({
      Deployments: get("merges").flatMap((m) => {
        const proofs = get("deployments").filter(
          (d) => d.subject === m.subject && d.merge === m.merge,
        );

        if (!proofs.length)
          return [
            cite(m.merge + " · unknown, no matching environment evidence", m),
          ];

        return proofs.map((d) =>
          cite(
            [d.environment, m.merge, d.proof, dated(d), d.detail].join(" · "),
            m,
            d,
          ),
        );
      }),
    }),
  ),
  recipe(
    136,
    "Support triage",
    "Requests, proposed priority, excerpts and a private reply draft",
    "selection",
    ["conversations", "work"],
    [],
    ({ get, cite }) => ({
      Requests: group(get("conversations"), (c) => normalize(c.theme)).map(
        ([, items]) => {
          const work = get("work").filter((w) =>
            items.some((i) => w.subject === i.subject),
          );

          return cite(
            [
              themeLabel(items),
              items.some((c) => c.blocking) ? "High" : "Normal",
              ...items.map((c) => c.excerpt),
              ...work.map((w) => w.key),
            ].join(" · "),
            items[0]!,
            ...items.slice(1),
            ...work,
          );
        },
      ),
      "Draft reply": get("conversations").map((c) =>
        cite(
          `Thanks for reporting “${c.excerpt}”. Which steps led to this?`,
          c,
        ),
      ),
    }),
  ),
  recipe(
    137,
    "Feedback digest",
    "Distinct themes, counts and linked excerpts",
    "period",
    ["conversations"],
    [],
    ({ get, cite }) => ({
      Themes: group(get("conversations"), (c) => normalize(c.theme)).map(
        ([, items]) =>
          cite(
            themeLabel(items) +
              " · " +
              new Set(items.map((i) => i.id)).size +
              " · " +
              items.map((c) => c.excerpt).join(" · "),
            items[0]!,
            ...items.slice(1),
          ),
      ),
    }),
  ),
  recipe(
    138,
    "Bug intake",
    "Work draft with reporter, symptoms and missing information",
    "selection",
    ["reports"],
    ["reproduction"],
    ({ get, cite }) => ({
      "Work draft": get("reports").map((r) => {
        const observations = get("reproduction").filter(
          (o) => o.subject === r.subject,
        );

        return cite(
          [
            r.reporter,
            r.symptom,
            ...observations.map((o) => o.observation),
            "Missing · " + (r.missing.join(", ") || "none reported"),
          ].join(" · "),
          r,
          ...observations,
        );
      }),
    }),
    "Work",
  ),
  recipe(
    139,
    "Issue triage",
    "Suggested groups, possible duplicates and next decisions",
    "selection",
    ["issues", "work"],
    [],
    ({ get, cite }) => ({
      Suggestions: get("issues").map((i) => {
        const matches = get("issues").filter(
          (x) =>
            x.number !== i.number && normalize(x.title) === normalize(i.title),
        );

        const work = get("work").filter((w) => w.subject === i.subject);

        return cite(
          [
            "#" + i.number,
            i.title,
            i.labels.join(", ") || "unlabeled",
            ...matches.map((x) => "possible duplicate #" + x.number),
            ...work.map((w) => w.key),
            matches.length ? "Review duplicates" : "Choose owner",
          ].join(" · "),
          i,
          ...matches,
          ...work,
        );
      }),
    }),
  ),
];

export function recipeFor(id: number, version: number) {
  const entry = recipeCatalog.find((r) => r.id === id && r.version === version);

  if (!entry) throw new Error("Unknown starter or version.");

  return entry;
}

export function recipePackage(id: number) {
  const entry = recipeFor(id, 1);

  if (entry.unavailable) throw new Error(entry.unavailable);

  return {
    kind: "omnyo-profile",
    schemaVersion: 1,
    packageId: "starter." + id,
    revision: entry.version,
    profile: {
      name:
        Object.entries(starterIds).find(
          ([, recipeId]) => recipeId === id,
        )?.[0] ?? entry.title,
      role:
        entry.title +
        ". " +
        entry.output.replace(/\.$/u, "") +
        ". Keep the result private.",
      capabilities: entry.required,
      skills: [],
      schedules: [],
    },
  } as const;
}

export interface Artifact {
  recipeId: number;
  version: number;
  window: RecipeWindow;
  sources: Citation[];
  sections: Section[];
  omitted: string[];
  status: "partial" | "complete" | "empty";
}

export function renderRecipe(
  id: number,
  scope: Assignment,
  window: RecipeWindow,
  rows: Evidence[],
  omitted: string[],
): Artifact {
  const entry = recipeFor(id, 1);

  const data = material(
    rows,
    scope,
    window.kind === "period" ? window.through : 0,
  );

  const sections = Object.entries(entry.render(data)).map(
    ([title, claims]) => ({ title, claims }),
  );

  const sources = rows.map(({ source, id, revision, at, link }) => ({
    source,
    id,
    revision,
    at,
    link,
  }));

  return {
    recipeId: id,
    version: entry.version,
    window,
    sources,
    sections,
    omitted,
    status: omitted.length
      ? "partial"
      : sections.some((s) => s.claims.length)
        ? "complete"
        : "empty",
  };
}
