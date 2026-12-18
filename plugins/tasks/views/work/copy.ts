import type {
  DeploySourceCheck,
  WorkStage,
  WorkView,
  WorkWindowDays,
} from "../../shared/work-contract";

export const WORK_STAGE_NAMES: Record<WorkStage, string> = {
  backlog: "Backlog",
  todo: "To do",
  in_progress: "In progress",
  in_review: "In review",
  done: "Done",
  merged: "Merged",
  live: "Deployed",
};

export const WORK_STAGE_WINDOWED: ReadonlySet<WorkStage> = new Set([
  "done",
  "merged",
  "live",
]);

/** The Merged and Deployed window as a short note: "7 days", or nothing for All time. */
export function windowNote(windowDays: WorkWindowDays): string | null {
  return windowDays === null ? null : `${windowDays} days`;
}

/** A stage's name, with the window for Merged and Deployed: "Merged · 7 days". */
export function stageLabel(
  stage: WorkStage,
  windowDays: WorkWindowDays,
): string {
  const note = WORK_STAGE_WINDOWED.has(stage) ? windowNote(windowDays) : null;

  return note === null
    ? WORK_STAGE_NAMES[stage]
    : `${WORK_STAGE_NAMES[stage]} · ${note}`;
}

const EMPTY_LANE: Record<Exclude<WorkStage, "merged" | "live">, string> = {
  backlog: "Nothing parked.",
  todo: "Nothing queued.",
  in_progress: "No chats or branches under way.",
  in_review: "No pull requests waiting.",
  done: "No completed tasks.",
};

export function emptyLaneLabel(
  stage: WorkStage,
  windowDays: WorkWindowDays,
): string {
  if (stage !== "merged" && stage !== "live") return EMPTY_LANE[stage];
  const verb = stage === "merged" ? "merged" : "released";

  return windowDays === null
    ? `Nothing ${verb} yet.`
    : `Nothing ${verb} in the last ${windowDays} days.`;
}

export const WORK_VIEW_LABELS: Record<WorkView, string> = {
  all: "Active work",
  needs_review: "Needs my review",
  in_progress: "In progress",
  in_review: "In review",
  merged: "Merged",
  live: "Deployed",
  backlog: "Backlog",
  everything: "All items",
};

export const WORK_LIFECYCLE_STEPS = [
  "Chat",
  "Branch",
  "PR",
  "Checks",
  "Review",
  "Merged",
  "Released",
];

export const WORK_DETAIL_COPY = {
  openTaskPage: "Open task page",
  openChat: "Open chat",
  refresh: "Refresh",
  unlinkPullRequest: "Unlink pull request",
  checksPassing: "Checks passing",
  noChecks: "No checks",
  checked: "Last checked",
  close: "Close",
  owner: "owner",
  delegate: "delegate",
  noOwner: "No owner",
  followEvidence: "Follow evidence",
  statusManual: "Status set by hand",
  statusDerived: "Status follows evidence",
  linkPullRequest: "Link a pull request",
  openOnGithub: "Open on GitHub",
  activity: "Activity",
  chats: "Chats",
  pr: "PR",
  deploys: "Deploys",
  lifecycle: "Lifecycle",
};

export const DEPLOY_SOURCE_COPY = {
  title: "Connect a deploy source",
  description:
    "Work shows when a successful GitHub deployment included the merge commit.",
  repository: "Repository",
  repositoryPlaceholder: "owner/repo",
  environment: "Environment",
  checkAndSave: "Check and save",
  cancel: "Cancel",
  remove: "Remove deploy source",
};

