import { useState } from "react";
import { Link } from "react-router-dom";
import type {
  TeamMemberSummary,
  TeamInviteSummary,
} from "@omnyo/server-contract";
import { Button } from "@omnyo/shared-ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@omnyo/shared-ui/dialog";
import { Icon } from "@omnyo/shared-ui/icon";
import { Input } from "@omnyo/shared-ui/input";
import { Switch } from "@omnyo/shared-ui/switch";
import { SettingsSection } from "@/components/ui/settings-section";
import { appToast } from "@/components/ui/app-toast";
import { usePluginList } from "@/hooks/queries/plugin-settings-queries";
import { useSetPluginEnabled } from "@/components/plugin/useSetPluginEnabled";
import { copyToClipboardWithToast } from "@/lib/clipboard";
import { getPluginConfigurationRoutePath } from "@/lib/route-paths";
import {
  TEAM_CHAT_PLUGIN_ID,
  useCreateTeamInvite,
  useRevokeTeamInvite,
  useRevokeTeamMember,
  useTeamMe,
  useTeamMembers,
  useUpdateTeamMe,
  useUpdateTeamMemberRole,
  useUpdateWorkspaceName,
} from "@/lib/team";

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

function inviteStatusLabel(invite: TeamInviteSummary): {
  label: string;
  tone: "pending" | "accepted" | "revoked" | "expired";
} {
  if (invite.revokedAt !== null) {
    return { label: "Revoked", tone: "revoked" };
  }

  if (invite.acceptedAt !== null) {
    return {
      label: invite.acceptedByHandle
        ? `Accepted by @${invite.acceptedByHandle}`
        : "Accepted",
      tone: "accepted",
    };
  }

  if (invite.expiresAt <= Date.now()) {
    return { label: "Expired", tone: "expired" };
  }

  return { label: "Pending", tone: "pending" };
}

