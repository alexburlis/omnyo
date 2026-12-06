import {
  BLOCK_MARK,
  BRANCH_MARK,
  brandTile,
  CHECK_MARK,
  CLOCK_MARK,
  escapeHtml,
  EYE_MARK,
  eyebrow,
  GITHUB_MARK,
  hiddenField,
  page,
  REPO_MARK,
  type PageReferrerPolicy,
} from "../account/html.js";

const BASE = "/api/v1/github-app";

const BACK_TO_DASHBOARD = `<div class="card-actions"><a href="/dashboard">Back to dashboard</a></div>`;

function setupFields(
  serverId: string,
  repositories: readonly string[],
): string {
  return `${hiddenField("serverId", serverId)}${hiddenField("repositories", repositories.join(","))}`;
}

function repositoryRow(repository: string): string {
  const slash = repository.indexOf("/");

  const name =
    slash === -1
      ? `<span class="repo-repo">${escapeHtml(repository)}</span>`
      : `<span class="repo-owner">${escapeHtml(repository.slice(0, slash + 1))}</span><span class="repo-repo">${escapeHtml(repository.slice(slash + 1))}</span>`;

  return `<li>${REPO_MARK}<span class="repo-name">${name}</span></li>`;
}

function permissionRow(
  tone: "read" | "write" | "off",
  mark: string,
  label: string,
  detail: string,
): string {
  return `<li><span class="perm-icon ${tone}">${mark}</span><span class="perm-text"><strong>${label}</strong><span>${detail}</span></span></li>`;
}

const PERMISSIONS = `<section class="list-panel" aria-label="Permissions"><div class="list-head"><span>Permissions</span></div><ul class="perm-list">${[
  permissionRow(
    "read",
    EYE_MARK,
    "Read access",
    "Code, issues, pull requests, checks, and deployments",
  ),
  permissionRow(
    "write",
    BRANCH_MARK,
    "Approved workflows",
    "Publish branches and pull requests, or merge changes",
  ),
  permissionRow(
    "off",
    BLOCK_MARK,
    "Excluded",
    "Workflow files and repository settings",
  ),
].join("")}</ul></section>`;

export function gitHubVerifyIdentityPage(
  serverId: string,
  repositories: readonly string[],
): string {
  return page(
    "Verify GitHub identity — Omnyo",
    `<div class="auth-card">${brandTile()}${eyebrow("Step 1 of 2 · GitHub App")}<h1>Verify your GitHub identity</h1>
<p class="lede">Link your GitHub account to authorize an installation for this workspace.</p>
<form method="post" action="${BASE}/identity/start">${setupFields(serverId, repositories)}<button class="primary wide github" type="submit">${GITHUB_MARK}<span>Verify with GitHub</span></button></form>
${BACK_TO_DASHBOARD}</div>`,
    "auth",
    { referrerPolicy: "same-origin" },
  );
}

export function gitHubConnectPage(
  serverId: string,
  repositories: readonly string[],
): string {
  const count = `${repositories.length} ${repositories.length === 1 ? "repository" : "repositories"}`;

  return page(
    "Connect GitHub App — Omnyo",
    `<div class="auth-card">${brandTile()}${eyebrow("GitHub App · Workspace authorization")}<h1>Connect GitHub App</h1>
<p class="lede">Authorize these repositories for this workspace:</p>
<section class="list-panel" aria-label="Repositories"><div class="list-head"><span>Repositories</span><span class="count">${count}</span></div><ul class="repo-list" tabindex="0" aria-label="${count}">${repositories.map(repositoryRow).join("")}</ul></section>
${PERMISSIONS}
<form method="post" action="${BASE}/install/start">${setupFields(serverId, repositories)}<button class="primary wide github" type="submit">${GITHUB_MARK}<span>Continue to GitHub</span></button></form>
<div class="card-actions"><a href="/dashboard">Cancel</a></div></div>`,
    "auth-wide",
    { referrerPolicy: "same-origin" },
  );
}

