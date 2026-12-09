export type NeedsYouAskAction =
  | { kind: "approve"; label: "Approve" | "Confirm"; exactReply: string }
  | { kind: "manual"; label: "Done"; exactReply: string }
  | { kind: "reply"; label: "Reply" };

const CHOICE_MARKERS: readonly RegExp[] = [
  /\bor\b/iu,
  /\bwhether\b/iu,
  /\bwhich\b/iu,
  /\beither\b/iu,
  /\bchoose\b/iu,
  /\bpick\b/iu,
  /\bselect\b/iu,
  /\bdecide\b/iu,
  /\byes\s*\/\s*no\b/iu,
];

const CONFIRM_LEADING =
  /^confirm(?:\s+that\s+you\s+want\s+to|\s+to)?\s+(.+)$/iu;

const APPROVE_LEADING =
  /^(?:approve|authorize|allow|grant\s+permission\s+to|ok(?:ay)?\s+to|go\s+ahead(?:\s+(?:with|and))?)\s+(.+)$/iu;

const MANUAL_LEADING =
  /^(?:connect|plug\s+in|pair|sign\s+in|log\s+in|complete\s+the\s+(?:captcha|login|sign-in|2fa|verification|checkout|payment)|relaunch|restart|unlock|enable|turn\s+on|install)\b/iu;

export function cleanNeedsYouText(raw: string): string {
  return raw
    .replace(/\s+/gu, " ")
    .trim()
    .replace(/\[([^\]]+)\]\([^)]+\)/gu, "$1")
    .replace(/`([^`]+)`/gu, "$1")
    .replace(/\*\*([^*]+)\*\*/gu, "$1")
    .replace(/__([^_]+)__/gu, "$1")
    .replace(/\*([^*]+)\*/gu, "$1")
    .replace(/^needs you\s*:\s*/iu, "")
    .trim();
}

function stripQuotedSubstrings(text: string): string {
  return text.replace(
    /"[^"]*"|“[^”]*”|(?<![\p{L}\p{N}])'[^']*'(?![\p{L}\p{N}])/gu,
    " ",
  );
}

export function classifyNeedsYouAsk(askText: string): NeedsYouAskAction {
  const cleaned = cleanNeedsYouText(askText);

  if (!cleaned) return { kind: "reply", label: "Reply" };

  const unquoted = stripQuotedSubstrings(cleaned);

  if (CHOICE_MARKERS.some((pattern) => pattern.test(unquoted))) {
    return { kind: "reply", label: "Reply" };
  }

  const confirmMatch = CONFIRM_LEADING.exec(cleaned);

  if (confirmMatch?.[1] !== undefined) {
    const target = confirmMatch[1].replace(/[.?!…]+$/u, "").trim();

    if (target.length >= 3) {
      return {
        kind: "approve",
        label: "Confirm",
        exactReply: `Confirmed: ${target}.`,
      };
    }

    return { kind: "reply", label: "Reply" };
  }

  const approveMatch = APPROVE_LEADING.exec(cleaned);

  if (approveMatch?.[1] !== undefined) {
    const target = approveMatch[1].replace(/[.?!…]+$/u, "").trim();

    if (target.length >= 3) {
      return {
        kind: "approve",
        label: "Approve",
        exactReply: `Approved: ${target}.`,
      };
    }

    return { kind: "reply", label: "Reply" };
  }

  if (!cleaned.endsWith("?") && MANUAL_LEADING.test(cleaned)) {
    const body = cleaned.replace(/[.?!…]+$/u, "").trim();

    if (body.length >= 6) {
      return {
        kind: "manual",
        label: "Done",
        exactReply: `Done: ${body}.`,
      };
    }
  }

  return { kind: "reply", label: "Reply" };
}