function MemberAvatar({ member }: { member: TeamMemberSummary }) {
  if (member.avatarUrl) {
    return (
      <img
        src={member.avatarUrl}
        alt={member.displayName}
        className="size-8 shrink-0 rounded-full border border-border object-cover"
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
      className="flex size-8 shrink-0 items-center justify-center rounded-full border border-border bg-surface-recessed text-xs font-medium text-foreground"
    >
      {initial}
    </span>
  );
}

export function TeamSettingsPage() {
  const teamMeQuery = useTeamMe();
  const teamMembersQuery = useTeamMembers();
  const pluginsQuery = usePluginList({ enabled: true, full: true });
  const setPluginEnabled = useSetPluginEnabled();
  const updateTeamMe = useUpdateTeamMe();
  const updateWorkspace = useUpdateWorkspaceName();
  const createInvite = useCreateTeamInvite();
  const revokeInvite = useRevokeTeamInvite();
  const revokeMember = useRevokeTeamMember();
  const updateRole = useUpdateTeamMemberRole();

  const teamMe = teamMeQuery.data;
  const isOwner = teamMe?.role === "owner";
  const canManageMembers = isOwner || teamMe?.role === "admin";
  const connectPaired = teamMe?.connectPaired === true;
  const roster = teamMembersQuery.data;

  const teamChatPlugin = (pluginsQuery.data?.plugins ?? []).find(
    (plugin) => plugin.id === TEAM_CHAT_PLUGIN_ID,
  );

  const [workspaceNameDraft, setWorkspaceNameDraft] = useState<string | null>(
    null,
  );

  const [displayNameDraft, setDisplayNameDraft] = useState<string | null>(null);
  const [handleDraft, setHandleDraft] = useState<string | null>(null);
  const [inviteDialogOpen, setInviteDialogOpen] = useState(false);
  const [expectedGithubLogin, setExpectedGithubLogin] = useState("");
  const [inviteNote, setInviteNote] = useState("");
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [latestJoinUrl, setLatestJoinUrl] = useState<string | null>(null);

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

  const effectiveWorkspaceName =
    workspaceNameDraft ??
    roster?.workspaceName ??
    teamMe?.workspaceName ??
    "Team";

  const effectiveDisplayName = displayNameDraft ?? teamMe?.displayName ?? "";
  const effectiveHandle = handleDraft ?? teamMe?.handle ?? "";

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
      setErrorMessage(
        error instanceof Error
          ? error.message
          : "Couldn't update workspace name.",
      );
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
      setErrorMessage(
        error instanceof Error ? error.message : "Couldn't update profile.",
      );
    }
  };

  const handleCreateInvite = async (event: React.FormEvent) => {
    event.preventDefault();
    setInviteError(null);
    setErrorMessage(null);

    try {
      const created = await createInvite.mutateAsync({
        expectedGithubLogin: expectedGithubLogin.trim() || null,
        note: inviteNote.trim() || null,
      });

      setLatestJoinUrl(created.joinUrl);
      setExpectedGithubLogin("");
      setInviteNote("");
      setInviteDialogOpen(false);
      await pluginsQuery.refetch();
      appToast.success("Invite link created");
    } catch (error) {
      setInviteError(
        error instanceof Error ? error.message : "Couldn't create invite.",
      );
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
      setErrorMessage(
        error instanceof Error
          ? error.message
          : "Couldn't update Team Chat state.",
      );
    }
  };

  const handleRevokeInvite = async (inviteId: string) => {
    setErrorMessage(null);

    try {
      await revokeInvite.mutateAsync({ inviteId });
      appToast.success("Invite revoked");
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : "Couldn't revoke invite.",
      );
    }
  };

  const handleConfirmRemoveMember = async () => {
    if (!memberToRemove) return;
    const target = memberToRemove;
    setMemberToRemove(null);
    setErrorMessage(null);

    try {
      await revokeMember.mutateAsync({ userId: target.userId });
      appToast.success("Member removed and devices revoked");
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : "Couldn't remove member.",
      );
    }
  };

  return (
    <section aria-label="Team" className="space-y-6">
      <div>
        <h2 className="text-base font-semibold">Team</h2>
        <p className="mt-1 text-sm text-subtle-foreground">
          {isOwner
            ? "Manage your workspace, teammates, and GitHub invites."
            : `Signed in to ${roster?.workspaceName ?? teamMe?.workspaceName ?? "this workspace"}`}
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
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-surface-recessed px-3 py-2 text-xs">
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

      <SettingsSection title="Members">
        {teamMembersQuery.isLoading ? (
          <p className="text-sm text-muted-foreground">Loading members…</p>
        ) : (roster?.members.length ?? 0) === 0 ? (
          <p className="text-sm text-muted-foreground">
            Only you are in this workspace so far.
          </p>
        ) : (
          <ul className="divide-y divide-border-hairline rounded-lg border border-border">
            {roster?.members.map((member) => (
              <li
                key={member.userId}
                className="flex flex-wrap items-center justify-between gap-3 px-3 py-2.5"
              >
                <div className="flex min-w-0 items-center gap-3">
                  <MemberAvatar member={member} />
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-sm font-medium">
                        {member.displayName}
                      </span>
                      <span className="text-xs text-muted-foreground">
                        @{member.handle}
                      </span>
                      <span className="rounded bg-surface-recessed px-1.5 py-0.5 text-xs font-medium capitalize text-subtle-foreground">
                        {member.role}
                      </span>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {member.githubLogin
                        ? `GitHub: ${member.githubLogin} · `
                        : ""}
                      Joined {formatShortDate(member.joinedAt)}
                    </p>
                  </div>
                </div>
                {isOwner && connectPaired && member.role !== "owner" ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={updateRole.isPending}
                    onClick={() =>
                      updateRole.mutate(
                        {
                          userId: member.userId,
                          role: member.role === "admin" ? "member" : "admin",
                        },
                        {
                          onError: (error) => setErrorMessage(error.message),
                          onSuccess: () => setErrorMessage(null),
                        },
                      )
                    }
                  >
                    {member.role === "admin" ? "Make member" : "Make admin"}
                  </Button>
                ) : null}
                {(isOwner && member.role !== "owner") ||
                (canManageMembers && member.role === "member") ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setMemberToRemove(member)}
                  >
                    Remove
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </SettingsSection>

      {canManageMembers ? (
        <SettingsSection title="Invites">
          <div className="space-y-3">
            {!connectPaired ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-surface-recessed px-3 py-2 text-xs">
                <span className="text-muted-foreground">
                  Turn on Omnyo connect before creating GitHub invite links.
                </span>
                <Link
                  to={getPluginConfigurationRoutePath({ pluginId: "connect" })}
                  className="font-medium text-foreground underline underline-offset-2"
                >
                  Set up Connect
                </Link>
              </div>
            ) : null}

            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-muted-foreground">
                Invite links are single-use and sign teammates in with GitHub.
              </p>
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
                Create Invite
              </Button>
            </div>

            {latestJoinUrl ? (
              <div className="flex items-center gap-2 rounded-lg border border-border bg-surface-recessed py-1.5 pl-3 pr-1.5">
                <code className="min-w-0 flex-1 truncate font-mono text-xs">
                  {latestJoinUrl}
                </code>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => void copyToClipboardWithToast(latestJoinUrl)}
                >
                  Copy Link
                </Button>
              </div>
            ) : null}

            {(roster?.invites.length ?? 0) === 0 ? (
              <p className="text-sm text-muted-foreground">
                No invites created yet.
              </p>
            ) : (
              <ul className="divide-y divide-border-hairline rounded-lg border border-border">
                {roster?.invites.map((invite) => {
                  const status = inviteStatusLabel(invite);

                  return (
                    <li
                      key={invite.id}
                      className="flex flex-wrap items-center justify-between gap-3 px-3 py-2.5"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-medium">
                            {invite.expectedGithubLogin
                              ? `GitHub: @${invite.expectedGithubLogin}`
                              : "Anyone with invite link"}
                          </span>
                          <span className="rounded bg-surface-recessed px-1.5 py-0.5 text-xs font-medium text-subtle-foreground">
                            {status.label}
                          </span>
                        </div>
                        <p className="text-xs text-muted-foreground">
                          {invite.note ? `${invite.note} · ` : ""}
                          Created {formatShortDate(invite.createdAt)} · Expires{" "}
                          {formatShortDate(invite.expiresAt)}
                        </p>
                      </div>
                      <div className="flex items-center gap-1.5">
                        {status.tone === "pending" ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() => void handleRevokeInvite(invite.id)}
                          >
                            Revoke
                          </Button>
                        ) : null}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </SettingsSection>
      ) : null}

      <Dialog
        open={inviteDialogOpen}
        onOpenChange={(open) => {
          setInviteDialogOpen(open);

          if (!open) setInviteError(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Create team invite</DialogTitle>
            <DialogDescription>
              Generate a tracked GitHub invite link for one teammate.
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
                Expected GitHub username (optional)
              </span>
              <Input
                value={expectedGithubLogin}
                onChange={(event) => setExpectedGithubLogin(event.target.value)}
                placeholder="octocat"
              />
            </label>
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-subtle-foreground">
                Note (optional)
              </span>
              <Input
                value={inviteNote}
                onChange={(event) => setInviteNote(event.target.value)}
                placeholder="Designer / Product lead"
              />
            </label>
          </form>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setInviteDialogOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              form="create-team-invite-form"
              disabled={createInvite.isPending}
            >
              {createInvite.isPending ? "Creating…" : "Create invite"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={memberToRemove !== null}
        onOpenChange={(open) => {
          if (!open) setMemberToRemove(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              Remove {memberToRemove?.displayName ?? "member"}?
            </DialogTitle>
            <DialogDescription>
              Removing {memberToRemove?.displayName ?? "this member"} (@
              {memberToRemove?.handle}) immediately revokes all of their active
              browser sessions and mobile devices. Their existing Team Chat
              messages remain intact under their attribution.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setMemberToRemove(null)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              onClick={() => {
                void handleConfirmRemoveMember();
              }}
            >
              Remove member
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
