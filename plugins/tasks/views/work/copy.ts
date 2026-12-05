import type {
  DeploySourceCheck,
  WorkStage,
  WorkView,
} from "../../shared/work-contract";

export const WORK_STAGE_LABELS: Record<WorkStage, string> = {
  backlog: "Backlog",
  todo: "To do",
  in_progress: "In progress",
  in_review: "In review",
  merged: "Merged · 7 days",
  live: "Live · 7 days",
};

export const WORK_VIEW_LABELS: Record<WorkView, string> = {
  all: "All active work",
  needs_review: "Needs my review",
  in_progress: "In progress",
  in_review: "In review",
  merged: "Merged · 7 days",
  live: "Live · 7 days",
  backlog: "Backlog",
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
    "Work marks an item Live when a successful GitHub deployment includes its merge commit.",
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
  allTasks: "All tasks",
  manage: "Manage",
  board: "Board",
  list: "List",
  layout: "Layout",
  filter: "Filter",
  display: "Display",
  earlierStages: "Show earlier stages",
  owner: "Owner",
  priority: "Priority",
  recentActivity: "Recent activity",
  sort: "Sort",
  needsYourReview: "Needs your review",
  emptyTitle: "No active work",
  emptyBody:
    "Items with a running chat, an open pull request or a recent merge show here.",
  noGithubLogin:
    "Omnyo doesn't know your GitHub username yet, so review requests can't be matched to you.",
  noReviews: "No reviews are waiting on you.",
  truncated: "Showing the first 500 items.",
  githubMissing: "GitHub CLI unavailable on the server",
  githubSignedOut: "GitHub CLI is signed out on the server",
  githubHint:
    "Install GitHub CLI on the machine running Omnyo and sign in with gh auth login.",
  connectDeploySource: "Connect a deploy source",
  askOwnerDeploySource: "Ask the workspace owner to connect a deploy source.",
  ghostLive: "Connect a deploy source to see what reached production",
  connect: "Connect",
  noDeploySource: "No deploy source",
  noDeploySignal: "No deploy signal",
  notReleased: "Not released yet",
  deployUnavailable: "Deploy status unavailable",
  repositoryNotConnected: "Repository not connected",
  repositoryNotConnectedBody: "This repository isn't connected to Work.",
  memberRepositoryNotConnectedBody:
    "This repository isn't connected to Work. Ask the workspace owner to add it.",
  chatRunning: "chat running",
  chatUnknown: "Chat status unknown",
  checks: "checks",
  checksRunning: "Checks running",
  checksFailed: "Checks failed",
  prUnavailable: "PR status unavailable",
  markedDone: "Marked done",
};

export const itemsCountLabel = (count: number) =>
  `${count} ${count === 1 ? "item" : "items"}`;

export const checksFailedLabel = (count: number) =>
  `${count} ${count === 1 ? "check" : "checks"} failed`;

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

export const topBarTitle = (
  who: "me" | "everyone",
  projectName: string | null,
) => `${who === "me" ? "Me" : "Everyone"} · ${projectName ?? "All projects"}`;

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
