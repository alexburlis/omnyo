import { chatSubtitle } from "@omnyo/shared-ui/lib/chat-subtitle";

const BOILERPLATE_SUBTITLE =
  /^(?:working|open|waiting|blocked|needs you|ready to archive|work summary unavailable|turn finished(?:\s*[×x]\s*\d+)?|result|question|problem|nothing next|answer the pending question|work is blocked and needs attention|work needs recovery|work ownership could not be verified|the chat finished|the agent is (?:idle|working)|finished, not assessed|a question is open in this chat)[.!…]*$/iu;

const STATUS_PREFIX =
  /^(?:needs you|blocked|waiting|failed|open decision|question|result)\s*:\s*/iu;

export function cleanNeedsYouSubtitle(
  raw: string | null | undefined,
  title?: string,
): string | null {
  if (!raw) return null;

  let text = raw
    .replace(/\s+/gu, " ")
    .trim()
    .replace(/\[([^\]]+)\]\([^)]+\)/gu, "$1")
    .replace(/`([^`]+)`/gu, "$1")
    .replace(/\*\*([^*]+)\*\*/gu, "$1")
    .replace(/__([^_]+)__/gu, "$1")
    .replace(/\*([^*]+)\*/gu, "$1")
    .replace(/^[#>*•-]+\s+/u, "")
    .trim();

  while (STATUS_PREFIX.test(text)) {
    text = text.replace(STATUS_PREFIX, "").trim();
  }

  if (!text) return null;

  const normalizeTitleCompare = (value: string) =>
    value
      .trim()
      .replace(/[.!…]+$/u, "")
      .toLocaleLowerCase();

  if (title !== undefined && normalizeTitleCompare(text) === normalizeTitleCompare(title)) {
    return null;
  }

  if (BOILERPLATE_SUBTITLE.test(text)) return null;

  return text;
}

export function sidebarSubtitle(raw: string | null | undefined, title?: string): string | null {
  return chatSubtitle(cleanNeedsYouSubtitle(raw, title), title);
}
