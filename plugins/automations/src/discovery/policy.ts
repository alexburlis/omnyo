import { createHash } from "node:crypto";
import { z } from "zod";
import { computeNextScheduledTime } from "../schedule-helpers.js";

const id = z.string().trim().min(1).max(256);

const count = z.int().positive();

const hour = z.int().min(0).max(23);

export const sourceSchema = z.strictObject({
  id,
  assignmentId: id,
  generation: count,
  projectId: id,
  audience: id,
  audienceEpoch: z.int().nonnegative(),
  grantRevision: id,
  connectionRevision: id,
  operation: z.enum([
    "github.watch",
    "work.summary",
    "attention.status",
    "canvas.metadata",
  ]),
  filter: id,
  fields: z.array(id).min(1).max(20),
  cursor: id,
  expiresAt: count,
  maxReads: count.max(20),
  freshnessMinutes: count.max(4320),
});

export type Source = z.infer<typeof sourceSchema>;

export const weeklySchema = z.strictObject({
  account: z.strictObject({
    route: z.literal("pool"),
    accountId: z.uuid(),
    accountRevision: z.string().regex(/^[a-f0-9]{64}$/),
  }),
  model: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/),
  hostId: id.max(200),
  weekday: z.int().min(0).max(6),
  question: id,
  recheckId: id.nullable(),
  calls: z.literal(1),
});

export const discoveryCaps = {
  startsPerAssignment: 2,
  startsPerWorkspace: 6,
  activePerAssignment: 1 as const,
  activePerWorkspace: 2,
  minutes: 10,
  reads: 20,
};

export const checksOnly = {
  cron: "0 9 * * 1-5",
  quiet: { start: 18, end: 8 },
  immediate: [] as Array<"failure" | "deadline" | "blocked">,
  weekly: null,
  caps: discoveryCaps,
};

const signalSchema = z.enum([
  "failure",
  "deadline",
  "question",
  "release",
  "recurrence",
  "blocked",
]);

export const mandateSchema = z
  .strictObject({
    workspaceId: id,
    ownerId: id,
    botId: id,
    roleRevision: id,
    mode: z.enum(["specialist", "luna"]),
    lunaBinding: z.string().length(64).optional(),
    goal: id,
    success: id,
    questions: z.array(id).min(1).max(10),
    exclusions: z.array(id).max(20),
    sources: z.array(sourceSchema).min(1).max(20),
    timezone: id.refine(
      (value) =>
        !value.startsWith("+") &&
        !value.startsWith("-") &&
        (value === "UTC" || value.includes("/")),
    ),
    cron: id,
    quiet: z.strictObject({ start: hour, end: hour }).nullable(),
    immediate: z.array(z.enum(["failure", "deadline", "blocked"])).max(3),
    weekly: weeklySchema.nullable(),
    caps: z.strictObject({
      startsPerAssignment: count.max(2),
      startsPerWorkspace: count.max(6),
      activePerAssignment: z.literal(1),
      activePerWorkspace: count.max(2),
      minutes: count.max(10),
      reads: count.max(20),
    }),
  })
  .refine((m) => {
    if (new Set(m.sources.map((s) => s.id)).size !== m.sources.length)
      return false;

    if (m.quiet && m.quiet.start === m.quiet.end) return false;

    if (m.weekly && !m.questions.includes(m.weekly.question)) return false;
    const projects = new Map<string, string>();

    for (const s of m.sources) {
      const key = audienceKey(s);

      if (projects.has(s.projectId) && projects.get(s.projectId) !== key)
        return false;
      projects.set(s.projectId, key);
    }

    return m.mode === "luna" || projects.size === 1;
  }, "Check the selected projects, audiences, questions and quiet hours.");

export type Mandate = z.infer<typeof mandateSchema>;

export function digest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export function audienceKey(s: Source) {
  return digest([
    s.assignmentId,
    s.generation,
    s.projectId,
    s.audience,
    s.audienceEpoch,
  ]);
}

export type Subject = Pick<
  Mandate,
  "workspaceId" | "botId" | "ownerId" | "roleRevision"
>;

export function sourceKey(m: Subject, s: Source) {
  return digest([m.workspaceId, m.botId, m.ownerId, m.roleRevision, s]);
}

export function nextChecks(m: Mandate, now: number) {
  const dates: number[] = [];

  for (let n = 0; n < 3; n++) {
    now = computeNextScheduledTime({ now, timezone: m.timezone, cron: m.cron });
    dates.push(now);
  }

  return dates;
}

export function inQuietHours(m: Mandate, now: number) {
  if (!m.quiet) return false;

  const h = Number(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: m.timezone,
      hour: "2-digit",
      hourCycle: "h23",
    }).format(now),
  );

  const { start, end } = m.quiet;

  return start < end ? h >= start && h < end : h >= start || h < end;
}

export function weeklySlot(m: Mandate, at: number) {
  const local = new Intl.DateTimeFormat("sv-SE", {
    timeZone: m.timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(at);

  return new Date(local).getUTCDay() === m.weekly?.weekday ? local : null;
}

export const referenceSchema = z.strictObject({
  sourceId: id,
  objectId: id,
  revision: id,
  token: id,
  obligation: id,
});

export type Reference = z.infer<typeof referenceSchema>;

export const observationSchema = z.strictObject({
  ref: referenceSchema,
  signal: signalSchema,
  fact: z.string().trim().min(1).max(600),
  checkedAt: count,
  impact: z.int().min(0).max(5),
  urgency: z.int().min(0).max(5),
  quality: z.int().min(0).max(5),
  effort: z.int().min(0).max(5),
  status: z.enum(["open", "dismissed", "resolved", "unknown", "owned"]),
  ownerRunId: id.nullable(),
  dueAt: count.nullable(),
  missingRead: id.nullable(),
});

export type Observation = z.infer<typeof observationSchema>;

export function stage(o: Observation, now: number) {
  if (o.signal !== "deadline") return o.signal;

  if (!o.dueAt || o.dueAt > now + 86400000) return null;

  return o.dueAt > now ? "approaching" : "overdue";
}

export function eligible(m: Mandate, observations: Observation[], now: number) {
  return observations
    .filter((o) => {
      const s = m.sources.find((s) => s.id === o.ref.sourceId);

      return (
        s &&
        s.expiresAt > now &&
        o.checkedAt <= now &&
        now - o.checkedAt <= s.freshnessMinutes * 60000 &&
        o.status === "open" &&
        !o.ownerRunId &&
        o.impact > 0 &&
        stage(o, now) !== null
      );
    })
    .sort(
      (a, b) =>
        b.impact - a.impact ||
        b.urgency - a.urgency ||
        b.quality - a.quality ||
        a.effort - b.effort ||
        a.ref.objectId.localeCompare(b.ref.objectId),
    );
}

const idea = z.strictObject({
  references: z.array(id).min(1).max(20),
  observed: id,
  inference: id,
  uncertainty: id,
  benefit: id,
  nextCheck: id,
});

const answer = z.strictObject({
  hypothesis: idea.nullable(),
  proposals: z.array(idea).max(3),
});

export type DiscoveryAnswer = z.infer<typeof answer>;

export function parseAnswer(output: unknown, evidence: Observation[]) {
  const result = answer.safeParse(output);

  if (!result.success) return null;
  const known = new Set(evidence.map((o) => o.ref.token));
  const { hypothesis, proposals } = result.data;

  if (
    [hypothesis, ...proposals].some((item) =>
      item?.references.some((ref) => !known.has(ref)),
    )
  )
    return null;

  return result.data;
}
