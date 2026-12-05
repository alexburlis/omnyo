import { useState, type ReactNode } from "react";
import { experimental_Icon as Icon } from "@omnyo/plugin-sdk/app";
import { Button } from "@omnyo/shared-ui/button";
import { Popover, PopoverAnchor } from "@omnyo/shared-ui/popover";
import type { AccessListEntry, AccessSet, CanvasAccessResult } from "../access-contract";
import {
  AccessSummaryView,
  AudienceButtonView,
  ShareButton,
  ShareConfirmSheetView,
  SharePanelView,
  type ShareChoice,
} from "./share";
import { describeAudience, diffAudience, sheetCopy, type RosterPerson } from "./share-model";
import { CanvasSidebarView, groupCanvases, type CanvasGroups } from "./canvas-sidebar";
import { CanvasUnavailable, ViewOnlyBanner as Banner } from "./view-only";
import "../app.css";
import "../project.css";

export default { title: "plugins/Canvas sharing" };

const canvasName = "Rail spaces wireframes";

const projectId = "p10-rail-wireframes";

const teamName = "Northwind Studio";

const roster: RosterPerson[] = [
  {
    userId: "local-owner",
    displayName: "Riley Chen",
    handle: "riley",
    avatarUrl: null,
    role: "owner",
  },
  {
    userId: "u_priya",
    displayName: "Priya Shah",
    handle: "priya",
    avatarUrl: null,
    role: "member",
  },
  { userId: "u_sam", displayName: "Sam Ortiz", handle: "sam", avatarUrl: null, role: "member" },
];

const privateAccess: CanvasAccessResult = {
  projectId,
  ownerUserId: "local-owner",
  ownerName: "Riley Chen",
  visibility: "private",
  teamLevel: "edit",
  people: [],
  peopleCount: 1,
  level: "owner",
  roster,
};

const teamAccess: CanvasAccessResult = { ...privateAccess, visibility: "team", peopleCount: 3 };

const peopleAccess: CanvasAccessResult = {
  ...privateAccess,
  visibility: "people",
  peopleCount: 3,
  people: [
    {
      userId: "u_priya",
      displayName: "Priya Shah",
      handle: "priya",
      avatarUrl: null,
      level: "edit",
    },
    { userId: "u_sam", displayName: "Sam Ortiz", handle: "sam", avatarUrl: null, level: "view" },
  ],
};

function applyChoice(before: CanvasAccessResult, choice: ShareChoice): CanvasAccessResult {
  const people =
    choice.visibility === "people"
      ? (choice.members ?? []).flatMap((member) => {
          const person = roster.find((person) => person.userId === member.userId);

          return person
            ? [
                {
                  userId: person.userId,
                  displayName: person.displayName,
                  handle: person.handle,
                  avatarUrl: person.avatarUrl,
                  level: member.level,
                },
              ]
            : [];
        })
      : [];

  return {
    ...before,
    visibility: choice.visibility,
    teamLevel: choice.teamLevel ?? before.teamLevel,
    people,
    peopleCount:
      choice.visibility === "team"
        ? roster.length
        : choice.visibility === "people"
          ? people.length + 1
          : 1,
  };
}

function Frame({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-[36rem] overflow-hidden rounded-xl border border-border bg-background text-foreground">
      {children}
    </div>
  );
}

function Wireframes() {
  return (
    <div className="grid min-h-[30rem] gap-8 p-8 md:grid-cols-2">
      {["Rail · Agents, All projects", "Rail · Project canvas"].map((title) => (
        <section key={title} className="space-y-3">
          <h2 className="text-xs text-muted-foreground">{title}</h2>
          <div
            className="flex h-64 gap-3 rounded-xl border border-border bg-card p-4"
            aria-label={title}
          >
            <div className="flex w-10 flex-col gap-3 border-r border-border pr-3">
              {Array.from({ length: 6 }, (_, index) => (
                <span key={index} className="size-5 rounded-md bg-muted" />
              ))}
            </div>
            <div className="w-28 space-y-3 rounded-lg bg-surface-recessed p-3">
              {Array.from({ length: 5 }, (_, index) => (
                <span key={index} className="block h-2 rounded bg-muted" />
              ))}
            </div>
            <div className="flex-1 space-y-4 pt-2">
              {Array.from({ length: 6 }, (_, index) => (
                <span key={index} className="block h-2 rounded bg-muted" />
              ))}
            </div>
          </div>
        </section>
      ))}
    </div>
  );
}

