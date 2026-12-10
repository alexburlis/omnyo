import { useState } from "react";
import { Link } from "react-router-dom";
import type {
  TeamMemberSummary,
  TeamInviteSummary,
  TeamRole,
} from "@omnyo/server-contract";
import { Button } from "@omnyo/shared-ui/button";
import {
  ConfirmDeleteDialog,
  ConfirmDeleteDialogContent,
} from "@omnyo/shared-ui/confirm-delete-dialog";
import { CopyActionButton } from "@omnyo/shared-ui/copy-button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@omnyo/shared-ui/dialog";
import { FOCUS_RING_CLASS } from "@omnyo/shared-ui/focus-ring";
import { Icon } from "@omnyo/shared-ui/icon";
import { Input } from "@omnyo/shared-ui/input";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { CollapsibleSection } from "@omnyo/shared-ui/section-header";
import { SegmentedControl } from "@omnyo/shared-ui/segmented-control";
import { type ResourceOverflowMenuItem } from "@omnyo/shared-ui/resource-list";
import {
  StatusBadge,
  StatusList,
  StatusRow,
  type StatusTone,
} from "@omnyo/shared-ui/status-row";
import { Switch } from "@omnyo/shared-ui/switch";
import { SettingsSection } from "@/components/ui/settings-section";
import { appToast } from "@/components/ui/app-toast";
import { usePluginList } from "@/hooks/queries/plugin-settings-queries";
import { useSetPluginEnabled } from "@/components/plugin/useSetPluginEnabled";
import {
  isOptimisticTeamInvite,
  type TeamInviteOperation,
  type TeamMemberAssignableRole,
  type TeamMemberOperation,
} from "@/hooks/cache-owners/team-cache-owner";
import { copyToClipboard, copyToClipboardWithToast } from "@/lib/clipboard";
import { getPluginConfigurationRoutePath } from "@/lib/route-paths";
import { usePageBackgroundRefresh } from "@/lib/page-refresh-activity";
import { GitHubAppSettingsSection } from "@/components/settings/GitHubAppSettingsSection";
import {
  TEAM_CHAT_PLUGIN_ID,
  useCreateTeamInvite,
  useRetryTeamMemberRemoval,
  useRevokeTeamInvite,
  useRevokeTeamMember,
  useTeamMe,
  useTeamMembers,
  useTeamOperations,
  useUpdateTeamMe,
  useUpdateTeamMemberRole,
  useUpdateWorkspaceName,
} from "@/lib/team";

const INLINE_LINK_CLASS = cn(
  "rounded-sm font-medium text-foreground underline underline-offset-2",
  FOCUS_RING_CLASS,
);

const ROLE_LABEL: Readonly<Record<TeamRole, string>> = {
  owner: "Owner",
  admin: "Admin",
  member: "Member",
};

const ROLE_BADGE_CLASS: Readonly<Record<TeamRole, string>> = {
  owner: "bg-foreground text-background",
  admin: "border border-foreground bg-transparent text-foreground",
  member: "",
};

const INVITE_ROLE_OPTIONS = [
  { value: "member", label: "Member" },
  { value: "admin", label: "Admin" },
] as const;

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error && error.message.trim().length > 0
    ? error.message
    : fallback;
}

function formatShortDate(ms: number): string {
  try {
    return new Date(ms).toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
      year: "numeric",
    });
  } catch {
    return "";
  }
}

function RoleBadge({ role }: { role: TeamRole }) {
  return (
    <StatusBadge tone="neutral" className={ROLE_BADGE_CLASS[role]}>
      {ROLE_LABEL[role]}
    </StatusBadge>
  );
}

function MemberAvatar({ member }: { member: TeamMemberSummary }) {
  if (member.avatarUrl) {
    return (
      <img
        src={member.avatarUrl}
        alt=""
        className="size-6 shrink-0 rounded-full border border-border object-cover"
      />
    );
  }

  const initial = (member.displayName || member.handle || "?")
    .trim()
    .slice(0, 1)
    .toUpperCase();

  return (
    <span
      aria-hidden="true"
      className="flex size-6 shrink-0 items-center justify-center rounded-full border border-border bg-surface-recessed text-xs font-medium text-foreground"
    >
      {initial}
    </span>
  );
}

