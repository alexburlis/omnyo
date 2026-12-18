import { experimental_useAppNavigate, useRpc } from "@omnyo/plugin-sdk/app";
import type {
  publicationContract,
  PublicationChoices,
} from "../../shared/publication";
import { useState, type ReactNode } from "react";
import { experimental_ProviderIcon as ProviderIcon } from "@omnyo/plugin-sdk/app";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { WorkItemDetail, WorkSession } from "../../shared/work-contract";
import { errorMessage } from "../../shared/errors";
import { Hint } from "../../components/hint";
import { TaskActivity } from "../activity/task-activity";
import { WorkLifecycleTrack } from "./lifecycle-track";
import { personInitials, useProviderName } from "./people";
import { formatRelativeTime } from "../activity/time";
import {
  WORK_COPY,
  WORK_DETAIL_COPY,
  WORK_LIFECYCLE_STEPS,
  approveRepositoryLabel,
  chatOpenRestriction,
  checksFailedLabel,
  passedChecksLabel,
  reviewPrLabel,
  reviewRequestedLabel,
} from "./copy";
import { WorkGlyph } from "./icons";
import { NO_MILESTONE, type WorkMilestoneInfo } from "./model";

export interface WorkDetailProps {
  detail: WorkItemDetail;
  session: WorkSession;
  now: number;
  onClose: () => void;
  onOpenTaskPage: () => void;
  onOpenChat: (threadId: string) => void;
  onOwnerChange: (userId: string | null) => void | Promise<void>;
  /** The item's project milestones, in milestone order. */
  milestones: readonly Pick<WorkMilestoneInfo, "id" | "name">[];
  onMilestoneChange: (milestoneId: string | null) => void | Promise<void>;
  onFollowEvidence: () => void | Promise<void>;
  onReviewPr: (url: string) => void;
  onLinkPullRequest: (url: string) => void | Promise<void>;
  onUnlinkPullRequest?: (repo: string, number: number) => void | Promise<void>;
  onRefresh?: () => void | Promise<void>;
  onApproveRepository?: (repo: string) => void | Promise<void>;
  activity?: ReactNode;
}

/** A piece of delivery evidence's time as "3d ago", with the exact moment on hover. */
function EvidenceTime({ at, now }: { at: string; now: number }) {
  const age = formatRelativeTime(at, now);

  return (
    <time
      dateTime={at}
      title={age === "" ? undefined : new Date(at).toLocaleString()}
    >
      {age === "" ? at : age}
    </time>
  );
}

function PrivateChecks({ detail }: { detail: WorkItemDetail }) {
  const rpc = useRpc<typeof publicationContract>();
  const nav = experimental_useAppNavigate();

  const [state, set] = useState<
    | { kind: "closed" | "checking" | "held" }
    | { kind: "ready"; choices: PublicationChoices["findings"] }
  >({ kind: "closed" });

  async function review() {
    if (!detail.appProjectId) return;
    set({ kind: "checking" });

    try {
      const data = await rpc.call("workChoices", {
        taskId: detail.id,
        projectId: detail.projectId,
        appProjectId: detail.appProjectId,
      });

      const choices = data?.findings.filter((f) => f.pull);
      set(choices?.length ? { kind: "ready", choices } : { kind: "held" });
    } catch {
      set({ kind: "held" });
    }
  }

  return (
    <div className="space-y-1">
      <Button
        variant="outline"
        className="h-auto min-h-7 text-xs pointer-coarse:min-h-11"
        disabled={state.kind === "checking"}
        onClick={review}
      >
        Investigate privately
      </Button>
      <p role="status">
        {state.kind === "held"
          ? "No current shared failure could be verified. Check the assignment and private pull request watch."
          : state.kind === "checking"
            ? "Checking the shared references…"
            : ""}
      </p>
      {state.kind === "ready" &&
        state.choices.map(
          ({ watchId, head, pull }) =>
            pull && (
              <Button
                key={watchId}
                variant="outline"
                className="h-auto min-h-7 max-w-full whitespace-normal text-xs [overflow-wrap:anywhere] pointer-coarse:min-h-11"
                onClick={() =>
                  nav.toPluginPanel("workspace-github", {
                    subPath:
                      "pulls/" +
                      pull.repo +
                      "/" +
                      pull.number +
                      "/work/" +
                      encodeURIComponent(detail.id),
                  })
                }
              >
                Review {pull.repo} #{pull.number} · {head}
              </Button>
            ),
        )}
    </div>
  );
}

