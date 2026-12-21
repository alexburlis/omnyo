export type PlistValue =
  | string
  | number
  | boolean
  | Date
  | Buffer
  | PlistValue[]
  | { [key: string]: PlistValue };

export type PlistDict = { [key: string]: PlistValue };

function decodeXmlEntities(text: string): string {
  return text.replace(
    /&(#x[0-9a-fA-F]+|#\d+|lt|gt|amp|apos|quot);/gu,
    (_match, entity: string) => {
      if (entity === "lt") return "<";

      if (entity === "gt") return ">";

      if (entity === "amp") return "&";

      if (entity === "apos") return "'";

      if (entity === "quot") return '"';

      if (entity.startsWith("#x")) {
        return String.fromCodePoint(Number.parseInt(entity.slice(2), 16));
      }

      if (entity.startsWith("#")) {
        return String.fromCodePoint(Number.parseInt(entity.slice(1), 10));
      }

      return _match;
    },
  );
}

interface Token {
  kind: "open" | "close" | "self" | "text";
  value: string;
}

function tokenize(xml: string): Token[] {
  const tokens: Token[] = [];
  let cursor = 0;

  while (cursor < xml.length) {
    const lt = xml.indexOf("<", cursor);

    if (lt === -1) {
      const rest = xml.slice(cursor);

      if (rest.length > 0) {
        tokens.push({ kind: "text", value: rest });
      }

      break;
    }

    if (lt > cursor) {
      tokens.push({ kind: "text", value: xml.slice(cursor, lt) });
    }

    if (xml.startsWith("<?", lt)) {
      const end = xml.indexOf("?>", lt + 2);

      if (end === -1) {
        throw new Error("Unterminated XML processing instruction in plist");
      }

      cursor = end + 2;
      continue;
    }

    if (xml.startsWith("<!--", lt)) {
      const end = xml.indexOf("-->", lt + 4);

      if (end === -1) {
        throw new Error("Unterminated XML comment in plist");
      }

      cursor = end + 3;
      continue;
    }

    if (xml.startsWith("<!", lt)) {
      const end = xml.indexOf(">", lt + 2);

      if (end === -1) {
        throw new Error("Unterminated XML declaration in plist");
      }

      cursor = end + 1;
      continue;
    }

    const gt = xml.indexOf(">", lt + 1);

    if (gt === -1) {
      throw new Error("Unterminated XML tag in plist");
    }

    const rawTag = xml.slice(lt + 1, gt).trim();

    if (rawTag.startsWith("/")) {
      tokens.push({ kind: "close", value: rawTag.slice(1).trim() });
    } else if (rawTag.endsWith("/")) {
      const name = rawTag.slice(0, -1).trim().split(/\s+/u)[0] ?? "";
      tokens.push({ kind: "self", value: name });
    } else {
      const name = rawTag.split(/\s+/u)[0] ?? "";
      tokens.push({ kind: "open", value: name });
    }

    cursor = gt + 1;
  }

  return tokens;
}

/**
 * Parses an Apple XML property list document into typed JavaScript values.
 */
export function parsePlist(xml: string): PlistValue {
  const tokens = tokenize(xml);
  let index = 0;

  function skipWhitespaceText(): void {
    while (
      index < tokens.length &&
      tokens[index]?.kind === "text" &&
      /^\s*$/u.test(tokens[index]!.value)
    ) {
      index += 1;
    }
  }

  function readElementText(tagName: string): string {
    const parts: string[] = [];

    while (index < tokens.length) {
      const token = tokens[index]!;

      if (token.kind === "close" && token.value === tagName) {
        index += 1;

        return decodeXmlEntities(parts.join(""));
      }

      if (token.kind !== "text") {
        throw new Error(
          `Unexpected nested tag <${token.value}> in <${tagName}>`,
        );
      }

      parts.push(token.value);
      index += 1;
    }

    throw new Error(`Unterminated <${tagName}> element in plist`);
  }

  function parseValue(): PlistValue {
    skipWhitespaceText();
    const token = tokens[index];

    if (!token) {
      throw new Error("Unexpected end of plist");
    }

    if (token.kind === "self") {
      index += 1;

      if (token.value === "true") return true;

      if (token.value === "false") return false;

      if (token.value === "string") return "";

      if (token.value === "data") return Buffer.alloc(0);

      if (token.value === "array") return [];

      if (token.value === "dict") return {};

      throw new Error(`Unsupported self-closing plist tag <${token.value}/>`);
    }

    if (token.kind !== "open") {
      throw new Error(
        `Expected plist value tag, got ${token.kind} (${token.value})`,
      );
    }

    index += 1;

    switch (token.value) {
      case "string":
        return readElementText("string");

      case "integer": {
        const text = readElementText("integer").trim();

        if (!/^-?\d+$/u.test(text)) {
          throw new Error(`Invalid plist integer: ${text}`);
        }

        const parsed = Number(text);

        if (!Number.isSafeInteger(parsed)) {
          return Number(BigInt(text));
        }

        return parsed;
      }

      case "real": {
        const text = readElementText("real").trim();
        const parsed = Number(text);

        if (!Number.isFinite(parsed)) {
          throw new Error(`Invalid plist real: ${text}`);
        }

        return parsed;
      }

      case "date": {
        const text = readElementText("date").trim();
        const parsed = new Date(text);

        if (Number.isNaN(parsed.getTime())) {
          throw new Error(`Invalid plist date: ${text}`);
        }

        return parsed;
      }

      case "data": {
        const text = readElementText("data").replace(/\s+/gu, "");

        return Buffer.from(text, "base64");
      }

      case "true":
        readElementText("true");

        return true;

      case "false":
        readElementText("false");

        return false;

      case "array": {
        const items: PlistValue[] = [];

        while (true) {
          skipWhitespaceText();
          const next = tokens[index];

          if (!next) {
            throw new Error("Unterminated <array> element in plist");
          }

          if (next.kind === "close" && next.value === "array") {
            index += 1;

            return items;
          }

          items.push(parseValue());
        }
      }

      case "dict": {
        const dict: PlistDict = {};

        while (true) {
          skipWhitespaceText();
          const next = tokens[index];

          if (!next) {
            throw new Error("Unterminated <dict> element in plist");
          }

          if (next.kind === "close" && next.value === "dict") {
            index += 1;

            return dict;
          }

          if (next.kind !== "open" || next.value !== "key") {
            throw new Error(
              `Expected <key> in plist <dict>, got <${next.value}>`,
            );
          }

          index += 1;
          const key = readElementText("key");
          dict[key] = parseValue();
        }
      }

      default:
        throw new Error(`Unsupported plist tag <${token.value}>`);
    }
  }

  skipWhitespaceText();
  const root = tokens[index];

  if (!root || root.kind !== "open" || root.value !== "plist") {
    throw new Error("Missing root <plist> element");
  }

  index += 1;
  const value = parseValue();
  skipWhitespaceText();
  const closing = tokens[index];

  if (!closing || closing.kind !== "close" || closing.value !== "plist") {
    throw new Error("Missing closing </plist> element");
  }

  return value;
}

export function isPlistDict(value: PlistValue | undefined): value is PlistDict {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    !Buffer.isBuffer(value) &&
    !(value instanceof Date)
  );
}

export function asPlistDict(value: PlistValue): PlistDict {
  if (!isPlistDict(value)) {
    throw new Error("Expected plist root value to be a dictionary");
  }

  return value;
}

export function getPlistString(dict: PlistDict, key: string): string | null {
  const value = dict[key];

  return typeof value === "string" ? value : null;
}

export function getPlistNumber(dict: PlistDict, key: string): number | null {
  const value = dict[key];

  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function getPlistArray(dict: PlistDict, key: string): PlistValue[] {
  const value = dict[key];

  return Array.isArray(value) ? value : [];
}
