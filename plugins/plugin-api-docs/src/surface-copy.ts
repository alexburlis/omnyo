const REFERENCE_SUFFIX = /\]\([a-z0-9-]+\)/y;

export function surfaceCopyParts(text: string): string[] {
  const parts: string[] = [];
  let plainStart = 0;
  let bracket = -1;
  let referenceEnd = -1;

  for (let index = 0; index < text.length; index++) {
    let end = -1;

    if (text[index] === "`") {
      const close = text.indexOf("`", index + 1);

      if (close > index + 1) end = close + 1;
    } else if (text[index] === "[") {
      if (bracket < index) {
        bracket = text.indexOf("]", index + 1);

        if (bracket === -1) bracket = text.length;

        REFERENCE_SUFFIX.lastIndex = bracket;
        referenceEnd = REFERENCE_SUFFIX.test(text)
          ? REFERENCE_SUFFIX.lastIndex
          : -1;
      }

      if (bracket > index + 1) end = referenceEnd;
    } else if (text.startsWith("{experimental}", index)) {
      end = index + "{experimental}".length;
    }

    if (end === -1) continue;
    parts.push(text.slice(plainStart, index), text.slice(index, end));
    plainStart = end;
    index = end - 1;
  }

  parts.push(text.slice(plainStart));

  return parts;
}

export function plainSurfaceCopy(text: string): string {
  return surfaceCopyParts(text)
    .map((part) => {
      if (part.length > 1 && part.startsWith("`") && part.endsWith("`")) {
        return part.slice(1, -1);
      }

      if (part === "{experimental}") return "";

      return /^\[([^\]]+)\]\([a-z0-9-]+\)$/.exec(part)?.[1] ?? part;
    })
    .join("")
    .replace(/\s{2,}/g, " ")
    .trim();
}