export const WORK_COPY = {
  title: "Work",
  me: "Me",
  everyone: "Everyone",
  whoseWork: "Whose work",
  views: "Views",
  projects: "Projects",
  manage: "Manage",
  everyonesWork: "Everyone's work",
  myWork: "My work",
  reviewsWaiting: "Reviews waiting on me",
  board: "Board",
  list: "List",
  layout: "Layout",
  filters: "Filters",
  clearFilters: "Clear filters",
  display: "Display",
  density: "Density",
  comfortable: "Comfortable",
  compact: "Compact",
  search: "Find by title, key or owner",
  searchLabel: "Find work",
  openSearch: "Find work",
  newItem: "New item",
  owner: "Owner",
  noOwner: "No owner",
  priority: "Priority",
  signal: "Signal",
  needsMe: "Needs me",
  failingChecks: "Failing checks",
  chatRunningFilter: "Chat running",
  waitingOnRelease: "Waiting on release",
  recentActivity: "Recent activity",
  sort: "Order",
  groupBy: "Group by",
  groupNone: "None",
  milestone: "Milestone",
  project: "Project",
  mergedAndLive: "Merged and Deployed",
  sevenDays: "7 days",
  thirtyDays: "30 days",
  allTime: "All time",
  resetDisplay: "Reset to defaults",
  savedForView: "Saved for this view",
  lastStage: "At least one stage stays on.",
  noMilestone: "No milestone",
  showMore: "Show 40 more",
  boardLabel: "Work board",
  boardKeys:
    "Use the arrow keys to move between items, Enter to open one and M to move it to another stage.",
  listKeys:
    "Use the up and down arrow keys to move between items, Enter to open one and M to move it to another stage.",
  stages: "Stages",
  setByDeploys: "Set by deploys",
  open: "Open",
  openTaskPage: "Open task page",
  moveTo: "Move to",
  followEvidence: "Follow evidence",
  movedDescription: "Status is now set by hand.",
  undo: "Undo",
  backToWork: "Back to Work",
  loadingWork: "Loading work",
  emptyScopeTitle: "Nothing in flight",
  emptyScopeBody:
    "Work shows up here when a chat starts, a branch appears or a pull request opens.",
  noMatchTitle: "No items match",
  loadErrorTitle: "Couldn't load Work",
  refreshError: "Couldn't refresh Work.",
  tryAgain: "Try again",
  githubUnavailable:
    "GitHub evidence is unavailable, so stages may be out of date.",
  needsYourReview: "Needs your review",
  reviewRequested: "Review requested",
  statusUnreadable: "Status unreadable",
  chatRunningState: "Chat running",
  waiting: "Waiting",
  noGithubLogin:
    "Omnyo doesn't know your GitHub username yet, so review requests can't be matched to you.",
  noReviews: "No reviews are waiting on you.",
  truncated: "Showing the first 500 items. Narrow the scope to see the rest.",
  githubMissing: "GitHub CLI unavailable on the server",
  githubSignedOut: "GitHub CLI is signed out on the server",
  githubHint:
    "Install GitHub CLI on the machine running Omnyo and sign in with gh auth login.",
  deploySource: "Deploy source",
  connectDeploySource: "Connect a deploy source",
  askOwnerDeploySource: "Ask the workspace owner to connect a deploy source.",
  ghostLive: "Connect a deploy source to see what reached production",
  connect: "Connect",
  noDeploySource: "No deploy source",
  notReleased: "Deployment unknown",
  repositoryNotConnected: "Repository not connected",
  repositoryNotConnectedBody: "This repository isn't connected to Work.",
  memberRepositoryNotConnectedBody:
    "This repository isn't connected to Work. Ask the workspace owner to add it.",
  chatUnknown: "Chat status unknown",
  checksRunning: "Checks running",
  checksFailed: "Checks failed",
  prUnavailable: "PR status unavailable",
  noDeploySignal: "No deploy signal",
  deployUnavailable: "Deploy status unavailable",
};

/** Slip and list-row evidence: running text, so fragments stay lower-case unless they start with a proper token. */
export const WORK_EVIDENCE_COPY = {
  chatRunning: "chat running",
  chatUnknown: "chat status unknown",
  checksPassing: "checks passing",
  checksRunning: "checks running",
  checksFailed: "checks failed",
  prUnavailable: "PR status unavailable",
  repositoryNotConnected: "repository not connected",
  merged: "merged",
  markedDone: "marked done",
  noDeploySignal: "no deploy signal",
  notReleased: "deployment unknown",
  deployUnavailable: "deploy status unavailable",
  live: "deployed",
  setByHand: "set by hand",
};

export const itemsCountLabel = (count: number) =>
  `${count} ${count === 1 ? "item" : "items"}`;

export const checksFailedLabel = (
  count: number,
  total: number | null = null,
) =>
  total === null || total <= count
    ? `${count} ${count === 1 ? "check" : "checks"} failed`
    : `${count} of ${total} checks failed`;

export const deploySourcesLabel = (count: number) =>
  `${count} deploy ${count === 1 ? "source" : "sources"}`;

