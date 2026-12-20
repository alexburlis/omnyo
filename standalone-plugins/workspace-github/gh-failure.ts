import { z } from "zod";

// Match phrases only in CLI diagnostics. Repository text can contain the
// same phrases, and neither stream belongs in an error or log.
export function classifyGhFailure(stderr: string) {
  if (/HTTP 429|rate limit|abuse detection|too many requests/i.test(stderr)) return "throttled";

  if (/no oauth token|not logged in|HTTP 401|bad credentials|authentication failed/i.test(stderr))
    return "authentication";

  if (/HTTP 404|could not resolve to an? (?:repository|issue|pullrequest)/i.test(stderr))
    return "missing";

  if (
    /HTTP 403|resource not accessible|permission denied|must have .* access|not permitted|does not have permission/i.test(
      stderr,
    )
  )
    return "permission";

  if (
    /dial tcp|no such host|connection refused|network is unreachable|TLS handshake|i\/o timeout|HTTP 5\d\d|bad gateway|service unavailable|gateway timeout/i.test(
      stderr,
    )
  )
    return "unavailable";

  return "unknown";
}

const optionalPullPath =
  /\brepository\.(openPrs|closedPrs)\.nodes(?:\.\d+|\[\d+\])\.(?:commits|reviewRequests|latestReviews|closingIssuesReferences|mergeable|mergeStateStatus|reviewDecision|headRefName|baseRefName|additions|deletions|changedFiles)\b/u;

const graphErrors = z.object({
  errors: z
    .array(
      z.object({
        type: z.string(),
        path: z.array(z.union([z.string(), z.number().int()])).optional(),
      }),
    )
    .nonempty(),
});

function readGraphErrors(stdout: string) {
  try {
    return graphErrors.safeParse(JSON.parse(stdout)).data?.errors;
  } catch {
    return undefined;
  }
}

const appMessages = {
  throttled: "GitHub rate limit reached.",
  authentication: "GitHub rejected the App credentials.",
  missing: "The repository is missing or inaccessible to the GitHub App.",
  permission: "Check GitHub App repository permissions.",
  unavailable: "GitHub could not be reached.",
  unknown: "GitHub App read failed.",
};

export class AppReadError extends Error {
  constructor(
    readonly kind: ReturnType<typeof classifyGhFailure>,
    readonly fieldDenied = false,
  ) {
    super(appMessages[kind]);
  }
}

export function appReadFailure(stderr: string, graphResponse: string) {
  const kind = classifyGhFailure(stderr);
  const errors = graphResponse ? readGraphErrors(graphResponse) : undefined;

  if (kind === "throttled" || errors?.some((error) => error.type === "RATE_LIMITED"))
    return new AppReadError("throttled");

  if (kind === "permission" || kind === "unknown") {
    if (errors?.every((error) => error.type === "FORBIDDEN")) {
      return new AppReadError(
        "permission",
        errors.every((error) => optionalPullPath.test(error.path?.join(".") ?? "")),
      );
    }

    if (
      !errors &&
      /resource not accessible by integration/i.test(stderr) &&
      optionalPullPath.test(stderr)
    )
      return new AppReadError("permission", true);
  }

  return new AppReadError(kind);
}
