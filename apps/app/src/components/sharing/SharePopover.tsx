import { useMemo, useState } from "react";
import { Avatar, AvatarFallback, AvatarImage } from "@omnyo/shared-ui/avatar";
import { Button } from "@omnyo/shared-ui/button";
import { FOCUS_RING_CLASS } from "@omnyo/shared-ui/focus-ring";
import { Icon } from "@omnyo/shared-ui/icon";
import { COARSE_POINTER_ICON_SIZE_CLASS } from "@omnyo/shared-ui/coarse-pointer-sizing";
import { HEADER_ICON_BUTTON_CLASS } from "@/components/layout/AppPageHeader";
import { CONTROL_HOVER_TRANSITION } from "@omnyo/shared-ui/motion";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
  PopoverTrigger,
} from "@omnyo/shared-ui/popover";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@omnyo/shared-ui/tooltip";
import { RadioGroup, RadioGroupItem } from "@omnyo/shared-ui/radio-group";
import { CollapsibleSection } from "@omnyo/shared-ui/section-header";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@omnyo/shared-ui/select";
import { StatusBadge } from "@omnyo/shared-ui/status-row";
import { cn } from "@omnyo/shared-ui/lib/utils";
import type {
  ResourceAuditEvent,
  ResourceGrantSummary,
  TeamMemberSummary,
} from "@omnyo/server-contract";
import {
  getSharingGrantPendingAction,
  type ResourceVisibilityMode,
  type ThreadSharePermission,
} from "@/hooks/cache-owners/sharing-cache-owner";
import {
  getSharingErrorMessage,
  isAmbiguousSharingError,
  resolveTeamMemberDisplay,
  useCreateResourceGrant,
  useResourceAudit,
  useResourceGrants,
  useResourceVisibility,
  useRevokeResourceGrant,
  useSharingOperations,
  useSharingRealtimeSignals,
  useUpdateResourceGrant,
  useUpdateResourceVisibility,
} from "@/lib/sharing";
import { useTeamMe, useTeamMembers } from "@/lib/team";

export interface SharePopoverProps {
  threadId: string;
  threadTitle?: string;
  compact?: boolean;
  align?: "start" | "center" | "end";
  className?: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  hideTrigger?: boolean;
}

const PERMISSION_LABELS: Record<ThreadSharePermission, string> = {
  view: "Can view",
  comment: "Can comment",
  edit: "Can edit",
};

function ShareGlyph({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      <path d="M12 3v12" />
      <path d="m7.5 7.5 4.5-4.5 4.5 4.5" />
      <path d="M5 13v5a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-5" />
    </svg>
  );
}

function toThreadPermission(value: string): ThreadSharePermission {
  if (value === "edit" || value === "comment") {
    return value;
  }

  return "view";
}

function formatEffectivePermissionLabel(
  permission: string | null | undefined,
): string {
  switch (permission) {
    case "owner":
      return "Owner";
    case "edit":
      return "Can edit";
    case "comment":
      return "Can comment";
    case "view":
      return "Can view";
    default:
      return "Shared";
  }
}

function formatAuditTime(timestamp: number): string {
  try {
    return new Intl.DateTimeFormat(undefined, {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    }).format(new Date(timestamp));
  } catch {
    return "";
  }
}

function describeAuditEvent(
  event: ResourceAuditEvent,
  membersById: Map<string, TeamMemberSummary>,
  workspaceLabel: string,
): string {
  const actor = resolveTeamMemberDisplay(
    membersById.get(event.actorUserId),
    event.actorUserId,
  ).name;

  const grantDetail = event.detail?.grants[0];

  if (grantDetail) {
    const subjectLabel =
      grantDetail.subjectType === "workspace"
        ? `everyone in ${workspaceLabel}`
        : resolveTeamMemberDisplay(
            membersById.get(grantDetail.subjectId),
            grantDetail.subjectId,
          ).name;

    if (grantDetail.operation === "granted") {
      return `${actor} shared with ${subjectLabel} (${grantDetail.permission})`;
    }

    if (grantDetail.operation === "updated") {
      return `${actor} changed ${subjectLabel} to ${grantDetail.permission}`;
    }

    if (grantDetail.operation === "revoked") {
      return `${actor} removed access for ${subjectLabel}`;
    }
  }

  return `${actor} updated sharing settings`;
}

