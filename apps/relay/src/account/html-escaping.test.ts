import { describe, expect, it } from "vitest";
import {
  machinePage,
  notYourServerPage,
  offlinePage,
  egressCapPage,
  gateErrorPage,
  signInLinkExpiredPage,
} from "../gate/pages.js";
import {
  gitHubAppErrorPage,
  gitHubConnectedPage,
  gitHubConnectPage,
  gitHubPendingPage,
  gitHubVerifyIdentityPage,
} from "../github-app/html.js";
import {
  teamServerUpdateRequiredResponse,
  tunnelOfflineResponse,
} from "../tunnel/offline.js";
import type { LinkRequestView } from "./account.js";
import type { AccountState, ServerSummary } from "./api.js";
import {
  ALERT_MARK,
  ARROW_LEFT_MARK,
  BLOCK_MARK,
  BRANCH_MARK,
  CHECK_MARK,
  CHEVRON_MARK,
  CLOCK_MARK,
  dashboardPage,
  EYE_MARK,
  LINK_MARK,
  LOCK_MARK,
  REFRESH_MARK,
  REPO_MARK,
  workflowLinksPage,
  errorPage,
  GITHUB_MARK,
  GOOGLE_MARK,
  linkPage,
  MAIL_MARK,
  messageFor,
  OMNYO_MARK,
  signInPage,
  emailCodePage,
  joinConfirmProfilePage,
  joinEmailChallengePage,
  joinInviteLandingPage,
  joinMismatchAccountPage,
  joinUnavailablePage,
} from "./html.js";

const HOSTILE = `"'><script>alert(1)</script><img src=x onerror=alert(2)><svg/onload=alert(3)>&amp;‮`;

const ALLOWED_TAGS = new Set([
  "html",
  "head",
  "meta",
  "title",
  "style",
  "body",
  "main",
  "footer",
  "header",
  "a",
  "p",
  "form",
  "input",
  "label",
  "button",
  "h1",
  "h2",
  "span",
  "strong",
  "ul",
  "li",
  "br",
  "div",
  "code",
  "details",
  "summary",
  "section",
  "nav",
]);

const MARKS = [
  OMNYO_MARK,
  GITHUB_MARK,
  GOOGLE_MARK,
  MAIL_MARK,
  ALERT_MARK,
  CHECK_MARK,
  CLOCK_MARK,
  REFRESH_MARK,
  LOCK_MARK,
  REPO_MARK,
  EYE_MARK,
  BRANCH_MARK,
  BLOCK_MARK,
  LINK_MARK,
  CHEVRON_MARK,
  ARROW_LEFT_MARK,
];