export function gitHubConnectedPage(): string {
  return page(
    "GitHub App connected — Omnyo",
    `<div class="auth-card">${brandTile()}${eyebrow("Connected", "ok", CHECK_MARK)}<h1>GitHub App connected</h1>
<p class="lede">Return to Omnyo to refresh the connection.</p>
<a class="button wide primary" href="/dashboard">Back to dashboard</a></div>`,
    "auth",
    { referrerPolicy: "no-referrer" },
  );
}

/** `checkAgainPath` is this request's own path and query, kept same-origin. */
export function gitHubPendingPage(checkAgainPath: string): string {
  return page(
    "Confirming GitHub installation — Omnyo",
    `<div class="auth-card">${brandTile()}${eyebrow("Pending confirmation", "neutral", CLOCK_MARK)}<h1>Confirming GitHub installation</h1>
<p class="lede">The signed installation event has not arrived yet.</p>
<a class="button wide primary" href="${escapeHtml(checkAgainPath)}">Check again</a>
${BACK_TO_DASHBOARD}</div>`,
    "auth",
    { referrerPolicy: "no-referrer" },
  );
}

const ERROR_COPY: Readonly<Record<string, { title: string; text: string }>> = {
  "invalid-request": {
    title: "This setup link is incomplete",
    text: "Start the GitHub App setup again from Omnyo.",
  },
  "invalid-installation-state": {
    title: "This setup link isn't valid",
    text: "Start the GitHub App setup again from Omnyo.",
  },
  "expired-installation-state": {
    title: "This setup link has expired",
    text: "Start the GitHub App setup again from Omnyo.",
  },
  unauthorized: {
    title: "Sign in to continue",
    text: "Sign in to Omnyo, then start the GitHub App setup again.",
  },
  forbidden: {
    title: "You can't connect this workspace",
    text: "Only the workspace owner or an admin can connect the GitHub App.",
  },
  "rate-limited": {
    title: "Too many attempts",
    text: "Wait a minute and try again.",
  },
  "github-rate-limited": {
    title: "GitHub is busy",
    text: "GitHub limited requests for a moment. Wait a minute and try again.",
  },
  "github-app-not-configured": {
    title: "GitHub App isn't set up",
    text: "This relay has no GitHub App configured yet.",
  },
  "github-app-invalid-config": {
    title: "GitHub App isn't set up",
    text: "This relay's GitHub App configuration isn't valid.",
  },
  "github-sign-in-required": {
    title: "Sign in with GitHub again",
    text: "Omnyo needs a current GitHub sign-in to confirm your identity. Start the setup again from Omnyo.",
  },
  "github-identity-mismatch": {
    title: "Different GitHub account",
    text: "Finish the installation with the GitHub account you verified in Omnyo.",
  },
  "github-installation-mismatch": {
    title: "Different GitHub installation",
    text: "This installation doesn't match the one you started. Start the setup again from Omnyo.",
  },
  "github-installation-admin-required": {
    title: "GitHub admin required",
    text: "Only an admin of the GitHub account or organization can approve this installation.",
  },
  "github-repository-denied": {
    title: "Repository not available",
    text: "The installation doesn't include every repository Omnyo asked for. Add them on GitHub, then try again.",
  },
  "installation-already-connected": {
    title: "Already connected elsewhere",
    text: "This GitHub installation is already connected to another workspace.",
  },
};

const FALLBACK_ERROR = {
  title: "GitHub App setup didn't finish",
  text: "Something went wrong while talking to GitHub. Start the setup again from Omnyo.",
};

export function gitHubAppErrorPage(
  code: string,
  status: number,
  referrerPolicy: PageReferrerPolicy,
): string {
  const copy = Object.hasOwn(ERROR_COPY, code)
    ? (ERROR_COPY[code] ?? FALLBACK_ERROR)
    : FALLBACK_ERROR;

  return page(
    `${copy.title} — Omnyo`,
    `<div class="auth-card">${brandTile()}${eyebrow(`GitHub App · Error ${status}`, status === 429 ? "warn" : "danger")}<h1>${escapeHtml(copy.title)}</h1>
<p class="lede">${escapeHtml(copy.text)}</p>
<a class="button wide primary" href="/dashboard">Back to dashboard</a></div>`,
    "auth",
    { referrerPolicy },
  );
}