export function WorkDetail({
  detail,
  session,
  now,
  onClose,
  onOpenTaskPage,
  onOpenChat,
  onOwnerChange,
  milestones,
  onMilestoneChange,
  onFollowEvidence,
  onReviewPr,
  onLinkPullRequest,
  onUnlinkPullRequest,
  onRefresh,
  onApproveRepository,
  activity,
}: WorkDetailProps) {
  const [ownerOpen, setOwnerOpen] = useState(false);
  const [url, setUrl] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<ReadonlySet<string>>(() => new Set());

  const run = (key: string, action: () => void | Promise<void>) => {
    if (pending.has(key)) return;
    setPending((current) => new Set(current).add(key));
    setError(null);
    void Promise.resolve()
      .then(action)
      .catch((cause: unknown) => setError(errorMessage(cause)))
      .finally(() =>
        setPending((current) => {
          const next = new Set(current);
          next.delete(key);

          return next;
        }),
      );
  };

  const ownerName = detail.owner?.displayName ?? WORK_DETAIL_COPY.noOwner;
  const review = detail.needsReview;
  const delegateName = useProviderName(detail.delegate?.providerId ?? null);
  const current = detail.milestone;

  // INVARIANT: the item's own milestone stays selectable while the summary that lists milestones is loading.
  const milestoneOptions =
    current !== null && !milestones.some(({ id }) => id === current.id)
      ? [current, ...milestones]
      : milestones;

  return (
    <aside
      aria-label={detail.key}
      className="flex h-full min-h-0 flex-col border-l border-border bg-card"
    >
      <header className="flex items-center gap-2 border-b border-border-hairline px-4 py-3 text-xs">
        <span
          aria-hidden
          className="size-2.5 shrink-0 rounded-sm"
          style={{ backgroundColor: detail.projectColor }}
        />
        <span className="font-medium">{detail.key}</span>
        {review ? (
          <span className="text-attention-text">
            {" "}
            · {WORK_COPY.needsYourReview}
          </span>
        ) : null}
        <div className="ml-auto flex gap-1">
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={WORK_DETAIL_COPY.openTaskPage}
            onClick={onOpenTaskPage}
          >
            <WorkGlyph name="external" />
          </Button>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={WORK_DETAIL_COPY.close}
            onClick={onClose}
          >
            <WorkGlyph name="close" />
          </Button>
        </div>
      </header>
      <div
        className="min-h-0 flex-1 overflow-y-auto p-4"
        data-work-inspector-scroll=""
      >
        <h2 className="text-lg font-semibold leading-snug">{detail.title}</h2>
        <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
          <Popover open={ownerOpen} onOpenChange={setOwnerOpen}>
            <PopoverTrigger asChild>
              <button
                type="button"
                aria-label={WORK_DETAIL_COPY.owner}
                aria-busy={pending.has("owner")}
                disabled={pending.has("owner")}
                className="flex items-center gap-1.5 rounded-md px-1 py-0.5 hover:bg-state-hover"
              >
                <Avatar className="size-5">
                  <AvatarImage src={detail.owner?.avatarUrl ?? undefined} />
                  <AvatarFallback className="text-2xs">
                    {detail.owner
                      ? personInitials(detail.owner.displayName)
                      : "–"}
                  </AvatarFallback>
                </Avatar>
                <span>{ownerName}</span>
                <span className="text-muted-foreground">
                  {WORK_DETAIL_COPY.owner}
                </span>
              </button>
            </PopoverTrigger>
            <PopoverContent align="start" className="w-52 p-1">
              {[
                ...session.members.map((member) => ({
                  id: member.userId,
                  name: member.displayName,
                })),
                { id: null, name: WORK_DETAIL_COPY.noOwner },
              ].map((member) => (
                <button
                  key={member.id ?? "none"}
                  type="button"
                  className="block w-full rounded-sm px-2 py-1.5 text-left text-sm hover:bg-state-hover"
                  onClick={() => {
                    setOwnerOpen(false);
                    run("owner", () => onOwnerChange(member.id));
                  }}
                >
                  {member.name}
                </button>
              ))}
            </PopoverContent>
          </Popover>
          {detail.delegate ? (
            <span className="flex items-center gap-1.5">
              {detail.delegate.providerId ? (
                <ProviderIcon
                  providerKind="agent"
                  provider={{ id: detail.delegate.providerId }}
                  className="size-4 rounded-sm"
                />
              ) : (
                <WorkGlyph name="progress" className="size-4" />
              )}
              {delegateName}
              <span className="text-muted-foreground">
                {WORK_DETAIL_COPY.delegate}
              </span>
            </span>
          ) : null}
        </div>
        {detail.responsibility && (
          <div className="mt-2 space-y-1 break-words text-xs">
            <p>
              Responsible ·{" "}
              {detail.responsibility.bot ??
                detail.responsibility.human ??
                "Unassigned"}
            </p>
            {detail.responsibility.proposal && (
              <p>Proposed bot · {detail.responsibility.proposal}</p>
            )}
            {detail.responsibility.pending && (
              <p>Transfer pending. Worker actions are on hold.</p>
            )}
            {session.currentUser.role === "owner" &&
              detail.appProjectId &&
              detail.responsibility.bot &&
              !detail.responsibility.pending && (
                <PrivateChecks key={detail.id} detail={detail} />
              )}
            <details>
              <summary className="cursor-pointer py-2">Shared changes</summary>
              {detail.responsibility.history.map((entry, i) => (
                <div key={i} className="mt-2">
                  <p>
                    {entry.actor} · {entry.action} ·{" "}
                    {new Date(entry.at).toLocaleString()}
                  </p>
                  {entry.fields.map((f) => (
                    <p key={f.label} className="whitespace-pre-wrap">
                      {f.label} · {f.after}
                    </p>
                  ))}
                </div>
              ))}
            </details>
          </div>
        )}
        <div className="mt-2 flex items-center gap-2 text-xs">
          <span className="text-muted-foreground" aria-hidden="true">
            <WorkGlyph name="milestone" className="size-3.5" />
          </span>
          <Select
            disabled={pending.has("milestone")}
            value={current?.id ?? NO_MILESTONE}
            onValueChange={(value) =>
              run("milestone", () =>
                onMilestoneChange(value === NO_MILESTONE ? null : value),
              )
            }
          >
            <SelectTrigger
              size="sm"
              aria-label={WORK_COPY.milestone}
              aria-busy={pending.has("milestone")}
              className="h-7 w-auto min-w-0 max-w-full gap-1.5 text-xs"
              data-work-milestone-select=""
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NO_MILESTONE}>
                {WORK_COPY.noMilestone}
              </SelectItem>
              {milestoneOptions.map((milestone) => (
                <SelectItem key={milestone.id} value={milestone.id}>
                  {milestone.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <section
          aria-label="Delivery evidence"
          className="mt-4 space-y-1 text-xs leading-5 [overflow-wrap:anywhere]"
        >
          <p>
            Work · {detail.status.replaceAll("_", " ")} ·{" "}
            <EvidenceTime
              at={detail.statusChangedAt ?? detail.updatedAt}
              now={now}
            />
          </p>
          {detail.pullRequests
            .filter((pr) => pr.access === "approved")
            .map((pr) => (
              <div key={pr.url}>
                <Button
                  className="h-auto min-h-7 max-w-full whitespace-normal text-left pointer-coarse:min-h-11"
                  size="xs"
                  variant="ghost"
                  onClick={() => onReviewPr(pr.url)}
                >
                  {pr.repo} #{pr.number} · Review ·{" "}
                  {pr.reviewDecision ?? "Unknown"} ·{" "}
                  {pr.fetchedAt === null ? (
                    "Not checked"
                  ) : (
                    <EvidenceTime at={pr.fetchedAt} now={now} />
                  )}
                </Button>
                {pr.reviewSummary && (
                  <p>
                    {pr.reviewSummary.submitted?.length ?? "Unknown"} recent
                    reviews · {pr.reviewSummary.unresolved?.length ?? "Unknown"}{" "}
                    unresolved threads
                    {!pr.reviewSummary.threadsComplete ? " (partial)" : ""}
                    {!pr.reviewSummary.requestsComplete
                      ? " · Partial reviewer list"
                      : ""}
                  </p>
                )}
                {pr.state === "merged" && (
                  <p>
                    Merge ·{" "}
                    {pr.mergedAt === null ? (
                      "Time unknown"
                    ) : (
                      <EvidenceTime at={pr.mergedAt} now={now} />
                    )}{" "}
                    {pr.mergeCommitSha && (
                      <Button
                        size="xs"
                        variant="ghost"
                        className="min-h-7 pointer-coarse:min-h-11"
                        aria-label={`Open merge commit ${pr.mergeCommitSha} for ${pr.repo} #${pr.number}`}
                        onClick={() =>
                          onReviewPr(
                            `https://github.com/${pr.repo}/commit/${pr.mergeCommitSha}`,
                          )
                        }
                      >
                        {pr.mergeCommitSha.slice(0, 12)}
                      </Button>
                    )}
                  </p>
                )}
                {pr.state === "merged" &&
                  !detail.deploymentHistory?.some(
                    (row) =>
                      row.status === "verified" &&
                      row.repo === pr.repo &&
                      row.number === pr.number,
                  ) && (
                    <p>
                      Deployment unknown ·{" "}
                      {detail.deploySource?.repo.toLowerCase() ===
                      pr.repo.toLowerCase()
                        ? (detail.deploySourceIssue ??
                          `No verified deployment to ${detail.deploySource.environment}. Refresh the source.`)
                        : "No matching deployment source."}
                    </p>
                  )}
              </div>
            ))}
          {detail.outstandingReviews?.map((item) => (
            <p key={item.id}>
              {item.label}{" "}
              {item.threadId && (
                <Button
                  size="xs"
                  variant="ghost"
                  className="min-h-7 pointer-coarse:min-h-11"
                  onClick={() => onOpenChat(item.threadId!)}
                >
                  Open {item.label}
                </Button>
              )}
            </p>
          ))}
          {detail.deploymentHistory?.map((row, index) => (
            <p key={index}>
              {row.status === "historical" ? "Previous deployment" : "Deployed"}{" "}
              · {row.environment} ·{" "}
              <EvidenceTime at={row.deployedAt} now={now} /> · {row.ancestry} ·{" "}
              {row.repo} #{row.number}
              <Button
                size="xs"
                variant="ghost"
                className="min-h-7 pointer-coarse:min-h-11"
                aria-label={`Open deployed commit ${row.deploySha} for ${row.repo} #${row.number} deployment ${row.deploymentId}`}
                onClick={() =>
                  onReviewPr(
                    `https://github.com/${row.repo}/commit/${row.deploySha}`,
                  )
                }
              >
                {row.deploySha.slice(0, 12)}
              </Button>
            </p>
          ))}
        </section>
        <WorkLifecycleTrack
          steps={WORK_LIFECYCLE_STEPS}
          currentIndex={detail.lifecycleIndex}
          attention={Boolean(review)}
          ariaLabel={WORK_DETAIL_COPY.lifecycle}
          className="mt-5"
        />
        {review ? (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-x-2 gap-y-1 rounded-xl border border-attention/30 bg-attention/10 px-2.5 py-1.5 text-xs leading-5">
            <span className="text-attention-text">
              {reviewRequestedLabel(
                review.requestedAt === null
                  ? null
                  : formatRelativeTime(review.requestedAt, now),
              )}
            </span>
            <Button size="xs" onClick={() => onReviewPr(review.url)}>
              {reviewPrLabel(review.number)}
            </Button>
          </div>
        ) : null}
        {error ? (
          <p role="alert" className="mt-3 text-xs text-destructive-text">
            {error}
          </p>
        ) : null}
        <Tabs defaultValue="activity" className="mt-5">
          <TabsList aria-label={detail.key} className="w-full">
            <TabsTrigger value="activity" className="flex-1">
              {WORK_DETAIL_COPY.activity}
            </TabsTrigger>
            <TabsTrigger value="chats" className="flex-1">
              {WORK_DETAIL_COPY.chats} {detail.chats.length}
            </TabsTrigger>
            <TabsTrigger value="pr" className="flex-1">
              {WORK_DETAIL_COPY.pr}
            </TabsTrigger>
            <TabsTrigger value="deploys" className="flex-1">
              {WORK_DETAIL_COPY.deploys}
            </TabsTrigger>
          </TabsList>
          <TabsContent value="activity">
            {activity !== undefined ? (
              activity
            ) : (
              <TaskActivity taskId={detail.id} />
            )}
          </TabsContent>
          <TabsContent value="chats">
            <div className="space-y-2">
              {detail.chats.map((chat) => {
                const canOpen =
                  chat.canOpen &&
                  chat.ownerUserId === session.currentUser.userId;

                const restriction = chatOpenRestriction(
                  chat.ownerName ?? WORK_DETAIL_COPY.noOwner,
                );

                const open = (
                  <Button
                    size="xs"
                    variant="soft"
                    disabled={!canOpen}
                    onClick={() => {
                      if (canOpen) onOpenChat(chat.threadId);
                    }}
                  >
                    {WORK_DETAIL_COPY.openChat}
                  </Button>
                );

                return (
                  <div
                    key={chat.threadId}
                    className="flex items-center gap-2 border-b border-border-hairline py-2 text-xs"
                  >
                    {chat.providerId ? (
                      <ProviderIcon
                        providerKind="agent"
                        provider={{ id: chat.providerId }}
                        className="size-4 rounded-sm"
                      />
                    ) : (
                      <WorkGlyph name="progress" className="size-4" />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-medium">{chat.title}</div>
                      <div className="text-muted-foreground">
                        {chat.ownerName} ·{" "}
                        {chat.statusKnown
                          ? chat.liveStatus
                          : WORK_COPY.chatUnknown}
                      </div>
                    </div>
                    {canOpen ? (
                      open
                    ) : (
                      <Hint label={restriction}>
                        <span
                          tabIndex={0}
                          aria-label={restriction}
                          className="inline-flex"
                        >
                          {open}
                        </span>
                      </Hint>
                    )}
                  </div>
                );
              })}
            </div>
          </TabsContent>
          <TabsContent value="pr">
            {onRefresh ? (
              <Button
                size="xs"
                variant="ghost"
                disabled={pending.has("refresh")}
                onClick={() => run("refresh", onRefresh)}
              >
                {pending.has("refresh")
                  ? "Refreshing…"
                  : WORK_DETAIL_COPY.refresh}
              </Button>
            ) : null}
            {detail.pullRequests.map((pr) => (
              <section
                key={`${pr.repo}#${pr.number}`}
                className="space-y-2 border-b border-border-hairline py-3 text-xs"
              >
                <div className="font-medium">
                  {pr.repo} #{pr.number}
                  {pr.access === "approved" && pr.title ? ` · ${pr.title}` : ""}
                </div>
                {pr.access === "not_approved" ? (
                  <>
                    <p className="text-muted-foreground">
                      {session.currentUser.role === "owner"
                        ? WORK_COPY.repositoryNotConnectedBody
                        : WORK_COPY.memberRepositoryNotConnectedBody}
                    </p>
                    {session.currentUser.role === "owner" &&
                    onApproveRepository ? (
                      <Button
                        size="xs"
                        variant="soft"
                        disabled={pending.has(`approve:${pr.repo}`)}
                        onClick={() =>
                          run(`approve:${pr.repo}`, () =>
                            onApproveRepository(pr.repo),
                          )
                        }
                      >
                        {pending.has(`approve:${pr.repo}`)
                          ? "Connecting…"
                          : approveRepositoryLabel(pr.repo)}
                      </Button>
                    ) : null}
                  </>
                ) : (
                  <>
                    <div>{pr.state}</div>
                    <div>
                      {pr.fetchError ??
                        (pr.checks.state === "failing"
                          ? checksFailedLabel(pr.checks.failed ?? 0)
                          : pr.checks.state === "passing"
                            ? pr.checks.total === null
                              ? WORK_DETAIL_COPY.checksPassing
                              : passedChecksLabel(
                                  pr.checks.total,
                                  pr.checks.total,
                                )
                            : pr.checks.state === "pending"
                              ? WORK_COPY.checksRunning
                              : WORK_DETAIL_COPY.noChecks)}
                    </div>
                    {pr.reviewDecision ? <div>{pr.reviewDecision}</div> : null}
                    {pr.reviewRequests.map((request) => (
                      <div key={`${request.kind}:${request.login}`}>
                        {reviewRequestedLabel(
                          request.requestedAt === null
                            ? null
                            : formatRelativeTime(request.requestedAt, now),
                        )}{" "}
                        · {request.login}
                      </div>
                    ))}
                  </>
                )}
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="xs"
                    variant="soft"
                    onClick={() => onReviewPr(pr.url)}
                  >
                    {WORK_DETAIL_COPY.openOnGithub}
                  </Button>
                  {onUnlinkPullRequest ? (
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={pending.has(`unlink:${pr.repo}:${pr.number}`)}
                      onClick={() =>
                        run(`unlink:${pr.repo}:${pr.number}`, () =>
                          onUnlinkPullRequest(pr.repo, pr.number),
                        )
                      }
                    >
                      {pending.has(`unlink:${pr.repo}:${pr.number}`)
                        ? "Unlinking…"
                        : WORK_DETAIL_COPY.unlinkPullRequest}
                    </Button>
                  ) : null}
                </div>
              </section>
            ))}
            <form
              className="mt-3 flex flex-wrap gap-2"
              onSubmit={(event) => {
                event.preventDefault();

                if (!url.trim()) return;
                run("link", async () => {
                  await onLinkPullRequest(url.trim());
                  setUrl((current) => (current === url ? "" : current));
                });
              }}
            >
              <Input
                aria-label={WORK_DETAIL_COPY.linkPullRequest}
                value={url}
                onChange={(event) => setUrl(event.target.value)}
                className="min-w-0 flex-1"
              />
              <Button
                size="xs"
                type="submit"
                disabled={pending.has("link") || !url.trim()}
              >
                {pending.has("link")
                  ? "Linking…"
                  : WORK_DETAIL_COPY.linkPullRequest}
              </Button>
            </form>
          </TabsContent>
          <TabsContent value="deploys">
            <p className="py-2 text-xs text-muted-foreground">
              {detail.deploySource
                ? `${detail.deploySource.environment} on ${detail.deploySource.repo}`
                : WORK_COPY.noDeploySource}
            </p>
            {detail.deploys.map((deploy) => (
              <div
                key={`${deploy.repo}#${deploy.number}:${deploy.environment}`}
                className="space-y-1 border-b border-border-hairline py-3 text-xs"
              >
                <p className="font-medium">
                  {deploy.repo} #{deploy.number}
                </p>
                <p>
                  {deploy.error ??
                    (deploy.state === "live"
                      ? (deploy.label ?? deploy.environment)
                      : WORK_COPY.notReleased)}
                </p>
                <p className="text-muted-foreground">
                  {WORK_DETAIL_COPY.checked} ·{" "}
                  {formatRelativeTime(deploy.checkedAt, now)}
                </p>
              </div>
            ))}
          </TabsContent>
        </Tabs>
      </div>
      <footer className="flex items-center justify-between gap-2 border-t border-border-hairline px-4 py-3 text-xs text-muted-foreground">
        <span>
          {detail.statusSource === "manual"
            ? WORK_DETAIL_COPY.statusManual
            : WORK_DETAIL_COPY.statusDerived}
        </span>
        {detail.statusSource === "manual" ? (
          <Button
            size="xs"
            variant="ghost"
            disabled={pending.has("follow")}
            onClick={() => run("follow", onFollowEvidence)}
          >
            {WORK_DETAIL_COPY.followEvidence}
          </Button>
        ) : null}
      </footer>
    </aside>
  );
}