export function noDeploySourceNote(names: string[]): string {
  if (!names.length) return "";

  const joined =
    names.length === 1
      ? names[0]
      : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

  return `${joined} ${names.length === 1 ? "has" : "have"} no deploy source, so ${names.length === 1 ? "its" : "their"} work stops at Merged.`;
}

export function workTitle(view: WorkView, who: "me" | "everyone"): string {
  if (view === "needs_review") return WORK_COPY.reviewsWaiting;

  return who === "me" ? WORK_COPY.myWork : WORK_COPY.everyonesWork;
}

export const filteredCountLabel = (shown: number, total: number) =>
  `${shown} of ${total} ${total === 1 ? "item" : "items"}`;

export const filtersLabel = (active: number) =>
  active === 0 ? WORK_COPY.filters : `${WORK_COPY.filters}, ${active} active`;

export const removeScopeLabel = (name: string) => `Remove ${name} scope`;

export const movedLabel = (key: string, stage: WorkStage) =>
  `Moved ${key} to ${WORK_STAGE_NAMES[stage]}`;

export const moveMenuLabel = (key: string) => `Move ${key}`;

/** A rail cell's or tab's name keeps the Merged and Deployed window even where the note is not shown. */
export const railCellLabel = (
  stage: WorkStage,
  count: number,
  windowDays: WorkWindowDays,
) => `${stageLabel(stage, windowDays)}, ${itemsCountLabel(count)}`;

export function laneSignalLabel(
  kind: "needs_you" | "failing" | "unreadable" | "running" | "not_released",
  count: number,
): string {
  switch (kind) {
    case "needs_you":
      return `${count} ${count === 1 ? "needs" : "need"} you`;
    case "failing":
      return `${count} failing`;
    case "unreadable":
      return `${count} unreadable`;
    case "running":
      return `${count} running`;
    case "not_released":
      return `${count} unverified`;
  }
}

export const reviewRequestedLabel = (age: string | null) =>
  `Review requested${age ? ` · ${age}` : ""}`;

export const approveRepositoryLabel = (repo: string) => `Let Work read ${repo}`;

export const reviewPrLabel = (number: number) => `Review PR #${number}`;

export const chatOpenRestriction = (name: string) =>
  `Only ${name} can open this chat`;

export const passedChecksLabel = (passed: number, total: number) =>
  `${passed} of ${total} checks passed`;

export function deployCheckResultLabel(
  result: DeploySourceCheck,
  repo: string,
  environment: string,
  age: string | null,
): string {
  if (!result.ok) {
    if (result.reason === "not_found")
      return `GitHub could not find ${repo}, or the server's GitHub login cannot read it.`;

    if (result.reason === "no_environment")
      return `${repo} has no environment named ${environment}.`;

    return result.message;
  }

  if (!result.latest) return `No deployments to ${environment} yet.`;

  return `Found deployments to ${environment}. The latest ${result.latest.state.toLowerCase()}${age ? ` ${age === "just now" ? age : `${age.replace(/ ago$/, "")} ago`}` : ""}.`;
}

export const hiddenStagesLabel = (count: number) =>
  `${count} hidden ${count === 1 ? "stage" : "stages"}`;

export const showStageLabel = (stage: WorkStage) =>
  `Show ${WORK_STAGE_NAMES[stage]}`;

export const MILESTONE_COPY = {
  milestones: "Milestones",
  newMilestone: "New milestone",
  editMilestone: "Edit milestone",
  edit: "Edit",
  delete: "Delete",
  name: "Name",
  targetDate: "Target date",
  description: "Description",
  optional: "Optional",
  create: "Create milestone",
  save: "Save",
  cancel: "Cancel",
  deleteConfirm: "Delete milestone",
  deleteBody: "Its items stay and lose only their milestone.",
  overdue: "overdue",
  missing: "This milestone no longer exists.",
};

export const newMilestoneLabel = (project: string) =>
  `New milestone in ${project}`;

export const milestoneActionsLabel = (name: string) => `${name} actions`;

export const deleteMilestoneTitle = (name: string) => `Delete “${name}”?`;

export const milestoneProgressLabel = (done: number, total: number) =>
  `${done} of ${total} done`;

export const expandProjectLabel = (name: string) => `Show ${name} milestones`;

export const collapseProjectLabel = (name: string) => `Hide ${name} milestones`;
