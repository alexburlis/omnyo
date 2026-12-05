import type { AccessSet, CanvasAccessResult } from "../access-contract";

export type RosterPerson = NonNullable<CanvasAccessResult["roster"]>[number];

export type Person = CanvasAccessResult["people"][number];

type AudienceState = Pick<CanvasAccessResult, "visibility" | "peopleCount">;

export type DiffKind = "widen-team" | "widen-people" | "to-private" | "remove-only" | "mixed";

export interface AudienceDescription {
  label: string;
  ariaLabel: string;
  icon: "Lock" | "Users";
}

export interface AudienceDiff {
  gained: Person[];
  lost: Person[];
  promoted: Person[];
  demoted: Person[];
  kind: DiffKind;
  changed: boolean;
  before: AudienceState;
  after: AudienceState;
  personOrder: string[];
}

export interface SheetCopy {
  title: string;
  transition: string;
  body: Array<{ names: string; after: string }>;
  people: Array<{
    userId: string;
    displayName: string;
    avatarUrl: string | null;
    level: "view" | "edit" | null;
    label: string;
  }>;
  agentLine: string;
  confirmLabel: string;
}

export function teamPhrase(name: string | null): string {
  return name === null || name === "Team" ? "the team" : name;
}

export function joinNames(names: readonly string[]): string {
  if (names.length < 2) return names[0] ?? "";

  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

export function describeAudience(
  access: AudienceState,
  teamName: string | null,
): AudienceDescription {
  switch (access.visibility) {
    case "private":
      return { label: "Only you", ariaLabel: "Audience: only you", icon: "Lock" };
    case "team": {
      const team = teamPhrase(teamName);
      const label = team === "the team" ? "Everyone on the team" : `Everyone in ${team}`;

      return {
        label,
        ariaLabel: `Audience: ${label.replace(/^Everyone/u, "everyone")}`,
        icon: "Users",
      };
    }

    case "people":
      return {
        label: `${access.peopleCount} people`,
        ariaLabel: `Audience: ${access.peopleCount} people`,
        icon: "Users",
      };
  }
}

export function diffAudience(
  before: CanvasAccessResult,
  after: AccessSet,
  roster: readonly RosterPerson[],
): AudienceDiff {
  const teamLevel = after.teamLevel ?? before.teamLevel;
  const members = after.visibility === "people" ? (after.members ?? []) : [];

  if (after.visibility === "people" && members.length === 0)
    throw new Error("Choose at least one person.");
  const nextMembers = new Map<string, "view" | "edit">();

  for (const member of members) {
    if (member.userId === before.ownerUserId) throw new Error("The owner already has access.");

    if (nextMembers.has(member.userId)) throw new Error("Each person can be listed once.");

    if (!roster.some((person) => person.userId === member.userId))
      throw new Error("That person isn't on your team.");
    nextMembers.set(member.userId, member.level);
  }

  const oldMembers = new Map(before.people.map((person) => [person.userId, person.level]));
  const previous = new Map<string, Person>();
  const next = new Map<string, Person>();
  const gained: Person[] = [];
  const lost: Person[] = [];
  const promoted: Person[] = [];
  const demoted: Person[] = [];

  for (const person of roster) {
    if (person.userId === before.ownerUserId) continue;

    const oldLevel =
      before.visibility === "team"
        ? before.teamLevel
        : before.visibility === "people"
          ? oldMembers.get(person.userId)
          : undefined;

    const newLevel =
      after.visibility === "team"
        ? teamLevel
        : after.visibility === "people"
          ? nextMembers.get(person.userId)
          : undefined;

    const { role: _role, ...identity } = person;

    if (oldLevel) previous.set(person.userId, { ...identity, level: oldLevel });

    if (newLevel) next.set(person.userId, { ...identity, level: newLevel });

    if (!oldLevel && newLevel) gained.push({ ...identity, level: newLevel });
    else if (oldLevel && !newLevel) lost.push({ ...identity, level: oldLevel });
    else if (oldLevel === "view" && newLevel === "edit")
      promoted.push({ ...identity, level: newLevel });
    else if (oldLevel === "edit" && newLevel === "view")
      demoted.push({ ...identity, level: newLevel });
  }

  const changed =
    before.visibility !== after.visibility ||
    before.teamLevel !== teamLevel ||
    gained.length + lost.length + promoted.length + demoted.length > 0;

  const widening = gained.length > 0 || promoted.length > 0;
  const restriction = lost.length > 0 || demoted.length > 0;
  let kind: DiffKind = "mixed";

  if (changed && after.visibility === "private") kind = "to-private";
  else if (widening && restriction) kind = "mixed";
  else if (lost.length > 0 && !widening && demoted.length === 0) kind = "remove-only";
  else if (
    after.visibility === "team" &&
    !restriction &&
    (before.visibility !== "team" ||
      widening ||
      (before.teamLevel === "view" && teamLevel === "edit"))
  )
    kind = "widen-team";
  else if (after.visibility === "people" && gained.length > 0 && !restriction)
    kind = "widen-people";

  return {
    gained,
    lost,
    promoted,
    demoted,
    kind,
    changed,
    before: { visibility: before.visibility, peopleCount: previous.size + 1 },
    after: { visibility: after.visibility, peopleCount: next.size + 1 },
    personOrder: roster.map((person) => person.userId),
  };
}

export function sheetCopy(
  diff: AudienceDiff,
  names: { canvasName: string; teamName: string | null },
): SheetCopy {
  const { canvasName, teamName } = names;
  const team = teamPhrase(teamName);

  const sharing =
    diff.gained.length === 1
      ? joinNames(diff.gained.map((person) => person.displayName))
      : `${diff.gained.length} people`;

  const title =
    diff.kind === "widen-team"
      ? `Share with ${team}?`
      : diff.kind === "widen-people"
        ? `Share with ${sharing}?`
        : diff.kind === "to-private"
          ? `Make “${canvasName}” private?`
          : `Change who can open “${canvasName}”?`;

  const body: SheetCopy["body"] = [];

  const sentence = (people: readonly Person[], after: string) => {
    if (people.length > 0)
      body.push({ names: joinNames(people.map((person) => person.displayName)), after });
  };

  sentence(
    diff.gained.filter((person) => person.level === "edit"),
    ` will be able to see and edit “${canvasName}”.`,
  );
  sentence(
    diff.gained.filter((person) => person.level === "view"),
    ` will be able to see “${canvasName}”.`,
  );
  sentence(diff.promoted, ` will be able to edit “${canvasName}”.`);
  sentence(diff.demoted, ` will only be able to see “${canvasName}”.`);
  sentence(diff.lost, ` will no longer be able to open “${canvasName}”.`);

  const rows = [
    ...[...diff.gained, ...diff.promoted, ...diff.demoted].map((person) => ({
      ...person,
      label: `${person.displayName} can ${person.level}`,
    })),
    ...diff.lost.map((person) => ({
      ...person,
      level: null,
      label: `${person.displayName} loses access`,
    })),
  ];

  const positions = new Map(diff.personOrder.map((id, index) => [id, index]));
  rows.sort((a, b) => (positions.get(a.userId) ?? 0) - (positions.get(b.userId) ?? 0));

  return {
    title,
    transition: `${describeAudience(diff.before, teamName).label} → ${describeAudience(diff.after, teamName).label}`,
    body,
    people: rows.map(({ userId, displayName, avatarUrl, level, label }) => ({
      userId,
      displayName,
      avatarUrl,
      level,
      label,
    })),
    agentLine: "People you add can also use it from their own agents, with the same access.",
    confirmLabel:
      diff.kind === "widen-team"
        ? `Share with ${team}`
        : diff.kind === "widen-people"
          ? "Share"
          : diff.kind === "to-private"
            ? "Make private"
            : diff.kind === "remove-only"
              ? "Remove access"
              : "Save changes",
  };
}
