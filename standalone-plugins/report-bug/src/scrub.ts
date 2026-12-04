import type { BugContextSnapshot, ClientErrorEntry } from "./contract.ts";

const REDACTED = "[REDACTED]";

const HOME_DIRECTORY_PATTERN =
  /(?:\/Users\/|\/home\/)[^/\s"'`<>]+|[A-Za-z]:\\Users\\[^\\\s"'`<>]+/gu;

const CREDENTIAL_PATTERNS: readonly RegExp[] = [
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}\b/giu,
  /\bBasic\s+[A-Za-z0-9+/=]{8,}\b/giu,
  /\bsk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{12,}\b/gu,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{12,}\b/gu,
  /\bgithub_pat_[A-Za-z0-9_]{16,}\b/gu,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/gu,
  /\bAKIA[0-9A-Z]{16}\b/gu,
  /\bAIza[0-9A-Za-z_-]{20,}\b/gu,
  /\bop:\/\/[^\s"'`<>]+/gu,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{6,}\b/gu,
  /([?&](?:token|access_token|refresh_token|api_key|apikey|secret|password|auth|key)=)[^&\s"'`<>]+/giu,
  /(\b(?:api_?key|token|secret|password|authorization)\s*[:=]\s*["']?)[^\s"',;}{`]+/giu,
  /(https?:\/\/)([^:@/\s"'`<>]+):([^@/\s"'`<>]+)@/giu,
];

function replaceExplicitHomeDirectory(text: string, homeDir?: string): string {
  if (homeDir === undefined || homeDir.length <= 1) return text;

  let next = text.split(homeDir).join("~");
  const forward = homeDir.replaceAll("\\", "/");

  if (forward !== homeDir) {
    next = next.split(forward).join("~");
  }

  return next;
}

export function scrubText(text: string, homeDir?: string, maxChars = 4_000): string {
  let scrubbed = replaceExplicitHomeDirectory(text, homeDir).replace(HOME_DIRECTORY_PATTERN, "~");

  for (const pattern of CREDENTIAL_PATTERNS) {
    if (pattern.source.startsWith("(https?:\\/\\/)")) {
      scrubbed = scrubbed.replace(pattern, `$1${REDACTED}@`);
    } else if (pattern.source.startsWith("([?&]") || pattern.source.startsWith("(\\b")) {
      scrubbed = scrubbed.replace(pattern, `$1${REDACTED}`);
    } else {
      scrubbed = scrubbed.replace(pattern, REDACTED);
    }
  }

  if (scrubbed.length > maxChars) {
    return `${scrubbed.slice(0, maxChars)}…`;
  }

  return scrubbed;
}

export function sanitizeFilename(raw: string, fallback = "screenshot.png"): string {
  const leaf = raw.split(/[\\/]/u).at(-1) ?? "";

  const cleaned = leaf
    .replace(/[^A-Za-z0-9._-]+/gu, "-")
    .replace(/^[._-]+|[._-]+$/gu, "")
    .slice(0, 100);

  return /[A-Za-z0-9]/u.test(cleaned) ? cleaned : fallback;
}

export function scrubClientErrorEntry(entry: ClientErrorEntry, homeDir?: string): ClientErrorEntry {
  return {
    kind: entry.kind,
    name: scrubText(entry.name, homeDir, 80),
    message: scrubText(entry.message, homeDir, 300),
    at: entry.at,
  };
}

export function scrubContextSnapshot(
  context: BugContextSnapshot,
  homeDir?: string,
): BugContextSnapshot {
  return {
    capturedAt: context.capturedAt,
    routePath: scrubText(context.routePath, homeDir, 240),
    routePattern: scrubText(context.routePattern, homeDir, 240),
    queryKeys: context.queryKeys.map((key) => scrubText(key, homeDir, 60)),
    view: context.view,
    projectId: context.projectId === null ? null : scrubText(context.projectId, homeDir, 120),
    threadId: context.threadId === null ? null : scrubText(context.threadId, homeDir, 120),
    panel:
      context.panel === null
        ? null
        : {
            kind: scrubText(context.panel.kind, homeDir, 40),
            hasResource: context.panel.hasResource,
          },
    surface: context.surface,
    viewport: { ...context.viewport },
    appearance: {
      colorScheme: context.appearance.colorScheme,
      themeClass:
        context.appearance.themeClass === null
          ? null
          : scrubText(context.appearance.themeClass, homeDir, 80),
    },
    layout: { ...context.layout },
    clientRelease: {
      webRelease:
        context.clientRelease.webRelease === null
          ? null
          : scrubText(context.clientRelease.webRelease, homeDir, 80),
      sourceRevision:
        context.clientRelease.sourceRevision === null
          ? null
          : scrubText(context.clientRelease.sourceRevision, homeDir, 80),
      userAgentSummary: scrubText(context.clientRelease.userAgentSummary, homeDir, 160),
    },
    recentErrors: context.recentErrors.map((entry) => scrubClientErrorEntry(entry, homeDir)),
  };
}

export function summarizeNote(text: string, maxChars = 76): string {
  const normalized = scrubText(text).replace(/\s+/gu, " ").trim();

  if (normalized.length <= maxChars) return normalized;

  return `${normalized.slice(0, maxChars - 1)}…`;
}
