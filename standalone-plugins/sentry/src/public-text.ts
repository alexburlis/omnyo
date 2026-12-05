// Public reports accept useful prose, but only canonical issue and PR links.
// Redact before truncation so a truncated key or path cannot escape recognition.
const redacted = "[redacted]";

function publicLink(link: string) {
  try {
    const url = new URL(link);

    if (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.port &&
      ((/^(?:[a-z0-9-]+\.)?sentry\.io$/u.test(url.hostname) &&
        /^\/issues\/\d+\/?$/u.test(url.pathname)) ||
        (url.hostname === "github.com" && /^\/[\w.-]+\/[\w.-]+\/pull\/\d+\/?$/u.test(url.pathname)))
    )
      return url.origin + url.pathname;
  } catch {
    // A malformed link can also contain user info.
  }

  return redacted;
}

export function scrubPublicText(value: string): string {
  return (
    value
      .replace(/-----BEGIN [\w -]+-----[\s\S]*?(?:-----END [\w -]+-----|$)/giu, redacted)
      .replace(/-----END [\w -]+-----/giu, redacted)
      .replace(
        /\b(?:https?|file|ssh|ftp|postgres(?:ql)?|redis|mongodb(?:\+srv)?):\/\/[^\s<>)"'`]+/giu,
        publicLink,
      )
      .replace(/\b(?:bearer|basic)[ \t]+["']?[^\s<>,;"'`]+["']?/giu, redacted)
      .replace(
        /(?:^|[ \t])--(?:api-key|access-token|password|token|secret)(?:=|[ \t]+)[^\n]+/gimu,
        redacted,
      )
      .replace(
        /\b(?:gh[pousr]_|github_pat_|sk[-_]|tok_|sntrys_|xox[baprs]-|AKIA|ASIA)[\w.-]+/gu,
        redacted,
      )
      .replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]+\b/gu, redacted)
      .replace(/[\w.!#$%&'*+/=?^_`{|}~-]+@[\w.-]+\.[a-z]{2,}/giu, redacted)
      // Quoted dotenv values may span several lines.
      .replace(/\b[A-Za-z_][\w.-]*\s*=\s*(?:"[^"]*(?:"|$)|'[^']*(?:'|$)')/gu, redacted)
      .replace(/\b[A-Za-z_][\w.-]*[ \t]*=[ \t]*[^\n]+/gu, redacted)
      .replace(
        /["']?(?:[\w.-]*[-_])?(?:api[-_]?key|access[-_]?key|password|passwd|secret|token|authorization|cookie)["']?\s*:\s*[^\n]+/giu,
        redacted,
      )
      .replace(/\b[\w.-]+@[\w.-]+:[^\n]*/gu, redacted)
      // Suppress the rest of private path lines, including paths containing spaces.
      .replace(
        /(?:\b[a-z]:[\\/]|\\\\|file:\/|~\/|\/(?:Users|home|root|private|tmp|var|etc|Volumes|mnt|opt|srv|workspace|projects|builds|run)\/|(?:^|[\s/`])\.(?:env\b|omnyo\/|ssh\/))[^\n]*/gimu,
        redacted,
      )
      .replace(/\b[\w.-]+\.(?:internal|local|lan|corp)\b[^\s<>)"'`]*/giu, redacted)
      .replace(
        /(?:^|[\s'"(`])(?:\.{1,2}\/)?(?:[\w.-]+\/)*(?:receipts?\/|[\w.-]*receipt[\w.-]*\.(?:jsonl?|txt|log))[^\n]*/gimu,
        redacted,
      )
      .replace(/(?:^|[\s'"(`])\/(?=[^\s/])[^\n]*/gmu, redacted)
      .replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/gu, redacted)
      .replace(/\bsentry-run:[^\s]+/gu, redacted)
  );
}

export function publicTitle(value: string) {
  return scrubPublicText(value).replace(/\s+/gu, " ").trim().slice(0, 190) || "Sentry repair";
}