function HeaderDemo({
  initial = privateAccess,
  initiallyOpen = false,
  readonly = false,
}: {
  initial?: CanvasAccessResult;
  initiallyOpen?: boolean;
  readonly?: boolean;
}) {
  const [access, setAccess] = useState(initial);
  const [open, setOpen] = useState(initiallyOpen);
  const [choice, setChoice] = useState<ShareChoice | null>(null);
  const [notice, setNotice] = useState("");
  const label = describeAudience(access, teamName);

  const choose = (next: ShareChoice) => {
    if (!diffAudience(access, { projectId, ...next }, roster).changed) return;
    setChoice(next);
    setOpen(false);
  };

  return (
    <Frame>
      <Popover open={open} onOpenChange={setOpen}>
        <div role="toolbar" aria-label="Canvas tools" className="cnv-project-toolbar">
          <button
            type="button"
            className="cnv-tool"
            aria-label="Canvas overview"
            onClick={() => setNotice("Canvas overview")}
          >
            <Icon name="ArrowLeft" className="cnv-project-icon" aria-hidden />
          </button>
          <span className="cnv-project-crumb">
            <Icon name="GridView" className="cnv-project-icon" aria-hidden />
            <span>{canvasName}</span>
          </span>
          <PopoverAnchor asChild>
            <AudienceButtonView
              {...label}
              compact={false}
              onClick={() => setOpen((current) => !current)}
            />
          </PopoverAnchor>
          <span className="min-w-1 flex-1" />
          <button
            type="button"
            className="cnv-tool"
            data-labelled
            aria-label="Contents"
            onClick={() => setNotice("Contents")}
          >
            <Icon name="ListView" className="cnv-project-icon" aria-hidden />
            <span>Contents</span>
          </button>
          {!readonly ? (
            <button
              type="button"
              className="cnv-tool"
              data-labelled
              aria-label="Save view"
              onClick={() => setNotice("View saved")}
            >
              <Icon name="Pin" className="cnv-project-icon" aria-hidden />
              <span>Save view</span>
            </button>
          ) : null}
          <button
            type="button"
            className="cnv-tool"
            aria-label="Project changes"
            onClick={() => setNotice("Project changes")}
          >
            <Icon name="Clock" className="cnv-project-icon" aria-hidden />
          </button>
          {!readonly ? (
            <button
              type="button"
              className="cnv-tool"
              aria-label="Sources"
              onClick={() => setNotice("Sources")}
            >
              <Icon name="Link" className="cnv-project-icon" aria-hidden />
            </button>
          ) : null}
          <button
            type="button"
            className="cnv-tool"
            aria-label="Full screen"
            onClick={() => setNotice("Full screen")}
          >
            <Icon name="Maximize" className="cnv-project-icon" aria-hidden />
          </button>
          {!readonly ? <ShareButton canvasName={canvasName} onClick={() => setOpen(true)} /> : null}
        </div>
        {open ? (
          readonly ? (
            <AccessSummaryView
              canvasName={canvasName}
              ownerName="Riley Chen"
              teamName={teamName}
              access={access}
            />
          ) : (
            <SharePanelView
              canvasName={canvasName}
              teamName={teamName}
              access={access}
              roster={roster}
              pending={false}
              onChoose={choose}
            />
          )
        ) : null}
      </Popover>
      {readonly ? <Banner ownerName="Riley Chen" /> : null}
      {notice ? (
        <p role="status" className="px-8 pt-4 text-xs text-muted-foreground">
          {notice}
        </p>
      ) : null}
      <Wireframes />
      {choice ? (
        <ShareConfirmSheetView
          copy={sheetCopy(diffAudience(access, { projectId, ...choice }, roster), {
            canvasName,
            teamName,
          })}
          pending={false}
          error={null}
          onCancel={() => setChoice(null)}
          onConfirm={() => {
            setAccess(applyChoice(access, choice));
            setChoice(null);
          }}
        />
      ) : null}
    </Frame>
  );
}

function ConfirmationDemo({
  before,
  after,
  error = null,
}: {
  before: CanvasAccessResult;
  after: AccessSet;
  error?: string | null;
}) {
  const [open, setOpen] = useState(true);
  const [confirmed, setConfirmed] = useState(false);
  const copy = sheetCopy(diffAudience(before, after, roster), { canvasName, teamName });

  return (
    <Frame>
      <div className="p-6">
        <Button
          variant="outline"
          onClick={() => {
            setOpen(true);
            setConfirmed(false);
          }}
        >
          Review sharing change
        </Button>
        {confirmed ? (
          <p role="status" className="mt-3 text-sm">
            Sharing change confirmed.
          </p>
        ) : null}
      </div>
      <Wireframes />
      {open ? (
        <ShareConfirmSheetView
          copy={copy}
          error={error}
          pending={false}
          onCancel={() => setOpen(false)}
          onConfirm={() => {
            if (!error) {
              setOpen(false);
              setConfirmed(true);
            }
          }}
        />
      ) : null}
    </Frame>
  );
}