interface InviteStatus {
  label: string;
  tone: StatusTone;
  open: boolean;
  error?: string;
}

function inviteStatus(
  invite: TeamInviteSummary,
  operation: TeamInviteOperation | undefined,
): InviteStatus {
  if (operation?.phase === "checking") {
    return { label: "Checking status", tone: "pending", open: false };
  }

  if (operation !== undefined || isOptimisticTeamInvite(invite)) {
    return {
      label: invite.expectedEmail ? "Sending" : "Creating",
      tone: "pending",
      open: false,
    };
  }

  if (invite.revokedAt !== null) {
    return { label: "Revoked", tone: "neutral", open: false };
  }

  if (invite.acceptedAt !== null) {
    return {
      label: invite.acceptedByHandle
        ? `Joined as @${invite.acceptedByHandle}`
        : "Joined",
      tone: "success",
      open: false,
    };
  }

  if (invite.expiresAt <= Date.now()) {
    return { label: "Expired", tone: "neutral", open: false };
  }

  if (invite.deliveryStatus === "failed") {
    return {
      label: "Email not delivered",
      tone: "error",
      open: true,
      error:
        "The invitation email couldn't be delivered. Revoke this invite and send a new one, or check the address.",
    };
  }

  if (invite.deliveryStatus === "sent") {
    return { label: "Email sent", tone: "pending", open: true };
  }

  if (invite.deliveryStatus === "pending") {
    return { label: "Sending email", tone: "pending", open: true };
  }

  return { label: "Waiting to join", tone: "pending", open: true };
}

function inviteTitle(invite: TeamInviteSummary): string {
  if (invite.expectedEmail) return invite.expectedEmail;

  if (invite.expectedGithubLogin)
    return `GitHub @${invite.expectedGithubLogin}`;

  return "Anyone with the link";
}

function MemberRow({
  member,
  operation,
  isSelf,
  canChangeRole,
  canRemove,
  onChangeRole,
  onRemove,
  onRetryRemoval,
}: {
  member: TeamMemberSummary;
  operation: TeamMemberOperation | undefined;
  isSelf: boolean;
  canChangeRole: boolean;
  canRemove: boolean;
  onChangeRole: (role: TeamMemberAssignableRole) => void;
  onRemove: () => void;
  onRetryRemoval: () => void;
}) {
  const checking = operation?.phase === "checking";
  const removalPending = member.removalState === "removal_pending";
  const busy = operation !== undefined;

  const tone: StatusTone = checking
    ? "pending"
    : removalPending
      ? "warning"
      : "neutral";

  const status = checking
    ? "Checking status"
    : removalPending
      ? "Removal pending"
      : undefined;

  const detail = checking
    ? "Confirming the last change with the server."
    : removalPending
      ? `${member.displayName} can no longer open this workspace. Their sign-in is removed once Connect is reachable.`
      : [
          member.githubLogin ? `GitHub ${member.githubLogin}` : null,
          `Joined ${formatShortDate(member.joinedAt)}`,
        ]
          .filter((part) => part !== null)
          .join(" · ");

  const actions = checking ? undefined : removalPending ? (
    canRemove ? (
      <Button
        type="button"
        size="xs"
        variant="soft"
        disabled={busy}
        onClick={onRetryRemoval}
      >
        {busy ? "Retrying…" : "Retry removal"}
      </Button>
    ) : undefined
  ) : canChangeRole || canRemove ? (
    <>
      {canChangeRole ? (
        <Button
          type="button"
          size="xs"
          variant="soft"
          disabled={busy}
          onClick={() =>
            onChangeRole(member.role === "admin" ? "member" : "admin")
          }
        >
          {member.role === "admin" ? "Make member" : "Make admin"}
        </Button>
      ) : null}
      {canRemove ? (
        <Button
          type="button"
          size="xs"
          variant={canChangeRole ? "ghost" : "soft"}
          disabled={busy}
          aria-label={`Remove ${member.displayName}`}
          onClick={onRemove}
        >
          Remove
        </Button>
      ) : null}
    </>
  ) : undefined;

  return (
    <StatusRow
      tone={tone}
      className="[&>span:first-child]:w-6"
      leading={<MemberAvatar member={member} />}
      title={member.displayName}
      status={status}
      meta={[
        <RoleBadge key="role" role={member.role} />,
        `@${member.handle}`,
        isSelf ? "You" : null,
      ]}
      detail={detail}
      actions={actions}
      contextMenuLabel={member.displayName}
      contextMenuItems={[
        {
          label: `Copy @${member.handle}`,
          icon: "Copy",
          onSelect: () =>
            void copyToClipboardWithToast(`@${member.handle}`, {
              successMessage: "Copied handle",
            }),
        },
        ...(!checking && removalPending && canRemove
          ? [
              { kind: "separator" as const },
              {
                label: busy ? "Retrying…" : "Retry removal",
                icon: "RotateCcw" as const,
                disabled: busy,
                onSelect: onRetryRemoval,
              },
            ]
          : !checking && !removalPending && (canChangeRole || canRemove)
            ? [
                { kind: "separator" as const },
                ...(canChangeRole
                  ? [
                      {
                        label:
                          member.role === "admin"
                            ? "Make member"
                            : "Make admin",
                        icon: "Shield" as const,
                        disabled: busy,
                        onSelect: () =>
                          onChangeRole(
                            member.role === "admin" ? "member" : "admin",
                          ),
                      },
                    ]
                  : []),
                ...(canRemove
                  ? [
                      {
                        label: `Remove ${member.displayName}`,
                        icon: "Trash2" as const,
                        tone: "destructive" as const,
                        disabled: busy,
                        onSelect: onRemove,
                      },
                    ]
                  : []),
              ]
            : []),
      ]}
    />
  );
}

