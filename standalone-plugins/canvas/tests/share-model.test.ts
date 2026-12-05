import { describe, expect, it } from "vitest";
import type { AccessSet, CanvasAccessResult } from "../access-contract";
import {
  describeAudience,
  diffAudience,
  joinNames,
  sheetCopy,
  teamPhrase,
  type RosterPerson,
} from "../components/share-model";
import { team } from "./caller";

const roster: RosterPerson[] = team;

const canvasName = "Rail spaces wireframes";

const teamName = "Northwind Studio";

function before(overrides: Partial<CanvasAccessResult> = {}): CanvasAccessResult {
  return {
    projectId: "p",
    ownerUserId: "local-owner",
    ownerName: "Riley Chen",
    visibility: "private",
    teamLevel: "edit",
    people: [],
    peopleCount: 1,
    level: "owner",
    roster,
    ...overrides,
  };
}

function people(ids: Array<[string, "view" | "edit"]>) {
  return ids.map(([userId, level]) => {
    const person = roster.find((row) => row.userId === userId);

    if (!person) throw new Error("Unknown fixture person");
    const { role: _role, ...identity } = person;

    return { ...identity, level };
  });
}

function choice(overrides: Partial<AccessSet> = {}): AccessSet {
  return { projectId: "p", visibility: "private", ...overrides };
}

const copy = (old: CanvasAccessResult, next: AccessSet) =>
  sheetCopy(diffAudience(old, next, roster), { canvasName, teamName });

const sentences = (value: ReturnType<typeof sheetCopy>) =>
  value.body.map((row) => row.names + row.after);