function listEntry(access: CanvasAccessResult, name = canvasName): AccessListEntry {
  return {
    projectId: access.projectId,
    projectName: name,
    ownerUserId: access.ownerUserId,
    ownerName: access.ownerName,
    visibility: access.visibility,
    teamLevel: access.teamLevel,
    peopleCount: access.peopleCount,
    level: access.level,
  };
}

const ownerGroups = groupCanvases({
  viewer: { userId: "local-owner", role: "owner" },
  entries: [
    listEntry(privateAccess),
    listEntry({ ...teamAccess, projectId: "architecture" }, "Architecture map"),
  ],
  ownerProjects: [
    { id: projectId, name: canvasName },
    { id: "architecture", name: "Architecture map" },
  ],
});

const memberGroups = groupCanvases({
  viewer: { userId: "u_priya", role: "member" },
  ownerProjects: [],
  entries: [
    listEntry(
      { ...teamAccess, projectId: "architecture", level: "edit", roster: null },
      "Architecture map",
    ),
    listEntry({ ...peopleAccess, level: "view", roster: null }),
  ],
});

function SidebarDemo({ groups, error = null }: { groups: CanvasGroups; error?: string | null }) {
  const [active, setActive] = useState<string | null>(null);

  return (
    <Frame>
      <div className="flex min-h-[36rem]">
        <aside className="w-72 shrink-0 border-r border-border bg-sidebar">
          <h1 className="px-5 pt-4 text-sm font-semibold">Canvas</h1>
          <CanvasSidebarView
            groups={groups}
            teamName={teamName}
            activeProjectId={active}
            error={error}
            onRetry={() => {}}
            onOpen={setActive}
          />
        </aside>
        <main className="min-w-0 flex-1">
          {active ? (
            <p role="status" className="p-6 text-sm">
              {
                [...groups.mine, ...groups.team, ...groups.shared].find(
                  (entry) => entry.projectId === active,
                )?.projectName
              }
            </p>
          ) : null}
          <Wireframes />
        </main>
      </div>
    </Frame>
  );
}

export const OwnerHeaderPrivate = () => <HeaderDemo />;

export const OwnerHeaderTeam = () => <HeaderDemo initial={teamAccess} />;

export const SharePanel = () => <HeaderDemo initiallyOpen />;

export const SharePanelSpecificPeople = () => <HeaderDemo initial={peopleAccess} initiallyOpen />;

export const ConfirmShareWithTeam = () => (
  <ConfirmationDemo
    before={privateAccess}
    after={{ projectId, visibility: "team", teamLevel: "edit" }}
  />
);

export const ConfirmMakePrivate = () => (
  <ConfirmationDemo before={teamAccess} after={{ projectId, visibility: "private" }} />
);

export const ConfirmMixedChange = () => (
  <ConfirmationDemo
    before={peopleAccess}
    after={{
      projectId,
      visibility: "people",
      members: [
        { userId: "u_priya", level: "view" },
        { userId: "u_sam", level: "edit" },
      ],
    }}
  />
);

export const ConfirmError = () => (
  <ConfirmationDemo
    before={privateAccess}
    after={{ projectId, visibility: "team", teamLevel: "edit" }}
    error="Sharing could not be saved. Try again."
  />
);

export const MemberAccessSummary = () => (
  <HeaderDemo initial={{ ...teamAccess, level: "view", roster: null }} initiallyOpen readonly />
);

export const ViewOnlyBanner = () => (
  <HeaderDemo initial={{ ...teamAccess, level: "view", roster: null }} readonly />
);

export const SidebarOwner = () => <SidebarDemo groups={ownerGroups} />;

export const SidebarMember = () => <SidebarDemo groups={memberGroups} />;

export const SidebarEmpty = () => <SidebarDemo groups={{ mine: [], team: [], shared: [] }} />;

export function CanvasNotAvailable() {
  const [back, setBack] = useState(false);

  return back ? (
    <SidebarDemo groups={memberGroups} />
  ) : (
    <Frame>
      <CanvasUnavailable onBack={() => setBack(true)} />
    </Frame>
  );
}