function expectInert(rendered: string): void {
  const html = MARKS.reduce(
    (text, mark) => text.replaceAll(mark, ""),
    rendered,
  );

  const tags = [...html.matchAll(/<\s*([a-zA-Z][a-zA-Z0-9-]*)/gu)].map(
    (match) => (match[1] ?? "").toLowerCase(),
  );

  for (const tag of tags) expect(ALLOWED_TAGS.has(tag), tag).toBe(true);

  for (const element of html.matchAll(/<[a-zA-Z][^>]*>/gu)) {
    const unquoted = element[0].replace(/"[^"]*"/gu, '""');
    expect(unquoted).not.toMatch(/\son[a-z]+\s*=/iu);
    expect(unquoted.slice(1)).not.toMatch(/['<]/u);
  }

  expect(html).not.toContain("<script");
  expect(html).not.toContain("<img");
  expect(html).not.toContain("<svg");
  expect(html).not.toContain(`"'>`);

  for (const href of html.matchAll(/\s(?:href|action)="([^"]*)"/gu)) {
    expect(href[1] ?? "", "link target").toMatch(/^(?:https:\/\/|\/)/u);
  }
}

function hostileServer(overrides: Partial<ServerSummary> = {}): ServerSummary {
  return {
    id: HOSTILE,
    subdomain: HOSTILE,
    name: HOSTILE,
    isPrimary: false,
    connected: false,
    online: false,
    lastSeenAt: null,
    version: HOSTILE,
    createdAt: 0,
    serverUrl: "https://alexb.relay.test",
    ...overrides,
  };
}

function hostileState(handle: string | null): AccountState {
  return {
    handle,
    suggestedHandle: HOSTILE,
    servers: [
      hostileServer(),
      hostileServer({ connected: true, online: true, isPrimary: true }),
    ],
    appUrl: "https://relay.test",
    serverUrlTemplate: "https://{label}.relay.test",
    githubLogin: HOSTILE,
    maxServers: 5,
    signInMethods: { emails: [HOSTILE], google: false, github: true },
    machines: [
      {
        id: HOSTILE,
        name: HOSTILE,
        subdomain: HOSTILE,
        online: true,
        lastSeenAt: null,
        createdAt: 0,
      },
      {
        id: "m2",
        name: null,
        subdomain: null,
        online: false,
        lastSeenAt: null,
        createdAt: 1,
      },
    ],
  };
}

const request = {
  userCode: HOSTILE,
  clientName: HOSTILE,
  requestedAt: 0,
  location: HOSTILE,
  expiresAt: 1,
};

describe("account site output escaping with hostile values", () => {
  it("renders the dashboard inert for hostile login, names, ids and codes", () => {
    for (const handle of [null, HOSTILE]) {
      expectInert(
        dashboardPage(hostileState(handle), {
          message: HOSTILE,
          googleEnabled: true,
          emailEnabled: true,
          issued: {
            code: HOSTILE,
            expiresInMs: 600_000,
            serverUrl: HOSTILE,
            serverId: HOSTILE,
            replacesConnectedServer: true,
            takesOverDevices: 0,
          },
        }),
      );
    }
  });

  it("renders every link page state inert for a hostile device-supplied client name", () => {
    const views: LinkRequestView[] = [
      { state: "invalid" },
      { state: "expired" },
      { state: "used" },
      { state: "denied" },
      { state: "approved", serverUrl: "https://alexb.relay.test" },
      {
        state: "claim-handle",
        request,
        suggestedHandle: HOSTILE,
        serverUrlTemplate: "https://{label}.relay.test",
      },
      {
        state: "choose-server",
        request,
        handle: HOSTILE,
        servers: [hostileServer(), hostileServer({ isPrimary: true })],
        usedServers: 1,
        maxServers: 5,
        suggestedLabel: HOSTILE,
        serverUrlTemplate: "https://{label}.relay.test",
      },
    ];

    for (const view of views) expectInert(linkPage(view, HOSTILE, HOSTILE));
  });

  it("renders the sign-in and error pages inert", () => {
    expectInert(signInPage(HOSTILE, HOSTILE, true));
    expectInert(signInPage(HOSTILE, HOSTILE, false, true));
    expectInert(signInPage(HOSTILE, HOSTILE, false, false));
    expectInert(emailCodePage(HOSTILE, HOSTILE, HOSTILE));

    for (const codeSent of [true, false]) {
      expectInert(
        joinEmailChallengePage({
          code: HOSTILE,
          email: HOSTILE,
          serverName: HOSTILE,
          errorMessage: HOSTILE,
          codeSent,
        }),
      );
    }

    for (const status of [400, 403, 404, 429, 500, 503]) {
      expectInert(errorPage(status));
    }
  });

  it("renders every invitation page inert for hostile workspace, inviter, email and note values", () => {
    for (const expectedGithubLogin of [null, HOSTILE]) {
      expectInert(
        joinInviteLandingPage({
          code: HOSTILE,
          serverName: HOSTILE,
          ownerName: HOSTILE,
          ownerGithubLogin: expectedGithubLogin,
          expectedEmail: HOSTILE,
          expectedGithubLogin,
          note: HOSTILE,
          isMobile: true,
        }),
      );
    }

    expectInert(
      joinConfirmProfilePage({
        code: HOSTILE,
        serverName: HOSTILE,
        subdomain: HOSTILE,
        githubLogin: HOSTILE,
        suggestedDisplayName: HOSTILE,
        suggestedHandle: HOSTILE,
        errorMessage: HOSTILE,
      }),
    );

    for (const currentGithubLogin of [null, HOSTILE]) {
      expectInert(
        joinMismatchAccountPage({
          code: HOSTILE,
          serverName: HOSTILE,
          expectedGithubLogin: HOSTILE,
          currentGithubLogin,
        }),
      );
    }

    for (const reason of [
      "invalid",
      "expired",
      "used",
      "revoked",
      "already-owner",
      "already-member",
    ] as const) {
      expectInert(
        joinUnavailablePage({ reason, serverUrl: "https://team.relay.test" }),
      );
    }
  });

  const disclosed = (html: string, summary: string): string => {
    const start = html.indexOf(`<summary>${summary}</summary>`);

    expect(start, summary).toBeGreaterThan(-1);

    return html.slice(start, html.indexOf("</details>", start));
  };

  it("shows GitHub directly on sign-in and invite flows without disclosures while keeping account disclosures", () => {
    const signIn = signInPage("/dashboard", null, true, true);

    expect(signIn).not.toContain("<details");
    expect(signIn).not.toContain("More sign-in options");
    expect(signIn).not.toContain(
      "Signing in never gives Omnyo access to your repositories.",
    );
    expect(signIn).toContain('class="wide github"');

    const emailIndex = signIn.indexOf("Email me a code");
    const orIndex = signIn.indexOf('<div class="or">or</div>');
    const googleIndex = signIn.indexOf("Continue with Google");
    const gitHubIndex = signIn.indexOf("Continue with GitHub");

    expect(emailIndex).toBeGreaterThan(-1);
    expect(orIndex).toBeGreaterThan(emailIndex);
    expect(googleIndex).toBeGreaterThan(orIndex);
    expect(gitHubIndex).toBeGreaterThan(googleIndex);

    const emailAndGitHub = signInPage("/dashboard", null, false, true);

    expect(emailAndGitHub).not.toContain("Continue with Google");
    expect(emailAndGitHub).not.toContain("<details");
    expect(emailAndGitHub).not.toContain("More sign-in options");
    expect(emailAndGitHub).not.toContain(
      "Signing in never gives Omnyo access to your repositories.",
    );
    expect(emailAndGitHub).toContain('class="wide github"');
    const emailOnlyIndex = emailAndGitHub.indexOf("Email me a code");
    const emailOnlyOrIndex = emailAndGitHub.indexOf('<div class="or">or</div>');
    const emailOnlyGitHubIndex = emailAndGitHub.indexOf("Continue with GitHub");

    expect(emailOnlyIndex).toBeGreaterThan(-1);
    expect(emailOnlyOrIndex).toBeGreaterThan(emailOnlyIndex);
    expect(emailOnlyGitHubIndex).toBeGreaterThan(emailOnlyOrIndex);

    const gitHubOnly = signInPage("/dashboard", null, false, false);

    expect(gitHubOnly).toContain("Continue with GitHub");
    expect(gitHubOnly).toContain('class="wide github primary"');
    expect(gitHubOnly).not.toContain('<div class="or">or</div>');
    expect(gitHubOnly).not.toContain("<details");
    expect(gitHubOnly).not.toContain("More sign-in options");
    expect(gitHubOnly).not.toContain(
      "Signing in never gives Omnyo access to your repositories.",
    );

    const landing = joinInviteLandingPage({
      code: "invite-code",
      serverName: "Acme",
      ownerName: "Ada",
      ownerGithubLogin: null,
      expectedEmail: "teammate@example.com",
      expectedGithubLogin: null,
      note: null,
      isMobile: false,
    });

    expect(landing).not.toContain("<details");
    expect(landing).not.toContain("More sign-in options");
    expect(landing).toContain('name="method" value="choose"');
    expect(landing).toContain("Accept invitation");
    expect(landing).toContain("Continue with GitHub");

    const targetedLanding = joinInviteLandingPage({
      code: "invite-code",
      serverName: "Acme",
      ownerName: "Ada",
      ownerGithubLogin: "ada",
      expectedEmail: null,
      expectedGithubLogin: "teammate",
      note: null,
      isMobile: false,
    });

    expect(targetedLanding).not.toContain("<details");
    expect(targetedLanding).not.toContain("More sign-in options");
    expect(targetedLanding).toContain("Continue with GitHub");
    expect(targetedLanding).toContain("Sign in another way");

    for (const codeSent of [false, true]) {
      const challenge = joinEmailChallengePage({
        code: "invite-code",
        email: "teammate@example.com",
        serverName: "Acme",
        errorMessage: null,
        codeSent,
      });

      expect(challenge).not.toContain("<details");
      expect(challenge).toContain("/sign-out");
    }

    const profile = joinConfirmProfilePage({
      code: "invite-code",
      serverName: "Acme",
      subdomain: "acme.omnyo.link",
      githubLogin: "teammate",
      suggestedDisplayName: "Teammate",
      suggestedHandle: "teammate",
      errorMessage: null,
    });

    expect(profile).not.toContain("<details");
    expect(profile).toContain("/sign-out");

    const dashboard = dashboardPage(
      {
        ...hostileState(null),
        githubLogin: null,
        signInMethods: {
          emails: ["teammate@example.com"],
          google: false,
          github: false,
        },
      },
      { message: null, issued: null, googleEnabled: true, emailEnabled: true },
    );

    const methods = disclosed(dashboard, "Connected sign-in methods");

    expect(methods).toContain("teammate@example.com");
    expect(methods).toContain('name="provider" value="google"');
    expect(methods).toContain('name="provider" value="github"');
    expect(methods).toContain('action="/dashboard/sign-in-methods/link"');
  });

  it.each([
    [false, false],
    [true, false],
    [false, true],
    [true, true],
  ])(
    "offers only enabled sign-in methods (email %s, Google %s)",
    (emailEnabled, googleEnabled) => {
      const dashboard = dashboardPage(
        {
          ...hostileState(null),
          signInMethods: {
            emails: ["prior@example.com"],
            google: true,
            github: true,
          },
        },
        { message: null, issued: null, emailEnabled, googleEnabled },
      );

      const methods = disclosed(dashboard, "Connected sign-in methods");
      expect(methods.includes("prior@example.com")).toBe(emailEnabled);
      expect(methods.includes("Google account")).toBe(googleEnabled);
      expect(methods).toContain("GitHub");
    },
  );

  it("asks for the 6-digit code in one field and offers a new code without scripts", () => {
    const pages = [
      emailCodePage("/dashboard", "teammate@example.com", "Wrong code."),
      joinEmailChallengePage({
        code: "invite-code",
        email: "teammate@example.com",
        serverName: "Acme",
        errorMessage: "Wrong code.",
        codeSent: true,
      }),
    ];

    for (const html of pages) {
      expect(html.match(/name="otp"/gu)).toHaveLength(1);
      expect(html).toContain('autocomplete="one-time-code"');
      expect(html).toContain('pattern="[0-9]{6}"');
      expect(html).toContain('role="alert"');
      expect(html).toContain("Send a new code");
    }

    expect(pages[0]).toContain('name="method" value="email"');
    expect(pages[1]).toContain('action="/join/invite-code/email/start"');
  });

  it("only turns known message keys into text", () => {
    for (const key of [
      HOSTILE,
      "__proto__",
      "constructor",
      "toString",
      "hasOwnProperty",
    ]) {
      expect(messageFor(key)).toBeNull();
    }
  });

  it("renders gate pages inert for a hostile label and origin", async () => {
    const pages = [
      notYourServerPage(HOSTILE),
      notYourServerPage(HOSTILE, "https://relay.test/dashboard"),
      machinePage(HOSTILE, "https://relay.test", HOSTILE),
      offlinePage(new Date(0), "server", 1_000, {}),
      offlinePage(null, "machine", 1_000, {}),
      egressCapPage(100_000_000_000, new Date(Date.UTC(2026, 11, 1)), 0),
      signInLinkExpiredPage(),
      gateErrorPage(),
    ];

    for (const response of pages) {
      expectInert(await response.text());
      expect(response.headers.get("content-security-policy")).toContain(
        "frame-ancestors 'none'",
      );
      expect(response.headers.get("x-frame-options")).toBe("DENY");
      expect(response.headers.get("content-type")).toBe(
        "text/html; charset=utf-8",
      );
      expect(response.headers.get("cache-control")).toBe("no-store");
    }

    expect(await offlinePage(null, "server", 0, {}).text()).toContain(
      '<meta http-equiv="refresh" content="10">',
    );
    expect(await gateErrorPage().text()).toContain(
      '<meta http-equiv="refresh" content="5">',
    );
  });

  it("renders every GitHub App page inert for hostile setup values", () => {
    const repositories = [HOSTILE, `${HOSTILE}/${HOSTILE}`, "acme/api"];

    expectInert(gitHubVerifyIdentityPage(HOSTILE, repositories));
    expectInert(gitHubConnectPage(HOSTILE, repositories));
    expectInert(gitHubConnectedPage());
    expectInert(
      gitHubPendingPage(`/api/v1/github-app/callback?state=${HOSTILE}`),
    );

    for (const code of [HOSTILE, "__proto__", "forbidden", "rate-limited"]) {
      expectInert(gitHubAppErrorPage(code, 403, "no-referrer"));
    }

    expect(gitHubAppErrorPage("__proto__", 403, "same-origin")).toContain(
      "GitHub App setup didn&#39;t finish",
    );
  });

  it("renders the workflow links page inert, empty and with hostile shares", () => {
    const empty = workflowLinksPage([]);

    expectInert(empty);
    expect(empty).toContain("No active workflow links");

    const listed = workflowLinksPage([
      { id: HOSTILE, title: HOSTILE, expiresAt: Date.UTC(2026, 11, 31) },
    ]);

    expectInert(listed);
    expect(listed).toContain('<meta name="referrer" content="no-referrer">');
    expect(listed).toContain("Expires 2026-12-31");
    expect(listed).toContain('href="https://omnyohq.com/privacy"');
    expect(listed).not.toContain('type="file"');
  });

  it("renders the tunnel fallback pages inert and keeps the plain-text fallback", async () => {
    const html: Array<[string, string]> = [["accept", "text/html"]];

    const offline = tunnelOfflineResponse(html);
    const offlineHtml = await offline.text();

    expectInert(offlineHtml);
    expect(offline.status).toBe(503);
    expect(offlineHtml).toContain('<meta http-equiv="refresh" content="10">');
    expect(offlineHtml).toContain('<meta name="robots" content="noindex">');
    expect(offlineHtml).toContain("This server is offline");

    const outdated = teamServerUpdateRequiredResponse(html);
    const outdatedHtml = await outdated.text();

    expectInert(outdatedHtml);
    expect(outdated.status).toBe(502);
    expect(outdatedHtml).toContain('<meta name="robots" content="noindex">');
    expect(outdatedHtml).toContain("Team server needs an update");

    expect(await tunnelOfflineResponse([]).text()).not.toContain("<");
    expect(await teamServerUpdateRequiredResponse([]).text()).not.toContain(
      "<",
    );
  });
});