describe("Canvas sharing model", () => {
  it.each([
    [null, "the team"],
    ["Team", "the team"],
    ["Northwind Studio", "Northwind Studio"],
  ])("names workspace %s truthfully", (name, expected) => {
    expect(teamPhrase(name)).toBe(expected);
  });
  it.each([
    [[], ""],
    [["Priya"], "Priya"],
    [["Priya", "Sam"], "Priya and Sam"],
    [["Riley", "Priya", "Sam"], "Riley, Priya and Sam"],
  ] as const)("joins names %j", (names, expected) => {
    expect(joinNames(names)).toBe(expected);
  });
  it.each([
    {
      visibility: "private",
      count: 1,
      name: teamName,
      label: "Only you",
      ariaLabel: "Audience: only you",
      icon: "Lock",
    },
    {
      visibility: "team",
      count: 3,
      name: teamName,
      label: "Everyone in Northwind Studio",
      ariaLabel: "Audience: everyone in Northwind Studio",
      icon: "Users",
    },
    {
      visibility: "team",
      count: 3,
      name: null,
      label: "Everyone on the team",
      ariaLabel: "Audience: everyone on the team",
      icon: "Users",
    },
    {
      visibility: "team",
      count: 3,
      name: "Team",
      label: "Everyone on the team",
      ariaLabel: "Audience: everyone on the team",
      icon: "Users",
    },
    {
      visibility: "people",
      count: 3,
      name: teamName,
      label: "3 people",
      ariaLabel: "Audience: 3 people",
      icon: "Users",
    },
  ] as const)("describes $visibility / $name", (row) => {
    expect(
      describeAudience({ visibility: row.visibility, peopleCount: row.count }, row.name),
    ).toEqual({ label: row.label, ariaLabel: row.ariaLabel, icon: row.icon });
  });
  it("normalizes no-op requests, hidden members, and recipient ordering", () => {
    expect(
      diffAudience(
        before(),
        choice({ members: [{ userId: "not-on-team", level: "edit" }] }),
        roster,
      ),
    ).toMatchObject({ changed: false, gained: [], lost: [], promoted: [], demoted: [] });

    const old = before({
      visibility: "people",
      people: people([
        ["u_priya", "edit"],
        ["u_sam", "view"],
      ]),
      peopleCount: 3,
    });

    expect(
      diffAudience(
        old,
        choice({
          visibility: "people",
          members: [
            { userId: "u_sam", level: "view" },
            { userId: "u_priya", level: "edit" },
          ],
        }),
        roster,
      ).changed,
    ).toBe(false);
    expect(
      diffAudience(
        before({ visibility: "team", teamLevel: "view" }),
        choice({ visibility: "team" }),
        roster,
      ).changed,
    ).toBe(false);
  });
  it.each([
    { old: before(), next: choice({ visibility: "team" }), kind: "widen-team" },
    {
      old: before(),
      next: choice({ visibility: "people", members: [{ userId: "u_priya", level: "edit" }] }),
      kind: "widen-people",
    },
    { old: before({ visibility: "team" }), next: choice(), kind: "to-private" },
    {
      old: before({ visibility: "team" }),
      next: choice({ visibility: "people", members: [{ userId: "u_priya", level: "edit" }] }),
      kind: "remove-only",
    },
    {
      old: before({ visibility: "team", teamLevel: "view" }),
      next: choice({ visibility: "team", teamLevel: "edit" }),
      kind: "widen-team",
    },
    {
      old: before({ visibility: "team" }),
      next: choice({ visibility: "team", teamLevel: "view" }),
      kind: "mixed",
    },
    {
      old: before({ visibility: "people", people: people([["u_priya", "view"]]) }),
      next: choice({ visibility: "people", members: [{ userId: "u_priya", level: "edit" }] }),
      kind: "mixed",
    },
    {
      old: before({ visibility: "people", people: people([["u_priya", "edit"]]) }),
      next: choice({ visibility: "people", members: [{ userId: "u_sam", level: "view" }] }),
      kind: "mixed",
    },
    {
      old: before({ visibility: "team", teamLevel: "view" }),
      next: choice({ visibility: "people", members: [{ userId: "u_priya", level: "edit" }] }),
      kind: "mixed",
    },
    {
      old: before({
        visibility: "people",
        people: people([
          ["u_priya", "edit"],
          ["u_sam", "edit"],
        ]),
      }),
      next: choice({ visibility: "team" }),
      kind: "widen-team",
    },
  ])("classifies $kind with stable change precedence", ({ old, next, kind }) => {
    const diff = diffAudience(old, next, roster);
    expect(diff.changed).toBe(true);
    expect(diff.kind).toBe(kind);
  });
  it("compares recipient access levels rather than workspace roles or caller level", () => {
    const changedRoles = roster.map((person) => ({
      ...person,
      role: person.role === "owner" ? ("member" as const) : ("owner" as const),
    }));

    const diff = diffAudience(
      before({ visibility: "team", teamLevel: "view", level: "owner" }),
      choice({ visibility: "team", teamLevel: "edit" }),
      changedRoles,
    );

    expect(diff.promoted.map((person) => person.userId)).toEqual(["u_priya", "u_sam"]);
    expect(diff.gained).toEqual([]);
    expect(diff.promoted.every((person) => person.level === "edit")).toBe(true);
    expect(diff.promoted.some((person) => person.userId === "local-owner")).toBe(false);
  });
  it("ignores off-roster grants rather than disclosing or reviving them", () => {
    const old = before({
      visibility: "people",
      people: [
        { userId: "u_gone", displayName: "Gone", handle: "gone", avatarUrl: null, level: "edit" },
      ],
      peopleCount: 2,
    });

    const diff = diffAudience(old, choice(), roster);
    expect(diff.lost).toEqual([]);
    expect(diff.before.peopleCount).toBe(1);
  });
  it.each([
    { members: [], message: "Choose at least one person." },
    {
      members: [{ userId: "local-owner", level: "edit" }],
      message: "The owner already has access.",
    },
    { members: [{ userId: "u_gone", level: "view" }], message: "That person isn't on your team." },
    {
      members: [
        { userId: "u_priya", level: "view" },
        { userId: "u_priya", level: "edit" },
      ],
      message: "Each person can be listed once.",
    },
  ] as const)("rejects invalid people choices: $message", ({ members, message }) => {
    expect(() =>
      diffAudience(before(), choice({ visibility: "people", members: [...members] }), roster),
    ).toThrow(message);
  });
  it("writes exact team widening and narrowing sheets", () => {
    const widening = copy(before(), choice({ visibility: "team" }));
    expect(widening).toMatchObject({
      title: "Share with Northwind Studio?",
      transition: "Only you → Everyone in Northwind Studio",
      confirmLabel: "Share with Northwind Studio",
      agentLine: "People you add can also use it from their own agents, with the same access.",
    });
    expect(sentences(widening)).toEqual([
      "Priya Shah and Sam Ortiz will be able to see and edit “Rail spaces wireframes”.",
    ]);
    expect(widening.people.map((person) => person.label)).toEqual([
      "Priya Shah can edit",
      "Sam Ortiz can edit",
    ]);
    const narrowing = copy(before({ visibility: "team" }), choice());
    expect(narrowing).toMatchObject({
      title: "Make “Rail spaces wireframes” private?",
      transition: "Everyone in Northwind Studio → Only you",
      confirmLabel: "Make private",
    });
    expect(sentences(narrowing)).toEqual([
      "Priya Shah and Sam Ortiz will no longer be able to open “Rail spaces wireframes”.",
    ]);
    expect(narrowing.people.map((person) => person.label)).toEqual([
      "Priya Shah loses access",
      "Sam Ortiz loses access",
    ]);
    expect(narrowing.people.every((person) => person.level === null)).toBe(true);
  });
  it("writes one-person and multi-person sharing with view levels", () => {
    const single = copy(
      before(),
      choice({ visibility: "people", members: [{ userId: "u_priya", level: "view" }] }),
    );

    expect(single).toMatchObject({
      title: "Share with Priya Shah?",
      transition: "Only you → 2 people",
      confirmLabel: "Share",
    });
    expect(sentences(single)).toEqual(["Priya Shah will be able to see “Rail spaces wireframes”."]);
    expect(single.people[0]?.label).toBe("Priya Shah can view");
    expect(
      copy(
        before(),
        choice({
          visibility: "people",
          members: [
            { userId: "u_sam", level: "edit" },
            { userId: "u_priya", level: "edit" },
          ],
        }),
      ).title,
    ).toBe("Share with 2 people?");
  });
  it("writes promotion, demotion, removal and mixed rows without losing exact levels", () => {
    const promotions = copy(
      before({ visibility: "team", teamLevel: "view" }),
      choice({ visibility: "team", teamLevel: "edit" }),
    );

    expect(sentences(promotions)).toEqual([
      "Priya Shah and Sam Ortiz will be able to edit “Rail spaces wireframes”.",
    ]);

    const demotions = copy(
      before({ visibility: "team" }),
      choice({ visibility: "team", teamLevel: "view" }),
    );

    expect(sentences(demotions)).toEqual([
      "Priya Shah and Sam Ortiz will only be able to see “Rail spaces wireframes”.",
    ]);
    expect(demotions.confirmLabel).toBe("Save changes");

    const removed = copy(
      before({ visibility: "team" }),
      choice({ visibility: "people", members: [{ userId: "u_priya", level: "edit" }] }),
    );

    expect(removed).toMatchObject({
      title: "Change who can open “Rail spaces wireframes”?",
      confirmLabel: "Remove access",
    });

    const mixed = copy(
      before({ visibility: "people", people: people([["u_priya", "edit"]]) }),
      choice({ visibility: "people", members: [{ userId: "u_sam", level: "view" }] }),
    );

    expect(mixed.confirmLabel).toBe("Save changes");
    expect(sentences(mixed)).toEqual([
      "Sam Ortiz will be able to see “Rail spaces wireframes”.",
      "Priya Shah will no longer be able to open “Rail spaces wireframes”.",
    ]);
    expect(mixed.people.map((person) => person.userId)).toEqual(["u_priya", "u_sam"]);
  });
  it("uses truthful generic-team copy and keeps names as structured text", () => {
    const diff = diffAudience(before(), choice({ visibility: "team" }), roster);
    expect(sheetCopy(diff, { canvasName, teamName: null })).toMatchObject({
      title: "Share with the team?",
      confirmLabel: "Share with the team",
      transition: "Only you → Everyone on the team",
    });

    const names = roster.map((person) => ({
      ...person,
      displayName: person.userId === "u_priya" ? "<img onerror=alert(1)>" : person.displayName,
    }));

    const safe = sheetCopy(
      diffAudience(
        before(),
        choice({ visibility: "people", members: [{ userId: "u_priya", level: "view" }] }),
        names,
      ),
      { canvasName, teamName },
    );

    expect(safe.body).toEqual([
      { names: "<img onerror=alert(1)>", after: " will be able to see “Rail spaces wireframes”." },
    ]);
  });
});