export function SharePopover({
  threadId,
  threadTitle: _threadTitle,
  compact = false,
  align = "end",
  className,
  open: openProp,
  onOpenChange,
  hideTrigger = false,
}: SharePopoverProps) {
  const teamMeQuery = useTeamMe();
  const teamMe = teamMeQuery.data;
  const hasTeam = Boolean(teamMe?.hasTeam);

  const [internalOpen, setInternalOpen] = useState(false);
  const open = openProp ?? internalOpen;
  const setOpen = onOpenChange ?? setInternalOpen;
  const [activityOpen, setActivityOpen] = useState(false);
  const [draftRestrictedMode, setDraftRestrictedMode] = useState(false);
  const [selectedUserId, setSelectedUserId] = useState<string>("");

  const [selectedPermission, setSelectedPermission] =
    useState<ThreadSharePermission>("comment");

  const [workspacePermission, setWorkspacePermission] =
    useState<ThreadSharePermission>("view");

  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useSharingRealtimeSignals({
    resourceKind: "thread",
    resourceId: threadId,
    enabled: hasTeam,
  });

  const visibilityQuery = useResourceVisibility("thread", threadId, {
    enabled: hasTeam,
  });

  const visibilityData = visibilityQuery.data;
  const canManage = visibilityData?.canManage ?? false;

  const grantsQuery = useResourceGrants("thread", threadId, {
    enabled: hasTeam && open && canManage,
  });

  const membersQuery = useTeamMembers({
    enabled: hasTeam && open,
  });

  const auditQuery = useResourceAudit("thread", threadId, {
    enabled: hasTeam && open && activityOpen && canManage,
  });

  const operations = useSharingOperations("thread", threadId);

  const updateVisibility = useUpdateResourceVisibility({
    resourceKind: "thread",
    resourceId: threadId,
  });

  const createGrant = useCreateResourceGrant({
    resourceKind: "thread",
    resourceId: threadId,
  });

  const updateGrant = useUpdateResourceGrant({
    resourceKind: "thread",
    resourceId: threadId,
  });

  const revokeGrant = useRevokeResourceGrant({
    resourceKind: "thread",
    resourceId: threadId,
  });

  const members = useMemo(
    () => membersQuery.data?.members ?? [],
    [membersQuery.data?.members],
  );

  const membersById = useMemo(() => {
    const map = new Map<string, TeamMemberSummary>();

    for (const member of members) {
      map.set(member.userId, member);
    }

    return map;
  }, [members]);

  const activeGrants = useMemo(
    () =>
      (grantsQuery.data?.grants ?? []).filter(
        (grant) => grant.revokedAt === null,
      ),
    [grantsQuery.data?.grants],
  );

  const userGrants = useMemo(
    () => activeGrants.filter((grant) => grant.subjectType === "user"),
    [activeGrants],
  );

  const workspaceGrant = useMemo(
    () => activeGrants.find((grant) => grant.subjectType === "workspace"),
    [activeGrants],
  );

  const eligibleMembers = useMemo(
    () =>
      members.filter(
        (member) =>
          member.userId !== teamMe?.userId &&
          member.removalState !== "removal_pending" &&
          !userGrants.some((grant) => grant.subjectId === member.userId),
      ),
    [members, teamMe?.userId, userGrants],
  );

  if (!hasTeam) {
    return null;
  }

  const serverVisibility = visibilityData?.visibility ?? "private";

  const effectiveRadioMode: ResourceVisibilityMode =
    serverVisibility === "workspace"
      ? "workspace"
      : serverVisibility === "restricted" || draftRestrictedMode
        ? "restricted"
        : "private";

  const isShared =
    serverVisibility === "restricted" || serverVisibility === "workspace";

  const workspaceLabel = teamMe?.workspaceName?.trim() || "Workspace";

  const effectiveWorkspacePermission = toThreadPermission(
    workspaceGrant?.permission ?? workspacePermission,
  );

  const currentSelectedUserId = eligibleMembers.some(
    (member) => member.userId === selectedUserId,
  )
    ? selectedUserId
    : (eligibleMembers[0]?.userId ?? "");

  const isCheckingAny =
    operations.visibilityPhase === "checking" ||
    Object.values(operations.pendingGrantKeys).some(
      (phase) => phase === "checking",
    );

  const handleMutationError = (error: unknown) => {
    if (isAmbiguousSharingError(error)) {
      setErrorMessage(null);

      return;
    }

    setErrorMessage(getSharingErrorMessage(error));
  };

  const handleVisibilityChange = async (value: string) => {
    const nextMode = value as ResourceVisibilityMode;
    setErrorMessage(null);

    if (nextMode === "restricted") {
      setDraftRestrictedMode(true);

      if (serverVisibility === "workspace") {
        try {
          await updateVisibility.mutateAsync({
            mode: "restricted",
            actorUserId: teamMe?.userId,
          });
        } catch (error) {
          handleMutationError(error);
        }
      }

      return;
    }

    setDraftRestrictedMode(false);

    try {
      await updateVisibility.mutateAsync({
        mode: nextMode,
        workspacePermission:
          nextMode === "workspace" ? effectiveWorkspacePermission : undefined,
        actorUserId: teamMe?.userId,
      });
    } catch (error) {
      handleMutationError(error);
    }
  };

  const handleWorkspacePermissionChange = async (value: string) => {
    const nextPermission = toThreadPermission(value);
    setErrorMessage(null);
    setDraftRestrictedMode(false);
    setWorkspacePermission(nextPermission);

    try {
      await updateVisibility.mutateAsync({
        mode: "workspace",
        workspacePermission: nextPermission,
        actorUserId: teamMe?.userId,
      });
    } catch (error) {
      handleMutationError(error);
    }
  };

  const handleAddGrant = async () => {
    const targetMember = membersById.get(currentSelectedUserId);

    if (!targetMember) {
      return;
    }

    setErrorMessage(null);
    setDraftRestrictedMode(false);

    try {
      await createGrant.mutateAsync({
        subjectType: "user",
        subjectId: targetMember.userId,
        permission: selectedPermission,
        expectedMembershipGeneration: targetMember.membershipGeneration ?? 0,
        actorUserId: teamMe?.userId,
      });
    } catch (error) {
      handleMutationError(error);
    }
  };

  const handleUpdateGrant = async (
    grant: ResourceGrantSummary,
    nextValue: string,
  ) => {
    const permission = toThreadPermission(nextValue);

    if (grant.permission === permission) {
      return;
    }

    const member = membersById.get(grant.subjectId);
    setErrorMessage(null);

    try {
      await updateGrant.mutateAsync({
        grantId: grant.id,
        permission,
        expectedMembershipGeneration:
          member?.membershipGeneration ?? grant.membershipGeneration,
      });
    } catch (error) {
      handleMutationError(error);
    }
  };

  const handleRevokeGrant = async (grant: ResourceGrantSummary) => {
    const member = membersById.get(grant.subjectId);
    setErrorMessage(null);

    try {
      await revokeGrant.mutateAsync({
        grantId: grant.id,
        expectedMembershipGeneration:
          member?.membershipGeneration ?? grant.membershipGeneration,
      });
    } catch (error) {
      handleMutationError(error);
    }
  };

  const shareCount = serverVisibility === "restricted" ? userGrants.length : 0;

  const sharedAriaLabel =
    serverVisibility === "workspace"
      ? "Shared chat visibility and access with workspace"
      : shareCount > 0
        ? `Shared chat visibility and access (${shareCount} ${shareCount === 1 ? "person" : "people"})`
        : "Shared chat visibility and access";

  const tooltipText = !isShared
    ? "Share chat · Private"
    : serverVisibility === "workspace"
      ? `Shared with ${workspaceLabel}`
      : shareCount > 0
        ? `Shared with ${shareCount} ${shareCount === 1 ? "person" : "people"}`
        : "Shared chat";

  const triggerButton = (
    <button
      type="button"
      data-thread-visibility-chip=""
      data-thread-visibility-state={isShared ? "shared" : "private"}
      aria-label={
        isShared ? sharedAriaLabel : "Private chat visibility and sharing"
      }
      className={cn(
        "inline-flex shrink-0 cursor-pointer items-center justify-center rounded-md p-0",
        HEADER_ICON_BUTTON_CLASS,
        isShared
          ? "bg-(--timeline-accent)/12 text-(--timeline-accent) ring-1 ring-inset ring-(--timeline-accent)/25 hover:bg-(--timeline-accent)/18 hover:text-(--timeline-accent)"
          : "text-muted-foreground hover:bg-state-hover hover:text-foreground",
        CONTROL_HOVER_TRANSITION,
        FOCUS_RING_CLASS,
        className,
      )}
    >
      {isShared ? (
        <Icon
          name={serverVisibility === "workspace" ? "Globe" : "Users"}
          className={COARSE_POINTER_ICON_SIZE_CLASS}
          aria-hidden="true"
        />
      ) : (
        <ShareGlyph className={COARSE_POINTER_ICON_SIZE_CLASS} />
      )}
    </button>
  );

  return (
    <Popover open={open} onOpenChange={setOpen}>
      {hideTrigger ? (
        <PopoverAnchor asChild>
          <span
            aria-hidden="true"
            className="pointer-events-none size-0 overflow-hidden"
          />
        </PopoverAnchor>
      ) : compact ? (
        <PopoverTrigger asChild>{triggerButton}</PopoverTrigger>
      ) : (
        <Tooltip>
          <TooltipTrigger asChild>
            <PopoverTrigger asChild>{triggerButton}</PopoverTrigger>
          </TooltipTrigger>
          <TooltipContent>{tooltipText}</TooltipContent>
        </Tooltip>
      )}
      <PopoverContent
        align={align}
        sideOffset={6}
        mobileTitle="Share chat"
        className="w-88 max-w-[calc(100vw-2rem)] p-3.5"
      >
        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <p className="text-sm font-medium text-foreground">
                {canManage ? "Share chat" : "Shared chat"}
              </p>
              {!canManage && visibilityData ? (
                <p className="text-xs text-muted-foreground">
                  {formatEffectivePermissionLabel(
                    visibilityData.effectivePermission,
                  )}
                </p>
              ) : null}
            </div>
            {isCheckingAny ? (
              <StatusBadge tone="pending">Checking status</StatusBadge>
            ) : operations.visibilityPhase === "saving" ? (
              <StatusBadge tone="neutral">Saving</StatusBadge>
            ) : null}
          </div>

          {errorMessage ? (
            <div
              role="alert"
              className="flex items-start justify-between gap-2 rounded-lg border border-destructive/30 bg-destructive/8 px-2.5 py-2 text-xs text-destructive-text"
            >
              <span className="min-w-0 flex-1">{errorMessage}</span>
              <button
                type="button"
                aria-label="Dismiss error"
                onClick={() => setErrorMessage(null)}
                className={cn(
                  "shrink-0 cursor-pointer rounded p-0.5 text-destructive-text hover:bg-destructive/12",
                  CONTROL_HOVER_TRANSITION,
                  FOCUS_RING_CLASS,
                )}
              >
                <Icon name="X" className="size-3.5" aria-hidden="true" />
              </button>
            </div>
          ) : null}

          {canManage ? (
            <>
              <RadioGroup
                aria-label="Chat visibility"
                value={effectiveRadioMode}
                onValueChange={handleVisibilityChange}
                className="gap-1.5"
              >
                <label
                  htmlFor={`share-vis-private-${threadId}`}
                  className={cn(
                    "flex cursor-pointer items-start gap-2.5 rounded-lg border px-2.5 py-2",
                    effectiveRadioMode === "private"
                      ? "border-border bg-surface-raised"
                      : "border-transparent hover:bg-state-hover",
                    CONTROL_HOVER_TRANSITION,
                  )}
                >
                  <RadioGroupItem
                    id={`share-vis-private-${threadId}`}
                    value="private"
                    className="mt-0.5"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-medium text-foreground">
                      Private
                    </div>
                    <div className="text-xs text-muted-foreground">
                      Only you can open this chat
                    </div>
                  </div>
                </label>

                <label
                  htmlFor={`share-vis-restricted-${threadId}`}
                  className={cn(
                    "flex cursor-pointer items-start gap-2.5 rounded-lg border px-2.5 py-2",
                    effectiveRadioMode === "restricted"
                      ? "border-border bg-surface-raised"
                      : "border-transparent hover:bg-state-hover",
                    CONTROL_HOVER_TRANSITION,
                  )}
                >
                  <RadioGroupItem
                    id={`share-vis-restricted-${threadId}`}
                    value="restricted"
                    className="mt-0.5"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-medium text-foreground">
                      Specific people
                    </div>
                    <div className="text-xs text-muted-foreground">
                      Only selected teammates can access
                    </div>
                  </div>
                </label>

                <div
                  className={cn(
                    "flex items-start gap-2.5 rounded-lg border px-2.5 py-2",
                    effectiveRadioMode === "workspace"
                      ? "border-border bg-surface-raised"
                      : "border-transparent hover:bg-state-hover",
                    CONTROL_HOVER_TRANSITION,
                  )}
                >
                  <RadioGroupItem
                    id={`share-vis-workspace-${threadId}`}
                    value="workspace"
                    className="mt-0.5"
                  />
                  <div className="flex min-w-0 flex-1 items-center justify-between gap-2">
                    <label
                      htmlFor={`share-vis-workspace-${threadId}`}
                      className="min-w-0 flex-1 cursor-pointer"
                    >
                      <div className="truncate text-xs font-medium text-foreground">
                        Everyone in {workspaceLabel}
                      </div>
                      <div className="text-xs text-muted-foreground">
                        Workspace members can open this chat
                      </div>
                    </label>
                    {effectiveRadioMode === "workspace" ? (
                      <Select
                        value={effectiveWorkspacePermission}
                        onValueChange={handleWorkspacePermissionChange}
                      >
                        <SelectTrigger
                          aria-label={`Permission for everyone in ${workspaceLabel}`}
                          className="h-7 w-28 shrink-0 text-xs"
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="view">Can view</SelectItem>
                          <SelectItem value="comment">Can comment</SelectItem>
                          <SelectItem value="edit">Can edit</SelectItem>
                        </SelectContent>
                      </Select>
                    ) : null}
                  </div>
                </div>
              </RadioGroup>

              {effectiveRadioMode === "restricted" ||
              effectiveRadioMode === "workspace" ||
              userGrants.length > 0 ? (
                <div className="flex flex-col gap-2 border-t border-border-hairline pt-2.5">
                  <div className="text-xs font-medium text-muted-foreground">
                    People with access
                  </div>

                  {eligibleMembers.length > 0 ? (
                    <div className="flex items-center gap-1.5">
                      <Select
                        value={currentSelectedUserId}
                        onValueChange={setSelectedUserId}
                      >
                        <SelectTrigger
                          aria-label="Select teammate"
                          className="h-8 min-w-0 flex-1 text-xs"
                        >
                          <SelectValue placeholder="Choose teammate" />
                        </SelectTrigger>
                        <SelectContent>
                          {eligibleMembers.map((member) => {
                            const display = resolveTeamMemberDisplay(
                              member,
                              member.userId,
                            );

                            return (
                              <SelectItem
                                key={member.userId}
                                value={member.userId}
                              >
                                {display.name}
                              </SelectItem>
                            );
                          })}
                        </SelectContent>
                      </Select>

                      <Select
                        value={selectedPermission}
                        onValueChange={(value) =>
                          setSelectedPermission(toThreadPermission(value))
                        }
                      >
                        <SelectTrigger
                          aria-label="New teammate permission"
                          className="h-8 w-28 shrink-0 text-xs"
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="view">Can view</SelectItem>
                          <SelectItem value="comment">Can comment</SelectItem>
                          <SelectItem value="edit">Can edit</SelectItem>
                        </SelectContent>
                      </Select>

                      <Button
                        type="button"
                        size="sm"
                        disabled={!currentSelectedUserId}
                        onClick={handleAddGrant}
                        className="h-8 shrink-0 px-2.5 text-xs"
                      >
                        Add
                      </Button>
                    </div>
                  ) : null}

                  {userGrants.length > 0 ? (
                    <ul className="flex flex-col gap-1.5">
                      {userGrants.map((grant) => {
                        const display = resolveTeamMemberDisplay(
                          membersById.get(grant.subjectId),
                          grant.subjectId,
                        );

                        const pending = getSharingGrantPendingAction(
                          operations,
                          grant,
                        );

                        const isRowBusy =
                          pending === "checking" || pending === "revoking";

                        const permissionValue = toThreadPermission(
                          grant.permission,
                        );

                        return (
                          <li
                            key={grant.id}
                            className="flex items-center justify-between gap-2 rounded-md px-1 py-1"
                          >
                            <div className="flex min-w-0 flex-1 items-center gap-2">
                              <Avatar className="size-6 shrink-0">
                                {display.avatarUrl ? (
                                  <AvatarImage
                                    src={display.avatarUrl}
                                    alt={display.name}
                                  />
                                ) : null}
                                <AvatarFallback className="text-2xs font-medium text-muted-foreground">
                                  {display.initials}
                                </AvatarFallback>
                              </Avatar>
                              <div className="min-w-0 flex-1">
                                <div className="truncate text-xs font-medium text-foreground">
                                  {display.name}
                                </div>
                                {display.secondaryLabel ? (
                                  <div className="truncate text-2xs text-subtle-foreground">
                                    {display.secondaryLabel}
                                  </div>
                                ) : null}
                              </div>
                            </div>

                            <div className="flex shrink-0 items-center gap-1">
                              {pending === "checking" ? (
                                <StatusBadge tone="pending">
                                  Checking status
                                </StatusBadge>
                              ) : null}
                              <Select
                                value={permissionValue}
                                disabled={isRowBusy}
                                onValueChange={(value) =>
                                  handleUpdateGrant(grant, value)
                                }
                              >
                                <SelectTrigger
                                  aria-label={`Permission for ${display.name}`}
                                  className="h-7 w-27 text-xs"
                                >
                                  <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                  <SelectItem value="view">Can view</SelectItem>
                                  <SelectItem value="comment">
                                    Can comment
                                  </SelectItem>
                                  <SelectItem value="edit">Can edit</SelectItem>
                                </SelectContent>
                              </Select>
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon-xs"
                                disabled={isRowBusy}
                                aria-label={`Remove ${display.name}`}
                                onClick={() => handleRevokeGrant(grant)}
                              >
                                <Icon
                                  name="X"
                                  className="size-3.5"
                                  aria-hidden="true"
                                />
                              </Button>
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  ) : eligibleMembers.length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      No other active teammates available to add.
                    </p>
                  ) : (
                    <p className="text-xs text-muted-foreground">
                      No individual teammates added yet.
                    </p>
                  )}
                </div>
              ) : null}

              <div className="border-t border-border-hairline pt-2">
                <CollapsibleSection
                  title="Activity"
                  open={activityOpen}
                  onOpenChange={setActivityOpen}
                >
                  {activityOpen ? (
                    auditQuery.isLoading ? (
                      <p className="px-2 py-1.5 text-xs text-muted-foreground">
                        Loading activity...
                      </p>
                    ) : auditQuery.isError ? (
                      <p className="px-2 py-1.5 text-xs text-destructive-text">
                        {getSharingErrorMessage(auditQuery.error)}
                      </p>
                    ) : (auditQuery.data?.events.length ?? 0) === 0 ? (
                      <p className="px-2 py-1.5 text-xs text-muted-foreground">
                        No recent sharing activity.
                      </p>
                    ) : (
                      <ul className="flex max-h-40 flex-col gap-1 overflow-y-auto px-2 py-1">
                        {auditQuery.data!.events.map((event) => (
                          <li
                            key={event.id}
                            className="flex flex-col gap-0.5 border-b border-border-hairline pb-1.5 last:border-b-0 last:pb-0"
                          >
                            <span className="text-xs text-foreground">
                              {describeAuditEvent(
                                event,
                                membersById,
                                workspaceLabel,
                              )}
                            </span>
                            <span className="text-2xs text-subtle-foreground">
                              {formatAuditTime(event.createdAt)}
                            </span>
                          </li>
                        ))}
                      </ul>
                    )
                  ) : null}
                </CollapsibleSection>
              </div>
            </>
          ) : (
            <div className="flex flex-col gap-2 border-t border-border-hairline pt-2.5">
              <div className="text-xs text-muted-foreground">
                {serverVisibility === "workspace"
                  ? `Shared with everyone in ${workspaceLabel}`
                  : "Shared with specific teammates"}
              </div>
              {workspaceGrant ? (
                <div className="flex items-center justify-between gap-2 rounded-md bg-surface-recessed px-2.5 py-1.5 text-xs">
                  <span className="font-medium text-foreground">
                    Everyone in {workspaceLabel}
                  </span>
                  <span className="text-muted-foreground">
                    {
                      PERMISSION_LABELS[
                        toThreadPermission(workspaceGrant.permission)
                      ]
                    }
                  </span>
                </div>
              ) : null}
              {userGrants.length > 0 ? (
                <ul className="flex flex-col gap-1.5">
                  {userGrants.map((grant) => {
                    const display = resolveTeamMemberDisplay(
                      membersById.get(grant.subjectId),
                      grant.subjectId,
                    );

                    return (
                      <li
                        key={grant.id}
                        className="flex items-center justify-between gap-2 rounded-md px-1 py-1"
                      >
                        <div className="flex min-w-0 flex-1 items-center gap-2">
                          <Avatar className="size-6 shrink-0">
                            {display.avatarUrl ? (
                              <AvatarImage
                                src={display.avatarUrl}
                                alt={display.name}
                              />
                            ) : null}
                            <AvatarFallback className="text-2xs font-medium text-muted-foreground">
                              {display.initials}
                            </AvatarFallback>
                          </Avatar>
                          <span className="truncate text-xs font-medium text-foreground">
                            {display.name}
                          </span>
                        </div>
                        <span className="shrink-0 text-xs text-muted-foreground">
                          {
                            PERMISSION_LABELS[
                              toThreadPermission(grant.permission)
                            ]
                          }
                        </span>
                      </li>
                    );
                  })}
                </ul>
              ) : !workspaceGrant ? (
                <p className="text-xs text-muted-foreground">
                  Access details are managed by the chat owner.
                </p>
              ) : null}
            </div>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