export function TeamSettingsPage() {
  const teamMeQuery = useTeamMe();
  const teamMembersQuery = useTeamMembers();
  const operations = useTeamOperations();
  const pluginsQuery = usePluginList({ enabled: true, full: true });
  usePageBackgroundRefresh(
    "settings-team",
    teamMeQuery.isFetching ||
      teamMembersQuery.isFetching ||
      pluginsQuery.isFetching,
  );
  const setPluginEnabled = useSetPluginEnabled();
  const updateTeamMe = useUpdateTeamMe();
  const updateWorkspace = useUpdateWorkspaceName();
  const createInvite = useCreateTeamInvite();
  const revokeInvite = useRevokeTeamInvite();
  const revokeMember = useRevokeTeamMember();
  const retryRemoval = useRetryTeamMemberRemoval();
  const updateRole = useUpdateTeamMemberRole();

  const teamMe = teamMeQuery.data;
  const isOwner = teamMe?.role === "owner";
  const canManageMembers = isOwner || teamMe?.role === "admin";
  const connectPaired = teamMe?.connectPaired === true;
  const roster = teamMembersQuery.data;
  const members = roster?.members ?? [];
  const invites = roster?.invites ?? [];

  const isSolo =
    teamMe !== undefined &&
    !teamMe.hasTeam &&
    !connectPaired &&
    members.length <= 1 &&
    invites.length === 0;

  const teamChatPlugin = (pluginsQuery.data?.plugins ?? []).find(
    (plugin) => plugin.id === TEAM_CHAT_PLUGIN_ID,
  );

  const [workspaceNameDraft, setWorkspaceNameDraft] = useState<string | null>(
    null,
  );

  const [displayNameDraft, setDisplayNameDraft] = useState<string | null>(null);
  const [handleDraft, setHandleDraft] = useState<string | null>(null);
  const [inviteDialogOpen, setInviteDialogOpen] = useState(false);
  const [inviteEmail, setInviteEmail] = useState("");

  const [inviteRole, setInviteRole] =
    useState<TeamMemberAssignableRole>("member");

  const [expectedGithubLogin, setExpectedGithubLogin] = useState("");
  const [inviteNote, setInviteNote] = useState("");
  const [inviteMoreOpen, setInviteMoreOpen] = useState(false);
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [latestInviteId, setLatestInviteId] = useState<string | null>(null);

  const [teamChatOptimistic, setTeamChatOptimistic] = useState<boolean | null>(
    null,
  );

  const [justEnabledTeamChat, setJustEnabledTeamChat] = useState(false);

  const [memberToRemove, setMemberToRemove] =
    useState<TeamMemberSummary | null>(null);

  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  if (
    teamMe === undefined &&
    (teamMeQuery.isLoading || teamMeQuery.isFetching)
  ) {
    return (
      <section aria-label="Team" className="space-y-6">
        <div>
          <h2 className="text-base font-semibold">Team</h2>
          <p className="mt-1 text-sm text-subtle-foreground">
            Loading team settings…
          </p>
        </div>
      </section>
    );
  }

  const workspaceLabel =
    roster?.workspaceName ?? teamMe?.workspaceName ?? "this workspace";

  const effectiveWorkspaceName =
    workspaceNameDraft ??
    roster?.workspaceName ??
    teamMe?.workspaceName ??
    "Team";

  const effectiveDisplayName = displayNameDraft ?? teamMe?.displayName ?? "";
  const effectiveHandle = handleDraft ?? teamMe?.handle ?? "";

  const latestJoinUrl =
    latestInviteId === null
      ? undefined
      : operations.inviteLinks[latestInviteId];

  const handleSaveWorkspaceName = async (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = effectiveWorkspaceName.trim();

    if (!trimmed) return;
    const previousDraft = workspaceNameDraft;
    setErrorMessage(null);
    setWorkspaceNameDraft(null);

    try {
      await updateWorkspace.mutateAsync({ name: trimmed });
      appToast.success("Workspace name updated");
    } catch (error) {
      setWorkspaceNameDraft(previousDraft);
      setErrorMessage(errorText(error, "Couldn't update workspace name."));
    }
  };

  const handleSaveProfile = async (event: React.FormEvent) => {
    event.preventDefault();
    const trimmedName = effectiveDisplayName.trim();
    const trimmedHandle = effectiveHandle.trim().replace(/^@+/u, "");

    if (!trimmedName || !trimmedHandle) return;
    const previousDisplayNameDraft = displayNameDraft;
    const previousHandleDraft = handleDraft;
    setErrorMessage(null);
    setDisplayNameDraft(null);
    setHandleDraft(null);

    try {
      await updateTeamMe.mutateAsync({
        displayName: trimmedName,
        handle: trimmedHandle,
      });
      appToast.success("Profile updated");
    } catch (error) {
      setDisplayNameDraft(previousDisplayNameDraft);
      setHandleDraft(previousHandleDraft);
      setErrorMessage(errorText(error, "Couldn't update profile."));
    }
  };

  const handleCreateInvite = async (event: React.FormEvent) => {
    event.preventDefault();

    const draft = {
      email: inviteEmail,
      role: inviteRole,
      githubLogin: expectedGithubLogin,
      note: inviteNote,
    };

    const email = draft.email.trim().toLowerCase();
    const githubLogin = draft.githubLogin.trim().replace(/^@+/u, "");
    const note = draft.note.trim();

    setInviteError(null);
    setErrorMessage(null);
    setInviteDialogOpen(false);
    setInviteEmail("");
    setInviteRole("member");
    setExpectedGithubLogin("");
    setInviteNote("");

    try {
      const created = await createInvite.mutateAsync({
        expectedEmail: email || null,
        expectedGithubLogin: githubLogin || null,
        role: isOwner ? draft.role : "member",
        note: note || null,
      });

      setLatestInviteId(created.joinUrl === null ? null : created.invite.id);
      void pluginsQuery.refetch();

      if (created.joinUrl === null) {
        appToast.message(
          email
            ? `Invite created for ${email}. The link is in their email.`
            : "Invite created. Its link can't be shown again, so revoke it and create a new one if you need the link.",
        );
      } else if (email && created.invite.deliveryStatus === "failed") {
        appToast.warning(
          `The email to ${email} couldn't be delivered. Copy the link and share it yourself.`,
        );
      } else {
        appToast.success(
          email ? `Invite sent to ${email}` : "Invite link ready to copy",
        );
      }
    } catch (error) {
      setInviteEmail(draft.email);
      setInviteRole(draft.role);
      setExpectedGithubLogin(draft.githubLogin);
      setInviteNote(draft.note);
      setInviteError(errorText(error, "Couldn't create the invite."));
      setInviteDialogOpen(true);
    }
  };

  const effectiveTeamChatEnabled =
    teamChatOptimistic ?? teamChatPlugin?.enabled ?? false;

  const handleToggleTeamChat = async (enabled: boolean) => {
    const previousOptimistic = teamChatOptimistic;
    setTeamChatOptimistic(enabled);
    setErrorMessage(null);

    try {
      await setPluginEnabled(TEAM_CHAT_PLUGIN_ID, enabled);
      await pluginsQuery.refetch();
      setTeamChatOptimistic(null);
      setJustEnabledTeamChat(enabled);
      appToast.success(enabled ? "Team Chat enabled" : "Team Chat disabled");
    } catch (error) {
      setTeamChatOptimistic(previousOptimistic);
      setErrorMessage(errorText(error, "Couldn't update Team Chat state."));
    }
  };

  const handleRevokeInvite = async (inviteId: string) => {
    setErrorMessage(null);

    try {
      await revokeInvite.mutateAsync({ inviteId });
    } catch (error) {
      setErrorMessage(errorText(error, "Couldn't revoke the invite."));
    }
  };

  const handleChangeRole = async (
    member: TeamMemberSummary,
    role: TeamMemberAssignableRole,
  ) => {
    if (operations.members[member.userId] !== undefined) return;
    setErrorMessage(null);

    try {
      await updateRole.mutateAsync({
        userId: member.userId,
        role,
        ...(member.membershipGeneration === undefined
          ? {}
          : { expectedMembershipGeneration: member.membershipGeneration }),
      });
    } catch (error) {
      setErrorMessage(errorText(error, "Couldn't change the role."));
    }
  };

  const reportRemoval = (
    member: TeamMemberSummary,
    removalState: "removal_pending" | "removed",
  ) => {
    if (removalState === "removed") {
      appToast.success(`${member.displayName} removed`);
    } else {
      appToast.warning(
        `${member.displayName} can no longer open this workspace. Removal finishes when Connect is reachable.`,
      );
    }
  };

  const handleConfirmRemoveMember = async () => {
    if (!memberToRemove) return;
    const target = memberToRemove;
    setMemberToRemove(null);

    if (operations.members[target.userId] !== undefined) return;
    setErrorMessage(null);

    try {
      const result = await revokeMember.mutateAsync({ userId: target.userId });
      reportRemoval(target, result.removalState);
    } catch (error) {
      setErrorMessage(errorText(error, "Couldn't remove the member."));
    }
  };

  const handleRetryRemoval = async (member: TeamMemberSummary) => {
    if (operations.members[member.userId] !== undefined) return;
    setErrorMessage(null);

    try {
      const result = await retryRemoval.mutateAsync({
        userId: member.userId,
        ...(member.membershipGeneration === undefined
          ? {}
          : { expectedMembershipGeneration: member.membershipGeneration }),
      });

      reportRemoval(member, result.removalState);
    } catch (error) {
      setErrorMessage(errorText(error, "Couldn't finish the removal."));
    }
  };

  const connectLink = (
    <Link
      to={getPluginConfigurationRoutePath({ pluginId: "connect" })}
      className={INLINE_LINK_CLASS}
    >
      Set up Connect
    </Link>
  );

  return (
    <section aria-label="Team" className="space-y-6">
      <div>
        <h2 className="text-base font-semibold">Team</h2>
        <p className="mt-1 text-sm text-subtle-foreground">
          {isSolo
            ? "Your profile and workspace."
            : isOwner
              ? "Manage your workspace, teammates and invites."
              : canManageMembers
                ? `Invite and remove members of ${workspaceLabel}.`
                : `Signed in to ${workspaceLabel}`}
        </p>
      </div>

      {errorMessage ? (
        <div
          role="alert"
          className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive-text"
        >
          {errorMessage}
        </div>
      ) : null}

      {isOwner ? (
        <SettingsSection title="Workspace">
          <div className="space-y-4">
            <form
              onSubmit={(event) => {
                void handleSaveWorkspaceName(event);
              }}
              className="flex flex-wrap items-end gap-3"
            >
              <label className="min-w-56 flex-1 space-y-1.5">
                <span className="text-xs font-medium text-subtle-foreground">
                  Workspace name
                </span>
                <Input
                  value={effectiveWorkspaceName}
                  onChange={(event) =>
                    setWorkspaceNameDraft(event.target.value)
                  }
                  placeholder="Acme Team"
                  aria-label="Workspace name"
                />
              </label>
              <Button
                type="submit"
                size="sm"
                variant="outline"
                disabled={effectiveWorkspaceName.trim().length === 0}
              >
                Save
              </Button>
            </form>

            {teamChatPlugin !== undefined ? (
              <div className="space-y-3 border-t border-border-hairline pt-3">
                <div className="flex items-center justify-between gap-4">
                  <div>
                    <p className="text-sm font-medium">Team Chat</p>
                    <p className="text-xs text-muted-foreground">
                      Built-in channels, direct messages, threads, and file
                      sharing for your team.
                    </p>
                  </div>
                  <div className="flex items-center gap-3">
                    {effectiveTeamChatEnabled ? (
                      <Link
                        to="/plugins/team-chat/chat/import"
                        className="text-xs font-medium text-accent-ink hover:underline"
                      >
                        Import from Slack
                      </Link>
                    ) : null}
                    <Switch
                      aria-label="Enable Team Chat"
                      checked={effectiveTeamChatEnabled}
                      onCheckedChange={(checked) => {
                        void handleToggleTeamChat(checked);
                      }}
                    />
                  </div>
                </div>
                {effectiveTeamChatEnabled && justEnabledTeamChat ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-border bg-surface-recessed px-3 py-2 text-xs">
                    <span className="text-subtle-foreground">
                      Team Chat is ready. Migrating from Slack? Import active
                      channels and teammates now.
                    </span>
                    <Link
                      to="/plugins/team-chat/chat/import"
                      className="font-medium text-accent-ink hover:underline"
                    >
                      Import from Slack →
                    </Link>
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        </SettingsSection>
      ) : null}

      <SettingsSection title="Your profile">
        <form
          onSubmit={(event) => {
            void handleSaveProfile(event);
          }}
          className="space-y-3"
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="space-y-1.5">
              <span className="text-xs font-medium text-subtle-foreground">
                Display name
              </span>
              <Input
                value={effectiveDisplayName}
                onChange={(event) => setDisplayNameDraft(event.target.value)}
                aria-label="Display name"
              />
            </label>
            <label className="space-y-1.5">
              <span className="text-xs font-medium text-subtle-foreground">
                Handle
              </span>
              <Input
                value={effectiveHandle}
                onChange={(event) => setHandleDraft(event.target.value)}
                aria-label="Handle"
              />
            </label>
          </div>
          <div className="flex justify-end">
            <Button
              type="submit"
              size="sm"
              variant="outline"
              disabled={
                effectiveDisplayName.trim().length === 0 ||
                effectiveHandle.trim().length === 0
              }
            >
              Save profile
            </Button>
          </div>
        </form>
      </SettingsSection>

      {isSolo ? (
        isOwner ? (
          <SettingsSection title="Teammates">
            <p className="text-sm text-muted-foreground">
              You're working on your own. To invite teammates, {connectLink}.
            </p>
          </SettingsSection>
        ) : null
      ) : (
        <>
          <SettingsSection title="Members" bodyClassName="overflow-hidden p-0">
            {teamMembersQuery.isLoading ? (
              <p className="px-4 py-3.5 text-sm text-muted-foreground">
                Loading members…
              </p>
            ) : members.length === 0 ? (
              <p className="px-4 py-3.5 text-sm text-muted-foreground">
                Only you are in this workspace so far.
              </p>
            ) : (
              <StatusList label="Members" variant="plain">
                {members.map((member) => {
                  const removable =
                    member.role !== "owner" &&
                    (isOwner || (canManageMembers && member.role === "member"));

                  return (
                    <MemberRow
                      key={member.userId}
                      member={member}
                      operation={operations.members[member.userId]}
                      isSelf={member.userId === teamMe?.userId}
                      canChangeRole={
                        isOwner && connectPaired && member.role !== "owner"
                      }
                      canRemove={removable}
                      onChangeRole={(role) => {
                        void handleChangeRole(member, role);
                      }}
                      onRemove={() => setMemberToRemove(member)}
                      onRetryRemoval={() => {
                        void handleRetryRemoval(member);
                      }}
                    />
                  );
                })}
              </StatusList>
            )}
          </SettingsSection>

          {canManageMembers ? (
            <SettingsSection
              title="Invites"
              description={
                isOwner
                  ? "Invite by email or share a single-use link."
                  : "Invite members by email or share a single-use link."
              }
              actionPlacement="inline"
              action={
                <Button
                  type="button"
                  size="sm"
                  disabled={!connectPaired}
                  onClick={() => {
                    setInviteError(null);
                    setInviteDialogOpen(true);
                  }}
                >
                  <Icon name="Plus" aria-hidden />
                  Invite teammate
                </Button>
              }
              bodyClassName="overflow-hidden p-0"
            >
              {!connectPaired ? (
                <p className="border-b border-border-hairline px-4 py-2.5 text-xs text-muted-foreground">
                  Connect is off, so new invites are paused. {connectLink}
                </p>
              ) : null}

              {latestJoinUrl ? (
                <div className="flex items-center gap-2 border-b border-border-hairline bg-surface-recessed py-1.5 pl-4 pr-2">
                  <code className="min-w-0 flex-1 truncate font-mono text-xs">
                    {latestJoinUrl}
                  </code>
                  <CopyActionButton
                    text={latestJoinUrl}
                    label="Copy invite link"
                    idleLabel="Copy link"
                    variant="soft"
                    size="xs"
                    className="text-foreground"
                    onCopyText={(text) => copyToClipboard({ text })}
                  />
                </div>
              ) : null}

              {invites.length === 0 ? (
                <p className="px-4 py-3.5 text-sm text-muted-foreground">
                  No invites yet.
                </p>
              ) : (
                <StatusList label="Invites" variant="plain">
                  {invites.map((invite) => {
                    const status = inviteStatus(
                      invite,
                      operations.invites[invite.id],
                    );

                    const joinUrl = operations.inviteLinks[invite.id];
                    const showCopy = status.open && joinUrl !== undefined;

                    const inviteContextMenuItems: ResourceOverflowMenuItem[] = [
                      ...(showCopy
                        ? [
                            {
                              label: "Copy invite link",
                              icon: "Copy" as const,
                              onSelect: () =>
                                void copyToClipboardWithToast(joinUrl, {
                                  successMessage: "Copied invite link",
                                }),
                            },
                          ]
                        : []),
                      {
                        label: "Copy invite name",
                        icon: "Copy",
                        onSelect: () =>
                          void copyToClipboardWithToast(inviteTitle(invite), {
                            successMessage: "Copied invite name",
                          }),
                      },
                      ...(status.open
                        ? [
                            { kind: "separator" as const },
                            {
                              label: "Revoke invite",
                              icon: "Trash2" as const,
                              tone: "destructive" as const,
                              onSelect: () =>
                                void handleRevokeInvite(invite.id),
                            },
                          ]
                        : []),
                    ];

                    return (
                      <StatusRow
                        key={invite.id}
                        tone={status.tone}
                        title={inviteTitle(invite)}
                        status={status.label}
                        contextMenuLabel={inviteTitle(invite)}
                        contextMenuItems={inviteContextMenuItems}
                        meta={[
                          invite.role === "admin" ? (
                            <RoleBadge key="role" role="admin" />
                          ) : null,
                          invite.note,
                        ]}
                        detail={
                          isOptimisticTeamInvite(invite)
                            ? undefined
                            : `Created ${formatShortDate(invite.createdAt)} · Expires ${formatShortDate(invite.expiresAt)}`
                        }
                        error={status.error}
                        actions={
                          status.open ? (
                            <>
                              {showCopy ? (
                                <CopyActionButton
                                  text={joinUrl}
                                  label={`Copy invite link for ${inviteTitle(invite)}`}
                                  idleLabel="Copy link"
                                  variant="soft"
                                  size="xs"
                                  className="text-foreground"
                                  onCopyText={(text) =>
                                    copyToClipboard({ text })
                                  }
                                />
                              ) : null}
                              <Button
                                type="button"
                                size="xs"
                                variant={showCopy ? "ghost" : "soft"}
                                aria-label={`Revoke invite for ${inviteTitle(invite)}`}
                                onClick={() =>
                                  void handleRevokeInvite(invite.id)
                                }
                              >
                                Revoke
                              </Button>
                            </>
                          ) : undefined
                        }
                      />
                    );
                  })}
                </StatusList>
              )}
            </SettingsSection>
          ) : null}

          {canManageMembers ? (
            <GitHubAppSettingsSection teamMe={teamMe} />
          ) : null}
        </>
      )}

      <Dialog
        open={inviteDialogOpen}
        onOpenChange={(open) => {
          setInviteDialogOpen(open);

          if (!open) setInviteError(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Invite a teammate</DialogTitle>
            <DialogDescription>
              Enter an email to send the invitation, or leave it empty to get a
              single-use link you can share yourself.
            </DialogDescription>
          </DialogHeader>
          <form
            id="create-team-invite-form"
            onSubmit={(event) => {
              void handleCreateInvite(event);
            }}
            className="space-y-3"
          >
            {inviteError ? (
              <p role="alert" className="text-xs text-destructive-text">
                {inviteError}
              </p>
            ) : null}
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-subtle-foreground">
                Email address
              </span>
              <Input
                type="email"
                autoComplete="off"
                value={inviteEmail}
                onChange={(event) => setInviteEmail(event.target.value)}
                placeholder="teammate@example.com"
              />
              <span className="block text-xs text-muted-foreground">
                Only this address can accept the invitation.
              </span>
            </label>
            {isOwner ? (
              <div className="space-y-1.5">
                <span className="block text-xs font-medium text-subtle-foreground">
                  Role
                </span>
                <SegmentedControl
                  ariaLabel="Role"
                  size="sm"
                  value={inviteRole}
                  onValueChange={setInviteRole}
                  options={INVITE_ROLE_OPTIONS}
                />
                <span className="block text-xs text-muted-foreground">
                  {inviteRole === "admin"
                    ? "Admins can invite and remove members."
                    : "Members can use the workspace but not manage people."}
                </span>
              </div>
            ) : null}
            <CollapsibleSection
              title="More options"
              open={inviteMoreOpen}
              onOpenChange={setInviteMoreOpen}
              headerClassName="-mx-1.5"
              contentClassName="space-y-3 px-px pb-px pt-1"
            >
              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-subtle-foreground">
                  GitHub username
                </span>
                <Input
                  value={expectedGithubLogin}
                  onChange={(event) =>
                    setExpectedGithubLogin(event.target.value)
                  }
                  placeholder="octocat"
                  tabIndex={inviteMoreOpen ? undefined : -1}
                />
                <span className="block text-xs text-muted-foreground">
                  Restricts the invite to this GitHub account.
                </span>
              </label>
              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-subtle-foreground">
                  Note
                </span>
                <Input
                  value={inviteNote}
                  onChange={(event) => setInviteNote(event.target.value)}
                  placeholder="Designer, product lead"
                  tabIndex={inviteMoreOpen ? undefined : -1}
                />
              </label>
            </CollapsibleSection>
          </form>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setInviteDialogOpen(false)}
            >
              Cancel
            </Button>
            <Button type="submit" form="create-team-invite-form">
              {inviteEmail.trim() ? "Send invite" : "Create invite link"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDeleteDialog
        open={memberToRemove !== null}
        onOpenChange={(open) => {
          if (!open) setMemberToRemove(null);
        }}
      >
        <ConfirmDeleteDialogContent
          intent="consequence"
          title={`Remove ${memberToRemove?.displayName ?? "member"}?`}
          description={`${memberToRemove?.displayName ?? "This member"} (@${memberToRemove?.handle ?? ""}) loses access to this workspace right away, in every browser and on every device. Their Team Chat messages stay under their name.`}
          confirmLabel="Remove member"
          pending={false}
          onConfirm={() => {
            void handleConfirmRemoveMember();
          }}
          onCancel={() => setMemberToRemove(null)}
        />
      </ConfirmDeleteDialog>
    </section>
  );
}
