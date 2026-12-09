import { LoadError } from "@omnyo/shared-ui/load-error";
import { Skeleton } from "@omnyo/shared-ui/skeleton";
import { z } from "zod";
import { forwardRef, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { experimental_Icon as Icon, useRpc } from "@omnyo/plugin-sdk/app";
import { Button } from "@omnyo/shared-ui/button";
import { Input } from "@omnyo/shared-ui/input";
import { Avatar, AvatarFallback, AvatarImage } from "@omnyo/shared-ui/avatar";
import { Popover, PopoverAnchor, PopoverContent } from "@omnyo/shared-ui/popover";
import { RadioGroup, RadioGroupItem } from "@omnyo/shared-ui/radio-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@omnyo/shared-ui/select";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@omnyo/shared-ui/dialog";
import type { CanvasRpcContract } from "../contract";
import {
  visibilitySchema,
  type AccessLevel,
  type AccessSet,
  type CanvasAccessResult,
} from "../access-contract";
import { useCanvasAccess, useCanvasViewer, useWorkspaceName } from "./access-data";
import {
  describeAudience,
  diffAudience,
  sheetCopy,
  teamPhrase,
  type RosterPerson,
  type SheetCopy,
} from "./share-model";

export type ShareChoice = Omit<AccessSet, "projectId">;

interface AudienceButtonViewProps {
  label: string;
  ariaLabel: string;
  icon: "Lock" | "Users";
  compact: boolean;
  onClick: () => void;
  disabled?: boolean;
}

export const AudienceButtonView = forwardRef<HTMLButtonElement, AudienceButtonViewProps>(
  ({ label, ariaLabel, icon, compact, onClick, disabled }, ref) => (
    <button
      ref={ref}
      type="button"
      className="cnv-tool"
      data-labelled={!compact}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={onClick}
    >
      <Icon name={icon} className="cnv-project-icon" aria-hidden />
      {compact ? null : <span>{label}</span>}
      <Icon name="ChevronDown" className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
    </button>
  ),
);

AudienceButtonView.displayName = "AudienceButtonView";

export function ShareButton({ onClick, canvasName }: { onClick: () => void; canvasName?: string }) {
  return (
    <Button size="sm" aria-label={canvasName ? `Share ${canvasName}` : "Share"} onClick={onClick}>
      Share
    </Button>
  );
}

function LevelSelect({
  value,
  onChange,
  label,
  disabled,
}: {
  value: "view" | "edit";
  onChange: (value: "view" | "edit") => void;
  label: string;
  disabled: boolean;
}) {
  return (
    <Select
      value={value}
      disabled={disabled}
      onValueChange={(value) => {
        if (value === "view" || value === "edit") onChange(value);
      }}
    >
      <SelectTrigger aria-label={label} className="h-8 w-28">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="edit">Can edit</SelectItem>
        <SelectItem value="view">Can view</SelectItem>
      </SelectContent>
    </Select>
  );
}

export function PersonAvatar({ name, url }: { name: string; url: string | null }) {
  return (
    <Avatar className="size-7">
      {url ? <AvatarImage src={url} alt="" /> : null}
      <AvatarFallback className="text-xs">
        {name
          .split(/\s+/)
          .slice(0, 2)
          .map((word) => word[0])
          .join("")}
      </AvatarFallback>
    </Avatar>
  );
}

export function SharePanelView({
  canvasName,
  teamName,
  access,
  roster,
  pending,
  onChoose,
}: {
  canvasName: string;
  teamName: string | null;
  access: CanvasAccessResult;
  roster: RosterPerson[];
  pending: boolean;
  onChoose: (choice: ShareChoice) => void;
}) {
  const id = useId();
  const [visibility, setVisibility] = useState(access.visibility);
  const [teamLevel, setTeamLevel] = useState(access.teamLevel);

  const [members, setMembers] = useState(
    access.people.map(({ userId, level }) => ({ userId, level })),
  );

  const [query, setQuery] = useState("");
  const team = teamPhrase(teamName);
  const teamLabel = team === "the team" ? "Everyone on the team" : `Everyone in ${team}`;

  const candidates = roster.filter(
    (person) =>
      person.userId !== access.ownerUserId &&
      !members.some((member) => member.userId === person.userId) &&
      person.displayName.toLowerCase().includes(query.trim().toLowerCase()),
  );

  const peopleChoice = { visibility: "people", members } satisfies ShareChoice;

  const changed =
    members.length > 0 &&
    diffAudience(access, { projectId: access.projectId, ...peopleChoice }, roster).changed;

  const ownerFirst = [...roster].sort(
    (left, right) =>
      Number(right.userId === access.ownerUserId) - Number(left.userId === access.ownerUserId),
  );

  return (
    <PopoverContent
      className="w-96 max-w-[calc(100vw-2rem)] space-y-4"
      align="start"
      aria-label={`Share ${canvasName}`}
    >
      <h2 className="font-semibold">Share “{canvasName}”</h2>
      <RadioGroup
        value={visibility}
        disabled={pending}
        aria-label="Who can open this canvas"
        onValueChange={(raw) => {
          const next = visibilitySchema.parse(raw);
          setVisibility(next);

          if (next === "private") onChoose({ visibility: next });

          if (next === "team") onChoose({ visibility: next, teamLevel });
        }}
      >
        <div className="flex items-start gap-2">
          <RadioGroupItem id={`${id}-private`} value="private" />
          <label htmlFor={`${id}-private`} className="text-sm">
            <span className="font-medium">Only you</span>
            <span className="block text-xs text-muted-foreground">
              Private. Nobody else can open it.
            </span>
          </label>
        </div>
        <div className="flex items-start gap-2">
          <RadioGroupItem id={`${id}-team`} value="team" />
          <div className="min-w-0 flex-1">
            <label htmlFor={`${id}-team`} className="text-sm font-medium">
              {teamLabel}
            </label>
            <p className="text-xs text-muted-foreground">
              {roster.length} people: {ownerFirst.map((person) => person.displayName).join(", ")}
            </p>
            <div className="mt-2">
              <LevelSelect
                value={teamLevel}
                disabled={pending}
                label="Team access"
                onChange={(level) => {
                  setTeamLevel(level);

                  setVisibility("team");
                  onChoose({ visibility: "team", teamLevel: level });
                }}
              />
            </div>
          </div>
        </div>
        <div className="flex items-start gap-2">
          <RadioGroupItem id={`${id}-people`} value="people" />
          <label htmlFor={`${id}-people`} className="text-sm">
            <span className="font-medium">Specific people…</span>
            <span className="block text-xs text-muted-foreground">Choose teammates by name</span>
          </label>
        </div>
      </RadioGroup>
      {visibility === "people" ? (
        <div className="space-y-2">
          {members.map((member) => {
            const person = roster.find((person) => person.userId === member.userId);

            if (!person) return null;

            return (
              <div key={member.userId} className="flex items-center gap-2">
                <PersonAvatar name={person.displayName} url={person.avatarUrl} />
                <span className="min-w-0 flex-1 truncate text-sm">{person.displayName}</span>
                <LevelSelect
                  value={member.level}
                  disabled={pending}
                  label={`Access for ${person.displayName}`}
                  onChange={(level) =>
                    setMembers((current) =>
                      current.map((entry) =>
                        entry.userId === member.userId ? { ...entry, level } : entry,
                      ),
                    )
                  }
                />
                <Button
                  size="icon-xs"
                  variant="ghost"
                  disabled={pending}
                  aria-label={`Remove ${person.displayName}`}
                  onClick={() =>
                    setMembers((current) =>
                      current.filter((entry) => entry.userId !== member.userId),
                    )
                  }
                >
                  <Icon name="X" className="size-3.5" aria-hidden />
                </Button>
              </div>
            );
          })}
          <Input
            value={query}
            disabled={pending}
            placeholder="Add people by name"
            aria-label="Add people by name"
            onChange={(event) => setQuery(event.target.value)}
          />
          {query.trim() && !candidates.length ? (
            <p className="text-xs text-muted-foreground">No teammate matches “{query}”.</p>
          ) : null}
          {query.trim() ? (
            <div className="max-h-40 overflow-y-auto">
              {candidates.map((person) => (
                <button
                  key={person.userId}
                  type="button"
                  disabled={pending}
                  className="flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-sm hover:bg-state-hover"
                  onClick={() => {
                    setMembers((current) => [...current, { userId: person.userId, level: "edit" }]);
                    setQuery("");
                  }}
                >
                  <PersonAvatar name={person.displayName} url={person.avatarUrl} />
                  {person.displayName}
                </button>
              ))}
            </div>
          ) : null}
          <Button
            size="sm"
            disabled={pending || members.length === 0 || !changed}
            onClick={() => onChoose(peopleChoice)}
          >
            {members.length === 1
              ? `Share with ${roster.find((person) => person.userId === members[0]?.userId)?.displayName ?? ""}…`
              : `Share with ${members.length} people…`}
          </Button>
        </div>
      ) : null}
      <p className="border-t border-border pt-3 text-xs text-muted-foreground">
        Agents join a canvas only from an agent chat, never from this list.
      </p>
    </PopoverContent>
  );
}

export function ShareConfirmSheetView({
  copy,
  error,
  pending,
  onCancel,
  onConfirm,
}: {
  copy: SheetCopy;
  error: string | null;
  pending: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) onCancel();
      }}
    >
      <DialogContent
        role="alertdialog"
        aria-label="Confirm sharing"
        aria-labelledby={undefined}
        className="max-w-lg"
      >
        <DialogHeader>
          <p className="text-xs text-muted-foreground">{copy.transition}</p>
          <DialogTitle>{copy.title}</DialogTitle>
          <DialogDescription className="sr-only">
            Confirm the changes to who can open this canvas.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          {copy.body.map((line, index) => (
            <p key={index} className="text-sm">
              <strong>{line.names}</strong>
              {line.after}
            </p>
          ))}
        </div>
        <div className="space-y-2">
          {copy.people.map((person) => (
            <div key={person.userId} className="flex items-center gap-2">
              <PersonAvatar name={person.displayName} url={person.avatarUrl} />
              <span className="text-sm">{person.label}</span>
            </div>
          ))}
        </div>
        <p className="text-xs text-muted-foreground">{copy.agentLine}</p>
        {error ? (
          <p role="alert" className="text-sm text-destructive-text">
            {error}
          </p>
        ) : null}
        <DialogFooter>
          <Button variant="outline" disabled={pending} onClick={onCancel}>
            Cancel
          </Button>
          <Button disabled={pending} onClick={onConfirm}>
            {copy.confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function AccessSummaryView({
  canvasName,
  ownerName,
  teamName,
  access,
}: {
  canvasName: string;
  ownerName: string | null;
  teamName: string | null;
  access: CanvasAccessResult;
}) {
  const owner = ownerName ?? access.ownerUserId;
  const team = teamPhrase(teamName);
  const teamLabel = team === "the team" ? "Everyone on the team" : `Everyone in ${team}`;

  return (
    <PopoverContent
      align="start"
      className="w-80 space-y-3"
      aria-label={`Who can open “${canvasName}”`}
    >
      <h2 className="font-semibold">Who can open “{canvasName}”</h2>
      <p className="text-sm">{owner} owns this canvas.</p>
      {access.visibility === "team" ? (
        <p className="text-sm">
          {teamLabel} can {access.teamLevel === "edit" ? "edit" : "view"} it.
        </p>
      ) : (
        access.people.map((person) => (
          <p key={person.userId} className="text-sm">
            {person.displayName} can {person.level === "edit" ? "edit" : "view"}
          </p>
        ))
      )}
      <p className="text-xs text-muted-foreground">Only {owner} can change who can open it.</p>
    </PopoverContent>
  );
}

export function AudienceButton({
  projectId,
  canvasName,
  compact,
  children,
}: {
  projectId: string;
  canvasName: string;
  compact: boolean;
  children: (controls: {
    audienceButton: ReactNode;
    shareButton: ReactNode;
    level: AccessLevel | null;
  }) => ReactNode;
}) {
  const viewer = useCanvasViewer();
  const { access, error: loadError, reload } = useCanvasAccess(projectId);
  const teamName = useWorkspaceName();
  const rpc = useRpc<CanvasRpcContract>();
  const [open, setOpen] = useState(false);
  const [proposal, setProposal] = useState<{ input: AccessSet; copy: SheetCopy } | null>(null);
  const [pending, setPending] = useState(false);
  const saving = useRef(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setOpen(false);
    setProposal(null);
    setError(null);
  }, [projectId]);
  useEffect(() => {
    const receive = (event: Event) => {
      if (!(event instanceof CustomEvent)) return;

      const parsed = z
        .object({ projectId: z.string(), action: z.literal("share") })
        .safeParse(event.detail);

      if (parsed.success && parsed.data.projectId === projectId && access) setOpen(true);
    };

    window.addEventListener("canvas-project-action", receive);

    return () => window.removeEventListener("canvas-project-action", receive);
  }, [projectId, access]);

  const description = access
    ? describeAudience(access, teamName)
    : { label: "Canvas", ariaLabel: "Canvas audience", icon: "Lock" as const };

  const choose = (choice: ShareChoice) => {
    if (!access || !access.roster || access.level !== "owner") return;
    const input = { projectId, ...choice };
    const diff = diffAudience(access, input, access.roster);

    if (!diff.changed) return;
    setError(null);
    setOpen(false);
    setProposal({ input, copy: sheetCopy(diff, { canvasName, teamName }) });
  };

  const confirm = async () => {
    if (!proposal || saving.current) return;
    saving.current = true;
    setPending(true);
    setError(null);

    try {
      await rpc.call("access.set", proposal.input);
      setProposal(null);
      reload();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      saving.current = false;
      setPending(false);
    }
  };

  const level = viewer && access ? access.level : null;

  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        {children({
          level,
          audienceButton: (
            <PopoverAnchor asChild>
              {!access && !loadError ? (
                <span role="status" aria-label="Loading canvas audience">
                  <span className="sr-only">Loading canvas audience…</span>
                  <Skeleton
                    aria-hidden="true"
                    className={compact ? "h-7 w-7 rounded-full" : "h-7 w-28 rounded-full"}
                  />
                </span>
              ) : (
                <AudienceButtonView
                  {...description}
                  compact={compact}
                  disabled={!access || pending}
                  onClick={() => setOpen((current) => !current)}
                />
              )}
            </PopoverAnchor>
          ),
          shareButton:
            level === "owner" && !compact ? (
              <ShareButton canvasName={canvasName} onClick={() => setOpen(true)} />
            ) : null,
        })}
        {open && access ? (
          access.level === "owner" && access.roster ? (
            <SharePanelView
              canvasName={canvasName}
              teamName={teamName}
              access={access}
              roster={access.roster}
              pending={pending}
              onChoose={choose}
            />
          ) : (
            <AccessSummaryView
              canvasName={canvasName}
              ownerName={access.ownerName}
              teamName={teamName}
              access={access}
            />
          )
        ) : null}
      </Popover>
      {loadError ? (
        <LoadError title="Couldn't load canvas access" message={loadError} onRetry={reload} />
      ) : null}
      {proposal ? (
        <ShareConfirmSheetView
          copy={proposal.copy}
          error={error}
          pending={pending}
          onCancel={() => {
            if (!pending) {
              setProposal(null);
              setError(null);
            }
          }}
          onConfirm={() => void confirm()}
        />
      ) : null}
    </>
  );
}
