const STATUS =
  /^(?:open(?: decision)?|unassessed|ready to archive|needs you|blocked|working|waiting|failed|question|result)(?:\s*[:·–—]\s*|\s+-\s+|[.!…]*$)/iu;

const EMPTY_REASON =
  /^(?:no completion assessment is available|no current completion report verifies the requested outcome|the chat (?:has )?changed since its (?:completion )?assessment|work summary unavailable|work ownership could not be verified|finished, not assessed|next owner unconfirmed|the agent did not suggest a reply during this turn)[.!…]*$/iu;

const REQUEST =
  /^(?:may i|can i|should i|shall i|would you like me to|do you want me to|could you|can you|would you)\s+(?:please\s+)?(?:go ahead and\s+)?(?=\p{L})/iu;

const MAX_WORDS = 7;

const MAX_LENGTH = 48;

function stripTrailing(value: string, chars: string): string {
  let end = value.length;

  while (end > 0 && chars.includes(value[end - 1]!)) end -= 1;

  return end === value.length ? value : value.slice(0, end);
}

function firstClause(text: string): string {
  let cut = text.indexOf(" · ");

  if (cut === -1) cut = text.length;

  for (let i = 0; i < cut - 1; i += 1) {
    const ch = text[i]!;

    if ((ch === "." || ch === "?" || ch === "!") && text[i + 1] === " ") {
      cut = i + 1;
      break;
    }
  }

  return text.slice(0, cut);
}

export function chatSubtitle(
  raw: string | null | undefined,
  title?: string,
): string | null {
  if (!raw) return null;
  let text = raw.replace(/\s+/gu, " ").trim();

  while (text && STATUS.test(text)) text = text.replace(STATUS, "").trim();

  if (!text || EMPTY_REASON.test(text)) return null;

  if (REQUEST.test(text)) {
    const action = text
      .replace(REQUEST, "")
      .split(/(?:\?\s|[.!]\s| so (?:that )?(?:I|we|you) can )/iu, 1)[0]!;

    text =
      stripTrailing(
        action.replace(/^\p{Ll}/u, (letter) => letter.toLocaleUpperCase()),
        ".?!",
      ) + "?";
  }

  if (
    title &&
    stripTrailing(text, ".!…").toLocaleLowerCase() ===
      stripTrailing(title.trim(), ".!…").toLocaleLowerCase()
  )
    return null;

  if (text.length <= MAX_LENGTH && text.split(" ").length <= MAX_WORDS)
    return text;

  const first = firstClause(text);

  if (first.length <= MAX_LENGTH && first.split(" ").length <= MAX_WORDS)
    return first;

  const preview = first.split(" ").slice(0, MAX_WORDS);

  while (
    preview.length > 1 &&
    (preview.join(" ").length >= MAX_LENGTH ||
      /^(?:a|an|the|to|on|for|and|with|before|after|in|of|from)$/iu.test(
        preview.at(-1)!,
      ))
  )
    preview.pop();
  const line = preview.join(" ");

  return (
    stripTrailing(
      Array.from(line)
        .slice(0, MAX_LENGTH - 1)
        .join(""),
      ",;:–—-",
    ) + "…"
  );
}
